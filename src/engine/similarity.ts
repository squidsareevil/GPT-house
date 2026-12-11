/**
 * Similarity ranking: closeness to the mean liked home minus closeness to the mean
 * passed home, over numeric features scaled by pool range (each feature counts equally,
 * missing features skipped), plus a neighborhood boost ("Great location"), minus a small
 * penalty per rule whose listing data is unknown. With no ratings, base score is 0 and
 * ties break newest list_date first.
 */
import type { Listing, Rule } from "../types.js";
import {
  SIMILARITY_FEATURES,
  computePoolStats,
  extractFeatures,
  type EngineContext,
  type FeatureVector,
  type PoolStats,
  type SimilarityFeature,
} from "./features.js";
import { evaluateRule, isFilterRule } from "./rules.js";

/** Added for a boosted neighborhood. Larger than the base score span (-1..1), so it ranks first. */
export const NEIGHBORHOOD_BOOST = 2;
/** Subtracted per rule the listing has no data for. */
export const UNKNOWN_PENALTY = 0.05;

export type MeanVector = Partial<Record<SimilarityFeature, number>>;

export interface Profile {
  stats: PoolStats;
  likeMean: MeanVector;
  passMean: MeanVector;
  likeCount: number;
  passCount: number;
  /** Lower-cased boosted neighborhoods. */
  boosts: Set<string>;
}

export function meanVector(listings: Listing[]): MeanVector {
  const sums: Partial<Record<SimilarityFeature, { s: number; n: number }>> = {};
  for (const l of listings) {
    const fv = extractFeatures(l);
    for (const f of SIMILARITY_FEATURES) {
      const v = fv[f];
      if (v === null) continue;
      const cur = (sums[f] ??= { s: 0, n: 0 });
      cur.s += v;
      cur.n += 1;
    }
  }
  const out: MeanVector = {};
  for (const f of SIMILARITY_FEATURES) {
    const c = sums[f];
    if (c && c.n) out[f] = c.s / c.n;
  }
  return out;
}

export function buildProfile(pool: Listing[], likes: Listing[], passes: Listing[], rules: Rule[]): Profile {
  const boosts = new Set<string>();
  for (const r of rules) {
    if (r.attribute === "neighborhood" && r.op === "boost" && typeof r.value === "string") {
      boosts.add(r.value.trim().toLowerCase());
    }
  }
  return {
    stats: computePoolStats([...pool, ...likes, ...passes]),
    likeMean: meanVector(likes),
    passMean: meanVector(passes),
    likeCount: likes.length,
    passCount: passes.length,
    boosts,
  };
}

/** Per-feature closeness (1 = identical, 0 = a full pool range apart) to a mean vector. */
export function closeness(fv: FeatureVector, mean: MeanVector, stats: PoolStats): Partial<Record<SimilarityFeature, number>> {
  const out: Partial<Record<SimilarityFeature, number>> = {};
  for (const f of SIMILARITY_FEATURES) {
    const v = fv[f];
    const m = mean[f];
    const st = stats[f];
    if (v === null || m === undefined || !st || st.range <= 0) continue;
    out[f] = Math.max(0, 1 - Math.abs(v - m) / st.range);
  }
  return out;
}

function avg(o: Partial<Record<string, number>>): number {
  const vals = Object.values(o).filter((v): v is number => typeof v === "number");
  return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
}

export interface ScoreParts {
  score: number;
  similarity: number;
  boosted: boolean;
  unknowns: number;
}

export function scoreListing(listing: Listing, profile: Profile, rules: Rule[], ctx: EngineContext): ScoreParts {
  const fv = extractFeatures(listing);
  const likeTerm = profile.likeCount ? avg(closeness(fv, profile.likeMean, profile.stats)) : 0;
  const passTerm = profile.passCount ? avg(closeness(fv, profile.passMean, profile.stats)) : 0;
  const similarity = likeTerm - passTerm;
  const boosted = !!listing.neighborhood && profile.boosts.has(listing.neighborhood.trim().toLowerCase());
  let unknowns = 0;
  for (const r of rules) if (isFilterRule(r) && evaluateRule(r, listing, ctx) === "unknown") unknowns++;
  return {
    score: similarity + (boosted ? NEIGHBORHOOD_BOOST : 0) - unknowns * UNKNOWN_PENALTY,
    similarity,
    boosted,
    unknowns,
  };
}

function dateMs(l: Listing): number {
  const t = l.list_date ? Date.parse(l.list_date) : NaN;
  return Number.isFinite(t) ? t : -Infinity;
}

/** Comparator: score desc, then newest list_date, then id (stable, deterministic). */
export function compareScored(a: { listing: Listing; score: number }, b: { listing: Listing; score: number }): number {
  if (Math.abs(b.score - a.score) > 1e-12) return b.score - a.score;
  const d = dateMs(b.listing) - dateMs(a.listing);
  if (d !== 0 && Number.isFinite(d)) return d;
  if (dateMs(a.listing) !== dateMs(b.listing)) return dateMs(a.listing) === -Infinity ? 1 : -1;
  return a.listing.id < b.listing.id ? -1 : a.listing.id > b.listing.id ? 1 : 0;
}

export function rankBySimilarity(
  listings: Listing[],
  profile: Profile,
  rules: Rule[],
  ctx: EngineContext,
): Array<{ listing: Listing; score: number; parts: ScoreParts }> {
  return listings
    .map((listing) => {
      const parts = scoreListing(listing, profile, rules, ctx);
      return { listing, score: parts.score, parts };
    })
    .sort(compareScored);
}
