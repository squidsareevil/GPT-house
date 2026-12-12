/**
 * Per-search candidate pool: when to call Repliers and when to read from cache.
 *
 *   start_search       -> 1 query: hard criteria widened by the stretch buffer, newest first,
 *                         POOL_SIZE homes (100 = one Repliers page).
 *   next_batch         -> 0 queries normally. When fewer than LOW_POOL_THRESHOLD unseen homes are
 *                         left inside the hard criteria, 1 query for the next page of the same search.
 *   show_list paging   -> 1 query per page past the end of the pool.
 *   criteria change / pool older than CACHE_TTL -> base query again.
 *
 * Weights never change the query: they only reorder the cached pool on the server, so feedback
 * can't shrink the pool and refills stay rare.
 */
import { config } from "../config.js";
import { LOW_POOL_THRESHOLD, poolCounts, type BatchInput } from "../engine/batch.js";
import { widenForQuery } from "../engine/criteria.js";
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
    if (!search.pool.listings.has(l.id)) added++;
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

/** Drop the cached pool (criteria changed). Ratings, weights and shown homes are kept. */
export function resetPool(search: SearchState): void {
  search.pool = emptyPool();
}

/** Make sure the search has a fresh base pool. One provider call when empty or stale. */
export async function ensureBasePool(search: SearchState, provider: ListingProvider): Promise<void> {
  if (!poolIsStale(search)) return;
  const page = track(search, await provider.search(baseQuery(search, 1)));
  search.pool.listings = new Map();
  addListings(search, page.listings);
  search.pool.fetched_at = Date.now();
  search.pool.upstream_total = page.total;
  search.pool.pages_fetched = 1;
}

export function engineInput(search: SearchState): BatchInput {
  return {
    pool: [...search.pool.listings.values()],
    criteria: search.criteria,
    events: search.events,
    shownIds: new Set(search.shown.keys()),
  };
}

export function hasMoreUpstream(search: SearchState): boolean {
  return search.pool.pages_fetched * config.poolSize < search.pool.upstream_total;
}

async function fetchNextPage(search: SearchState, provider: ListingProvider): Promise<number> {
  const next = search.pool.pages_fetched + 1;
  const page = track(search, await provider.search(baseQuery(search, next)));
  search.pool.pages_fetched = next;
  return addListings(search, page.listings);
}

/**
 * Before picking a batch: if fewer than LOW_POOL_THRESHOLD unseen homes are left inside the hard
 * criteria and Repliers has more, fetch the next page. Returns true if a call was made.
 */
export async function refillIfLow(search: SearchState, provider: ListingProvider): Promise<boolean> {
  if (!hasMoreUpstream(search)) return false;
  if (poolCounts(engineInput(search)).inside >= LOW_POOL_THRESHOLD) return false;
  await fetchNextPage(search, provider);
  return true;
}

/** List view: make sure the pool holds at least `needed` homes, fetching base-query pages as needed. */
export async function ensureListDepth(search: SearchState, provider: ListingProvider, needed: number): Promise<void> {
  while (search.pool.listings.size < needed && hasMoreUpstream(search)) {
    if ((await fetchNextPage(search, provider)) === 0) break;
  }
}
