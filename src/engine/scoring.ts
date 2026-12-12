/**
 * Score = baseline + Σ_f w_f × (x_f − 0.5) over features the home has data for
 *       + Σ neighborhood weights × 0.5 for the home's neighborhood.
 * Unknown features add 0. baseline is the round-1 order (newest = 1).
 */
import type { FeatureId, Listing, TopFactor } from "../types.js";
import { FEATURE_CATALOG, isFeatureId, neighborhoodOf } from "./featureCatalog.js";
import { cap, fmtAcres, fmtInt, fmtMoney } from "./format.js";
import { baselineOf, standardize, type PoolStats } from "./standardize.js";

/** A neighborhood weight counts this much when the home is in that neighborhood. */
export const NEIGHBORHOOD_FACTOR = 0.5;
export const TOP_FACTORS = 3;

export interface ScoreContext {
  stats: PoolStats;
  /** From foldWeights(events). */
  weights: ReadonlyMap<string, number>;
  /** ms epoch for "Listed 3 days ago"; defaults to Date.now(). */
  now?: number;
}

export interface ScoredListing {
  score: number;
  baseline: number;
  /** feature -> w × (x − 0.5) (or w × 0.5 for neighborhoods); only non-zero entries. */
  contributions: Record<string, number>;
  /** Up to 3 largest positive contributions. */
  top_factors: TopFactor[];
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export function factorLabel(feature: string, l: Listing): string {
  const n = neighborhoodOf(feature);
  if (n) return `in ${l.neighborhood ?? n}`;
  if (isFeatureId(feature)) return FEATURE_CATALOG[feature].describe(l) ?? FEATURE_CATALOG[feature].label.toLowerCase();
  return feature;
}

export function scoreListing(listing: Listing, ctx: ScoreContext): ScoredListing {
  const x = standardize(listing, ctx.stats);
  const baseline = baselineOf(listing, ctx.stats);
  const contributions: Record<string, number> = {};
  let score = baseline;
  for (const [feature, w] of ctx.weights) {
    if (!w) continue;
    let c = 0;
    const n = neighborhoodOf(feature);
    if (n) {
      if (listing.neighborhood && sameName(listing.neighborhood, n)) c = w * NEIGHBORHOOD_FACTOR;
    } else if (isFeatureId(feature)) {
      const v = x[feature as FeatureId];
      if (v !== undefined) c = w * (v - 0.5);
    }
    if (c !== 0) {
      contributions[feature] = (contributions[feature] ?? 0) + c;
      score += c;
    }
  }
  const top_factors = Object.entries(contributions)
    .filter(([, c]) => c > 1e-9)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, TOP_FACTORS)
    .map(([feature, contribution]) => ({
      feature,
      label: factorLabel(feature, listing),
      contribution: Math.round(contribution * 1000) / 1000,
    }));
  return { score, baseline, contributions, top_factors };
}

// ---------------------------------------------------------------------------
// "Why this one"
// ---------------------------------------------------------------------------

function daysListed(l: Listing, now: number): number | null {
  if (l.list_date) {
    const t = Date.parse(l.list_date);
    if (Number.isFinite(t)) return Math.max(0, Math.floor((now - t) / 86_400_000));
  }
  return typeof l.days_on_market === "number" ? l.days_on_market : null;
}

/** Round-1 style facts: recency, size, a notable feature, neighborhood. */
export function notableFacts(l: Listing, now: number = Date.now()): string[] {
  const out: string[] = [];
  const d = daysListed(l, now);
  if (d !== null && d <= 14) out.push(d === 0 ? "listed today" : d === 1 ? "listed 1 day ago" : `listed ${d} days ago`);
  if (l.sqft) out.push(`${fmtInt(l.sqft)} sq ft`);
  const q = l.quality ?? ({} as Listing["quality"]);
  if ((q.kitchen ?? 0) >= 4) out.push("updated kitchen");
  else if ((q.bathroom ?? 0) >= 4) out.push("updated bathrooms");
  else if ((q.overall ?? 0) >= 4) out.push("well finished");
  if (l.year_built && l.year_built >= 2015) out.push(`built ${l.year_built}`);
  if (l.lot_acres && l.lot_acres >= 0.25) out.push(`${fmtAcres(l.lot_acres)}-acre lot`);
  if (l.neighborhood) out.push(`in ${l.neighborhood}`);
  return out;
}

/**
 * "Kitchen above average, built 2016, stone counters": the top factors' phrases; padded to at
 * least 2 parts with notable facts. With no positive factors (e.g. no weights yet), notable facts.
 */
export function whyLine(listing: Listing, scored: Pick<ScoredListing, "top_factors">, now: number = Date.now()): string {
  const parts = scored.top_factors.map((f) => f.label).filter(Boolean);
  const facts = notableFacts(listing, now);
  const has = (s: string) => parts.some((p) => p.toLowerCase() === s.toLowerCase());
  const target = parts.length ? 2 : 3;
  for (const f of facts) {
    if (parts.length >= target) break;
    if (!has(f)) parts.push(f);
  }
  if (!parts.length) parts.push(`${fmtMoney(listing.price)} in ${listing.city}`);
  return cap(parts.slice(0, 3).join(", "));
}
