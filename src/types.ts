/**
 * Shared types for the Austin home finder.
 *
 * Three layers, each with its own types:
 *   1. Provider layer  (src/provider)  -> `Listing`, `ListingQuery`, `ListingPage`
 *      Only this layer knows about Repliers. Everything above it sees `Listing`.
 *   2. Engine layer    (src/engine)    -> `Criteria`, `WeightEvent`/`Weight`, scoring and batch picking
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
  /** The free-text box. Not scored directly; the model turns it into weight events. */
  notes?: string | null;
}

// ---------------------------------------------------------------------------
// Normalized listing (provider output)
// ---------------------------------------------------------------------------

/** Room-quality scale used everywhere: Repliers' quantitative score, 0 (poor) to ~6 (excellent). */
export type QualityKey = "kitchen" | "bathroom" | "bedroom" | "living" | "dining" | "exterior" | "overall";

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
  /** Raw values for the scoring features beyond the top-level fields (see ListingAttrs). */
  attrs: ListingAttrs;
  /** lastStatus "Sc": active but under contract. Left out of rounds, badged in the list. */
  under_contract: boolean;
}

// ---------------------------------------------------------------------------
// Scoring attributes (raw, before standardization)
// ---------------------------------------------------------------------------

/**
 * Boolean attributes. true/false when the listing says so; null when the source field is
 * missing or ambiguous ("See Remarks"). Text-derived flags (fireplace, home_office,
 * high_ceilings, kw_*) are false when the phrase is absent: a blank means "no" there.
 */
export const FLAG_ATTRS = [
  "primary_on_main",
  "private_pool",
  "covered_patio",
  "porch",
  "deck",
  "floor_wood",
  "floor_tile",
  "floor_carpet",
  "floor_vinyl_laminate",
  "stone_counters",
  "center_island",
  "high_ceilings",
  "primary_walk_in_closet",
  "primary_double_vanity",
  "primary_walk_in_shower",
  "fireplace",
  "home_office",
  "ext_brick",
  "ext_stone",
  "ext_hardiplank",
  "ext_stucco",
  "ext_wood",
  "view_trees",
  "view_hill_country",
  "view_city",
  "view_water",
  "lot_large_trees",
  "lot_greenbelt",
  "lot_cul_de_sac",
  "lot_corner",
  "lot_private",
  "amen_pool",
  "amen_park_trails",
  "amen_dog_park",
  "amen_gated",
  "amen_gym",
  // description keyword flags (src/engine/keywords.ts)
  "kw_natural_light",
  "kw_open_floor_plan",
  "kw_remodeled",
  "kw_chefs_kitchen",
  "kw_new_construction",
  "kw_original_character",
  "kw_quiet_street",
  "kw_walkable",
  "kw_guest_house",
  "kw_game_media_room",
  "kw_views",
] as const;
export type FlagAttr = (typeof FLAG_ATTRS)[number];

/** Numeric attributes not already on Listing (price, sqft, beds, baths, year_built, lot_acres, quality). */
export const NUMERIC_ATTRS = [
  "half_baths", // blank = 0
  "stories", // distinct rooms[].level count, null when rooms empty
  "garage_spaces",
  "hoa_fee", // monthly; blank on a house = 0, blank on a condo/townhome = null
  "estimate_value",
  "original_price",
  "days_on_market",
] as const;
export type NumericAttr = (typeof NUMERIC_ATTRS)[number];

export type ListingAttrs = Partial<Record<FlagAttr, boolean | null>> & Partial<Record<NumericAttr, number | null>>;

// ---------------------------------------------------------------------------
// Weights (soft preferences)
// ---------------------------------------------------------------------------

/** Standardized feature ids the engine scores (0..1 each). Catalog: src/engine/featureCatalog.ts. */
export const NUMERIC_FEATURES = [
  "price",
  "price_per_sqft",
  "sqft",
  "beds",
  "baths",
  "half_baths",
  "lot_size",
  "year_built",
  "q_overall",
  "q_kitchen",
  "q_bathroom",
  "q_bedroom",
  "q_living",
  "q_dining",
  "q_exterior",
  "stories",
  "garage_spaces",
  "hoa_fee",
  "below_estimate",
  "price_cut",
  "days_on_market",
] as const;
export const TYPE_FEATURES = ["type_house", "type_townhome", "type_condo"] as const;
export const FEATURE_IDS = [...NUMERIC_FEATURES, ...TYPE_FEATURES, ...FLAG_ATTRS] as const;
export type FeatureId = (typeof FEATURE_IDS)[number];

/** One change to the weights. Weights are the sum of events (with diminishing returns), clamped to ±3. */
export interface WeightEvent {
  id: string;
  /** A feature id, or "neighborhood:<Name>" for location bonuses/penalties. */
  feature: FeatureId | `neighborhood:${string}`;
  /** Requested change before diminishing returns: 0.25 mild, 0.5 normal, 1.0 strong; chips 0.5 / 0.25. */
  delta: number;
  reason: string;
  source: "chip" | "text" | "implicit" | "user";
  chip?: string | null;
  from_listing_id?: string | null;
  created_at: number;
}

/** A current weight, for the strip and rail. */
export interface Weight {
  feature: string;
  label: string;
  weight: number; // -3..3
  direction: "more" | "less";
  strength: "slight" | "strong" | "very strong";
  reasons: string[]; // newest first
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
  /** Neighborhoods to exclude (server-side filter if Repliers can't). */
  exclude_neighborhoods?: string[];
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

/** One reason a home scored well: a feature's contribution w × (x − 0.5). */
export interface TopFactor {
  /** Feature id or "neighborhood:<Name>". */
  feature: string;
  /** Short fact for the why-line: "kitchen above average", "built 2016", "in Mueller". */
  label: string;
  contribution: number;
}

export interface PickedHome {
  listing: Listing;
  slot: Slot;
  /** "Stretch: $35k over your max" etc. null for close matches that meet everything. */
  stretch_reason: string | null;
  /** "Why this one" line. */
  why: string;
  /** Hard criteria this home bends ("criteria:price_over"...); empty for clean close matches. */
  misses: string[];
  /** Up to 3 largest positive score contributions, best first. */
  top_factors: TopFactor[];
}

export interface BatchResult {
  homes: PickedHome[];
  /** Unseen, available homes meeting every hard criterion, after this batch. */
  pool_remaining: number;
  running_low: boolean;
}
