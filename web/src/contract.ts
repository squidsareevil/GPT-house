/**
 * Widget-side types for the tool contract (docs/tool-contract.md, v2.x).
 * The server is the source of truth; these mirror what the widget reads.
 */

export const SUPPORTED_MAJOR = 2;

export type RegionId = "central" | "north" | "east" | "south" | "west";
export type HomeType = "house" | "townhome" | "condo";
export type Verdict = "like" | "pass";
export type View = "form" | "batch" | "list" | "saved" | "details";
export type Sort = "best" | "price_asc" | "price_desc" | "newest";

export interface Criteria {
  price_min?: number | null;
  price_max?: number | null;
  regions?: RegionId[];
  beds_min?: number | null;
  baths_min?: number | null;
  home_types?: HomeType[];
  notes?: string | null;
}

export type Strength = "slight" | "strong" | "very strong";

/** One learned soft preference. Never filters a home out; it shifts the ranking. */
export interface Weight {
  /** Feature id or "neighborhood:<Name>"; pass to update_preferences.reset. */
  feature: string;
  /** "Kitchen quality", "Mueller". */
  label: string;
  /** -3..3 */
  weight: number;
  direction: "more" | "less";
  strength: Strength;
  /** Newest first, up to 3. */
  reasons: string[];
}

export interface Pill {
  /** Feature id, pass to update_preferences.reset. */
  id: string;
  /** "+ Updated kitchens" / "− Older homes". */
  label: string;
  weight: number;
  strength: Strength;
}

export interface TopFactor {
  feature: string;
  /** "built 2016" */
  label: string;
  contribution: number;
}

export interface Photo {
  url: string;
  room: string | null;
}

export type QualityKey = "kitchen" | "bathroom" | "bedroom" | "living" | "dining" | "exterior" | "overall";

export interface HomeCard {
  listing_id: string;
  address: string;
  neighborhood: string | null;
  region: RegionId | null;
  lat: number | null;
  lng: number | null;
  price: number;
  beds: number | null;
  baths: number | null;
  sqft: number | null;
  year_built: number | null;
  lot_acres: number | null;
  home_type: HomeType | null;
  list_date: string | null;
  days_on_market: number | null;
  photos: Photo[];
  quality: Record<QualityKey, number | null>;
  description: string;
  slot: "close" | "stretch" | null;
  stretch_reason: string | null;
  why: string | null;
  /** Up to 3, best first. */
  top_factors: TopFactor[];
  /** Never in batches; badged in the list. */
  under_contract: boolean;
  rating: Verdict | null;
  chips: string[];
  note: string | null;
  rated_round: number | null;
  badge: "saved" | "passed" | "seen" | null;
  /** List view only. */
  score?: number;
}

export interface HomeDetails extends HomeCard {
  property_type_label: string | null;
  facts: Record<string, string | number | boolean | null>;
  /** Raw scoring attributes (flags, half baths, stories...). */
  attrs?: Record<string, unknown>;
  /** Standardized 0..1 feature values; missing = unknown. */
  features?: Record<string, number>;
}

/** Fields every view except `details` carries. */
export interface Common {
  contract_version: string;
  view: View;
  search_id: string | null;
  round: number;
  criteria: Criteria;
  learned: Weight[];
  pills: Pill[];
  learned_summary: string;
  saved_count: number;
  chip_options: { like: string[]; pass: string[] };
}

export interface MapData {
  viewBox: [number, number, number, number];
  regions: { id: RegionId; label: string; polygon: [number, number][]; centroid: [number, number] }[];
}

export interface FormOutput extends Common {
  view: "form";
  map?: MapData;
  price_bounds?: { min: number; max: number; step: number };
  notes_hint?: string;
  previous_search_id?: string | null;
  error?: string | null;
}

export interface BatchOutput extends Common {
  view: "batch";
  homes: HomeCard[];
  pool_remaining: number;
  running_low: boolean;
  low_pool_message: string | null;
  notes: string | null;
  /** start_search with defer_batch: no homes yet, batch 1 comes from next_batch. */
  waiting_for_model?: true;
}

export interface ListOutput extends Common {
  view: "list";
  homes: HomeCard[];
  sort: Sort;
  page: number;
  page_size: number;
  total: number;
  has_more: boolean;
}

export interface SavedOutput extends Common {
  view: "saved";
  homes: HomeCard[];
}

export interface DetailsOutput {
  contract_version: string;
  view: "details";
  home: HomeDetails;
}

/** record_feedback / update_preferences: common fields only (plus ok, home, criteria_changed). */
export interface StateUpdate extends Common {
  ok: true;
  home?: HomeCard;
  criteria_changed?: boolean;
}

export interface ErrorOutput {
  view: View | "error";
  error: string;
}

export type ScreenOutput = FormOutput | BatchOutput | ListOutput | SavedOutput;
export type ToolOutput = ScreenOutput | DetailsOutput | ErrorOutput;

export const isError = (o: unknown): o is ErrorOutput =>
  !!o && typeof o === "object" && typeof (o as ErrorOutput).error === "string" && !(o as Common).contract_version;
