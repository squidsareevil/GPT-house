/**
 * Feature catalog: every scored FeatureId with its label, kind, pill/summary wording and
 * the short phrase used in "why" lines. Also the chip -> weight-event table.
 *
 * Wording model: a weight leans toward or away from something.
 *   weight > 0 uses `more`, weight < 0 uses `less`.
 *   Lean.toward = true  -> pill "+ <Text>", summary "toward <text>"
 *   Lean.toward = false -> pill "− <Text>", summary "away from <text>"
 */
import {
  FEATURE_IDS,
  FLAG_ATTRS,
  type Chip,
  type FeatureId,
  type FlagAttr,
  type Listing,
  type QualityKey,
} from "../types.js";
import { fmtAcres, fmtBaths, fmtInt, fmtMoney, qualityWord } from "./format.js";

export type FeatureKind = "numeric" | "fixed-scale" | "flag" | "type";

export interface Lean {
  toward: boolean;
  /** Lower-case, plural where it reads naturally: "updated kitchens", "older homes". */
  text: string;
}

export interface FeatureInfo {
  id: FeatureId;
  /** Short title for the rail: "Kitchen quality", "Year built". */
  label: string;
  kind: FeatureKind;
  more: Lean;
  less: Lean;
  /** Lower-case fact about a listing for why-lines ("built 2016", "stone counters"); null if unknown. */
  describe: (l: Listing) => string | null;
}

const T = (text: string): Lean => ({ toward: true, text });
const A = (text: string): Lean => ({ toward: false, text });

// ---------------------------------------------------------------------------
// Raw values
// ---------------------------------------------------------------------------

export const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function pricePerSqft(l: Listing): number | null {
  const s = num(l.sqft);
  return s !== null && s > 0 && num(l.price) !== null ? l.price / s : null;
}

/** estimate_value / price; > 1 means listed below estimate. */
export function estimateRatio(l: Listing): number | null {
  const e = num(l.attrs?.estimate_value);
  return e !== null && e > 0 && l.price > 0 ? e / l.price : null;
}

/** Price cut as a fraction of original price (0 if none or unknown). */
export function priceCutFraction(l: Listing): number {
  const o = num(l.attrs?.original_price);
  if (o === null || o <= 0 || l.price >= o) return 0;
  return (o - l.price) / o;
}

export function daysOnMarket(l: Listing): number | null {
  return num(l.days_on_market) ?? num(l.attrs?.days_on_market);
}

export function flagValue(l: Listing, f: FlagAttr): boolean | null {
  const v = l.attrs?.[f];
  return typeof v === "boolean" ? v : null;
}

// ---------------------------------------------------------------------------
// Catalog
// ---------------------------------------------------------------------------

const QUALITY_ROOMS: Record<QualityKey, { label: string; room: string; plural: string; kept: string }> = {
  overall: { label: "Overall finish", room: "finishes", plural: "finishes", kept: "updated finishes" },
  kitchen: { label: "Kitchen quality", room: "kitchen", plural: "kitchens", kept: "updated kitchens" },
  bathroom: { label: "Bathroom quality", room: "bathrooms", plural: "bathrooms", kept: "updated bathrooms" },
  bedroom: { label: "Bedroom quality", room: "bedrooms", plural: "bedrooms", kept: "nicer bedrooms" },
  living: { label: "Living room quality", room: "living room", plural: "living rooms", kept: "nicer living rooms" },
  dining: { label: "Dining room quality", room: "dining room", plural: "dining rooms", kept: "nicer dining rooms" },
  exterior: { label: "Exterior quality", room: "exterior", plural: "exteriors", kept: "well-kept exteriors" },
};

function quality(key: QualityKey): Omit<FeatureInfo, "id"> {
  const r = QUALITY_ROOMS[key];
  return {
    label: r.label,
    kind: "fixed-scale",
    more: T(r.kept),
    less: T(`simpler ${r.plural}`),
    describe: (l) => {
      const v = num(l.quality?.[key]);
      return v === null ? null : `${r.room} ${qualityWord(v)}`;
    },
  };
}

const NUMERIC_INFO: Record<string, Omit<FeatureInfo, "id">> = {
  price: {
    label: "Price",
    kind: "numeric",
    more: T("pricier homes"),
    less: A("higher prices"),
    describe: (l) => (num(l.price) === null ? null : fmtMoney(l.price)),
  },
  price_per_sqft: {
    label: "Price per sq ft",
    kind: "numeric",
    more: T("higher $/sq ft"),
    less: T("better value per sq ft"),
    describe: (l) => {
      const v = pricePerSqft(l);
      return v === null ? null : `$${fmtInt(v)}/sq ft`;
    },
  },
  sqft: {
    label: "Size",
    kind: "numeric",
    more: T("bigger homes"),
    less: T("smaller homes"),
    describe: (l) => (num(l.sqft) === null ? null : `${fmtInt(l.sqft as number)} sq ft`),
  },
  beds: {
    label: "Bedrooms",
    kind: "fixed-scale",
    more: T("more bedrooms"),
    less: T("fewer bedrooms"),
    describe: (l) => (num(l.beds) === null ? null : `${fmtBaths(l.beds as number)} beds`),
  },
  baths: {
    label: "Bathrooms",
    kind: "fixed-scale",
    more: T("more bathrooms"),
    less: T("fewer bathrooms"),
    describe: (l) => (num(l.baths) === null ? null : `${fmtBaths(l.baths as number)} baths`),
  },
  half_baths: {
    label: "Half baths",
    kind: "fixed-scale",
    more: T("half baths"),
    less: A("half baths"),
    describe: (l) => {
      const v = num(l.attrs?.half_baths);
      return v === null ? null : v === 0 ? "no half bath" : v === 1 ? "a half bath" : `${v} half baths`;
    },
  },
  lot_size: {
    label: "Lot size",
    kind: "numeric",
    more: T("bigger lots"),
    less: T("smaller lots"),
    describe: (l) => (num(l.lot_acres) === null ? null : `${fmtAcres(l.lot_acres as number)}-acre lot`),
  },
  year_built: {
    label: "Year built",
    kind: "numeric",
    more: A("older homes"),
    less: T("older homes"),
    describe: (l) => (num(l.year_built) === null ? null : `built ${l.year_built}`),
  },
  q_overall: quality("overall"),
  q_kitchen: quality("kitchen"),
  q_bathroom: quality("bathroom"),
  q_bedroom: quality("bedroom"),
  q_living: quality("living"),
  q_dining: quality("dining"),
  q_exterior: quality("exterior"),
  stories: {
    label: "Stories",
    kind: "fixed-scale",
    more: T("multi-story homes"),
    less: T("single-story homes"),
    describe: (l) => {
      const v = num(l.attrs?.stories);
      return v === null ? null : v <= 1 ? "single story" : `${v} stories`;
    },
  },
  garage_spaces: {
    label: "Garage",
    kind: "fixed-scale",
    more: T("bigger garages"),
    less: T("smaller garages"),
    describe: (l) => {
      const v = num(l.attrs?.garage_spaces);
      return v === null ? null : v === 0 ? "no garage" : `${v}-car garage`;
    },
  },
  hoa_fee: {
    label: "HOA fee",
    kind: "numeric",
    more: T("higher HOA fees"),
    less: A("HOA fees"),
    describe: (l) => {
      const v = num(l.attrs?.hoa_fee);
      return v === null ? null : v === 0 ? "no HOA" : `$${fmtInt(v)}/mo HOA`;
    },
  },
  below_estimate: {
    label: "Price vs estimate",
    kind: "numeric",
    more: T("homes priced below estimate"),
    less: A("homes priced below estimate"),
    describe: (l) => {
      const r = estimateRatio(l);
      if (r === null) return null;
      const pct = Math.round((1 - 1 / r) * 100);
      return pct >= 2 ? `priced ${pct}% below estimate` : pct <= -2 ? `priced ${-pct}% above estimate` : "priced near estimate";
    },
  },
  price_cut: {
    label: "Price cut",
    kind: "numeric",
    more: T("price cuts"),
    less: A("price cuts"),
    describe: (l) => {
      const o = num(l.attrs?.original_price);
      return o !== null && o > l.price ? `price cut ${fmtMoney(o - l.price)}` : "no price cut";
    },
  },
  days_on_market: {
    label: "Days on market",
    kind: "numeric",
    more: T("homes on the market longer"),
    less: T("fresh listings"),
    describe: (l) => {
      const d = daysOnMarket(l);
      return d === null ? null : `${fmtInt(d)} days on market`;
    },
  },
};

const TYPE_INFO: Record<string, Omit<FeatureInfo, "id">> = Object.fromEntries(
  (
    [
      ["type_house", "house", "houses"],
      ["type_townhome", "townhome", "townhomes"],
      ["type_condo", "condo", "condos"],
    ] as const
  ).map(([id, one, many]) => [
    id,
    {
      label: `${one.charAt(0).toUpperCase()}${one.slice(1)}`,
      kind: "type" as const,
      more: T(many),
      less: A(many),
      describe: (l: Listing) => (l.home_type === null ? null : l.home_type === one ? `a ${one}` : `not a ${one}`),
    },
  ]),
);

interface FlagWords {
  /** Fact phrase when true. */
  text: string;
  /** Fact phrase when false (default "no <text>"). */
  absent?: string;
  /** Pill/summary noun (default text). */
  lean?: string;
}

const FLAG_WORDS: Record<FlagAttr, FlagWords> = {
  primary_on_main: { text: "primary bedroom on main", absent: "primary bedroom upstairs", lean: "primary on main" },
  private_pool: { text: "private pool" },
  covered_patio: { text: "covered patio" },
  porch: { text: "porch" },
  deck: { text: "deck" },
  floor_wood: { text: "wood floors" },
  floor_tile: { text: "tile floors" },
  floor_carpet: { text: "carpet" },
  floor_vinyl_laminate: { text: "vinyl or laminate floors" },
  stone_counters: { text: "stone counters" },
  center_island: { text: "kitchen island" },
  high_ceilings: { text: "high ceilings" },
  primary_walk_in_closet: { text: "walk-in closet" },
  primary_double_vanity: { text: "double vanity" },
  primary_walk_in_shower: { text: "walk-in shower" },
  fireplace: { text: "fireplace" },
  home_office: { text: "home office" },
  ext_brick: { text: "brick exterior" },
  ext_stone: { text: "stone exterior" },
  ext_hardiplank: { text: "fiber-cement siding" },
  ext_stucco: { text: "stucco exterior" },
  ext_wood: { text: "wood siding" },
  view_trees: { text: "tree views" },
  view_hill_country: { text: "Hill Country views" },
  view_city: { text: "city views" },
  view_water: { text: "water views" },
  lot_large_trees: { text: "large trees" },
  lot_greenbelt: { text: "greenbelt lot" },
  lot_cul_de_sac: { text: "cul-de-sac lot" },
  lot_corner: { text: "corner lot" },
  lot_private: { text: "private lot" },
  amen_pool: { text: "community pool" },
  amen_park_trails: { text: "parks and trails nearby", absent: "no parks or trails nearby", lean: "parks and trails" },
  amen_dog_park: { text: "dog park" },
  amen_gated: { text: "gated community", absent: "not gated", lean: "gated communities" },
  amen_gym: { text: "community gym" },
  kw_natural_light: { text: "natural light", absent: "little mention of light" },
  kw_open_floor_plan: { text: "open floor plan" },
  kw_remodeled: { text: "remodeled", absent: "not remodeled", lean: "remodeled homes" },
  kw_chefs_kitchen: { text: "chef's kitchen" },
  kw_new_construction: { text: "new construction", absent: "not new construction" },
  kw_original_character: { text: "original character" },
  kw_quiet_street: { text: "quiet street" },
  kw_walkable: { text: "walkable", absent: "not walkable", lean: "walkable areas" },
  kw_guest_house: { text: "guest house" },
  kw_game_media_room: { text: "game or media room" },
  kw_views: { text: "views" },
};

function flagInfo(f: FlagAttr): Omit<FeatureInfo, "id"> {
  const w = FLAG_WORDS[f];
  const lean = w.lean ?? w.text;
  return {
    label: `${w.text.charAt(0).toUpperCase()}${w.text.slice(1)}`,
    kind: "flag",
    more: T(lean),
    less: A(lean),
    describe: (l) => {
      const v = flagValue(l, f);
      return v === null ? null : v ? w.text : (w.absent ?? `no ${w.text}`);
    },
  };
}

export const FEATURE_CATALOG: Record<FeatureId, FeatureInfo> = Object.fromEntries(
  FEATURE_IDS.map((id) => {
    const base =
      NUMERIC_INFO[id] ?? TYPE_INFO[id] ?? ((FLAG_ATTRS as readonly string[]).includes(id) ? flagInfo(id as FlagAttr) : null);
    if (!base) throw new Error(`featureCatalog: no entry for ${id}`);
    return [id, { id, ...base }];
  }),
) as Record<FeatureId, FeatureInfo>;

// ---------------------------------------------------------------------------
// Neighborhood features
// ---------------------------------------------------------------------------

export const NEIGHBORHOOD_PREFIX = "neighborhood:";

export function isFeatureId(f: string): f is FeatureId {
  return Object.prototype.hasOwnProperty.call(FEATURE_CATALOG, f);
}

/** The neighborhood name of a "neighborhood:<Name>" feature, else null. */
export function neighborhoodOf(feature: string): string | null {
  if (!feature.startsWith(NEIGHBORHOOD_PREFIX)) return null;
  const name = feature.slice(NEIGHBORHOOD_PREFIX.length).trim();
  return name || null;
}

export function neighborhoodFeature(name: string): `neighborhood:${string}` {
  return `${NEIGHBORHOOD_PREFIX}${name.trim()}`;
}

/** Catalog label for any feature id, incl. neighborhoods ("Mueller"). */
export function featureLabel(feature: string): string {
  const n = neighborhoodOf(feature);
  if (n) return n;
  return isFeatureId(feature) ? FEATURE_CATALOG[feature].label : feature;
}

/** Which way a weight leans, in words. */
export function leanFor(feature: string, weight: number): Lean {
  const n = neighborhoodOf(feature);
  if (n) return { toward: weight > 0, text: n };
  if (!isFeatureId(feature)) return { toward: weight > 0, text: feature };
  const info = FEATURE_CATALOG[feature];
  return weight >= 0 ? info.more : info.less;
}

// ---------------------------------------------------------------------------
// Chips
// ---------------------------------------------------------------------------

/** "neighborhood" stands for neighborhood:<the rated home's neighborhood>. */
export interface ChipEventSpec {
  feature: FeatureId | "neighborhood";
  delta: number;
}

export const CHIP_EVENTS: Record<Chip, ChipEventSpec[]> = {
  "Great kitchen": [
    { feature: "q_kitchen", delta: 0.5 },
    { feature: "stone_counters", delta: 0.25 },
    { feature: "center_island", delta: 0.25 },
  ],
  "Dated kitchen": [
    { feature: "q_kitchen", delta: 0.5 },
    { feature: "kw_remodeled", delta: 0.25 },
  ],
  "Nice bathrooms": [
    { feature: "q_bathroom", delta: 0.5 },
    { feature: "primary_double_vanity", delta: 0.25 },
    { feature: "primary_walk_in_shower", delta: 0.25 },
  ],
  "Dated bathrooms": [
    { feature: "q_bathroom", delta: 0.5 },
    { feature: "kw_remodeled", delta: 0.25 },
  ],
  "Bright and airy": [
    { feature: "kw_natural_light", delta: 0.5 },
    { feature: "high_ceilings", delta: 0.25 },
  ],
  "Too dark": [
    { feature: "kw_natural_light", delta: 0.5 },
    { feature: "high_ceilings", delta: 0.25 },
  ],
  "Modern and updated": [
    { feature: "q_overall", delta: 0.5 },
    { feature: "year_built", delta: 0.25 },
    { feature: "kw_remodeled", delta: 0.25 },
  ],
  "Too old": [{ feature: "year_built", delta: 0.5 }],
  "Old-home charm": [
    { feature: "year_built", delta: -0.5 },
    { feature: "kw_original_character", delta: 0.5 },
  ],
  "Too plain": [
    { feature: "q_overall", delta: 0.5 },
    { feature: "stone_counters", delta: 0.25 },
    { feature: "kw_open_floor_plan", delta: 0.25 },
  ],
  "Love the yard": [
    { feature: "lot_size", delta: 0.5 },
    { feature: "lot_large_trees", delta: 0.25 },
  ],
  "Small or no yard": [{ feature: "lot_size", delta: 0.5 }],
  "Good size": [{ feature: "sqft", delta: 0.5 }],
  "Too small": [{ feature: "sqft", delta: 0.5 }],
  "Good value": [
    { feature: "price_per_sqft", delta: -0.5 },
    { feature: "below_estimate", delta: 0.25 },
  ],
  "Too pricey": [{ feature: "price", delta: -0.5 }],
  "Great location": [{ feature: "neighborhood", delta: 0.5 }],
  "Wrong area": [{ feature: "neighborhood", delta: -0.75 }],
};
