/**
 * The 8 MCP tools and the widget resource.
 *
 * Tool                Called by            Renders
 * show_search_form    model                form (inline)
 * start_search        widget only          batch 1 (returned to the widget in place)
 * record_feedback     widget only          nothing
 * next_batch          model                batch (inline)
 * update_preferences  model or widget      nothing
 * show_list           model or widget      list (fullscreen)
 * show_saved          model or widget      saved (fullscreen)
 * get_home_details    model or widget      nothing (data)
 *
 * Output shapes: docs/tool-contract.md (built in ./present.ts).
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { pickBatch, rankAll } from "../engine/batch.js";
import { checkHardCriteria } from "../engine/criteria.js";
import { buildContext } from "../engine/features.js";
import { chipToRules, mergeRules, normalizeModelRule } from "../engine/rules.js";
import type { ListingProvider } from "../provider/ListingProvider.js";
import { ProviderError } from "../provider/RepliersProvider.js";
import {
  engineInput,
  ensureBasePool,
  ensureLight,
  ensureListDepth,
  hasMoreUpstream,
  refillIfLow,
  resetPool,
} from "../session/pool.js";
import {
  createSearch,
  defaultCriteria,
  getSearch,
  SearchNotFoundError,
  type SearchState,
} from "../session/store.js";
import type { Chip, Criteria, Listing, Rule } from "../types.js";
import { HOME_TYPES, LIKE_CHIPS, PASS_CHIPS, REGION_IDS, RULE_ATTRIBUTES, RULE_OPS } from "../types.js";
import { batchText, common, formExtras, homeCard, LIST_PAGE_SIZE } from "./present.js";
import { WIDGET_URI, widgetHtml, widgetResourceMeta } from "../widget/resource.js";

// ---------------------------------------------------------------------------
// Schemas (zod v3 raw shapes; the SDK turns them into JSON Schema)
// ---------------------------------------------------------------------------

const CriteriaShape = {
  price_min: z.number().int().nonnegative().nullish().describe("Minimum list price in USD"),
  price_max: z.number().int().positive().nullish().describe("Maximum list price in USD"),
  regions: z
    .array(z.enum(REGION_IDS))
    .min(1)
    .optional()
    .describe("Austin regions. Defaults to all 5: central, north, east, south, west"),
  beds_min: z.number().int().min(0).max(10).nullish(),
  baths_min: z.number().min(0).max(10).nullish(),
  home_types: z.array(z.enum(HOME_TYPES)).min(1).optional().describe("Defaults to all: house, townhome, condo"),
  notes: z.string().max(500).nullish().describe("Free-text wishes, e.g. 'walkable, big trees, home office'"),
};
const CriteriaSchema = z.object(CriteriaShape);
const PartialCriteriaSchema = CriteriaSchema.partial();

const RuleInput = z
  .object({
    id: z.string().optional().describe("Omit when adding; the server assigns one"),
    label: z.string().max(60).optional().describe("Pill text; the server writes one if omitted"),
    attribute: z.enum(RULE_ATTRIBUTES),
    op: z.enum(RULE_OPS),
    value: z.union([z.number(), z.string()]).nullish(),
  })
  .describe(
    "A preference rule. Numeric attributes use >=, >, <=, <. Quality attributes (kitchen_quality, bathroom_quality, " +
      "living_quality, exterior_quality, overall_quality) use a 0-6 scale: 2 below average, 3 average, 4 good, 5 excellent. " +
      "light uses 0-1 (pool percentile, 0.5 = brighter than half). neighborhood uses 'not' (exclude) or 'boost' (rank first). " +
      "note stores a wish the server can't measure (value = text); it is shown as 'Noted' and not scored.",
  );

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type Extra = { _meta?: Record<string, unknown>; sessionId?: string };

let warnedAnon = false;
/** ChatGPT sends an anonymized user id with every call. Fall back to the MCP session for other clients. */
export function subjectOf(extra: Extra): string {
  const s = extra?._meta?.["openai/subject"];
  if (typeof s === "string" && s) return `oa:${s}`;
  if (extra?.sessionId) return `mcp:${extra.sessionId}`;
  if (!warnedAnon) {
    warnedAnon = true;
    console.warn("[tools] No openai/subject or session id on a tool call; using a shared 'anonymous' user.");
  }
  return "anonymous";
}

function toCriteria(input: z.infer<typeof PartialCriteriaSchema> | undefined, base?: Criteria): Criteria {
  const b = base ?? defaultCriteria();
  const c: Criteria = { ...b };
  if (!input) return c;
  for (const k of ["price_min", "price_max", "beds_min", "baths_min", "notes"] as const) {
    if (k in input && input[k] !== undefined) (c as unknown as Record<string, unknown>)[k] = input[k];
  }
  if (input.regions?.length) c.regions = [...new Set(input.regions)];
  if (input.home_types?.length) c.home_types = [...new Set(input.home_types)];
  if (c.price_min != null && c.price_max != null && c.price_min > c.price_max) {
    [c.price_min, c.price_max] = [c.price_max, c.price_min];
  }
  return c;
}

type ToolResult = {
  content: { type: "text"; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
  _meta?: Record<string, unknown>;
};

function ok(text: string, structured: object): ToolResult {
  return { content: [{ type: "text", text }], structuredContent: structured as Record<string, unknown> };
}

function fail(err: unknown, view?: string, extra: object = {}): ToolResult {
  let message: string;
  if (err instanceof ProviderError) {
    console.error(`[provider] ${err.code} ${err.status ?? ""} ${err.detail ?? ""}`);
    message = "Couldn't reach listings, try again.";
  } else if (err instanceof SearchNotFoundError) {
    message = err.message;
  } else if (err instanceof Error) {
    message = err.message;
  } else {
    message = "Something went wrong.";
  }
  if (!(err instanceof ProviderError) && !(err instanceof SearchNotFoundError) && !(err instanceof z.ZodError)) {
    console.error("[tools]", err);
  }
  return {
    content: [{ type: "text", text: message }],
    structuredContent: { view: view ?? "error", error: message, ...extra },
    isError: true,
  };
}

function lookupListing(search: SearchState, id: string): Listing | undefined {
  return search.pool.listings.get(id) ?? search.seen_listings.get(id);
}

/** Pick, record and present one batch. Assumes the pool is ready. */
async function runBatch(search: SearchState, provider: ListingProvider) {
  await ensureLight(search, provider);
  await refillIfLow(search, provider);
  const result = pickBatch(engineInput(search));
  search.round += 1;
  const ids: string[] = [];
  for (const p of result.homes) {
    search.shown.set(p.listing.id, { round: search.round, slot: p.slot });
    search.seen_listings.set(p.listing.id, p.listing);
    ids.push(p.listing.id);
  }
  search.batches.set(search.round, ids);
  const homes = result.homes.map((p) => homeCard(p.listing, search, p));
  const structured = {
    ...common("batch", search),
    homes,
    pool_remaining: result.pool_remaining,
    running_low: result.running_low,
    low_pool_message: result.running_low
      ? `Only ${result.pool_remaining} new homes left in your criteria. Widen your search?`
      : null,
    notes: search.criteria.notes ?? null,
  };
  return { structured, text: batchText(search, homes, result.running_low) };
}

function applyRuleUpdates(search: SearchState, add: z.infer<typeof RuleInput>[] = [], remove: string[] = []) {
  if (remove.length) {
    const drop = new Set(remove);
    search.rules = search.rules.filter((r) => !drop.has(r.id));
  }
  if (add.length) {
    const now = Date.now();
    const incoming: Rule[] = add.map((r, i) =>
      normalizeModelRule({ ...r, value: r.value ?? undefined, source: "text" }, now + i),
    );
    search.rules = mergeRules(search.rules, incoming);
  }
}

// Tool _meta helpers ---------------------------------------------------------

function renders(invoking: string, invoked: string, visibility: ("model" | "app")[] = ["model", "app"]) {
  return {
    ui: { resourceUri: WIDGET_URI, visibility },
    "openai/outputTemplate": WIDGET_URI,
    "openai/widgetAccessible": true,
    "openai/toolInvocation/invoking": invoking,
    "openai/toolInvocation/invoked": invoked,
  };
}

function appOnly() {
  return {
    ui: { visibility: ["app"] },
    "openai/visibility": "private",
    "openai/widgetAccessible": true,
  };
}

function dataTool(visibility: ("model" | "app")[] = ["model", "app"]) {
  return { ui: { visibility }, "openai/widgetAccessible": true };
}

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

export function registerHomeFinder(server: McpServer, provider: ListingProvider): void {
  // Widget resource -----------------------------------------------------------
  server.registerResource(
    "home-finder-widget",
    WIDGET_URI,
    {
      title: "Austin home finder",
      description: "Search form, 3-home batch card, list view and saved homes.",
      mimeType: "text/html;profile=mcp-app",
      _meta: widgetResourceMeta(),
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "text/html;profile=mcp-app",
          text: widgetHtml(),
          _meta: widgetResourceMeta(),
        },
      ],
    }),
  );

  // 1. show_search_form -------------------------------------------------------
  server.registerTool(
    "show_search_form",
    {
      title: "Show home search form",
      description:
        "Use this when the user wants to find or buy a home in Austin, TX. Opens a short form (price, Austin regions, " +
        "beds, baths, home type, free-text wishes). Prefill any criteria the user already stated, e.g. '3 beds under 600k' " +
        "-> beds_min 3, price_max 600000. Only Austin homes for sale are supported. Don't add commentary; the form speaks for itself.",
      inputSchema: { prefill: PartialCriteriaSchema.optional() },
      annotations: { readOnlyHint: true, openWorldHint: false, destructiveHint: false },
      _meta: renders("Opening the search form", "Search form ready", ["model"]),
    },
    async ({ prefill }, extra) => {
      try {
        const subject = subjectOf(extra as Extra);
        let current: SearchState | null = null;
        try {
          current = getSearch(subject);
        } catch {
          current = null;
        }
        const criteria = toCriteria(prefill, prefill ? undefined : current?.criteria);
        return ok("Showing the search form. Wait for the user to submit it.", {
          ...common("form", null, criteria),
          ...formExtras(),
          previous_search_id: current?.id ?? null,
          error: null,
        });
      } catch (err) {
        return fail(err, "form");
      }
    },
  );

  // 2. start_search (widget) --------------------------------------------------
  server.registerTool(
    "start_search",
    {
      title: "Start search",
      description: "Widget only. Saves the form's criteria, fetches the candidate pool and returns batch 1.",
      inputSchema: { criteria: PartialCriteriaSchema },
      annotations: { readOnlyHint: false, openWorldHint: true, destructiveHint: false },
      _meta: appOnly(),
    },
    async ({ criteria }, extra) => {
      const c = toCriteria(criteria);
      try {
        const search = createSearch(subjectOf(extra as Extra), c);
        await ensureBasePool(search, provider);
        const { structured, text } = await runBatch(search, provider);
        return ok(text, structured);
      } catch (err) {
        return fail(err, "form", { criteria: c, ...formExtras() });
      }
    },
  );

  // 3. record_feedback (widget) -----------------------------------------------
  server.registerTool(
    "record_feedback",
    {
      title: "Record feedback",
      description:
        "Widget only. Saves a like/pass (or clears it) with optional chips and a note. Chips become rules right away " +
        "and shape the next batch only. Liked homes are saved.",
      inputSchema: {
        search_id: z.string().optional(),
        listing_id: z.string(),
        round: z.number().int().min(1).optional(),
        verdict: z.enum(["like", "pass", "clear"]),
        chips: z.array(z.string()).max(12).default([]),
        note: z.string().max(200).nullish(),
      },
      annotations: { readOnlyHint: false, openWorldHint: false, destructiveHint: false },
      _meta: appOnly(),
    },
    async ({ search_id, listing_id, round, verdict, chips, note }, extra) => {
      try {
        const search = getSearch(subjectOf(extra as Extra), search_id);
        let listing = lookupListing(search, listing_id);
        if (!listing) listing = (await provider.getListing(listing_id)) ?? undefined;
        if (!listing) throw new Error(`Unknown listing ${listing_id}.`);
        search.seen_listings.set(listing.id, listing);

        if (verdict !== "clear") {
          const allowed = new Set<string>(verdict === "like" ? LIKE_CHIPS : PASS_CHIPS);
          const bad = chips.filter((c) => !allowed.has(c));
          if (bad.length) throw new Error(`Chips not valid for a ${verdict}: ${bad.join(", ")}.`);
        }

        // Re-rating replaces this home's earlier chip rules.
        search.rules = search.rules.filter((r) => !(r.source === "chip" && r.from_listing_id === listing!.id));

        if (verdict === "clear") {
          search.ratings.delete(listing.id);
        } else {
          search.ratings.set(listing.id, {
            listing_id: listing.id,
            verdict,
            chips: chips as Chip[],
            note: note?.trim() || null,
            round: round ?? search.shown.get(listing.id)?.round ?? search.round,
            at: Date.now(),
          });
          // Light chips need the natural-light ranking to turn into a rule; fetch it once, now.
          if (chips.some((c) => c === "Bright and airy" || c === "Too dark")) {
            await ensureLight(search, provider, true);
            listing = search.pool.listings.get(listing.id) ?? listing;
          }
          const ctx = buildContext([...search.pool.listings.values(), listing]);
          const incoming = chips.flatMap((chip) => chipToRules(chip as Chip, verdict, listing!, ctx));
          search.rules = mergeRules(search.rules, incoming);
        }
        const card = homeCard(listing, search);
        return ok(`Recorded ${verdict} on ${listing.address}.`, {
          ...common("batch", search),
          ok: true,
          home: card,
        });
      } catch (err) {
        return fail(err);
      }
    },
  );

  // 4. next_batch ---------------------------------------------------------------
  server.registerTool(
    "next_batch",
    {
      title: "Next batch of homes",
      description:
        "Use this when the user asks for the next batch/round of homes (the widget sends a follow-up message " +
        "summarizing the round's likes and passes). Translate any free-text feedback the server can't get from chips " +
        "into rule_updates.add (e.g. 'at least 2,000 sq ft' -> {attribute:'sqft', op:'>=', value:2000}; " +
        "'nothing before 2000' -> {attribute:'year_built', op:'>=', value:2000}; unmeasurable wishes like " +
        "'near coffee shops' -> {attribute:'note', op:'boost', value:'near coffee shops'}). Chips were already applied. " +
        "Returns 2 close matches and 1 labeled stretch. Do not comment on the homes; the card shows them.",
      inputSchema: {
        search_id: z.string().optional().describe("Defaults to the user's newest search"),
        rule_updates: z
          .object({
            add: z.array(RuleInput).max(10).optional(),
            remove: z.array(z.string()).max(20).optional().describe("Rule ids to delete"),
          })
          .optional(),
      },
      annotations: { readOnlyHint: false, openWorldHint: true, destructiveHint: false },
      _meta: renders("Picking the next homes", "Next homes ready"),
    },
    async ({ search_id, rule_updates }, extra) => {
      try {
        const search = getSearch(subjectOf(extra as Extra), search_id);
        applyRuleUpdates(search, rule_updates?.add, rule_updates?.remove);
        await ensureBasePool(search, provider);
        const { structured, text } = await runBatch(search, provider);
        return ok(text, structured);
      } catch (err) {
        return fail(err, "batch");
      }
    },
  );

  // 5. update_preferences -------------------------------------------------------
  server.registerTool(
    "update_preferences",
    {
      title: "Update preferences",
      description:
        "Use this when the user corrects what was learned ('actually I don't care about a yard') or changes hard " +
        "criteria ('raise my budget to 700k', 'add South Austin'). add/remove edit rules (see the rule ids in " +
        "`learned`); criteria merges into the hard criteria and refreshes the candidate pool. Takes effect from the next batch.",
      inputSchema: {
        search_id: z.string().optional(),
        add: z.array(RuleInput).max(10).optional(),
        remove: z.array(z.string()).max(20).optional(),
        criteria: PartialCriteriaSchema.optional(),
      },
      annotations: { readOnlyHint: false, openWorldHint: false, destructiveHint: false },
      _meta: dataTool(),
    },
    async ({ search_id, add, remove, criteria }, extra) => {
      try {
        const search = getSearch(subjectOf(extra as Extra), search_id);
        applyRuleUpdates(search, add, remove);
        let criteria_changed = false;
        if (criteria && Object.keys(criteria).length) {
          const next = toCriteria(criteria, search.criteria);
          criteria_changed = JSON.stringify(next) !== JSON.stringify(search.criteria);
          search.criteria = next;
          if (criteria_changed) resetPool(search);
        }
        const st = common("batch", search);
        return ok(
          `Preferences updated. ${st.learned_summary}${criteria_changed ? " Hard criteria changed; the next batch uses them." : ""}`,
          { ...st, ok: true, criteria_changed },
        );
      } catch (err) {
        return fail(err);
      }
    },
  );

  // 6. show_list ----------------------------------------------------------------
  server.registerTool(
    "show_list",
    {
      title: "Show all matching homes",
      description:
        "Use this when the user wants to see every home that fits their hard criteria as a full list (Zillow-style), " +
        "e.g. 'just give me the full list'. Opens fullscreen. Sort: best (preference score), price_asc, price_desc, newest.",
      inputSchema: {
        search_id: z.string().optional(),
        sort: z.enum(["best", "price_asc", "price_desc", "newest"]).default("best"),
        page: z.number().int().min(1).default(1).describe("24 homes per page; the widget's Load more asks for the next page"),
      },
      annotations: { readOnlyHint: true, openWorldHint: true, destructiveHint: false },
      _meta: renders("Loading all matches", "All matches ready"),
    },
    async ({ search_id, sort, page }, extra) => {
      try {
        const search = getSearch(subjectOf(extra as Extra), search_id);
        await ensureBasePool(search, provider);
        await ensureListDepth(search, provider, page * LIST_PAGE_SIZE + 1);
        if (sort === "best") await ensureLight(search, provider);

        const input = engineInput(search);
        input.shownIds = new Set(); // the list shows everything, seen homes get a badge
        let ranked = rankAll(input).filter((r) => checkHardCriteria(r.listing, search.criteria).ok);
        if (sort === "price_asc") ranked.sort((a, b) => a.listing.price - b.listing.price);
        else if (sort === "price_desc") ranked.sort((a, b) => b.listing.price - a.listing.price);
        else if (sort === "newest")
          ranked.sort((a, b) => (b.listing.list_date ?? "").localeCompare(a.listing.list_date ?? ""));
        else ranked.sort((a, b) => Number(b.passes) - Number(a.passes) || b.score - a.score);

        const total = ranked.length;
        const start = (page - 1) * LIST_PAGE_SIZE;
        ranked = ranked.slice(start, start + LIST_PAGE_SIZE);
        const homes = ranked.map((r) => ({ ...homeCard(r.listing, search), matches_preferences: r.passes, score: Number(r.score.toFixed(3)) }));
        return ok(
          `Showing ${homes.length} of ${total}${hasMoreUpstream(search) ? "+" : ""} homes matching the hard criteria (page ${page}, sorted ${sort}).`,
          {
            ...common("list", search),
            homes,
            sort,
            page,
            page_size: LIST_PAGE_SIZE,
            total,
            has_more: start + LIST_PAGE_SIZE < total || hasMoreUpstream(search),
          },
        );
      } catch (err) {
        return fail(err, "list");
      }
    },
  );

  // 7. show_saved ---------------------------------------------------------------
  server.registerTool(
    "show_saved",
    {
      title: "Show saved homes",
      description:
        "Use this when the user asks to see their saved (liked) homes. Opens fullscreen with each home's feedback, newest first.",
      inputSchema: { search_id: z.string().optional() },
      annotations: { readOnlyHint: true, openWorldHint: false, destructiveHint: false },
      _meta: renders("Opening saved homes", "Saved homes ready"),
    },
    async ({ search_id }, extra) => {
      try {
        const search = getSearch(subjectOf(extra as Extra), search_id);
        const liked = [...search.ratings.values()].filter((r) => r.verdict === "like").sort((a, b) => b.at - a.at);
        const homes = liked
          .map((r) => lookupListing(search, r.listing_id))
          .filter((l): l is Listing => !!l)
          .map((l) => homeCard(l, search));
        const text = homes.length
          ? `${homes.length} saved homes:\n${homes.map((h) => `- ${h.address} (id ${h.listing_id}, round ${h.rated_round}${h.chips.length ? `: ${h.chips.join(", ")}` : ""}${h.note ? `; "${h.note}"` : ""})`).join("\n")}`
          : "No saved homes yet.";
        return ok(text, { ...common("saved", search), homes });
      } catch (err) {
        return fail(err, "saved");
      }
    },
  );

  // 8. get_home_details ---------------------------------------------------------
  server.registerTool(
    "get_home_details",
    {
      title: "Get home details",
      description:
        "Use this to answer questions about a specific home ('does the second one have a pool?', 'how big is the lot?'). " +
        "Returns the full record. Also used by the widget when a tile is opened.",
      inputSchema: { listing_id: z.string(), search_id: z.string().optional() },
      annotations: { readOnlyHint: true, openWorldHint: true, destructiveHint: false },
      _meta: dataTool(),
    },
    async ({ listing_id, search_id }, extra) => {
      try {
        let search: SearchState | null = null;
        try {
          search = getSearch(subjectOf(extra as Extra), search_id);
        } catch {
          search = null;
        }
        let listing = search ? lookupListing(search, listing_id) : undefined;
        if (!listing) listing = (await provider.getListing(listing_id)) ?? undefined;
        if (!listing) throw new Error(`No listing ${listing_id}.`);
        const home = { ...homeCard(listing, search, undefined, true), facts: listing.facts, property_type_label: listing.property_type_label };
        const facts = Object.entries(listing.facts)
          .filter(([, v]) => v !== null && v !== "")
          .map(([k, v]) => `${k}: ${v}`)
          .join("; ");
        return ok(
          `${listing.address}, ${listing.neighborhood ?? "Austin"}: $${listing.price.toLocaleString("en-US")}, ` +
            `${listing.beds ?? "?"} bd / ${listing.baths ?? "?"} ba, ${listing.sqft ?? "?"} sq ft, built ${listing.year_built ?? "?"}. ` +
            `${facts}\n${listing.description}`,
          { contract_version: common("details", search, search?.criteria ?? defaultCriteria()).contract_version, view: "details", home },
        );
      } catch (err) {
        return fail(err);
      }
    },
  );
}
