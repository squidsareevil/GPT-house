/**
 * Repliers listing JSON -> `Listing`.
 *
 * Only this file knows Repliers' listing shape. Everything is defensive: the Preview
 * sample data has plenty of nulls, and responses omit fields the `fields` param doesn't ask for.
 */
import { matchKeywords, mentionsFireplace, mentionsHighCeilings, mentionsHomeOffice } from "../engine/keywords.js";
import { regionFor } from "../regions.js";
import type { HomeType, Listing, ListingAttrs, ListingPhoto, QualityKey } from "../types.js";

export const CDN_BASE = "https://cdn.repliers.io/";

// ---------------------------------------------------------------------------
// Raw shape (only what we read)
// ---------------------------------------------------------------------------

type Num = number | string | null | undefined;

export interface RawQualityBlock {
  features?: Partial<Record<string, Num | string>>;
  overall?: Num | string;
}

export interface RawRoom {
  description?: string | null;
  level?: string | null;
  features?: string | null;
  features2?: string | null;
  features3?: string | null;
}

export interface RawListing {
  mlsNumber: string;
  class?: string | null;
  listPrice?: Num;
  listDate?: string | null;
  daysOnMarket?: Num;
  simpleDaysOnMarket?: Num;
  originalPrice?: Num;
  /** "New" (active) or "Sc" (active, under contract). */
  lastStatus?: string | null;
  estimate?: { value?: Num } | null;
  rooms?: RawRoom[] | null;
  nearby?: { amenities?: string[] | string | null } | null;
  address?: {
    streetNumber?: string | null;
    streetDirectionPrefix?: string | null;
    streetName?: string | null;
    streetSuffix?: string | null;
    streetDirection?: string | null;
    unitNumber?: string | null;
    city?: string | null;
    zip?: string | null;
    neighborhood?: string | null;
  } | null;
  map?: { latitude?: Num; longitude?: Num } | null;
  images?: string[] | null;
  details?: Record<string, unknown> | null;
  lot?: { acres?: Num; squareFeet?: Num; features?: string | null } | null;
  condominium?: { condoCorp?: string | null; fees?: { maintenance?: Num } | null } | null;
  imageInsights?: {
    summary?: { quality?: { qualitative?: RawQualityBlock; quantitative?: RawQualityBlock } };
    images?: { image?: string; classification?: { imageOf?: string | null } | null }[];
  } | null;
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

export function toNum(v: unknown): number | null {
  if (v == null || v === "") return null;
  const n = typeof v === "number" ? v : Number(String(v).replace(/[$,\s]/g, ""));
  return Number.isFinite(n) ? n : null;
}

function toStr(v: unknown): string | null {
  if (v == null) return null;
  const s = String(v).trim();
  return s === "" ? null : s;
}

/** Remove every "**** SAMPLE DATA ****" marker (any case / asterisk count) and tidy whitespace. */
export function stripSampleData(text: string | null | undefined): string {
  if (!text) return "";
  return text
    .replace(/\**\s*sample[\s_-]*data\s*\**/gi, " ")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const SMALL_WORDS = new Set(["of", "the", "at", "and", "on", "in", "by", "for", "a"]);
const ROMAN = /^(i|ii|iii|iv|v|vi|vii|viii|ix|x)$/i;

/** "PARKER STATION" -> "Parker Station"; "MIRABEL PARK PH 1 SEC 2C" -> "Mirabel Park Ph 1 Sec 2C". */
export function titleCase(s: string | null | undefined): string | null {
  const t = toStr(s);
  if (!t) return null;
  let first = true;
  return t
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[a-z0-9']+/g, (w) => {
      const isFirst = first;
      first = false;
      if (/^\d+(st|nd|rd|th)$/.test(w)) return w; // ordinals: "8th"
      if (/\d/.test(w) || ROMAN.test(w)) return w.toUpperCase(); // "2C", "III"
      if (!isFirst && SMALL_WORDS.has(w)) return w;
      return w[0].toUpperCase() + w.slice(1);
    });
}

/** "4408 Scottsdale Rd", "1200 W 6th St #305". */
export function formatAddress(a: RawListing["address"]): string {
  if (!a) return "";
  const word = (s: string | null | undefined) => {
    const t = toStr(s);
    if (!t) return null;
    // Directions stay upper-case (N, SW); everything else is title-cased.
    return /^[NSEW]{1,2}$/i.test(t) ? t.toUpperCase() : titleCase(t);
  };
  const parts = [
    toStr(a.streetNumber),
    word(a.streetDirectionPrefix),
    word(a.streetName),
    word(a.streetSuffix),
    word(a.streetDirection),
  ].filter(Boolean);
  const unit = toStr(a.unitNumber);
  return parts.join(" ") + (unit ? ` #${unit.replace(/^#/, "")}` : "");
}

// ---------------------------------------------------------------------------
// Home type
// ---------------------------------------------------------------------------

/**
 * details.style -> HomeType for `details.propertyType === "Residential"` only.
 * Values seen in Austin (both classes): Single Family Residence, Condominium, Townhouse,
 * Apartment (1), See Remarks, Mobile Home, Manufactured Home, plus non-living types under
 * other propertyTypes (Land/Lot, Residential Income/Duplex..Quadruplex, Commercial Sale, Farm).
 */
export const STYLE_TO_HOME_TYPE: Readonly<Record<string, HomeType>> = {
  "Single Family Residence": "house",
  Townhouse: "townhome",
  Condominium: "condo",
  Apartment: "condo",
};

/** Repliers `style` values to push down for each home type. */
export const HOME_TYPE_STYLES: Readonly<Record<HomeType, string[]>> = {
  house: ["Single Family Residence"],
  townhome: ["Townhouse"],
  condo: ["Condominium", "Apartment"],
};

/** The only propertyType we treat as a home to live in. */
export const LIVING_PROPERTY_TYPE = "Residential";

/**
 * null for anything we exclude: Land, Residential Income (duplex..quadruplex investment
 * listings), Commercial Sale, Farm, and Residential with style Mobile/Manufactured Home or
 * "See Remarks" (unknown type, can't honor a home-type filter).
 */
export function homeTypeFor(propertyType: unknown, style: unknown): HomeType | null {
  if (toStr(propertyType) !== LIVING_PROPERTY_TYPE) return null;
  const s = toStr(style);
  return (s && STYLE_TO_HOME_TYPE[s]) || null;
}

// ---------------------------------------------------------------------------
// Quality and photos
// ---------------------------------------------------------------------------

/**
 * Room quality on Repliers' 0..~6 quantitative scale.
 * exterior = frontOfStructure, else backOfStructure (front photos are what buyers judge).
 * overall 0 means Repliers had no photos to rate -> null.
 */
export function qualityFor(raw: RawListing): Record<QualityKey, number | null> {
  const q = raw.imageInsights?.summary?.quality?.quantitative;
  const f = q?.features ?? {};
  const overall = toNum(q?.overall);
  return {
    kitchen: toNum(f.kitchen),
    bathroom: toNum(f.bathroom),
    bedroom: toNum(f.bedroom),
    living: toNum(f.livingRoom),
    dining: toNum(f.diningRoom),
    exterior: toNum(f.frontOfStructure) ?? toNum(f.backOfStructure),
    overall: overall && overall > 0 ? overall : null, // 0 = no rated photos
  };
}

/**
 * Photos in MLS order, each labeled with imageInsights' room classification (matched by
 * path). The first "front of structure" photo is moved to the front so cards lead with
 * the house, not a random room.
 */
export function photosFor(raw: RawListing): ListingPhoto[] {
  const rooms = new Map<string, string>();
  for (const im of raw.imageInsights?.images ?? []) {
    const label = toStr(im.classification?.imageOf);
    if (im.image && label) rooms.set(im.image, label.toLowerCase());
  }
  const photos: ListingPhoto[] = (raw.images ?? [])
    .filter((p): p is string => typeof p === "string" && p.length > 0)
    .map((p) => ({ url: /^https?:\/\//.test(p) ? p : CDN_BASE + p.replace(/^\//, ""), room: rooms.get(p) ?? null }));
  const front = photos.findIndex((p) => p.room === "front of structure");
  if (front > 0) photos.unshift(...photos.splice(front, 1));
  return photos;
}

// ---------------------------------------------------------------------------
// Facts
// ---------------------------------------------------------------------------

function factsFor(raw: RawListing, sqft: number | null, price: number): Listing["facts"] {
  const d = raw.details ?? {};
  const s = (k: string) => toStr(d[k]);
  const n = (k: string) => toNum(d[k]);
  const pool = s("swimmingPool");
  const hoa = n("HOAFee") ?? toNum(raw.condominium?.fees?.maintenance);
  return {
    pool: pool && !/^none$/i.test(pool) ? pool : null,
    has_pool: pool ? (/^none$/i.test(pool) ? "no" : "yes") : null,
    garage_spaces: n("numGarageSpaces"),
    parking_spaces: n("numParkingSpaces"),
    hoa_fee_monthly: hoa,
    hoa_name: toStr(raw.condominium?.condoCorp),
    flooring: s("flooringType"),
    heating: s("heating"),
    cooling: s("airConditioning"),
    half_baths: n("numBathroomsHalf"),
    fireplaces: n("numFireplaces"),
    appliances: s("extras"),
    patio: s("patio"),
    view: s("viewType"),
    roof: s("roofMaterial"),
    foundation: s("foundationType"),
    exterior_construction: s("exteriorConstruction1"),
    sewer: s("sewer"),
    water: s("waterSource"),
    lot_sqft: toNum(raw.lot?.squareFeet),
    lot_features: toStr(raw.lot?.features),
    days_on_market: toNum(raw.daysOnMarket),
    price_per_sqft: sqft && sqft > 0 ? Math.round(price / sqft) : null,
    virtual_tour_url: s("virtualTourUrl"),
    listing_class: toStr(raw.class),
  };
}

// ---------------------------------------------------------------------------
// Scoring attrs (ListingAttrs)
// ---------------------------------------------------------------------------

/**
 * A Repliers comma list ("Covered, Patio, Deck") as a lower-case token set.
 *  - null: field missing/blank, or nothing but "See Remarks" (unknown)
 *  - empty set: "None"
 */
export function tokenSet(...values: unknown[]): Set<string> | null {
  const toks: string[] = [];
  let seen = false;
  for (const v of values) {
    const parts = Array.isArray(v) ? v : v == null ? [] : String(v).split(/[,\n\r]+/);
    for (const p of parts) {
      const t = String(p ?? "").trim().toLowerCase();
      if (!t) continue;
      seen = true;
      toks.push(t);
    }
  }
  if (!seen) return null;
  const known = toks.filter((t) => t !== "see remarks");
  if (known.length === 0) return null;
  return new Set(known.filter((t) => t !== "none"));
}

/** true if any of `wanted` is in `set`; null when the set is unknown. */
function has(set: Set<string> | null, ...wanted: string[]): boolean | null {
  if (!set) return null;
  return wanted.some((w) => set.has(w));
}

/** Canonical floor for rooms[].level ("Main" and "First" are the same floor). */
const LEVEL_FLOOR: Readonly<Record<string, string>> = {
  main: "1", first: "1", ground: "1", second: "2", upper: "2", third: "3", fourth: "4", lower: "0", basement: "0",
};

function roomTokens(r: RawRoom): Set<string> {
  return tokenSet(r.features, r.features2, r.features3) ?? new Set();
}

const isPrimary = (r: RawRoom) => /^(primary|master)\b/i.test(toStr(r.description) ?? "");

/** Rooms-derived attrs; all null when Repliers has no rooms[] for the listing. */
function roomAttrs(rooms: RawRoom[]) {
  if (rooms.length === 0) {
    return {
      stories: null, primary_on_main: null, stone_counters: null, center_island: null,
      primary_walk_in_closet: null, primary_double_vanity: null, primary_walk_in_shower: null,
      high_ceilings: false, fireplace: false, office_room: false,
    };
  }
  const floors = new Set<string>();
  for (const r of rooms) {
    const lv = toStr(r.level)?.toLowerCase();
    if (lv) floors.add(LEVEL_FLOOR[lv] ?? lv);
  }
  const all = new Set<string>();
  for (const r of rooms) for (const t of roomTokens(r)) all.add(t);
  const primaries = rooms.filter(isPrimary);
  const primaryToks = new Set<string>();
  for (const r of primaries) for (const t of roomTokens(r)) primaryToks.add(t);
  const primaryBeds = primaries.filter((r) => /bed/i.test(r.description ?? "") && toStr(r.level));
  const anyTok = (set: Set<string>, re: RegExp) => [...set].some((t) => re.test(t));
  const primaryHas = (re: RegExp) => (primaries.length ? anyTok(primaryToks, re) : null);

  return {
    stories: floors.size || null,
    primary_on_main: primaryBeds.length ? primaryBeds.some((r) => LEVEL_FLOOR[toStr(r.level)!.toLowerCase()] === "1") : null,
    stone_counters: anyTok(all, /\b(quartz|granite|stone|marble|silestone|quartzite) counters?\b/),
    center_island: anyTok(all, /\b(center|centre|kitchen) island\b/),
    primary_walk_in_closet: primaryHas(/\bwalk-?in closets?\b/),
    primary_double_vanity: primaryHas(/\bdouble vanit/),
    primary_walk_in_shower: primaryHas(/\bwalk-?in shower\b/),
    high_ceilings: anyTok(all, /\b(high|vaulted|cathedral) ceiling|^cathc$/),
    fireplace: anyTok(all, /\bfireplace/),
    office_room: rooms.some((r) => /^(office|study|library)\b/i.test(toStr(r.description) ?? "")),
  };
}

/** Raw scoring values (see FLAG_ATTRS / NUMERIC_ATTRS in types.ts for the rules). */
export function attrsFor(raw: RawListing, homeType: HomeType | null, description: string): ListingAttrs {
  const d = raw.details ?? {};
  const rooms = (raw.rooms ?? []).filter((r): r is RawRoom => !!r && typeof r === "object");
  const r = roomAttrs(rooms);
  const kw = matchKeywords(description);

  const pool = tokenSet(d.swimmingPool);
  const outdoor = tokenSet(d.patio, d.balcony);
  const floors = tokenSet(d.flooringType);
  const ext = tokenSet(d.exteriorConstruction1, d.exteriorConstruction2);
  const view = tokenSet(d.viewType);
  const lot = tokenSet(raw.lot?.features);
  const amen = tokenSet(raw.nearby?.amenities);
  const heating = tokenSet(d.heating);

  // A condo's swimmingPool is the building's pool, not a private one.
  const listedPool = pool ? pool.size > 0 : null;
  const privatePool = homeType === "condo" && listedPool ? false : listedPool;
  const amenPool = homeType === "condo" && listedPool ? true : has(amen, "pool");

  const fireplaces = toNum(d.numFireplaces);
  const photoOffice = (raw.imageInsights?.images ?? []).some((im) => /^office$/i.test(toStr(im.classification?.imageOf) ?? ""));

  const hoaRaw = toNum(d.HOAFee) ?? toNum(raw.condominium?.fees?.maintenance);
  const hoa = hoaRaw != null ? hoaRaw : homeType === "house" ? 0 : null;
  const dom = toNum(raw.simpleDaysOnMarket) ?? toNum(raw.daysOnMarket);

  return {
    primary_on_main: r.primary_on_main,
    private_pool: privatePool,
    covered_patio: has(outdoor, "covered", "screened", "awning(s)"),
    porch: has(outdoor, "porch", "front porch", "rear porch", "side porch", "wrap around"),
    deck: has(outdoor, "deck"),
    floor_wood: has(floors, "wood", "bamboo", "parquet"),
    floor_tile: has(floors, "tile", "stone", "marble", "slate", "terrazzo"),
    floor_carpet: has(floors, "carpet"),
    floor_vinyl_laminate: has(floors, "vinyl", "laminate", "linoleum"),
    stone_counters: r.stone_counters,
    center_island: r.center_island,
    high_ceilings: r.high_ceilings || mentionsHighCeilings(description),
    primary_walk_in_closet: r.primary_walk_in_closet,
    primary_double_vanity: r.primary_double_vanity,
    primary_walk_in_shower: r.primary_walk_in_shower,
    fireplace:
      (fireplaces ?? 0) > 0 || !!has(heating, "fireplace(s)", "fireplace insert") || r.fireplace || mentionsFireplace(description),
    home_office: photoOffice || r.office_room || mentionsHomeOffice(description),
    ext_brick: has(ext, "brick", "brick veneer"),
    ext_stone: has(ext, "stone", "stone veneer"),
    ext_hardiplank: has(ext, "hardiplank type", "cement siding"),
    ext_stucco: has(ext, "stucco", "synthetic stucco"),
    ext_wood: has(ext, "frame", "wood siding", "board & batten siding", "cedar", "clapboard", "shake siding"),
    view_trees: has(view, "trees/woods", "park/greenbelt"),
    view_hill_country: has(view, "hill country"),
    view_city: has(view, "city", "downtown", "skyline", "city lights"),
    view_water: has(view, "lake", "river", "creek/stream", "water", "pond", "marina", "canal"),
    lot_large_trees: has(lot, "trees-large (over 40 ft)", "trees-heavy", "many trees"),
    lot_greenbelt: has(lot, "greenbelt"),
    lot_cul_de_sac: has(lot, "cul-de-sac"),
    lot_corner: has(lot, "corner lot"),
    lot_private: has(lot, "private"),
    amen_pool: amenPool,
    amen_park_trails: has(amen, "park", "trail(s)"),
    amen_dog_park: has(amen, "dog park"),
    amen_gated: has(amen, "gated", "controlled access"),
    amen_gym: has(amen, "fitness center", "exercise room", "gym"),
    ...kw,
    half_baths: toNum(d.numBathroomsHalf) ?? 0,
    stories: r.stories,
    garage_spaces: toNum(d.numGarageSpaces),
    hoa_fee: hoa,
    estimate_value: toNum(raw.estimate?.value),
    original_price: toNum(raw.originalPrice),
    days_on_market: dom,
  };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

export function normalizeListing(raw: RawListing): Listing {
  const d = raw.details ?? {};
  const price = toNum(raw.listPrice) ?? 0;
  const sqft = toNum(d.sqft);
  const lat = toNum(raw.map?.latitude);
  const lng = toNum(raw.map?.longitude);
  const yearBuilt = toNum(d.yearBuilt);
  const propertyType = toStr(d.propertyType);
  const style = toStr(d.style);
  const listDate = toStr(raw.listDate);
  const homeType = homeTypeFor(propertyType, style);
  const description = stripSampleData(toStr(d.description));

  return {
    id: raw.mlsNumber,
    address: formatAddress(raw.address),
    city: titleCase(raw.address?.city) ?? "Austin",
    zip: toStr(raw.address?.zip),
    neighborhood: titleCase(raw.address?.neighborhood),
    lat,
    lng,
    region: regionFor(lat, lng),
    price,
    beds: toNum(d.numBedrooms),
    baths: toNum(d.numBathrooms),
    sqft: sqft && sqft > 0 ? sqft : null,
    year_built: yearBuilt && yearBuilt > 1700 ? yearBuilt : null,
    lot_acres: toNum(raw.lot?.acres),
    home_type: homeType,
    property_type_label: style && style !== "See Remarks" ? style : propertyType,
    list_date: listDate && Number.isFinite(Date.parse(listDate)) ? new Date(listDate).toISOString() : null,
    days_on_market: toNum(raw.daysOnMarket),
    quality: qualityFor(raw),
    photos: photosFor(raw),
    description,
    facts: factsFor(raw, sqft, price),
    attrs: attrsFor(raw, homeType, description),
    under_contract: toStr(raw.lastStatus)?.toLowerCase() === "sc",
  };
}
