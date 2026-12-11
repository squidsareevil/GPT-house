/**
 * In-memory session state.
 *
 *   users (keyed by ChatGPT's anonymized `_meta["openai/subject"]`)
 *     └─ searches (keyed by search_id; the newest is the default)
 *          ├─ criteria, rules, ratings, shown homes, round counter
 *          └─ candidate pool (cached Listings for this search)
 *
 * State resets when the server restarts (POC). Production swaps this module for Redis/Postgres
 * behind the same functions; nothing else in the app touches the maps directly.
 */
import { randomBytes } from "node:crypto";
import type { Criteria, Listing, Rating, Rule, Slot } from "../types.js";
import { HOME_TYPES, REGION_IDS } from "../types.js";

export interface ShownEntry {
  round: number;
  slot: Slot;
}

export interface PoolState {
  /** Candidate homes, in the order they arrived (newest-first from Repliers). */
  listings: Map<string, Listing>;
  /** When the base query was fetched (ms). Older than the cache TTL => re-query. */
  fetched_at: number;
  /** Total matches Repliers reported for the base (widened) query. */
  upstream_total: number;
  /** Base-query pages fetched so far (list view pages past the pool fetch more). */
  pages_fetched: number;
  /** Refill queries already run (by cache key), so the same refill is never sent twice. */
  refills: Set<string>;
  /** Whether the one-time natural-light ranking has been fetched for this pool. */
  light_fetched: boolean;
  /** Upstream Repliers calls made for this search (cache hits included in `calls_cached`). */
  calls: number;
  calls_cached: number;
}

export interface SearchState {
  id: string;
  created_at: number;
  criteria: Criteria;
  rules: Rule[];
  ratings: Map<string, Rating>;
  shown: Map<string, ShownEntry>;
  /** Listing ids per round, in slot order. */
  batches: Map<number, string[]>;
  round: number;
  pool: PoolState;
  /** Every listing this search has touched (rated or shown) so saved homes survive a pool reset. */
  seen_listings: Map<string, Listing>;
}

interface UserState {
  searches: Map<string, SearchState>;
  latest: string | null;
  last_seen: number;
}

const users = new Map<string, UserState>();

export function defaultCriteria(): Criteria {
  return { regions: [...REGION_IDS], home_types: [...HOME_TYPES] };
}

export function emptyPool(): PoolState {
  return {
    listings: new Map(),
    fetched_at: 0,
    upstream_total: 0,
    pages_fetched: 0,
    refills: new Set(),
    light_fetched: false,
    calls: 0,
    calls_cached: 0,
  };
}

function user(subject: string): UserState {
  let u = users.get(subject);
  if (!u) {
    u = { searches: new Map(), latest: null, last_seen: Date.now() };
    users.set(subject, u);
  }
  u.last_seen = Date.now();
  return u;
}

export function createSearch(subject: string, criteria: Criteria): SearchState {
  const u = user(subject);
  const s: SearchState = {
    id: `s_${randomBytes(4).toString("hex")}`,
    created_at: Date.now(),
    criteria,
    rules: [],
    ratings: new Map(),
    shown: new Map(),
    batches: new Map(),
    round: 0,
    pool: emptyPool(),
    seen_listings: new Map(),
  };
  u.searches.set(s.id, s);
  u.latest = s.id;
  return s;
}

export class SearchNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SearchNotFoundError";
  }
}

/** The named search, or the user's newest one. Throws SearchNotFoundError with a model-readable message. */
export function getSearch(subject: string, searchId?: string | null): SearchState {
  const u = user(subject);
  const id = searchId || u.latest;
  const s = id ? u.searches.get(id) : undefined;
  if (!s) {
    throw new SearchNotFoundError(
      searchId
        ? `No search "${searchId}" for this user (the server may have restarted). Call show_search_form to start a new search.`
        : "This user has no search yet (or the server restarted). Call show_search_form to start one.",
    );
  }
  return s;
}

export function storeStats(): { users: number; searches: number } {
  let searches = 0;
  for (const u of users.values()) searches += u.searches.size;
  return { users: users.size, searches };
}

/** Test helper. */
export function _resetStore(): void {
  users.clear();
}
