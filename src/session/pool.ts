/**
 * Per-search candidate pool: when to call Repliers and when to read from cache.
 *
 *   start_search       -> 1 query: hard criteria widened by the stretch margin, newest first,
 *                         POOL_SIZE homes (100 = one Repliers page).
 *   next_batch         -> 0 queries normally. 1 refill query when fewer than LOW_POOL_THRESHOLD
 *                         unseen homes pass every rule (rules pushed down as filters).
 *   Bright/Too dark    -> 1 query, once per search: image-ranked "natural light" (top 50).
 *   show_list paging   -> 1 query per page past the end of the pool.
 *   criteria change / pool older than CACHE_TTL -> base query again.
 *
 * Everything else (rules, similarity, close/stretch split, why lines) runs on the server
 * against this cached pool.
 */
import { config } from "../config.js";
import { LOW_POOL_THRESHOLD, poolCounts, type BatchInput } from "../engine/batch.js";
import { widenForQuery } from "../engine/criteria.js";
import { LIGHT_IMAGE_QUERY, rulesToQuery } from "../engine/pushdown.js";
import type { ListingProvider } from "../provider/ListingProvider.js";
import type { Listing, ListingPage, ListingQuery } from "../types.js";
import { emptyPool, type SearchState } from "./store.js";

function track(search: SearchState, page: ListingPage): ListingPage {
  if (page.cached) search.pool.calls_cached++;
  else search.pool.calls++;
  return page;
}

function addListings(search: SearchState, listings: Listing[]): number {
  let added = 0;
  for (const l of listings) {
    const prev = search.pool.listings.get(l.id);
    if (prev) {
      // Keep a light score we already have if the new copy lacks one.
      if (l.image_score == null && prev.image_score != null) l.image_score = prev.image_score;
    } else {
      added++;
    }
    search.pool.listings.set(l.id, l);
  }
  return added;
}

function baseQuery(search: SearchState, page = 1): ListingQuery {
  return { ...widenForQuery(search.criteria), page, page_size: config.poolSize };
}

export function poolIsStale(search: SearchState, now = Date.now()): boolean {
  return search.pool.fetched_at === 0 || now - search.pool.fetched_at > config.cacheTtlSeconds * 1000;
}

/** Drop the cached pool (criteria changed). Ratings, rules and shown homes are kept. */
export function resetPool(search: SearchState): void {
  search.pool = emptyPool();
}

/** Make sure the search has a fresh base pool. One provider call when empty or stale. */
export async function ensureBasePool(search: SearchState, provider: ListingProvider): Promise<void> {
  if (!poolIsStale(search)) return;
  const keepLight = search.pool.light_fetched && search.pool.listings.size > 0;
  const page = track(search, await provider.search(baseQuery(search, 1)));
  search.pool.listings = new Map();
  addListings(search, page.listings);
  search.pool.fetched_at = Date.now();
  search.pool.upstream_total = page.total;
  search.pool.pages_fetched = 1;
  search.pool.refills.clear();
  search.pool.light_fetched = false;
  if (keepLight && needsLight(search)) await ensureLight(search, provider);
}

export function needsLight(search: SearchState): boolean {
  return search.rules.some((r) => r.attribute === "light");
}

/**
 * Fetch the natural-light ranking once per pool, only when it's needed: a light rule exists, or
 * (force) the user just used a Bright and airy / Too dark chip and the rule needs the rated home's rank.
 */
export async function ensureLight(search: SearchState, provider: ListingProvider, force = false): Promise<void> {
  if (search.pool.light_fetched || (!force && !needsLight(search))) return;
  const page = track(search, await provider.rankByImage(LIGHT_IMAGE_QUERY, widenForQuery(search.criteria)));
  // Ranked homes that weren't in the newest-first pool still match the criteria: add them as candidates.
  addListings(search, page.listings);
  search.pool.light_fetched = true;
}

export function engineInput(search: SearchState): BatchInput {
  const likes: Listing[] = [];
  const passes: Listing[] = [];
  for (const r of search.ratings.values()) {
    const l = search.pool.listings.get(r.listing_id) ?? search.seen_listings.get(r.listing_id);
    if (!l) continue;
    (r.verdict === "like" ? likes : passes).push(l);
  }
  return {
    pool: [...search.pool.listings.values()],
    criteria: search.criteria,
    rules: search.rules,
    likes,
    passes,
    shownIds: new Set(search.shown.keys()),
  };
}

/**
 * Before picking a batch: if fewer than LOW_POOL_THRESHOLD unseen homes pass every rule,
 * run one refill query with the rules pushed down to Repliers. A given refill query runs
 * at most once per pool, so a thin market doesn't cause repeated calls.
 * Returns true if a refill call was made.
 */
export async function refillIfLow(search: SearchState, provider: ListingProvider): Promise<boolean> {
  const counts = poolCounts(engineInput(search));
  if (counts.pass >= LOW_POOL_THRESHOLD) return false;
  const strict: ListingQuery = {
    price_min: search.criteria.price_min,
    price_max: search.criteria.price_max,
    beds_min: search.criteria.beds_min,
    baths_min: search.criteria.baths_min,
    home_types: search.criteria.home_types,
    regions: search.criteria.regions,
    ...rulesToQuery(search.rules, search.criteria),
    page: 1,
    page_size: config.poolSize,
  };
  const key = JSON.stringify(strict);
  if (search.pool.refills.has(key)) return false;
  search.pool.refills.add(key);
  const page = track(search, await provider.search(strict));
  addListings(search, page.listings.filter((l) => !search.shown.has(l.id)));
  return true;
}

/** List view: make sure the pool holds at least `needed` homes, fetching base-query pages as needed. */
export async function ensureListDepth(search: SearchState, provider: ListingProvider, needed: number): Promise<void> {
  // Each base page is POOL_SIZE homes; stop when Repliers has no more.
  while (
    search.pool.listings.size < needed &&
    search.pool.pages_fetched * config.poolSize < search.pool.upstream_total
  ) {
    const next = search.pool.pages_fetched + 1;
    const page = track(search, await provider.search(baseQuery(search, next)));
    search.pool.pages_fetched = next;
    if (addListings(search, page.listings) === 0) break;
  }
}

export function hasMoreUpstream(search: SearchState): boolean {
  return search.pool.pages_fetched * config.poolSize < search.pool.upstream_total;
}
