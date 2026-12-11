/**
 * Repliers listing JSON -> `Listing`.
 *
 * Only this file knows Repliers' listing shape. Everything is defensive: the Preview
 * sample data has plenty of nulls, and image-search responses omit fields unless the
 * `fields` param asks for them.
 */
import { regionFor } from "../regions.js";
import type { HomeType, Listing, ListingPhoto, QualityKey } from "../types.js";

export const CDN_BASE = "https://cdn.repliers.io/";

// ---------------------------------------------------------------------------
// Raw shape (only what we read)
// ---------------------------------------------------------------------------

type Num = number | string | null | undefined;

export interface RawQualityBlock {
  features?: Partial<Record<string, Num | string>>;
  overall?: Num | string;
}

export interface RawListing {
  mlsNumber: string;
  class?: string | null;
  listPrice?: Num;
  listDate?: string | null;
  daysOnMarket?: Num;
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
  /** Present on imageSearchItems responses: listing-level similarity (equals avgScore). */
  score?: Num;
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
 */
export function qualityFor(raw: RawListing): Record<QualityKey, number | null> {
  const q = raw.imageInsights?.summary?.quality?.quantitative;
  const f = q?.features ?? {};
  return {
    kitchen: toNum(f.kitchen),
    bathroom: toNum(f.bathroom),
    living: toNum(f.livingRoom),
    exterior: toNum(f.frontOfStructure) ?? toNum(f.backOfStructure),
    overall: toNum(q?.overall),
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
    home_type: homeTypeFor(propertyType, style),
    property_type_label: style && style !== "See Remarks" ? style : propertyType,
    list_date: listDate && Number.isFinite(Date.parse(listDate)) ? new Date(listDate).toISOString() : null,
    days_on_market: toNum(raw.daysOnMarket),
    quality: qualityFor(raw),
    photos: photosFor(raw),
    description: stripSampleData(toStr(d.description)),
    facts: factsFor(raw, sqft, price),
    image_score: toNum(raw.score),
  };
}
