/**
 * Shared types for the Austin home finder.
 *
 * Three layers, each with its own types:
 *   1. Provider layer  (src/provider)  -> `Listing`, `ListingQuery`, `ListingPage`
 *      Only this layer knows about Repliers. Everything above it sees `Listing`.
 *   2. Engine layer    (src/engine)    -> `Criteria`, `Rule`, scoring and batch picking
 *   3. Tool layer      (src/tools)     -> `structuredContent` shapes in docs/tool-contract.md
 */

// ---------------------------------------------------------------------------
// Regions and hard criteria
// ---------------------------------------------------------------------------

export const REGION_IDS = ["central", "north", "east", "south", "west"] as const;
export type RegionId = (typeof REGION_IDS)[number];

export const HOME_TYPES = ["house", "townhome", "condo"] as const;
export type HomeType = (typeof HOME_TYPES)[number];

/** Hard criteria from the search form. Every field is optional. */
export interface Criteria {
  price_min?: number | null;
  price_max?: number | null;
  /** Defaults to all 5 regions. At least 1. */
  regions: RegionId[];
  beds_min?: number | null;
  baths_min?: number | null;
  /** Defaults to all 3 home types. */
  home_types: HomeType[];
  /** The free-text box. Not scored directly; the model turns it into rules. */
  notes?: string | null;
}

// ---------------------------------------------------------------------------
// Normalized listing (provider output)
// ---------------------------------------------------------------------------

/** Room-quality scale used everywhere: Repliers' quantitative score, 0 (poor) to ~6 (excellent). */
export type QualityKey = "kitchen" | "bathroom" | "living" | "exterior" | "overall";

export interface ListingPhoto {
  /** Absolute URL on cdn.repliers.io. The widget loads it directly. */
  url: string;
  /** Room label from imageInsights, lower-case (e.g. "kitchen", "bathroom", "front of structure"). null if unlabeled. */
  room: string | null;
}

export interface Listing {
  /** Repliers mlsNumber, e.g. "ACT8505208". */
  id: string;
  address: string; // "4408 Scottsdale Rd"
  city: string;
  zip: string | null;
  neighborhood: string | null; // title-cased
  lat: number | null;
  lng: number | null;
  /** Region polygon the home falls in, or null if outside all 5. */
  region: RegionId | null;
  price: number;
  beds: number | null;
  baths: number | null;
  sqft: number | null;
  year_built: number | null;
  lot_acres: number | null;
  home_type: HomeType | null;
  /** Raw details.propertyType / style for display. */
  property_type_label: string | null;
  list_date: string | null; // ISO
  days_on_market: number | null;
  /** Room quality, 0..6, from imageInsights.summary.quality.quantitative. null when Repliers has no rating. */
  quality: Record<QualityKey, number | null>;
  photos: ListingPhoto[];
  /** Full description with "SAMPLE DATA" stripped. Tools cut it to 300 chars for cards. */
  description: string;
  /** Misc facts for get_home_details and model Q&A (pool, garage, HOA, flooring...). */
  facts: Record<string, string | number | null>;
  /** Image-search score from the light query, if the listing came back from one. Rank matters, not value. */
  image_score: number | null;
}

/** What the engine asks the provider for. Provider maps it to Repliers params. */
export interface ListingQuery {
  price_min?: number | null;
  price_max?: number | null;
  beds_min?: number | null;
  baths_min?: number | null;
  home_types?: HomeType[];
  regions?: RegionId[];
  /** Extra pushdown filters on a refill query (rules Repliers supports). */
  year_built_min?: number | null;
  year_built_max?: number | null;
  sqft_min?: number | null;
  sqft_max?: number | null;
  /** Min quality (0..6 scale) per room, pushed down on refill queries. */
  quality_min?: Partial<Record<QualityKey, number>>;
  /** Neighborhoods to exclude (server-side filter if Repliers can't). */
  exclude_neighborhoods?: string[];
  /** If set, results are ranked by photo similarity to this text (imageSearchItems). */
  rank_by_image?: string | null;
  page?: number; // 1-based
  page_size?: number;
}

export interface ListingPage {
  listings: Listing[];
  page: number;
  num_pages: number;
  total: number;
  /** True if this response came from the response cache. */
  cached: boolean;
}

// ---------------------------------------------------------------------------
// Preferences (rules)
// ---------------------------------------------------------------------------

export const RULE_ATTRIBUTES = [
  "price",
  "price_per_sqft",
  "sqft",
  "year_built",
  "beds",
  "baths",
  "lot_size",
  "kitchen_quality",
  "bathroom_quality",
  "living_quality",
  "exterior_quality",
  "overall_quality",
  "light",
  "neighborhood",
  "note",
] as const;
export type RuleAttribute = (typeof RULE_ATTRIBUTES)[number];

export const RULE_OPS = [">=", ">", "<=", "<", "not", "boost"] as const;
export type RuleOp = (typeof RULE_OPS)[number];

/**
 * A learned preference. Every chip or note becomes a Rule immediately (no accumulation).
 * A home that breaks any rule can only appear as the stretch home.
 *  - numeric attributes use >=, >, <=, <
 *  - neighborhood uses "not" (exclude) or "boost" (rank first, not a filter)
 *  - light uses rank percentile in the pool, 0 (darkest) .. 1 (brightest)
 *  - note is unscored ("Noted" pill), passed to the model only
 */
export interface Rule {
  id: string;
  /** Pill text, e.g. "Built after 1978". */
  label: string;
  attribute: RuleAttribute;
  op: RuleOp;
  value?: number | string | null;
  source: "chip" | "text" | "user";
  /** Chip that created it, e.g. "Too old". */
  chip?: string | null;
  from_listing_id?: string | null;
  created_at: number; // ms epoch, newest wins
}

// ---------------------------------------------------------------------------
// Feedback
// ---------------------------------------------------------------------------

export const LIKE_CHIPS = [
  "Great kitchen",
  "Nice bathrooms",
  "Bright and airy",
  "Modern and updated",
  "Old-home charm",
  "Love the yard",
  "Good size",
  "Great location",
  "Good value",
] as const;

export const PASS_CHIPS = [
  "Dated kitchen",
  "Dated bathrooms",
  "Too dark",
  "Too old",
  "Too plain",
  "Small or no yard",
  "Too small",
  "Wrong area",
  "Too pricey",
] as const;

export type Chip = (typeof LIKE_CHIPS)[number] | (typeof PASS_CHIPS)[number];
export type Verdict = "like" | "pass";

export interface Rating {
  listing_id: string;
  verdict: Verdict;
  chips: Chip[];
  note: string | null;
  round: number;
  at: number;
}

// ---------------------------------------------------------------------------
// Batch picking output (engine -> tools)
// ---------------------------------------------------------------------------

export type Slot = "close" | "stretch";

export interface PickedHome {
  listing: Listing;
  slot: Slot;
  /** "Stretch: $35k over your max" etc. null for close matches that meet everything. */
  stretch_reason: string | null;
  /** "Why this one" line. */
  why: string;
  /** Rule ids / criteria this home misses (empty for clean close matches). */
  misses: string[];
}

export interface BatchResult {
  homes: PickedHome[];
  /** Unseen homes that pass every rule and hard criterion, after this batch. */
  pool_remaining: number;
  running_low: boolean;
}
