/**
 * Hard criteria and the stretch margin. Home type is strict (never bent).
 */
import { HOME_TYPES, REGION_IDS, type Criteria, type Listing, type ListingQuery, type RegionId } from "../types.js";
import { fmtBaths, fmtMoney } from "./features.js";
import { REGION_NAMES, REGION_NEIGHBORS, regionsWithNeighbors } from "./regionAdjacency.js";

/** Price may be over max (or under min) by at most this fraction for a stretch home. */
export const STRETCH_PRICE_MARGIN = 0.1;
/** Beds may be this many below beds_min for a stretch home. */
export const STRETCH_BEDS_MARGIN = 1;
/** Baths may be this many below baths_min for a stretch home. */
export const STRETCH_BATHS_MARGIN = 1;

export type MissKind = "price_over" | "price_under" | "beds" | "baths" | "region" | "home_type";

export interface Miss {
  kind: MissKind;
  /** $ over/under for price, count under for beds/baths, 0 for region/home_type. */
  amount: number;
  withinMargin: boolean;
  /** "$35k over your max", "in East, next to Central", "2 beds, 1 under your minimum". */
  text: string;
}

export interface CriteriaCheck {
  ok: boolean;
  misses: Miss[];
}

function selectedRegions(c: Criteria): RegionId[] {
  return c.regions && c.regions.length ? c.regions : [...REGION_IDS];
}
function selectedTypes(c: Criteria): string[] {
  return c.home_types && c.home_types.length ? c.home_types : [...HOME_TYPES];
}
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const plural = (n: number, one: string, many: string) => `${fmtBaths(n)} ${n === 1 ? one : many}`;

/**
 * Check one listing against hard criteria. Missing listing data (beds, baths, home type)
 * is treated as meeting the criterion. A null region means the home is outside all five
 * regions: a miss that is never within margin.
 */
export function checkHardCriteria(listing: Listing, criteria: Criteria): CriteriaCheck {
  const misses: Miss[] = [];
  const { price } = listing;

  if (isNum(criteria.price_max) && price > criteria.price_max) {
    const amount = price - criteria.price_max;
    misses.push({
      kind: "price_over",
      amount,
      withinMargin: price <= criteria.price_max * (1 + STRETCH_PRICE_MARGIN),
      text: `${fmtMoney(amount)} over your max`,
    });
  }
  if (isNum(criteria.price_min) && price < criteria.price_min) {
    const amount = criteria.price_min - price;
    misses.push({
      kind: "price_under",
      amount,
      withinMargin: price >= criteria.price_min * (1 - STRETCH_PRICE_MARGIN),
      text: `${fmtMoney(amount)} under your min`,
    });
  }
  if (isNum(criteria.beds_min) && isNum(listing.beds) && listing.beds < criteria.beds_min) {
    const amount = criteria.beds_min - listing.beds;
    misses.push({
      kind: "beds",
      amount,
      withinMargin: amount <= STRETCH_BEDS_MARGIN,
      text: `${plural(listing.beds, "bed", "beds")}, ${fmtBaths(amount)} under your minimum`,
    });
  }
  if (isNum(criteria.baths_min) && isNum(listing.baths) && listing.baths < criteria.baths_min) {
    const amount = criteria.baths_min - listing.baths;
    misses.push({
      kind: "baths",
      amount,
      withinMargin: amount <= STRETCH_BATHS_MARGIN,
      text: `${plural(listing.baths, "bath", "baths")}, ${fmtBaths(amount)} under your minimum`,
    });
  }
  const regions = selectedRegions(criteria);
  if (listing.region === null || !regions.includes(listing.region)) {
    if (listing.region === null) {
      misses.push({ kind: "region", amount: 0, withinMargin: false, text: "outside your areas" });
    } else {
      const r = listing.region;
      const next = regions.find((s) => REGION_NEIGHBORS[s].includes(r));
      misses.push({
        kind: "region",
        amount: 0,
        withinMargin: next !== undefined,
        text: next ? `in ${REGION_NAMES[r]}, next to ${REGION_NAMES[next]}` : `in ${REGION_NAMES[r]}`,
      });
    }
  }
  const types = selectedTypes(criteria);
  if (listing.home_type !== null && !types.includes(listing.home_type)) {
    misses.push({ kind: "home_type", amount: 0, withinMargin: false, text: `a ${listing.home_type}` });
  }
  return { ok: misses.length === 0, misses };
}

/** Provider query wide enough to also fetch stretch candidates. */
export function widenForQuery(criteria: Criteria): ListingQuery {
  const q: ListingQuery = {
    regions: regionsWithNeighbors(selectedRegions(criteria)),
    home_types: [...(criteria.home_types?.length ? criteria.home_types : HOME_TYPES)],
  };
  if (isNum(criteria.price_max)) q.price_max = Math.round(criteria.price_max * (1 + STRETCH_PRICE_MARGIN));
  if (isNum(criteria.price_min)) q.price_min = Math.round(criteria.price_min * (1 - STRETCH_PRICE_MARGIN));
  if (isNum(criteria.beds_min)) {
    const b = criteria.beds_min - STRETCH_BEDS_MARGIN;
    q.beds_min = b > 0 ? b : null;
  }
  if (isNum(criteria.baths_min)) {
    const b = criteria.baths_min - STRETCH_BATHS_MARGIN;
    q.baths_min = b > 0 ? b : null;
  }
  return q;
}
