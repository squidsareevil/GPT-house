/**
 * Rules: every chip or feedback item becomes a STRONG rule from its first use.
 * A home that fails any rule can only be the stretch home.
 */
import {
  RULE_ATTRIBUTES,
  RULE_OPS,
  type Chip,
  type Listing,
  type Rule,
  type RuleAttribute,
  type RuleOp,
  type Verdict,
} from "../types.js";
import {
  attributeValue,
  fmtAcres,
  fmtBaths,
  fmtInt,
  fmtMoney,
  pricePerSqft,
  type EngineContext,
} from "./features.js";

export type RuleOutcome = "pass" | "fail" | "unknown";
export type RuleDirection = "lower" | "upper" | "not" | "boost" | "note";

export const NUMERIC_ATTRIBUTES: RuleAttribute[] = [
  "price",
  "price_per_sqft",
  "sqft",
  "year_built",
  "beds",
  "baths",
  "lot_size",
  "kitchen_quality",
  "bathroom_quality",
  "living_quality",
  "exterior_quality",
  "overall_quality",
  "light",
];

/** Sane value bounds per numeric attribute (inclusive). Used to reject nonsense model rules. */
export const ATTRIBUTE_BOUNDS: Record<string, [number, number]> = {
  price: [1, 100_000_000],
  price_per_sqft: [1, 20_000],
  sqft: [1, 100_000],
  year_built: [1700, 2100],
  beds: [0, 20],
  baths: [0, 20],
  lot_size: [0, 1000],
  kitchen_quality: [0, 6],
  bathroom_quality: [0, 6],
  living_quality: [0, 6],
  exterior_quality: [0, 6],
  overall_quality: [0, 6],
  light: [0, 1],
};

// ---------------------------------------------------------------------------
// Ids
// ---------------------------------------------------------------------------

let idCounter = 0;
/** Unique-enough rule id: "r_<time36>_<counter36><rand>". */
export function newRuleId(now: number = Date.now()): string {
  idCounter = (idCounter + 1) % 1_679_616;
  const rand = Math.floor(Math.random() * 1296)
    .toString(36)
    .padStart(2, "0");
  return `r_${now.toString(36)}_${idCounter.toString(36)}${rand}`;
}

// ---------------------------------------------------------------------------
// Direction / labels
// ---------------------------------------------------------------------------

export function ruleDirection(rule: Pick<Rule, "attribute" | "op">): RuleDirection {
  if (rule.attribute === "note") return "note";
  if (rule.op === ">=" || rule.op === ">") return "lower";
  if (rule.op === "<=" || rule.op === "<") return "upper";
  return rule.op;
}

const ROOM_NOUN: Record<string, string> = {
  kitchen_quality: "Kitchen",
  bathroom_quality: "Bathrooms",
  living_quality: "Living room",
  exterior_quality: "Exterior",
  overall_quality: "Overall finish",
};

/** Label word for a quality threshold. ~2 below average, 3 average, 4 good, 5+ excellent. */
function thresholdWord(v: number): string {
  if (v < 2.5) return "below average";
  if (v < 3.5) return "average";
  if (v < 4.5) return "good";
  return "excellent";
}

/** Human pill text for a rule. */
export function ruleLabel(rule: Pick<Rule, "attribute" | "op" | "value"> & { chip?: string | null }): string {
  const { attribute, op, value } = rule;
  if (attribute === "note") {
    const t = typeof value === "string" && value.trim() ? value.trim() : rule.chip ?? "Note";
    return t;
  }
  if (attribute === "neighborhood") {
    const n = String(value ?? "");
    return op === "boost" ? `${n} first` : `Not in ${n}`;
  }
  const v = typeof value === "number" ? value : Number(value);
  const room = ROOM_NOUN[attribute];
  if (room) {
    const w = thresholdWord(v);
    switch (op) {
      case ">=":
        return `${room} ${w} or better`;
      case ">":
        return w === "average" ? `${room} above average` : `${room} better than ${w}`;
      case "<=":
        return `${room} ${w} or below`;
      default:
        return `${room} below ${w}`;
    }
  }
  const cmp = (fmt: string, ge: string, gt: string, le: string, lt: string): string =>
    ({ ">=": ge, ">": gt, "<=": le, "<": lt })[op as ">=" | ">" | "<=" | "<"]?.replace("{v}", fmt) ?? fmt;
  switch (attribute) {
    case "year_built":
      return cmp(String(Math.round(v)), "Built {v} or later", "Built after {v}", "Built {v} or earlier", "Built before {v}");
    case "sqft":
      return cmp(fmtInt(v), "{v}+ sq ft", "Over {v} sq ft", "Up to {v} sq ft", "Under {v} sq ft");
    case "price":
      return cmp(fmtMoney(v), "{v}+", "Over {v}", "{v} or less", "Under {v}");
    case "price_per_sqft":
      return cmp(`$${fmtInt(v)}/sq ft`, "≥ {v}", "Over {v}", "≤ {v}", "Under {v}");
    case "lot_size":
      return cmp(fmtAcres(v), "Lot {v}+ acres", "Lot over {v} acres", "Lot up to {v} acres", "Lot under {v} acres");
    case "beds":
      return cmp(fmtBaths(v), "{v}+ beds", "More than {v} beds", "Up to {v} beds", "Fewer than {v} beds");
    case "baths":
      return cmp(fmtBaths(v), "{v}+ baths", "More than {v} baths", "Up to {v} baths", "Fewer than {v} baths");
    case "light":
      return op === ">=" || op === ">" ? "Brighter rooms" : "Darker rooms";
    default:
      return `${attribute} ${op} ${String(value)}`;
  }
}

// ---------------------------------------------------------------------------
// Chip -> rules
// ---------------------------------------------------------------------------

function mk(
  attribute: RuleAttribute,
  op: RuleOp,
  value: number | string | null,
  chip: Chip,
  listing: Listing,
  now: number,
): Rule {
  const base = { attribute, op, value, chip };
  return {
    id: newRuleId(now),
    label: ruleLabel(base),
    attribute,
    op,
    value,
    source: "chip",
    chip,
    from_listing_id: listing.id,
    created_at: now,
  };
}

/** Fallback when the rated home lacks the value a chip needs: an unscored "Noted" rule. */
function noted(chip: Chip, listing: Listing, now: number): Rule {
  return mk("note", "boost", chip, chip, listing, now);
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Turn one chip on rated home H into rules (thresholds from H).
 * `verdict` is accepted for the caller's convenience; each chip already implies its
 * direction, so it does not change the mapping.
 * If H lacks the needed value, NO numeric rule is made: a "note" rule labeled with the
 * chip comes back instead so the pill still shows as "Noted: <chip>".
 */
export function chipToRules(chip: Chip, _verdict: Verdict, listing: Listing, ctx: EngineContext): Rule[] {
  const now = ctx.now ?? Date.now();
  const H = listing;
  const q = H.quality ?? ({} as Listing["quality"]);
  const has = (v: number | null | undefined): v is number => typeof v === "number" && Number.isFinite(v);
  const one = (ok: boolean, make: () => Rule): Rule[] => (ok ? [make()] : [noted(chip, H, now)]);

  switch (chip) {
    case "Great kitchen":
      // Needs H.kitchen (brief: no value => no numeric rule, even though 4 would be a floor).
      return one(has(q.kitchen), () => mk("kitchen_quality", ">=", Math.max(q.kitchen as number, 4), chip, H, now));
    case "Dated kitchen":
      return one(has(q.kitchen), () => mk("kitchen_quality", ">", q.kitchen as number, chip, H, now));
    case "Nice bathrooms":
      return one(has(q.bathroom), () => mk("bathroom_quality", ">=", Math.max(q.bathroom as number, 4), chip, H, now));
    case "Dated bathrooms":
      return one(has(q.bathroom), () => mk("bathroom_quality", ">", q.bathroom as number, chip, H, now));
    case "Modern and updated": {
      // Two rules. Each is made only if H has its value; a note only if neither can be made.
      const out: Rule[] = [];
      if (has(q.overall)) out.push(mk("overall_quality", ">=", q.overall, chip, H, now));
      if (has(H.year_built)) out.push(mk("year_built", ">=", H.year_built - 10, chip, H, now));
      return out.length ? out : [noted(chip, H, now)];
    }
    case "Too old":
      return one(has(H.year_built), () => mk("year_built", ">", H.year_built as number, chip, H, now));
    case "Old-home charm":
      return one(has(H.year_built), () => mk("year_built", "<=", (H.year_built as number) + 15, chip, H, now));
    case "Too plain":
      return one(has(q.overall), () => mk("overall_quality", ">", q.overall as number, chip, H, now));
    case "Love the yard":
      return one(has(H.lot_acres), () => mk("lot_size", ">=", round2(0.9 * (H.lot_acres as number)), chip, H, now));
    case "Small or no yard":
      return one(has(H.lot_acres), () => mk("lot_size", ">", H.lot_acres as number, chip, H, now));
    case "Good size":
      return one(has(H.sqft), () => mk("sqft", ">=", Math.round(0.9 * (H.sqft as number)), chip, H, now));
    case "Too small":
      return one(has(H.sqft), () => mk("sqft", ">", H.sqft as number, chip, H, now));
    case "Good value": {
      const p = pricePerSqft(H);
      return one(p !== null, () => mk("price_per_sqft", "<=", Math.round(1.1 * (p as number)), chip, H, now));
    }
    case "Too pricey":
      return one(has(H.price), () => mk("price", "<", H.price, chip, H, now));
    case "Bright and airy":
      // Top half of the pool; independent of H.
      return [mk("light", ">=", 0.5, chip, H, now)];
    case "Too dark": {
      const lp = ctx.light.get(H.id);
      return one(has(lp), () => mk("light", ">", round2(lp as number), chip, H, now));
    }
    case "Wrong area":
      return one(!!H.neighborhood, () => mk("neighborhood", "not", H.neighborhood as string, chip, H, now));
    case "Great location":
      return one(!!H.neighborhood, () => mk("neighborhood", "boost", H.neighborhood as string, chip, H, now));
  }
  return [noted(chip, H, now)];
}

// ---------------------------------------------------------------------------
// Merge (newest wins)
// ---------------------------------------------------------------------------

function mergeKey(r: Rule): string {
  const dir = ruleDirection(r);
  if (dir === "note") return `note|${r.label.trim().toLowerCase()}`;
  // "not" and "boost" on the same neighborhood contradict each other, so they share a key.
  if (dir === "not" || dir === "boost") return `neighborhood|${String(r.value ?? "").trim().toLowerCase()}`;
  return `${r.attribute}|${dir}`;
}

/** True if lower bound `lo` and upper bound `hi` on the same attribute leave no possible value. */
function emptyRange(lo: Rule, hi: Rule): boolean {
  const a = Number(lo.value);
  const b = Number(hi.value);
  if (a > b) return true;
  return a === b && (lo.op === ">" || hi.op === "<");
}

/**
 * Newest wins. An incoming rule replaces an existing one on the same attribute AND same
 * direction (lower: >=/>; upper: <=/<; per neighborhood value for not/boost; notes dedupe
 * by label). Opposite-direction rules coexist as a range, EXCEPT when the newer one makes
 * the range empty (e.g. sqft > 2000 then sqft <= 1500): then the older bound is dropped,
 * since newest wins and an impossible range would hide every home.
 * Incoming rules are applied in array order (later = newer).
 */
export function mergeRules(existing: Rule[], incoming: Rule[]): Rule[] {
  let out = [...existing];
  for (const r of incoming) {
    const key = mergeKey(r);
    out = out.filter((e) => mergeKey(e) !== key && e.id !== r.id);
    const dir = ruleDirection(r);
    if (dir === "lower" || dir === "upper") {
      out = out.filter((e) => {
        if (e.attribute !== r.attribute) return true;
        const ed = ruleDirection(e);
        if (dir === "lower" && ed === "upper") return !emptyRange(r, e);
        if (dir === "upper" && ed === "lower") return !emptyRange(e, r);
        return true;
      });
    }
    out.push(r);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Evaluate
// ---------------------------------------------------------------------------

/**
 * pass / fail / unknown. Missing listing data => "unknown" (grouped as pass, small rank
 * penalty, never cited in "why"). Notes and boosts never filter: always "pass".
 */
export function evaluateRule(rule: Rule, listing: Listing, ctx: EngineContext): RuleOutcome {
  const dir = ruleDirection(rule);
  if (dir === "note" || dir === "boost") return "pass";
  const v = attributeValue(listing, rule.attribute, ctx);
  if (v === null) return "unknown";
  if (dir === "not") {
    return String(v).toLowerCase() === String(rule.value ?? "").trim().toLowerCase() ? "fail" : "pass";
  }
  const x = Number(v);
  const t = Number(rule.value);
  if (!Number.isFinite(x) || !Number.isFinite(t)) return "unknown";
  const eps = 1e-9;
  switch (rule.op) {
    case ">=":
      return x >= t - eps ? "pass" : "fail";
    case ">":
      return x > t + eps ? "pass" : "fail";
    case "<=":
      return x <= t + eps ? "pass" : "fail";
    case "<":
      return x < t - eps ? "pass" : "fail";
  }
  return "pass";
}

/** Rules that filter (not notes, not boosts). */
export function isFilterRule(r: Rule): boolean {
  const d = ruleDirection(r);
  return d === "lower" || d === "upper" || d === "not";
}

// ---------------------------------------------------------------------------
// Model-written rules
// ---------------------------------------------------------------------------

/**
 * Validate and complete a rule written by the model (or the user). Fills id, label,
 * created_at, source ("text"). Throws an Error with a clear message on nonsense.
 * Notes: op defaults to "boost" (unused), value must be the note text (or label given).
 */
export function normalizeModelRule(partial: Partial<Rule>, now: number = Date.now()): Rule {
  const p = partial ?? {};
  const attribute = p.attribute as RuleAttribute;
  if (!attribute || !(RULE_ATTRIBUTES as readonly string[]).includes(attribute)) {
    throw new Error(`Unknown rule attribute "${String(p.attribute)}". Use one of: ${RULE_ATTRIBUTES.join(", ")}.`);
  }
  const source = p.source ?? "text";
  if (!["chip", "text", "user"].includes(source)) throw new Error(`Unknown rule source "${String(source)}".`);
  const created_at = typeof p.created_at === "number" && Number.isFinite(p.created_at) ? p.created_at : now;
  const id = typeof p.id === "string" && p.id.trim() ? p.id.trim() : newRuleId(now);

  if (attribute === "note") {
    const text =
      typeof p.value === "string" && p.value.trim()
        ? p.value.trim()
        : typeof p.label === "string" && p.label.trim()
          ? p.label.trim()
          : "";
    if (!text) throw new Error("A note rule needs its text in `value` (or `label`).");
    return {
      id,
      label: p.label?.trim() || text,
      attribute,
      op: "boost",
      value: text,
      source,
      chip: p.chip ?? null,
      from_listing_id: p.from_listing_id ?? null,
      created_at,
    };
  }

  const op = p.op as RuleOp;
  if (!op || !(RULE_OPS as readonly string[]).includes(op)) {
    throw new Error(`Unknown rule op "${String(p.op)}". Use one of: ${RULE_OPS.join(", ")}.`);
  }

  if (attribute === "neighborhood") {
    if (op !== "not" && op !== "boost") {
      throw new Error(`Neighborhood rules use op "not" or "boost", not "${op}".`);
    }
    const n = typeof p.value === "string" ? p.value.trim() : "";
    if (!n) throw new Error("A neighborhood rule needs the neighborhood name in `value`.");
    const value = n.replace(/\b\w/g, (c) => c.toUpperCase());
    const base = { attribute, op, value };
    return {
      id,
      label: p.label?.trim() || ruleLabel(base),
      ...base,
      source,
      chip: p.chip ?? null,
      from_listing_id: p.from_listing_id ?? null,
      created_at,
    };
  }

  if (op === "not" || op === "boost") {
    throw new Error(`Op "${op}" only applies to neighborhood rules; ${attribute} needs >=, >, <= or <.`);
  }
  const value = typeof p.value === "string" && p.value.trim() !== "" ? Number(p.value) : p.value;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`Rule on ${attribute} needs a numeric \`value\`, got ${JSON.stringify(p.value)}.`);
  }
  const [lo, hi] = ATTRIBUTE_BOUNDS[attribute];
  if (value < lo || value > hi) {
    const hint = attribute === "light" ? " (light is a pool percentile, 0 darkest .. 1 brightest)" : attribute.endsWith("_quality") ? " (quality is on a 0..6 scale)" : attribute === "lot_size" ? " (lot size is in acres)" : "";
    throw new Error(`Value ${value} for ${attribute} is out of range ${lo}..${hi}${hint}.`);
  }
  const base = { attribute, op, value };
  return {
    id,
    label: p.label?.trim() || ruleLabel(base),
    ...base,
    source,
    chip: p.chip ?? null,
    from_listing_id: p.from_listing_id ?? null,
    created_at,
  };
}
