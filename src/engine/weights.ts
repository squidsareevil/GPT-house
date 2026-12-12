/**
 * Soft weights. Every chip, model change and implicit like/pass is a WeightEvent; the
 * weight of a feature is the fold of its events with diminishing returns, clamped to ±3.
 */
import { FEATURE_IDS, type Chip, type FeatureId, type Listing, type Verdict, type Weight, type WeightEvent } from "../types.js";
import {
  CHIP_EVENTS,
  featureLabel,
  isFeatureId,
  neighborhoodFeature,
  neighborhoodOf,
} from "./featureCatalog.js";
import { standardize, type PoolStats } from "./standardize.js";

export const MAX_WEIGHT = 3;
/** Shared step sizes for chips and model changes. */
export const STEP = { mild: 0.25, normal: 0.5, strong: 1 } as const;
export const MAX_MODEL_DELTA = 1;
export const MAX_REASON_LENGTH = 120;
export const IMPLICIT_DELTA = 0.15;
export const IMPLICIT_FEATURES = 3;
/** Features never learned implicitly (money and home type are deliberate choices). */
export const IMPLICIT_EXCLUDED: ReadonlySet<FeatureId> = new Set<FeatureId>([
  "price",
  "price_per_sqft",
  "hoa_fee",
  "below_estimate",
  "price_cut",
  "days_on_market",
  "type_house",
  "type_townhome",
  "type_condo",
]);
export const MAX_REASONS = 3;

export type WeightFeature = WeightEvent["feature"];

let seq = 0;
function eventId(now: number): string {
  seq = (seq + 1) % 1_000_000;
  return `ev_${now.toString(36)}_${seq.toString(36)}`;
}

// ---------------------------------------------------------------------------
// Event sources
// ---------------------------------------------------------------------------

/** Events for one chip on one home, per CHIP_EVENTS. Location chips need the home's neighborhood. */
export function chipEvents(chip: Chip, listing: Listing, now: number = Date.now()): WeightEvent[] {
  const spec = CHIP_EVENTS[chip];
  if (!spec) throw new Error(`Unknown chip "${chip}".`);
  const out: WeightEvent[] = [];
  for (const s of spec) {
    let feature: WeightFeature;
    if (s.feature === "neighborhood") {
      const n = listing.neighborhood?.trim();
      if (!n) continue;
      feature = neighborhoodFeature(n);
    } else feature = s.feature;
    out.push({
      id: eventId(now),
      feature,
      delta: s.delta,
      reason: `${chip} on ${listing.address}`,
      source: "chip",
      chip,
      from_listing_id: listing.id,
      created_at: now,
    });
  }
  return out;
}

/**
 * A like or pass with no chips: ±0.15 on the 3 features where the home stands out most from
 * the pool (largest |x − pool mean| among known non-price, non-type features). The sign follows
 * the home: a liked home that is unusually big adds +sqft; a passed one adds −sqft.
 */
export function implicitEvents(verdict: Verdict, listing: Listing, stats: PoolStats, now: number = Date.now()): WeightEvent[] {
  const x = standardize(listing, stats);
  const cands: Array<{ f: FeatureId; d: number }> = [];
  for (const f of FEATURE_IDS) {
    if (IMPLICIT_EXCLUDED.has(f)) continue;
    const v = x[f];
    const m = stats.mean[f];
    if (v === undefined || m === undefined) continue;
    const d = v - m;
    if (Math.abs(d) < 1e-9) continue;
    cands.push({ f, d });
  }
  cands.sort((a, b) => Math.abs(b.d) - Math.abs(a.d)); // stable: catalog order breaks ties
  const sign = verdict === "like" ? 1 : -1;
  const verb = verdict === "like" ? "liked" : "passed";
  return cands.slice(0, IMPLICIT_FEATURES).map(({ f, d }) => ({
    id: eventId(now),
    feature: f,
    delta: sign * Math.sign(d) * IMPLICIT_DELTA,
    reason: `${verb} ${listing.address}`,
    source: "implicit" as const,
    chip: null,
    from_listing_id: listing.id,
    created_at: now,
  }));
}

export interface ModelEventInput {
  feature: string;
  delta: number;
  reason: string;
  source?: "text" | "user";
  from_listing_id?: string | null;
}

/** Validate a weight change proposed by the model (or the user) and stamp it. */
export function modelEvent(input: ModelEventInput, now: number = Date.now()): WeightEvent {
  const feature = typeof input.feature === "string" ? input.feature.trim() : "";
  const n = neighborhoodOf(feature);
  if (!isFeatureId(feature) && !n) {
    throw new Error(
      `Unknown feature "${input.feature}". Use one of: ${FEATURE_IDS.join(", ")}, or "neighborhood:<Name>".`,
    );
  }
  const delta = input.delta;
  if (typeof delta !== "number" || !Number.isFinite(delta) || delta === 0 || Math.abs(delta) > MAX_MODEL_DELTA) {
    throw new Error(
      `delta must be a non-zero number between -${MAX_MODEL_DELTA} and ${MAX_MODEL_DELTA}: ±0.25 mild, ±0.5 normal, ±1 strong (got ${String(delta)}).`,
    );
  }
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (!reason) throw new Error("reason is required (a short note on why, e.g. \"said they cook a lot\").");
  if (reason.length > MAX_REASON_LENGTH) throw new Error(`reason must be at most ${MAX_REASON_LENGTH} characters.`);
  const source = input.source ?? "text";
  if (source !== "text" && source !== "user") throw new Error(`source must be "text" or "user".`);
  return {
    id: eventId(now),
    feature: n ? neighborhoodFeature(n) : (feature as FeatureId),
    delta,
    reason,
    source,
    chip: null,
    from_listing_id: input.from_listing_id ?? null,
    created_at: now,
  };
}

// ---------------------------------------------------------------------------
// Folding
// ---------------------------------------------------------------------------

/** Events in created_at order; ties keep their array order. */
export function orderedEvents(events: WeightEvent[]): WeightEvent[] {
  return events
    .map((e, i) => ({ e, i }))
    .sort((a, b) => a.e.created_at - b.e.created_at || a.i - b.i)
    .map((x) => x.e);
}

/** One step: full delta toward 0, delta × (1 − |w|/3) away from 0, clamped to ±3. */
export function applyDelta(w: number, delta: number): number {
  const away = w === 0 || Math.sign(delta) === Math.sign(w);
  const eff = away ? delta * (1 - Math.abs(w) / MAX_WEIGHT) : delta;
  return Math.max(-MAX_WEIGHT, Math.min(MAX_WEIGHT, w + eff));
}

/** feature -> weight. Features that fold to ~0 are left out. */
export function foldWeights(events: WeightEvent[]): Map<string, number> {
  const w = new Map<string, number>();
  for (const e of orderedEvents(events)) w.set(e.feature, applyDelta(w.get(e.feature) ?? 0, e.delta));
  for (const [f, v] of w) if (Math.abs(v) < 1e-9) w.delete(f);
  return w;
}

/** Drop events by id and/or every event on the given features. */
export function removeEvents(
  events: WeightEvent[],
  opts: { eventIds?: Iterable<string>; features?: Iterable<string> },
): WeightEvent[] {
  const ids = new Set(opts.eventIds ?? []);
  const feats = new Set(opts.features ?? []);
  return events.filter((e) => !ids.has(e.id) && !feats.has(e.feature));
}

export function strengthOf(w: number): Weight["strength"] {
  const a = Math.abs(w);
  return a < 0.75 ? "slight" : a < 1.75 ? "strong" : "very strong";
}

/** Current weights, largest |weight| first, with label, direction, strength and newest reasons. */
export function currentWeights(events: WeightEvent[], _now?: number): Weight[] {
  const folded = foldWeights(events);
  const ordered = orderedEvents(events);
  const out: Weight[] = [];
  for (const [feature, weight] of folded) {
    const reasons: string[] = [];
    for (let i = ordered.length - 1; i >= 0 && reasons.length < MAX_REASONS; i--) {
      const e = ordered[i];
      if (e.feature === feature && !reasons.includes(e.reason)) reasons.push(e.reason);
    }
    out.push({
      feature,
      label: featureLabel(feature),
      weight: Math.round(weight * 1000) / 1000,
      direction: weight > 0 ? "more" : "less",
      strength: strengthOf(weight),
      reasons,
    });
  }
  return out.sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight) || a.feature.localeCompare(b.feature));
}
