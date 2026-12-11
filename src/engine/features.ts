/**
 * Feature extraction. Every score in the engine draws on exactly these features:
 * price, price/sqft, sqft, year built, beds, baths, lot size, room quality (5 rooms),
 * natural light (pool rank percentile of image_score), neighborhood, region, home type.
 */
import type { Listing, QualityKey, RuleAttribute } from "../types.js";

/** Shared, pure context for rule evaluation and scoring. */
export interface EngineContext {
  /** listing id -> light percentile in the pool, 0 (darkest) .. 1 (brightest). Missing => unknown. */
  light: ReadonlyMap<string, number>;
  /** "Now" in ms epoch, for created_at and "Listed 3 days ago". Defaults to Date.now(). */
  now?: number;
}

export const QUALITY_KEYS: QualityKey[] = ["kitchen", "bathroom", "living", "exterior", "overall"];

/** Numeric features used by similarity. Each counts equally. */
export const SIMILARITY_FEATURES = [
  "price",
  "price_per_sqft",
  "sqft",
  "year_built",
  "beds",
  "baths",
  "kitchen",
  "bathroom",
  "living",
  "exterior",
  "overall",
] as const;
export type SimilarityFeature = (typeof SIMILARITY_FEATURES)[number];

export type FeatureVector = Record<SimilarityFeature, number | null>;

export interface FeatureRange {
  min: number;
  max: number;
  range: number;
}
export type PoolStats = Record<SimilarityFeature, FeatureRange | null>;

function num(v: number | null | undefined): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

export function pricePerSqft(l: Listing): number | null {
  const sqft = num(l.sqft);
  if (sqft === null || sqft <= 0) return null;
  return l.price / sqft;
}

export function extractFeatures(l: Listing): FeatureVector {
  return {
    price: num(l.price),
    price_per_sqft: pricePerSqft(l),
    sqft: num(l.sqft),
    year_built: num(l.year_built),
    beds: num(l.beds),
    baths: num(l.baths),
    kitchen: num(l.quality?.kitchen),
    bathroom: num(l.quality?.bathroom),
    living: num(l.quality?.living),
    exterior: num(l.quality?.exterior),
    overall: num(l.quality?.overall),
  };
}

/** Min/max per feature over the pool; null when no listing has the feature. */
export function computePoolStats(pool: Listing[]): PoolStats {
  const out = {} as PoolStats;
  for (const f of SIMILARITY_FEATURES) out[f] = null;
  for (const l of pool) {
    const fv = extractFeatures(l);
    for (const f of SIMILARITY_FEATURES) {
      const v = fv[f];
      if (v === null) continue;
      const cur = out[f];
      if (!cur) out[f] = { min: v, max: v, range: 0 };
      else {
        cur.min = Math.min(cur.min, v);
        cur.max = Math.max(cur.max, v);
      }
    }
  }
  for (const f of SIMILARITY_FEATURES) {
    const cur = out[f];
    if (cur) cur.range = cur.max - cur.min;
  }
  return out;
}

/**
 * Light percentile from image_score ranks. Assumes a higher image_score (from the
 * "bright natural light" image query) means brighter. Ties share their average rank.
 * Listings with null image_score are left out (light unknown). A single scored
 * listing gets 0.5.
 */
export function lightPercentiles(listings: Listing[]): Map<string, number> {
  const seen = new Set<string>();
  const scored: Array<{ id: string; s: number }> = [];
  for (const l of listings) {
    if (seen.has(l.id)) continue;
    seen.add(l.id);
    const s = num(l.image_score);
    if (s !== null) scored.push({ id: l.id, s });
  }
  const out = new Map<string, number>();
  const n = scored.length;
  if (n === 0) return out;
  if (n === 1) {
    out.set(scored[0].id, 0.5);
    return out;
  }
  scored.sort((a, b) => a.s - b.s);
  let i = 0;
  while (i < n) {
    let j = i;
    while (j + 1 < n && scored[j + 1].s === scored[i].s) j++;
    const pct = (i + j) / 2 / (n - 1);
    for (let k = i; k <= j; k++) out.set(scored[k].id, pct);
    i = j + 1;
  }
  return out;
}

/** Context from a set of listings (pool plus rated homes, so rated homes get a light percentile). */
export function buildContext(listings: Listing[], now?: number): EngineContext {
  return { light: lightPercentiles(listings), now };
}

/**
 * Value of a rule attribute on a listing, or null when unknown.
 * Neighborhood returns the name (string); "note" has no value.
 */
export function attributeValue(
  l: Listing,
  attribute: RuleAttribute,
  ctx: EngineContext,
): number | string | null {
  switch (attribute) {
    case "price":
      return num(l.price);
    case "price_per_sqft":
      return pricePerSqft(l);
    case "sqft":
      return num(l.sqft);
    case "year_built":
      return num(l.year_built);
    case "beds":
      return num(l.beds);
    case "baths":
      return num(l.baths);
    case "lot_size":
      return num(l.lot_acres);
    case "kitchen_quality":
      return num(l.quality?.kitchen);
    case "bathroom_quality":
      return num(l.quality?.bathroom);
    case "living_quality":
      return num(l.quality?.living);
    case "exterior_quality":
      return num(l.quality?.exterior);
    case "overall_quality":
      return num(l.quality?.overall);
    case "light":
      return ctx.light.get(l.id) ?? null;
    case "neighborhood":
      return l.neighborhood && l.neighborhood.trim() ? l.neighborhood.trim() : null;
    case "note":
      return null;
  }
}

/** Quality rule attribute -> QualityKey. */
export function qualityKeyOf(attribute: RuleAttribute): QualityKey | null {
  const m: Partial<Record<RuleAttribute, QualityKey>> = {
    kitchen_quality: "kitchen",
    bathroom_quality: "bathroom",
    living_quality: "living",
    exterior_quality: "exterior",
    overall_quality: "overall",
  };
  return m[attribute] ?? null;
}

/** Word for a quality value on the 0..6 scale (for describing a listing). */
export function qualityWord(v: number): string {
  if (v < 2.5) return "below average";
  if (v < 3.5) return "average";
  if (v < 4.5) return "above average";
  return "excellent";
}

// ---------------------------------------------------------------------------
// Formatting helpers shared by labels, "why" lines and stretch reasons
// ---------------------------------------------------------------------------

export function fmtInt(n: number): string {
  return Math.round(n).toLocaleString("en-US");
}

/** $520k, $1.25M, $35k. */
export function fmtMoney(n: number): string {
  const a = Math.abs(n);
  if (a >= 1_000_000) {
    const m = Math.round(a / 10_000) / 100;
    return `$${m.toString()}M`;
  }
  if (a >= 1000) return `$${Math.round(a / 1000)}k`;
  return `$${Math.round(a)}`;
}

export function fmtAcres(n: number): string {
  return (Math.round(n * 100) / 100).toString().replace(/^0\./, "0.");
}

export function fmtBaths(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 10) / 10);
}
