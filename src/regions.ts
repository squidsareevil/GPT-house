/**
 * Five hand-drawn Austin regions.
 *
 * Polygons are rough rings of [lng, lat] (GeoJSON order) that follow the major roads named
 * below and share vertices along common edges so they tile the city with no gaps between
 * them. The outer edge is a loose hull around the City of Austin; a few suburbs inside the
 * hull (e.g. Wells Branch, Rollingwood) are tolerated because the provider also filters by
 * city=Austin. Coordinates are approximate (~200 m); this is a picker, not a survey.
 *
 *   central: MoPac (W), Airport Blvd (E), 45th St (N), Lady Bird Lake (S)
 *   north:   north of 45th St (west of I-35) / US-290 E (east of I-35), east of Loop 360
 *   east:    east of I-35 / Airport Blvd, between US-290 E and SH-71
 *   south:   south of Lady Bird Lake, east of MoPac; south of SH-71 east of I-35; incl. Oak Hill / Circle C
 *   west:    west of MoPac and Loop 360: Tarrytown, Westlake, Barton Creek, Lake Austin
 */
import type { RegionId } from "./types.js";

export type LngLat = [number, number];

export interface Region {
  id: RegionId;
  label: string;
  /** Closed ring (first point repeated last), [lng, lat]. */
  polygon: LngLat[];
  neighbors: RegionId[];
}

// --- Shared boundary vertices ------------------------------------------------------------

// MoPac, north to south
const MOPAC_45TH: LngLat = [-97.752, 30.315];
const MOPAC_35TH: LngLat = [-97.757, 30.3];
const MOPAC_ENFIELD: LngLat = [-97.763, 30.283];
const MOPAC_RIVER: LngLat = [-97.772, 30.268];
const MOPAC_BARTON: LngLat = [-97.785, 30.25];
const MOPAC_360: LngLat = [-97.797, 30.236]; // MoPac / Loop 360 / US-290 W interchange

// Lady Bird Lake, west to east (from MoPac to I-35 and Longhorn Dam)
const LAKE_LAMAR: LngLat = [-97.758, 30.265];
const LAKE_CONGRESS: LngLat = [-97.745, 30.261];
const I35_RIVER: LngLat = [-97.734, 30.25];
const LONGHORN_DAM: LngLat = [-97.715, 30.25];

// Airport Blvd, south to north (central's east edge)
const AIRPORT_7TH: LngLat = [-97.705, 30.27];
const AIRPORT_MLK: LngLat = [-97.71, 30.285];
const AIRPORT_38TH: LngLat = [-97.713, 30.3];
const I35_45TH: LngLat = [-97.716, 30.307];

// I-35 north of 45th to US-290 E, then US-290 E eastward
const I35_290: LngLat = [-97.703, 30.322];
const US290_A: LngLat = [-97.68, 30.326];
const US290_B: LngLat = [-97.65, 30.331];
const US290_C: LngLat = [-97.62, 30.336];
const US290_EAST: LngLat = [-97.55, 30.35];

// I-35 south of the river to SH-71 / Ben White, then SH-71 eastward
const I35_OLTORF: LngLat = [-97.745, 30.235];
const I35_71: LngLat = [-97.757, 30.218];
const SH71_A: LngLat = [-97.73, 30.218];
const SH71_B: LngLat = [-97.7, 30.215];
const SH71_AIRPORT: LngLat = [-97.67, 30.212];
const SH71_C: LngLat = [-97.63, 30.205];
const SH71_EAST: LngLat = [-97.55, 30.195];

// Loop 360, south (Westlake) to north (US-183), and the west/north split line
const L360_WESTLAKE: LngLat = [-97.785, 30.33];
const L360_BRIDGE: LngLat = [-97.792, 30.35];
const L360_A: LngLat = [-97.775, 30.37];
const L360_B: LngLat = [-97.757, 30.39];
const L360_183: LngLat = [-97.748, 30.405];
const NW_SPLIT: LngLat = [-97.8, 30.41];
const FAR_WEST_NORTH: LngLat = [-97.96, 30.41];

// US-290 W / SH-71 W (west/south split), east to west
const US290W_A: LngLat = [-97.82, 30.234];
const US290W_OAKHILL: LngLat = [-97.86, 30.235];
const FAR_WEST_SOUTH: LngLat = [-97.96, 30.232];

// --- Polygons ----------------------------------------------------------------------------

const close = (ring: LngLat[]): LngLat[] => [...ring, ring[0]];

const CENTRAL = close([
  MOPAC_45TH,
  I35_45TH,
  AIRPORT_38TH,
  AIRPORT_MLK,
  AIRPORT_7TH,
  LONGHORN_DAM,
  I35_RIVER,
  LAKE_CONGRESS,
  LAKE_LAMAR,
  MOPAC_RIVER,
  MOPAC_ENFIELD,
  MOPAC_35TH,
]);

const NORTH = close([
  MOPAC_45TH,
  L360_WESTLAKE,
  L360_BRIDGE,
  L360_A,
  L360_B,
  L360_183,
  NW_SPLIT,
  FAR_WEST_NORTH,
  [-97.96, 30.46],
  [-97.88, 30.53],
  [-97.75, 30.55],
  [-97.6, 30.53],
  [-97.55, 30.45],
  US290_EAST,
  US290_C,
  US290_B,
  US290_A,
  I35_290,
  I35_45TH,
]);

const EAST = close([
  I35_45TH,
  I35_290,
  US290_A,
  US290_B,
  US290_C,
  US290_EAST,
  [-97.53, 30.27],
  SH71_EAST,
  SH71_C,
  SH71_AIRPORT,
  SH71_B,
  SH71_A,
  I35_71,
  I35_OLTORF,
  I35_RIVER,
  LONGHORN_DAM,
  AIRPORT_7TH,
  AIRPORT_MLK,
  AIRPORT_38TH,
]);

const SOUTH = close([
  MOPAC_RIVER,
  LAKE_LAMAR,
  LAKE_CONGRESS,
  I35_RIVER,
  I35_OLTORF,
  I35_71,
  SH71_A,
  SH71_B,
  SH71_AIRPORT,
  SH71_C,
  SH71_EAST,
  [-97.56, 30.12],
  [-97.66, 30.06],
  [-97.8, 30.1],
  [-97.9, 30.14],
  [-97.96, 30.17],
  FAR_WEST_SOUTH,
  US290W_OAKHILL,
  US290W_A,
  MOPAC_360,
  MOPAC_BARTON,
]);

const WEST = close([
  MOPAC_45TH,
  MOPAC_35TH,
  MOPAC_ENFIELD,
  MOPAC_RIVER,
  MOPAC_BARTON,
  MOPAC_360,
  US290W_A,
  US290W_OAKHILL,
  FAR_WEST_SOUTH,
  FAR_WEST_NORTH,
  NW_SPLIT,
  L360_183,
  L360_B,
  L360_A,
  L360_BRIDGE,
  L360_WESTLAKE,
]);

export const REGIONS: readonly Region[] = [
  { id: "central", label: "Central", polygon: CENTRAL, neighbors: ["north", "east", "south", "west"] },
  { id: "north", label: "North", polygon: NORTH, neighbors: ["central", "east", "west"] },
  { id: "east", label: "East", polygon: EAST, neighbors: ["north", "central", "south"] },
  { id: "south", label: "South", polygon: SOUTH, neighbors: ["central", "east", "west"] },
  { id: "west", label: "West", polygon: WEST, neighbors: ["central", "north", "south"] },
];

const BY_ID = new Map(REGIONS.map((r) => [r.id, r]));

export function getRegion(id: RegionId): Region {
  const r = BY_ID.get(id);
  if (!r) throw new Error(`Unknown region: ${id}`);
  return r;
}

/** Adjacency map: region -> regions sharing a border. */
export const REGION_ADJACENCY = Object.fromEntries(REGIONS.map((r) => [r.id, r.neighbors])) as unknown as Readonly<
  Record<RegionId, readonly RegionId[]>
>;

/** Ray-casting point-in-polygon test. Ring is [lng, lat]. */
export function pointInPolygon(lng: number, lat: number, ring: readonly LngLat[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Region containing (lat, lng), or null if outside all five. First match wins on shared edges. */
export function regionFor(lat: number | null | undefined, lng: number | null | undefined): RegionId | null {
  if (lat == null || lng == null || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  for (const r of REGIONS) if (pointInPolygon(lng, lat, r.polygon)) return r.id;
  return null;
}

/** Bounding box of all regions: [minLng, minLat, maxLng, maxLat]. */
export function regionsBounds(): [number, number, number, number] {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const r of REGIONS)
    for (const [x, y] of r.polygon) {
      minX = Math.min(minX, x); minY = Math.min(minY, y);
      maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
    }
  return [minX, minY, maxX, maxY];
}

/**
 * Widget-friendly export: id, label, the [lng, lat] ring, plus a centroid for the label.
 * `viewBox` is the shared bounding box so the widget can project with
 * x = (lng - minLng) / (maxLng - minLng), y = (maxLat - lat) / (maxLat - minLat).
 */
export function regionsForWidget(): {
  viewBox: [number, number, number, number];
  regions: { id: RegionId; label: string; polygon: LngLat[]; centroid: LngLat }[];
} {
  return {
    viewBox: regionsBounds(),
    regions: REGIONS.map((r) => {
      const pts = r.polygon.slice(0, -1);
      const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
      const cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
      return { id: r.id, label: r.label, polygon: r.polygon.map((p) => [p[0], p[1]] as LngLat), centroid: [cx, cy] };
    }),
  };
}
