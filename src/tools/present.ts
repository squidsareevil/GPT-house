/**
 * Builds the structuredContent shapes documented in docs/tool-contract.md.
 * Keep this file and the contract doc in sync: the widget codes against them.
 */
import { learnedSummary, pills, type Pill } from "../engine/summary.js";
import { regionsForWidget } from "../regions.js";
import type { SearchState } from "../session/store.js";
import type { Criteria, Listing, PickedHome, Rule, Slot } from "../types.js";
import { LIKE_CHIPS, PASS_CHIPS } from "../types.js";

export const CONTRACT_VERSION = "1.0.0";
export const DESCRIPTION_MAX = 300;
export const LIST_PAGE_SIZE = 24;

export type View = "form" | "batch" | "list" | "saved" | "details";

export interface HomeCard {
  listing_id: string;
  address: string;
  neighborhood: string | null;
  region: Listing["region"];
  lat: number | null;
  lng: number | null;
  price: number;
  beds: number | null;
  baths: number | null;
  sqft: number | null;
  year_built: number | null;
  lot_acres: number | null;
  home_type: Listing["home_type"];
  list_date: string | null;
  days_on_market: number | null;
  photos: Listing["photos"];
  /** Room quality 0..6 (null = not rated by Repliers). */
  quality: Listing["quality"];
  description: string;
  /** Batch only. */
  slot: Slot | null;
  stretch_reason: string | null;
  why: string | null;
  /** The user's rating so far. */
  rating: "like" | "pass" | null;
  chips: string[];
  note: string | null;
  rated_round: number | null;
  /** List view badge. */
  badge: "saved" | "passed" | "seen" | null;
}

export interface CommonState {
  contract_version: string;
  view: View;
  search_id: string | null;
  round: number;
  criteria: Criteria;
  learned: Rule[];
  pills: Pill[];
  learned_summary: string;
  saved_count: number;
  chip_options: { like: readonly string[]; pass: readonly string[] };
}

function cut(s: string, n = DESCRIPTION_MAX): string {
  if (s.length <= n) return s;
  const slice = s.slice(0, n);
  const sp = slice.lastIndexOf(" ");
  return `${(sp > n * 0.6 ? slice.slice(0, sp) : slice).trimEnd()}…`;
}

export function homeCard(l: Listing, search: SearchState | null, pick?: PickedHome, fullDescription = false): HomeCard {
  const rating = search?.ratings.get(l.id) ?? null;
  const shown = search?.shown.has(l.id) ?? false;
  return {
    listing_id: l.id,
    address: l.address,
    neighborhood: l.neighborhood,
    region: l.region,
    lat: l.lat,
    lng: l.lng,
    price: l.price,
    beds: l.beds,
    baths: l.baths,
    sqft: l.sqft,
    year_built: l.year_built,
    lot_acres: l.lot_acres,
    home_type: l.home_type,
    list_date: l.list_date,
    days_on_market: l.days_on_market,
    photos: l.photos,
    quality: l.quality,
    description: fullDescription ? l.description : cut(l.description),
    slot: pick?.slot ?? null,
    stretch_reason: pick?.stretch_reason ?? null,
    why: pick?.why ?? null,
    rating: rating?.verdict ?? null,
    chips: rating?.chips ?? [],
    note: rating?.note ?? null,
    rated_round: rating?.round ?? null,
    badge: rating ? (rating.verdict === "like" ? "saved" : "passed") : shown ? "seen" : null,
  };
}

export function common(view: View, search: SearchState | null, criteria?: Criteria): CommonState {
  const rules = search?.rules ?? [];
  let saved = 0;
  if (search) for (const r of search.ratings.values()) if (r.verdict === "like") saved++;
  return {
    contract_version: CONTRACT_VERSION,
    view,
    search_id: search?.id ?? null,
    round: search?.round ?? 0,
    criteria: criteria ?? search!.criteria,
    learned: rules,
    pills: pills(rules),
    learned_summary: learnedSummary(rules),
    saved_count: saved,
    chip_options: { like: LIKE_CHIPS, pass: PASS_CHIPS },
  };
}

export function formExtras() {
  return {
    map: regionsForWidget(),
    price_bounds: { min: 200_000, max: 2_000_000, step: 25_000 },
    notes_hint: "e.g. Good schools, a home office, no HOA",
  };
}

/** One-line plain-text summary for the model (`content`). Keep it short; the card shows the rest. */
export function batchText(search: SearchState, homes: HomeCard[], runningLow: boolean): string {
  const lines = homes.map((h) => `- ${h.address} (${h.slot === "stretch" ? "stretch" : "close match"}, id ${h.listing_id})`);
  const learned = search.rules.length ? `Learned so far: ${learnedSummary(search.rules)}` : "Nothing learned yet.";
  return [
    `Round ${search.round} for search ${search.id}. The card shows these homes; don't repeat their details:`,
    ...lines,
    learned,
    runningLow ? "Pool is running low; the user may want to widen the search." : "",
  ]
    .filter(Boolean)
    .join("\n");
}
