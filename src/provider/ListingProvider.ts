import type { Listing, ListingPage, ListingQuery } from "../types.js";

/**
 * The only seam between the app and a listings source.
 *
 * RepliersProvider implements it against the Repliers API (free Preview tier today).
 * A live-MLS provider could replace it later without touching tools, sessions or ranking.
 *
 * Free-tier workarounds (rate-limit queue, retry/backoff, response cache, "SAMPLE DATA"
 * stripping) live underneath this interface, never above it.
 */
export interface ListingProvider {
  /** Filtered search. When `query.rank_by_image` is set, results are ranked by photo similarity. */
  search(query: ListingQuery): Promise<ListingPage>;
  /**
   * Rank listings by photo similarity to `text` within `query`'s filters.
   * Same call shape as search; kept separate so a provider without image search can return
   * the plain search order (rank then carries no signal).
   */
  rankByImage(text: string, query: ListingQuery): Promise<ListingPage>;
  /** Full record for one listing. */
  getListing(id: string): Promise<Listing | null>;
}
