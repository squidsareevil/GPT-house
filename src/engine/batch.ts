/**
 * Batch picking: 2 close homes + 1 stretch home per round, ranked by soft-weight score.
 *
 *  - candidates = pool minus shown ids minus under_contract
 *  - inside = meets hard criteria exactly; buffer = bends exactly one criterion, within its margin;
 *    anything else is excluded
 *  - close   = top 2 inside (filled from buffer, labeled "Almost: …", when fewer than 2)
 *  - stretch = best buffer home ranking within the top STRETCH_TOP_N of (inside ∪ buffer),
 *              else the next inside home ("Also worth a look")
 */
import type { BatchResult, Criteria, Listing, PickedHome, TopFactor, WeightEvent } from "../types.js";
import { checkHardCriteria, type CriteriaCheck } from "./criteria.js";
import { scoreListing, whyLine, type ScoreContext, type ScoredListing } from "./scoring.js";
import { buildPoolStats, type PoolStats } from "./standardize.js";
import { foldWeights } from "./weights.js";

/** Below this many unseen inside homes, the tool layer should refill from the provider. */
export const LOW_POOL_THRESHOLD = 10;
/** A buffer home must rank within this many of (inside ∪ buffer) to be the stretch. */
export const STRETCH_TOP_N = 10;
export const CLOSE_PER_BATCH = 2;
export const ALSO_WORTH_A_LOOK = "Also worth a look";

export interface BatchInput {
  pool: Listing[];
  criteria: Criteria;
  events: WeightEvent[];
  shownIds: Iterable<string>;
  /** ms epoch for "Listed 3 days ago"; defaults to Date.now(). */
  now?: number;
}

export type Group = "inside" | "buffer";

interface Classified extends ScoredListing {
  listing: Listing;
  group: Group | "out";
  hard: CriteriaCheck;
  shown: boolean;
}

interface Prepared {
  stats: PoolStats;
  ctx: ScoreContext;
  /** Unique pool homes, best score first. */
  ranked: Classified[];
  shown: Set<string>;
  now: number;
}

function compare(a: Classified, b: Classified): number {
  return b.score - a.score || b.baseline - a.baseline || a.listing.id.localeCompare(b.listing.id);
}

function prepare(input: BatchInput): Prepared {
  const now = input.now ?? Date.now();
  const stats = buildPoolStats(input.pool);
  const ctx: ScoreContext = { stats, weights: foldWeights(input.events), now };
  const shown = new Set(input.shownIds);
  const seen = new Set<string>();
  const ranked: Classified[] = [];
  for (const listing of input.pool) {
    if (seen.has(listing.id)) continue;
    seen.add(listing.id);
    const hard = checkHardCriteria(listing, input.criteria);
    const group: Classified["group"] = hard.ok
      ? "inside"
      : hard.misses.length === 1 && hard.misses[0].withinMargin
        ? "buffer"
        : "out";
    ranked.push({ listing, group, hard, shown: shown.has(listing.id), ...scoreListing(listing, ctx) });
  }
  ranked.sort(compare);
  return { stats, ctx, ranked, shown, now };
}

const available = (c: Classified) => !c.shown && !c.listing.under_contract && c.group !== "out";

function missIds(c: Classified): string[] {
  return c.hard.misses.map((m) => `criteria:${m.kind}`);
}

function picked(c: Classified, slot: PickedHome["slot"], stretch_reason: string | null, now: number): PickedHome {
  return {
    listing: c.listing,
    slot,
    stretch_reason,
    why: whyLine(c.listing, c, now),
    misses: missIds(c),
    top_factors: c.top_factors,
  };
}

/** "Stretch: $35k over your max, but kitchen above average". */
export function stretchLabel(missText: string, top: TopFactor[]): string {
  const f = top[0];
  return f ? `Stretch: ${missText}, but ${f.label}` : `Stretch: ${missText}`;
}

export function pickBatch(input: BatchInput): BatchResult {
  const { ranked, now } = prepare(input);
  const cands = ranked.filter(available);
  const inside = cands.filter((c) => c.group === "inside");
  const buffer = cands.filter((c) => c.group === "buffer");
  const used = new Set<string>();
  const homes: PickedHome[] = [];
  const take = (h: PickedHome) => {
    homes.push(h);
    used.add(h.listing.id);
  };

  for (const c of inside.slice(0, CLOSE_PER_BATCH)) take(picked(c, "close", null, now));
  for (const c of buffer) {
    if (homes.length >= CLOSE_PER_BATCH) break;
    take(picked(c, "close", `Almost: ${c.hard.misses[0].text}`, now));
  }

  const topN = new Set(cands.slice(0, STRETCH_TOP_N).map((c) => c.listing.id));
  const stretch = buffer.find((c) => !used.has(c.listing.id) && topN.has(c.listing.id));
  if (stretch) {
    take(picked(stretch, "stretch", stretchLabel(stretch.hard.misses[0].text, stretch.top_factors), now));
  } else {
    const next = inside.find((c) => !used.has(c.listing.id));
    if (next) take(picked(next, "stretch", ALSO_WORTH_A_LOOK, now));
    else {
      // Nothing inside left: any remaining buffer home keeps the round at 3.
      const b = buffer.find((c) => !used.has(c.listing.id));
      if (b) take(picked(b, "stretch", stretchLabel(b.hard.misses[0].text, b.top_factors), now));
    }
  }

  const pool_remaining = inside.filter((c) => !used.has(c.listing.id)).length;
  return { homes, pool_remaining, running_low: pool_remaining < LOW_POOL_THRESHOLD };
}

export interface RankedHome {
  listing: Listing;
  score: number;
  group: Group;
  /** Hard-criteria miss texts ("$35k over your max"); empty for inside homes. */
  misses: string[];
  top_factors: TopFactor[];
  why: string;
  shown: boolean;
}

/**
 * Every pool home within hard criteria (inside or buffer), including under-contract and
 * already-shown homes, for the list view. Inside first, then buffer; each by score.
 */
export function rankAll(input: BatchInput): RankedHome[] {
  const { ranked, now } = prepare(input);
  const order: Record<Group, number> = { inside: 0, buffer: 1 };
  return ranked
    .filter((c): c is Classified & { group: Group } => c.group !== "out")
    .sort((a, b) => order[a.group] - order[b.group] || compare(a, b))
    .map((c) => ({
      listing: c.listing,
      score: c.score,
      group: c.group,
      misses: c.hard.misses.map((m) => m.text),
      top_factors: c.top_factors,
      why: whyLine(c.listing, c, now),
      shown: c.shown,
    }));
}

export interface PoolCounts {
  /** Unseen, available homes meeting every hard criterion. */
  inside: number;
  /** Unseen, available homes within the buffer on exactly one criterion. */
  buffer: number;
  /** Unseen, available (not under contract) homes in the pool, any criteria. */
  unseen: number;
  /** Shown ids. */
  shown: number;
}

export function poolCounts(input: BatchInput): PoolCounts {
  const { ranked, shown } = prepare(input);
  const unseen = ranked.filter((c) => !c.shown && !c.listing.under_contract);
  return {
    inside: unseen.filter((c) => c.group === "inside").length,
    buffer: unseen.filter((c) => c.group === "buffer").length,
    unseen: unseen.length,
    shown: shown.size,
  };
}
