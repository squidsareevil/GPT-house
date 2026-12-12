/**
 * Standardize each home to 0..1 per feature.
 *
 *  - pool-relative (percentile rank, ties averaged): price, price_per_sqft, sqft, lot_size
 *    (rank of log(acres) == rank of acres), year_built, hoa_fee (0 = none included),
 *    below_estimate (estimate_value / price), days_on_market
 *  - q_* = pool percentile of the 0..6 score (see PERCENTILE_FEATURES)
 *  - fixed scales: beds 1..5+; baths 1..4+; half_baths 0/1/2+; stories 1/2/3+;
 *    garage 0..3+; price_cut = cut fraction clamped 0..0.3, /0.3 (0 if none)
 *  - type_* one-hot from home_type; flags true=1, false=0
 *  - absent key = unknown
 */
import { FLAG_ATTRS, FEATURE_IDS, type FeatureId, type Listing, type QualityKey } from "../types.js";
import { daysOnMarket, estimateRatio, flagValue, num, pricePerSqft, priceCutFraction } from "./featureCatalog.js";

export type Standardized = Partial<Record<FeatureId, number>>;

export const PERCENTILE_FEATURES = [
  "price",
  "price_per_sqft",
  "sqft",
  "lot_size",
  "year_built",
  "hoa_fee",
  "below_estimate",
  "days_on_market",
  // Room quality: percentile, not score/6. Real scores sit in a narrow 2..5.5 band, so /6 would
  // make a 0.5 weight on quality worth less than a 0.25 weight on a 0/1 flag.
  "q_overall",
  "q_kitchen",
  "q_bathroom",
  "q_bedroom",
  "q_living",
  "q_dining",
  "q_exterior",
] as const satisfies readonly FeatureId[];
type PercentileFeature = (typeof PERCENTILE_FEATURES)[number];

export interface PoolStats {
  /** Sorted ascending raw values per pool-relative feature. */
  sorted: Record<PercentileFeature, number[]>;
  /** listing id -> round-1 order value in [0, 1] (newest list_date = 1). */
  baseline: Map<string, number>;
  /** listing id -> standardized vector, for every pool listing. */
  vectors: Map<string, Standardized>;
  /** Mean standardized value per feature over pool homes that have it. */
  mean: Partial<Record<FeatureId, number>>;
  size: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function rawPercentile(l: Listing, f: PercentileFeature): number | null {
  const qk = QUALITY_KEY_OF[f as FeatureId];
  if (qk) return num(l.quality?.[qk]);
  switch (f) {
    case "price":
      return num(l.price);
    case "price_per_sqft":
      return pricePerSqft(l);
    case "sqft": {
      const v = num(l.sqft);
      return v !== null && v > 0 ? v : null;
    }
    case "lot_size": {
      const v = num(l.lot_acres);
      return v !== null && v > 0 ? Math.log(v) : null;
    }
    case "year_built":
      return num(l.year_built);
    case "hoa_fee":
      return num(l.attrs?.hoa_fee);
    case "below_estimate":
      return estimateRatio(l);
    case "days_on_market":
      return daysOnMarket(l);
    default:
      return null;
  }
}

function lowerBound(xs: number[], v: number): number {
  let lo = 0;
  let hi = xs.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (xs[m] < v) lo = m + 1;
    else hi = m;
  }
  return lo;
}

/**
 * Percentile of v among sorted pool values, ties averaged, 0..1. When v is one of the pool
 * values it is treated as that member: (less + (equal-1)/2) / (n-1). A value not in the pool
 * ranks as if inserted: less / n. A pool of one gives 0.5.
 */
export function percentile(sorted: number[], v: number): number {
  const n = sorted.length;
  if (n === 0) return 0.5;
  const less = lowerBound(sorted, v);
  let eq = 0;
  while (less + eq < n && sorted[less + eq] === v) eq++;
  if (eq === 0) return less / n;
  if (n === 1) return 0.5;
  return (less + (eq - 1) / 2) / (n - 1);
}

const QUALITY_FEATURES: Array<[FeatureId, QualityKey]> = [
  ["q_overall", "overall"],
  ["q_kitchen", "kitchen"],
  ["q_bathroom", "bathroom"],
  ["q_bedroom", "bedroom"],
  ["q_living", "living"],
  ["q_dining", "dining"],
  ["q_exterior", "exterior"],
];

const QUALITY_KEY_OF: Partial<Record<FeatureId, QualityKey>> = Object.fromEntries(QUALITY_FEATURES);

/** Fixed-scale, type and flag values: no pool needed. */
function absoluteFeatures(l: Listing, out: Standardized): void {
  const beds = num(l.beds);
  if (beds !== null) out.beds = (clamp(beds, 1, 5) - 1) / 4;
  const baths = num(l.baths);
  if (baths !== null) out.baths = (clamp(baths, 1, 4) - 1) / 3;
  const half = num(l.attrs?.half_baths);
  if (half !== null) out.half_baths = clamp(half, 0, 2) / 2;
  const stories = num(l.attrs?.stories);
  if (stories !== null) out.stories = (clamp(stories, 1, 3) - 1) / 2;
  const garage = num(l.attrs?.garage_spaces);
  if (garage !== null) out.garage_spaces = clamp(garage, 0, 3) / 3;
  out.price_cut = clamp(priceCutFraction(l), 0, 0.3) / 0.3;
  if (l.home_type) {
    out.type_house = l.home_type === "house" ? 1 : 0;
    out.type_townhome = l.home_type === "townhome" ? 1 : 0;
    out.type_condo = l.home_type === "condo" ? 1 : 0;
  }
  for (const f of FLAG_ATTRS) {
    const v = flagValue(l, f);
    if (v !== null) out[f] = v ? 1 : 0;
  }
}

function listTime(l: Listing): number | null {
  if (!l.list_date) return null;
  const t = Date.parse(l.list_date);
  return Number.isFinite(t) ? t : null;
}

export function buildPoolStats(pool: Listing[]): PoolStats {
  const seen = new Set<string>();
  const uniq = pool.filter((l) => (seen.has(l.id) ? false : (seen.add(l.id), true)));
  const sorted = Object.fromEntries(PERCENTILE_FEATURES.map((f) => [f, [] as number[]])) as Record<PercentileFeature, number[]>;
  const times: number[] = [];
  for (const l of uniq) {
    for (const f of PERCENTILE_FEATURES) {
      const v = rawPercentile(l, f);
      if (v !== null) sorted[f].push(v);
    }
    const t = listTime(l);
    if (t !== null) times.push(t);
  }
  for (const f of PERCENTILE_FEATURES) sorted[f].sort((a, b) => a - b);
  times.sort((a, b) => a - b);

  const stats: PoolStats = { sorted, baseline: new Map(), vectors: new Map(), mean: {}, size: uniq.length };
  const sums: Partial<Record<FeatureId, { s: number; n: number }>> = {};
  for (const l of uniq) {
    const t = listTime(l);
    // Unknown list date sorts last in round 1.
    stats.baseline.set(l.id, t === null ? 0 : percentile(times, t));
    const v = standardize(l, stats);
    stats.vectors.set(l.id, v);
    for (const f of FEATURE_IDS) {
      const x = v[f];
      if (x === undefined) continue;
      const acc = (sums[f] ??= { s: 0, n: 0 });
      acc.s += x;
      acc.n++;
    }
  }
  for (const f of FEATURE_IDS) {
    const acc = sums[f];
    if (acc && acc.n) stats.mean[f] = acc.s / acc.n;
  }
  return stats;
}

/** 0..1 per feature; absent key = unknown. Uses the cached vector for pool members. */
export function standardize(listing: Listing, stats: PoolStats): Standardized {
  const cached = stats.vectors.get(listing.id);
  if (cached) return cached;
  const out: Standardized = {};
  for (const f of PERCENTILE_FEATURES) {
    const v = rawPercentile(listing, f);
    if (v !== null && stats.sorted[f].length) out[f] = percentile(stats.sorted[f], v);
  }
  absoluteFeatures(listing, out);
  return out;
}

/** Round-1 order value in [0, 1] (newest = 1); 0 for homes outside the pool or with no date. */
export function baselineOf(listing: Listing, stats: PoolStats): number {
  return stats.baseline.get(listing.id) ?? 0;
}
