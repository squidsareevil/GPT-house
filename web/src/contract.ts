/**
 * Widget-side types for the tool contract (docs/tool-contract.md, v1.x).
 * The server is the source of truth; these mirror what the widget reads.
 */

export const SUPPORTED_MAJOR = 1;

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

export interface Rule {
  id: string;
  label: string;
  attribute: string;
  op: string;
  value?: number | string | null;
  source: "chip" | "text" | "user";
  chip?: string | null;
  from_listing_id?: string | null;
  created_at: number;
}

export interface Pill {
  id: string;
  label: string;
  kind: "rule" | "note";
  tone: Verdict | null;
}

export interface Photo {
  url: string;
  room: string | null;
}

export type QualityKey = "kitchen" | "bathroom" | "living" | "exterior" | "overall";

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
  rating: Verdict | null;
  chips: string[];
  note: string | null;
  rated_round: number | null;
  badge: "saved" | "passed" | "seen" | null;
  /** List view only. */
  matches_preferences?: boolean;
  score?: number;
}

export interface HomeDetails extends HomeCard {
  property_type_label: string | null;
  facts: Record<string, string | number | boolean | null>;
}

/** Fields every view except `details` carries. */
export interface Common {
  contract_version: string;
  view: View;
  search_id: string | null;
  round: number;
  criteria: Criteria;
  learned: Rule[];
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
