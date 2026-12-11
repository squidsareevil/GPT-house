/**
 * Batch picking: 2 close homes + 1 stretch home per round.
 *
 *  - candidates = pool minus shown/rated homes (shown homes never come back)
 *  - Pass  = meets every hard criterion and every rule (unknown counts as pass)
 *  - Near  = misses EXACTLY ONE thing: one rule, or one hard criterion within margin
 *  - anything else is excluded
 *  - close = top Pass by similarity; if fewer than needed, filled from Near (labeled "Almost: …")
 *  - stretch = a Near home chosen by flexibility evidence in the likes, else best Near;
 *    if there is no Near home left, the slot gets the next best Pass home (slot "close",
 *    no stretch_reason) so the round still has 3 homes.
 */
import type { BatchResult, Criteria, Listing, PickedHome, Rule } from "../types.js";
import { checkHardCriteria, type CriteriaCheck, type Miss } from "./criteria.js";
import {
  attributeValue,
  buildContext,
  extractFeatures,
  fmtAcres,
  fmtBaths,
  fmtInt,
  fmtMoney,
  qualityKeyOf,
  qualityWord,
  type EngineContext,
  type SimilarityFeature,
} from "./features.js";
import { evaluateRule, isFilterRule, ruleDirection } from "./rules.js";
import { buildProfile, closeness, compareScored, scoreListing, type Profile, type ScoreParts } from "./similarity.js";

/** Below this many unseen Pass homes, the tool layer should refill from the provider. */
export const LOW_POOL_THRESHOLD = 10;
/** Weight of flexibility evidence (0..1) against similarity when choosing the stretch home. */
export const STRETCH_EVIDENCE_WEIGHT = 2;

export interface BatchSize {
  close: number;
  stretch: number;
}

export interface BatchInput {
  pool: Listing[];
  criteria: Criteria;
  rules: Rule[];
  likes: Listing[];
  passes: Listing[];
  shownIds: Set<string>;
  size?: BatchSize;
  /** ms epoch for "Listed 3 days ago"; defaults to Date.now(). */
  now?: number;
}

export type Group = "pass" | "near" | "out";

export interface Classified {
  listing: Listing;
  group: Group;
  hard: CriteriaCheck;
  ruleFails: Rule[];
  ruleUnknowns: Rule[];
  score: number;
  parts: ScoreParts;
}

interface Prepared {
  ctx: EngineContext;
  profile: Profile;
  classified: Classified[];
  shownCount: number;
}

// ---------------------------------------------------------------------------
// Classification
// ---------------------------------------------------------------------------

function prepare(input: BatchInput): Prepared {
  const now = input.now ?? Date.now();
  const ctx = buildContext([...input.pool, ...input.likes, ...input.passes], now);
  const excluded = new Set<string>(input.shownIds);
  for (const l of input.likes) excluded.add(l.id);
  for (const l of input.passes) excluded.add(l.id);
  const seen = new Set<string>();
  const candidates: Listing[] = [];
  for (const l of input.pool) {
    if (excluded.has(l.id) || seen.has(l.id)) continue;
    seen.add(l.id);
    candidates.push(l);
  }
  const profile = buildProfile(input.pool, input.likes, input.passes, input.rules);
  const filterRules = input.rules.filter(isFilterRule);
  const classified = candidates.map((listing): Classified => {
    const hard = checkHardCriteria(listing, input.criteria);
    const ruleFails: Rule[] = [];
    const ruleUnknowns: Rule[] = [];
    for (const r of filterRules) {
      const o = evaluateRule(r, listing, ctx);
      if (o === "fail") ruleFails.push(r);
      else if (o === "unknown") ruleUnknowns.push(r);
    }
    const total = hard.misses.length + ruleFails.length;
    let group: Group = "out";
    if (total === 0) group = "pass";
    else if (total === 1 && (ruleFails.length === 1 || hard.misses[0].withinMargin)) group = "near";
    const parts = scoreListing(listing, profile, input.rules, ctx);
    return { listing, group, hard, ruleFails, ruleUnknowns, score: parts.score, parts };
  });
  classified.sort(compareScored);
  return { ctx, profile, classified, shownCount: excluded.size };
}

// ---------------------------------------------------------------------------
// Phrases
// ---------------------------------------------------------------------------

const ROOM: Record<string, string> = {
  kitchen: "kitchen",
  bathroom: "bathrooms",
  living: "living room",
  exterior: "exterior",
  overall: "finishes",
};

/** Plain fact about the listing's value on a rule attribute ("built 1975", "1,320 sq ft"). */
function describeAttribute(rule: Rule, l: Listing, ctx: EngineContext): string | null {
  const v = attributeValue(l, rule.attribute, ctx);
  if (v === null) return null;
  const qk = qualityKeyOf(rule.attribute);
  if (qk) return `${qualityWord(Number(v))} ${ROOM[qk]}`;
  switch (rule.attribute) {
    case "year_built":
      return `built ${v}`;
    case "sqft":
      return `${fmtInt(Number(v))} sq ft`;
    case "price":
      return fmtMoney(Number(v));
    case "price_per_sqft":
      return `$${fmtInt(Number(v))}/sq ft`;
    case "lot_size":
      return `${fmtAcres(Number(v))}-acre lot`;
    case "beds":
      return `${fmtBaths(Number(v))} beds`;
    case "baths":
      return `${fmtBaths(Number(v))} baths`;
    case "light":
      return Number(v) < Number(rule.value) ? "darker rooms" : "brighter rooms";
    case "neighborhood":
      return `in ${v}`;
    default:
      return null;
  }
}

function describeFeature(f: SimilarityFeature, l: Listing): string | null {
  const fv = extractFeatures(l);
  const v = fv[f];
  if (v === null) return null;
  switch (f) {
    case "price":
      return fmtMoney(v);
    case "price_per_sqft":
      return `$${fmtInt(v)}/sq ft`;
    case "sqft":
      return `${fmtInt(v)} sq ft`;
    case "year_built":
      return `built ${v}`;
    case "beds":
      return `${fmtBaths(v)} beds`;
    case "baths":
      return `${fmtBaths(v)} baths`;
    default: {
      const room = ROOM[f];
      return `${room.charAt(0).toUpperCase()}${room.slice(1)} ${qualityWord(v)}`;
    }
  }
}

const FEATURE_ATTR: Record<SimilarityFeature, string> = {
  price: "price",
  price_per_sqft: "price_per_sqft",
  sqft: "sqft",
  year_built: "year_built",
  beds: "beds",
  baths: "baths",
  kitchen: "kitchen_quality",
  bathroom: "bathroom_quality",
  living: "living_quality",
  exterior: "exterior_quality",
  overall: "overall_quality",
};

/** Phrase for a met rule, citing the listing's own value. null = don't cite. */
function metPhrase(rule: Rule, l: Listing, ctx: EngineContext): string | null {
  const dir = ruleDirection(rule);
  if (dir === "not" || dir === "note" || dir === "boost") return null;
  const v = attributeValue(l, rule.attribute, ctx);
  if (v === null) return null; // unknown is never cited
  const qk = qualityKeyOf(rule.attribute);
  if (qk) {
    const room = ROOM[qk];
    return `${room.charAt(0).toUpperCase()}${room.slice(1)} ${qualityWord(Number(v))}`;
  }
  if (rule.attribute === "light") return dir === "lower" ? "bright rooms" : null;
  return describeAttribute(rule, l, ctx);
}

/** Closest-to-likes features, best first. */
function topSimilarFeatures(l: Listing, profile: Profile, min = 0.8): SimilarityFeature[] {
  if (!profile.likeCount) return [];
  const c = closeness(extractFeatures(l), profile.likeMean, profile.stats);
  return (Object.entries(c) as Array<[SimilarityFeature, number]>)
    .filter(([, v]) => v >= min)
    .sort((a, b) => b[1] - a[1])
    .map(([f]) => f);
}

function daysListed(l: Listing, now: number): number | null {
  if (l.list_date) {
    const t = Date.parse(l.list_date);
    if (Number.isFinite(t)) return Math.max(0, Math.floor((now - t) / 86_400_000));
  }
  return typeof l.days_on_market === "number" ? l.days_on_market : null;
}

/** Round-1 style facts: recency, size, a notable feature. */
function notableFacts(l: Listing, now: number): string[] {
  const out: string[] = [];
  const d = daysListed(l, now);
  if (d !== null && d <= 14) out.push(d === 0 ? "Listed today" : d === 1 ? "Listed 1 day ago" : `Listed ${d} days ago`);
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

function cap(s: string): string {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

/** "Why this one" line from met rules and top similar features. */
export function whyLine(c: Classified, rules: Rule[], profile: Profile, ctx: EngineContext): string {
  const l = c.listing;
  const now = ctx.now ?? Date.now();
  const parts: string[] = [];
  const usedAttr = new Set<string>();
  const failedIds = new Set(c.ruleFails.map((r) => r.id));
  const sorted = [...rules].sort((a, b) => b.created_at - a.created_at);
  for (const r of sorted) {
    if (!isFilterRule(r) || failedIds.has(r.id) || usedAttr.has(r.attribute)) continue;
    if (evaluateRule(r, l, ctx) !== "pass") continue;
    const p = metPhrase(r, l, ctx);
    if (p) {
      parts.push(p);
      usedAttr.add(r.attribute);
    }
  }
  if (c.parts.boosted && l.neighborhood) {
    parts.unshift(`in ${l.neighborhood}`);
    usedAttr.add("neighborhood");
  }
  for (const f of topSimilarFeatures(l, profile)) {
    if (parts.length >= 3) break;
    if (usedAttr.has(FEATURE_ATTR[f])) continue;
    const p = describeFeature(f, l);
    if (p) {
      parts.push(p);
      usedAttr.add(FEATURE_ATTR[f]);
    }
  }
  if (!parts.length && !profile.likeCount && !profile.passCount) {
    // Round 1 style: nothing learned to cite yet, so lead with newest/notable facts.
    return cap(notableFacts(l, now).slice(0, 3).join(", ") || `${fmtMoney(l.price)} in ${l.city}`);
  }
  if (parts.length < 3 && l.neighborhood && !usedAttr.has("neighborhood")) {
    parts.push(`in ${l.neighborhood}`);
    usedAttr.add("neighborhood");
  }
  if (parts.length < 2) {
    for (const f of notableFacts(l, now)) {
      if (parts.length >= 3) break;
      if (!parts.some((p) => p.toLowerCase() === f.toLowerCase())) parts.push(f);
    }
  }
  if (!parts.length) parts.push(`${fmtMoney(l.price)} in ${l.city}`);
  return cap(parts.slice(0, 3).join(", "));
}

function missPhrase(c: Classified, ctx: EngineContext): string {
  if (c.hard.misses.length) return c.hard.misses[0].text;
  const r = c.ruleFails[0];
  // Quality misses: say how it falls short, not just its rating ("excellent kitchen" reads like a plus).
  const qk = qualityKeyOf(r.attribute);
  const v = attributeValue(c.listing, r.attribute, ctx);
  if (qk && v !== null && typeof r.value === "number") {
    const have = qualityWord(Number(v));
    const want = qualityWord(r.value);
    return have === want
      ? `${ROOM[qk]} a notch below the one you liked`
      : `${ROOM[qk]} is ${have}, not ${want}`;
  }
  return describeAttribute(r, c.listing, ctx) ?? `not ${r.label}`;
}

/** What the stretch home matches, for "…, but has the updated kitchen you keep picking." */
function matchPhrase(c: Classified, rules: Rule[], profile: Profile, ctx: EngineContext): string | null {
  const l = c.listing;
  if (c.parts.boosted && l.neighborhood) return `it's in ${l.neighborhood}`;
  const failed = new Set(c.ruleFails.map((r) => r.id));
  const sorted = [...rules].sort((a, b) => b.created_at - a.created_at);
  for (const r of sorted) {
    if (failed.has(r.id) || ruleDirection(r) !== "lower") continue;
    const qk = qualityKeyOf(r.attribute);
    if (qk && evaluateRule(r, l, ctx) === "pass") {
      const v = Number(attributeValue(l, r.attribute, ctx));
      return `has the ${v >= 4.5 ? "excellent" : "updated"} ${ROOM[qk]} you keep picking`;
    }
  }
  for (const r of sorted) {
    if (!failed.has(r.id) && r.attribute === "light" && ruleDirection(r) === "lower" && evaluateRule(r, l, ctx) === "pass") {
      return "has the bright rooms you like";
    }
  }
  const missAttr = c.ruleFails[0]?.attribute;
  const f = topSimilarFeatures(l, profile, 0.85).find((x) => FEATURE_ATTR[x] !== missAttr);
  if (f) {
    const d = describeFeature(f, l);
    if (d) return `close to what you like (${d.charAt(0).toLowerCase()}${d.slice(1)})`;
  }
  return null;
}

function stretchReason(c: Classified, rules: Rule[], profile: Profile, ctx: EngineContext): string {
  const miss = missPhrase(c, ctx);
  const match = matchPhrase(c, rules, profile, ctx);
  return match ? `Stretch: ${miss}, but ${match}.` : `Stretch: ${miss}`;
}

function missIds(c: Classified): string[] {
  return [...c.hard.misses.map((m) => `criteria:${m.kind}`), ...c.ruleFails.map((r) => r.id)];
}

function missTexts(c: Classified, ctx: EngineContext): string[] {
  return [
    ...c.hard.misses.map((m) => m.text),
    ...c.ruleFails.map((r) => {
      const d = describeAttribute(r, c.listing, ctx);
      return d ? `${d} (${r.label})` : r.label;
    }),
  ];
}

// ---------------------------------------------------------------------------
// Flexibility evidence for the stretch home
// ---------------------------------------------------------------------------

const frac = (xs: Listing[], pred: (l: Listing) => number): number =>
  xs.length ? xs.reduce((s, l) => s + pred(l), 0) / xs.length : 0;

/**
 * How much the likes show slack on the one thing this Near home misses (0..1).
 *  - price over max: share of likes at >= 90% of price_max (likes over max count too)
 *  - price under min: share of likes at <= 110% of price_min
 *  - region: likes spanning >= 2 regions (0.6) + share of likes outside the selected regions
 *  - beds/baths: share of likes below the minimum (1) or exactly at it (0.5)
 *  - rule: share of likes (with data) that the rule would fail, i.e. likes are inconsistent with it
 */
export function flexibilityEvidence(c: Classified, likes: Listing[], criteria: Criteria, ctx: EngineContext): number {
  if (!likes.length) return 0;
  if (c.hard.misses.length) {
    const m: Miss = c.hard.misses[0];
    switch (m.kind) {
      case "price_over": {
        const max = criteria.price_max as number;
        return frac(likes, (l) => (l.price >= 0.9 * max ? 1 : 0));
      }
      case "price_under": {
        const min = criteria.price_min as number;
        return frac(likes, (l) => (l.price <= 1.1 * min ? 1 : 0));
      }
      case "region": {
        const regions = new Set(likes.map((l) => l.region).filter((r) => r !== null));
        const sel = criteria.regions ?? [];
        const outside = frac(likes, (l) => (l.region && !sel.includes(l.region) ? 1 : 0));
        return Math.min(1, (regions.size >= 2 ? 0.6 : 0) + 0.4 * outside);
      }
      case "beds":
      case "baths": {
        const key: "beds" | "baths" = m.kind;
        const min = (key === "beds" ? criteria.beds_min : criteria.baths_min) as number;
        const known = likes.filter((l) => typeof l[key] === "number");
        return frac(known, (l) => {
          const v = l[key] as number;
          return v < min ? 1 : v === min ? 0.5 : 0;
        });
      }
      default:
        return 0;
    }
  }
  const r = c.ruleFails[0];
  const outcomes = likes.map((l) => evaluateRule(r, l, ctx)).filter((o) => o !== "unknown");
  return outcomes.length ? outcomes.filter((o) => o === "fail").length / outcomes.length : 0;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export function pickBatch(input: BatchInput): BatchResult {
  const size = input.size ?? { close: 2, stretch: 1 };
  const { ctx, profile, classified } = prepare(input);
  const passRanked = classified.filter((c) => c.group === "pass");
  const nearRanked = classified.filter((c) => c.group === "near");
  const picked = new Set<string>();
  const homes: PickedHome[] = [];

  const closeOf = (c: Classified): PickedHome => ({
    listing: c.listing,
    slot: "close",
    stretch_reason: c.group === "pass" ? null : `Almost: ${missPhrase(c, ctx)}`,
    why: whyLine(c, input.rules, profile, ctx),
    misses: missIds(c),
  });

  for (const c of passRanked) {
    if (homes.length >= size.close) break;
    homes.push(closeOf(c));
    picked.add(c.listing.id);
  }
  // Fewer than `close` Pass homes: fill from Near, labeled with what they miss.
  for (const c of nearRanked) {
    if (homes.length >= size.close) break;
    homes.push(closeOf(c));
    picked.add(c.listing.id);
  }

  for (let s = 0; s < size.stretch; s++) {
    const near = nearRanked.filter((c) => !picked.has(c.listing.id));
    if (near.length) {
      let best = near[0];
      let bestKey = -Infinity;
      for (const c of near) {
        const key = STRETCH_EVIDENCE_WEIGHT * flexibilityEvidence(c, input.likes, input.criteria, ctx) + c.score;
        if (key > bestKey + 1e-12) {
          best = c;
          bestKey = key;
        }
      }
      homes.push({
        listing: best.listing,
        slot: "stretch",
        stretch_reason: stretchReason(best, input.rules, profile, ctx),
        why: whyLine(best, input.rules, profile, ctx),
        misses: missIds(best),
      });
      picked.add(best.listing.id);
      continue;
    }
    // No Near home: use the next best Pass home, as a close match.
    const next = passRanked.find((c) => !picked.has(c.listing.id));
    if (!next) break;
    homes.push(closeOf(next));
    picked.add(next.listing.id);
  }

  const pool_remaining = passRanked.filter((c) => !picked.has(c.listing.id)).length;
  return { homes, pool_remaining, running_low: pool_remaining < LOW_POOL_THRESHOLD };
}

export interface RankedHome {
  listing: Listing;
  score: number;
  passes: boolean;
  group: Group;
  misses: string[];
}

/** Every unseen home, Pass first, then Near, then excluded; each by score ("best" sort). */
export function rankAll(input: BatchInput): RankedHome[] {
  const { ctx, classified } = prepare(input);
  const order: Record<Group, number> = { pass: 0, near: 1, out: 2 };
  return [...classified]
    .sort((a, b) => order[a.group] - order[b.group] || compareScored(a, b))
    .map((c) => ({
      listing: c.listing,
      score: c.score,
      passes: c.group === "pass",
      group: c.group,
      misses: missTexts(c, ctx),
    }));
}

export interface PoolCounts {
  /** Unseen homes meeting everything. */
  pass: number;
  /** Unseen homes missing exactly one thing (stretch candidates). */
  near: number;
  /** Unseen homes missing more. */
  excluded: number;
  /** All unseen homes in the pool. */
  unseen: number;
  /** Shown or rated ids excluded from the pool. */
  shown: number;
}

export function poolCounts(input: BatchInput): PoolCounts {
  const { classified, shownCount } = prepare(input);
  const pass = classified.filter((c) => c.group === "pass").length;
  const near = classified.filter((c) => c.group === "near").length;
  return { pass, near, excluded: classified.length - pass - near, unseen: classified.length, shown: shownCount };
}
