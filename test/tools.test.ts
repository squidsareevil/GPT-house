/**
 * Tool-layer tests: real MCP client <-> server over an in-memory transport, fake ListingProvider.
 * Checks the call budget (one provider call per search), state isolation and the output contract.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { ListingProvider } from "../src/provider/ListingProvider.js";
import type { Listing, ListingPage, ListingQuery, RegionId } from "../src/types.js";
import { registerHomeFinder } from "../src/tools/register.js";
import { _resetStore } from "../src/session/store.js";

const REGIONS: RegionId[] = ["central", "north", "east", "south", "west"];
const NOW = Date.now();

function pool(n: number): Listing[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `T${i}`,
    address: `${100 + i} Fake St`,
    city: "Austin",
    zip: "78702",
    neighborhood: ["Mueller", "Hyde Park", "Zilker"][i % 3],
    lat: 30.28,
    lng: -97.7,
    region: REGIONS[i % 5],
    price: 300_000 + ((i * 41_000) % 400_000),
    beds: 2 + (i % 3),
    baths: 2,
    sqft: 1200 + ((i * 97) % 1500),
    year_built: 1960 + ((i * 3) % 60),
    lot_acres: 0.15,
    home_type: "house",
    property_type_label: "Single Family Residence",
    list_date: new Date(NOW - i * 86_400_000).toISOString(),
    days_on_market: i,
    quality: { kitchen: 2 + (i % 4), bathroom: 3, bedroom: 3, living: 3, dining: null, exterior: 3, overall: 2.5 + (i % 3) },
    photos: [{ url: `https://cdn.repliers.io/sample/T${i}.jpg`, room: "front of structure" }],
    description: "A".repeat(400),
    facts: { has_pool: "no" },
    attrs: { stone_counters: i % 2 === 0, private_pool: i % 7 === 0, half_baths: i % 2, kw_natural_light: i % 3 === 0 },
    under_contract: i % 10 === 9,
  }));
}

class FakeProvider implements ListingProvider {
  calls: Array<{ kind: string; q: ListingQuery }> = [];
  constructor(private data: Listing[]) {}
  private filter(q: ListingQuery): Listing[] {
    return this.data.filter(
      (l) =>
        (q.price_max == null || l.price <= q.price_max) &&
        (q.price_min == null || l.price >= q.price_min) &&
        (q.beds_min == null || (l.beds ?? 0) >= q.beds_min) &&
        (!q.regions || q.regions.includes(l.region!)),
    );
  }
  async search(q: ListingQuery): Promise<ListingPage> {
    this.calls.push({ kind: "search", q });
    const all = this.filter(q);
    const size = q.page_size ?? 100;
    const page = q.page ?? 1;
    return {
      listings: all.slice((page - 1) * size, page * size).map((l) => ({ ...l })),
      page,
      num_pages: Math.ceil(all.length / size),
      total: all.length,
      cached: false,
    };
  }
  async getListing(id: string): Promise<Listing | null> {
    this.calls.push({ kind: "get", q: {} });
    return this.data.find((l) => l.id === id) ?? null;
  }
}

let provider: FakeProvider;
let client: Client;

async function connect(data: Listing[]) {
  provider = new FakeProvider(data);
  const server = new McpServer({ name: "test", version: "0" });
  registerHomeFinder(server, provider);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  client = new Client({ name: "t", version: "0" });
  await client.connect(b);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function call(subject: string, name: string, args: Record<string, unknown> = {}): Promise<any> {
  return client.callTool({ name, arguments: args, _meta: { "openai/subject": subject } });
}

beforeEach(async () => {
  _resetStore();
  await connect(pool(120));
});

describe("tools", () => {
  it("lists 8 tools, the widget resource, and marks widget-only tools", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(
      ["get_home_details", "next_batch", "record_feedback", "show_list", "show_saved", "show_search_form", "start_search", "update_preferences"].sort(),
    );
    const meta = (n: string) => tools.find((t) => t.name === n)!._meta as Record<string, any>;
    expect(meta("start_search").ui.visibility).toEqual(["app"]);
    expect(meta("record_feedback").ui.visibility).toEqual(["app"]);
    expect(meta("next_batch").ui.resourceUri).toMatch(/^ui:\/\/widget\/home-finder-[0-9a-f]{8}\.html$/);
    expect(meta("next_batch")["openai/outputTemplate"]).toMatch(/^ui:\/\/widget\/home-finder-[0-9a-f]{8}\.html$/);

    const r = await client.readResource({ uri: meta("next_batch").ui.resourceUri });
    const c = r.contents[0] as Record<string, any>;
    expect(c.mimeType).toBe("text/html;profile=mcp-app");
    expect(c._meta.ui.csp.resourceDomains).toContain("https://cdn.repliers.io");
  });

  it("form: defaults plus prefill, no provider call", async () => {
    const r = await call("u", "show_search_form", { prefill: { beds_min: 3 } });
    expect(r.structuredContent.view).toBe("form");
    expect(r.structuredContent.criteria.regions).toHaveLength(5);
    expect(r.structuredContent.criteria.beds_min).toBe(3);
    expect(r.structuredContent.map.regions).toHaveLength(5);
    expect(provider.calls).toHaveLength(0);
  });

  it("one provider call per search; later batches read the cached pool; shown homes never repeat", async () => {
    const r1 = await call("u", "start_search", { criteria: { price_max: 550000 } });
    const s = r1.structuredContent;
    expect(s.view).toBe("batch");
    expect(s.round).toBe(1);
    expect(s.homes).toHaveLength(3);
    expect(s.homes.map((h: any) => h.slot)).toEqual(["close", "close", "stretch"]);
    expect(s.homes[0].description.length).toBeLessThanOrEqual(301);
    expect(provider.calls).toHaveLength(1);

    const seen = new Set(s.homes.map((h: any) => h.listing_id));
    for (let round = 2; round <= 5; round++) {
      const r = await call("u", "next_batch", {});
      expect(r.structuredContent.round).toBe(round);
      for (const h of r.structuredContent.homes) {
        expect(seen.has(h.listing_id)).toBe(false);
        seen.add(h.listing_id);
      }
    }
    expect(provider.calls).toHaveLength(1);
  });

  it("chips nudge weights immediately (never filter); likes are saved; bad chips are rejected", async () => {
    const s = (await call("u", "start_search", { criteria: {} })).structuredContent;
    expect(s.contract_version).toBe("2.0.0");
    expect(s.homes.every((h: any) => !h.under_contract)).toBe(true);
    const [a, b] = s.homes;
    const fa = await call("u", "record_feedback", { listing_id: a.listing_id, round: 1, verdict: "like", chips: ["Good size"] });
    const sq = fa.structuredContent.learned.find((w: any) => w.feature === "sqft");
    expect(sq.weight).toBeCloseTo(0.5, 5);
    expect(fa.structuredContent.pills[0].id).toBe("sqft");
    await call("u", "record_feedback", { listing_id: b.listing_id, round: 1, verdict: "pass", chips: ["Too old"] });
    const bad = await call("u", "record_feedback", { listing_id: b.listing_id, verdict: "pass", chips: ["Great kitchen"] });
    expect(bad.isError).toBe(true);
    // The bad call didn't wipe b's earlier chip
    const st = (await call("u", "update_preferences", {})).structuredContent;
    expect(st.learned.some((w: any) => w.feature === "year_built")).toBe(true);

    const saved = await call("u", "show_saved", {});
    expect(saved.structuredContent.homes.map((h: any) => h.listing_id)).toEqual([a.listing_id]);
    expect(saved.structuredContent.homes[0].chips).toEqual(["Good size"]);

    // Soft: the pool isn't shrunk, the next batch still has 3 and pool_remaining barely moves
    const next = (await call("u", "next_batch", {})).structuredContent;
    expect(next.homes).toHaveLength(3);
    expect(next.pool_remaining).toBeGreaterThan(s.pool_remaining - 5);
    expect(next.homes[0].top_factors.length).toBeGreaterThan(0);

    // A like with no chips adds slight implicit nudges; clearing removes them and the saved home
    const c = next.homes[0];
    const imp = (await call("u", "record_feedback", { listing_id: c.listing_id, verdict: "like", chips: [] })).structuredContent;
    expect(imp.learned.some((w: any) => w.reasons.some((r: string) => r.includes(c.address)))).toBe(true);
    const cleared = await call("u", "record_feedback", { listing_id: a.listing_id, verdict: "clear" });
    expect(cleared.structuredContent.learned.some((w: any) => w.feature === "sqft" && w.reasons.some((r: string) => r.includes("Good size")))).toBe(false);
    expect((await call("u", "show_saved", {})).structuredContent.homes.map((h: any) => h.listing_id)).toEqual([c.listing_id]);
  });

  it("form notes: start_search defers batch 1, then next_batch applies starting weights", async () => {
    const r = await call("u", "start_search", { criteria: { notes: "pool please" }, defer_batch: true });
    expect(r.structuredContent.homes).toHaveLength(0);
    expect(r.structuredContent.waiting_for_model).toBe(true);
    expect(r.structuredContent.round).toBe(0);
    const b = await call("u", "next_batch", { weight_changes: [{ feature: "private_pool", delta: 1, reason: "wants a pool" }] });
    expect(b.structuredContent.round).toBe(1);
    expect(b.structuredContent.homes).toHaveLength(3);
    expect(b.structuredContent.learned[0]).toMatchObject({ feature: "private_pool", direction: "more" });
    expect(provider.calls).toHaveLength(1);
  });

  it("users are isolated by openai/subject", async () => {
    const a = (await call("alice", "start_search", { criteria: { regions: ["east"] } })).structuredContent;
    await call("alice", "record_feedback", { listing_id: a.homes[0].listing_id, verdict: "like", chips: ["Good size"] });
    const b = (await call("bob", "start_search", { criteria: {} })).structuredContent;
    expect(b.learned).toHaveLength(0);
    expect((await call("bob", "show_saved", {})).structuredContent.homes).toHaveLength(0);
    const nb = await call("bob", "next_batch", { search_id: a.search_id });
    expect(nb.isError).toBe(true);
  });

  it("model weight changes via next_batch, reset via update_preferences", async () => {
    await call("u", "start_search", { criteria: {} });
    const r = await call("u", "next_batch", {
      weight_changes: [
        { feature: "sqft", delta: 0.5, reason: "wants space" },
        { feature: "neighborhood:Mueller", delta: 0.5, reason: "likes Mueller" },
      ],
    });
    const s = r.structuredContent;
    expect(s.learned.map((w: any) => w.feature).sort()).toEqual(["neighborhood:Mueller", "sqft"]);
    expect(r.content[0].text).toContain("sqft +0.50");
    const up = await call("u", "update_preferences", { reset: ["sqft"] });
    expect(up.structuredContent.learned.map((w: any) => w.feature)).toEqual(["neighborhood:Mueller"]);
    const tooBig = await call("u", "next_batch", { weight_changes: [{ feature: "sqft", delta: 2, reason: "x" }] });
    expect(tooBig.isError).toBe(true);
    const unknown = await call("u", "next_batch", { weight_changes: [{ feature: "moat", delta: 0.5, reason: "x" }] });
    expect(unknown.isError).toBe(true);
  });

  it("refills from the next page only when the pool runs low", async () => {
    _resetStore();
    await connect(pool(260));
    await call("u", "start_search", { criteria: {} });
    for (let r = 2; r <= 30; r++) await call("u", "next_batch", {});
    expect(provider.calls.length).toBeGreaterThan(1);
    expect(provider.calls[1].q.page).toBe(2);
  });

  it("changing hard criteria re-queries on the next batch", async () => {
    await call("u", "start_search", { criteria: { price_max: 500000 } });
    expect(provider.calls).toHaveLength(1);
    const up = await call("u", "update_preferences", { criteria: { price_max: 650000 } });
    expect(up.structuredContent.criteria_changed).toBe(true);
    await call("u", "next_batch", {});
    expect(provider.calls).toHaveLength(2);
    expect(provider.calls[1].q.price_max).toBeCloseTo(715000, -3); // widened by the 10% stretch margin
  });

  it("list view pages, badges seen homes, and fetches past the pool", async () => {
    _resetStore();
    await connect(pool(260));
    const s = (await call("u", "start_search", { criteria: {} })).structuredContent;
    const l1 = (await call("u", "show_list", { sort: "price_asc", page: 1 })).structuredContent;
    expect(l1.view).toBe("list");
    expect(l1.homes).toHaveLength(24);
    expect(l1.homes[0].price).toBeLessThanOrEqual(l1.homes[1].price);
    const all = (await call("u", "show_list", { sort: "newest", page: 5 })).structuredContent; // needs > 100 homes
    expect(all.homes.length).toBeGreaterThan(0);
    expect(provider.calls.filter((c) => c.kind === "search").length).toBe(2);
    const shownIds = new Set(s.homes.map((h: any) => h.listing_id));
    const l = (await call("u", "show_list", { sort: "newest", page: 1 })).structuredContent;
    expect(l.homes.filter((h: any) => shownIds.has(h.listing_id)).every((h: any) => h.badge === "seen")).toBe(true);
  });

  it("get_home_details returns the full record", async () => {
    const s = (await call("u", "start_search", { criteria: {} })).structuredContent;
    const d = await call("u", "get_home_details", { listing_id: s.homes[0].listing_id });
    expect(d.structuredContent.view).toBe("details");
    expect(d.structuredContent.home.description.length).toBe(400);
    expect(d.structuredContent.home.facts.has_pool).toBe("no");
  });
});
