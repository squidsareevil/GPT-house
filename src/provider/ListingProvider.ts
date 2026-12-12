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
  /**
   * Filtered search, newest listings first. Hard filters only (price, beds, baths, home type,
   * region, excluded neighborhoods); under-contract listings are included (`under_contract`).
   */
  search(query: ListingQuery): Promise<ListingPage>;
  /** Full record for one listing. */
  getListing(id: string): Promise<Listing | null>;
}
