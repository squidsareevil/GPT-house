/**
 * FixtureProvider: an offline ListingProvider with ~160 synthetic Austin listings.
 *
 * Used by scripts/dev-widget.ts so the widget can be developed without a Repliers key or
 * network access to cdn.repliers.io. Everything is deterministic (seeded PRNG), so the same
 * search returns the same homes on every run.
 *
 *  - 32 homes per region (central/north/east/south/west), placed around real neighborhoods
 *    and checked against the app's own region polygons (src/regions.ts) so `region` agrees
 *    with what the map shows.
 *  - Price follows sqft x a region price-per-sqft, nudged by age and finish quality.
 *  - Photos are small inline SVG illustrations (data: URIs, 16:10), one per room label the
 *    real provider produces ("front of structure", "kitchen", ...).
 *  - `attrs` follow the share of each flag in the real Austin pool (Dec 2026 dump), nudged
 *    by home type, age and lot; descriptions are written from the kw_* / text flags and the
 *    kw_* attrs are then read back with matchKeywords(), so the two always agree.
 *  - ~15% are under contract (lastStatus "Sc" on Repliers).
 */
import { matchKeywords, mentionsFireplace, mentionsHighCeilings, mentionsHomeOffice } from "../src/engine/keywords.js";
import type { ListingProvider } from "../src/provider/ListingProvider.js";
import { regionFor, getRegion, pointInPolygon } from "../src/regions.js";
import type { FlagAttr, HomeType, Listing, ListingAttrs, ListingPage, ListingPhoto, ListingQuery, QualityKey, RegionId } from "../src/types.js";
import { HOME_TYPES, REGION_IDS } from "../src/types.js";

// ---------------------------------------------------------------------------
// Seeded PRNG (mulberry32) and small helpers
// ---------------------------------------------------------------------------

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rand = mulberry32(20261211);
const between = (lo: number, hi: number) => lo + rand() * (hi - lo);
const int = (lo: number, hi: number) => Math.floor(between(lo, hi + 1));
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)];
const chance = (p: number) => rand() < p;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const round1 = (v: number) => Math.round(v * 10) / 10;
/** Roughly normal, mean 0, sd 1 (sum of uniforms). */
const gauss = () => rand() + rand() + rand() + rand() - 2;

// ---------------------------------------------------------------------------
// Neighborhoods per region: approximate center, typical build era, zip
// ---------------------------------------------------------------------------

interface Hood {
  name: string;
  lat: number;
  lng: number;
  era: [number, number];
  zip: string;
}

const HOODS: Record<RegionId, Hood[]> = {
  central: [
    { name: "Hyde Park", lat: 30.305, lng: -97.729, era: [1925, 1955], zip: "78751" },
    { name: "North University", lat: 30.296, lng: -97.736, era: [1925, 1970], zip: "78705" },
    { name: "Rosedale", lat: 30.308, lng: -97.744, era: [1935, 1965], zip: "78756" },
    { name: "Clarksville", lat: 30.281, lng: -97.756, era: [1925, 1960], zip: "78703" },
    { name: "Downtown", lat: 30.27, lng: -97.743, era: [2000, 2024], zip: "78701" },
    { name: "Bryker Woods", lat: 30.299, lng: -97.752, era: [1930, 1955], zip: "78703" },
  ],
  north: [
    { name: "Crestview", lat: 30.345, lng: -97.733, era: [1950, 1965], zip: "78757" },
    { name: "Allandale", lat: 30.338, lng: -97.748, era: [1955, 1975], zip: "78757" },
    { name: "Brentwood", lat: 30.33, lng: -97.727, era: [1945, 1965], zip: "78757" },
    { name: "North Loop", lat: 30.318, lng: -97.722, era: [1935, 1960], zip: "78751" },
    { name: "Wooten", lat: 30.364, lng: -97.722, era: [1960, 1980], zip: "78758" },
    { name: "Milwood", lat: 30.425, lng: -97.725, era: [1980, 2000], zip: "78727" },
  ],
  east: [
    { name: "Mueller", lat: 30.298, lng: -97.703, era: [2008, 2025], zip: "78723" },
    { name: "Holly", lat: 30.256, lng: -97.722, era: [1930, 1965], zip: "78702" },
    { name: "Govalle", lat: 30.262, lng: -97.698, era: [1940, 1975], zip: "78702" },
    { name: "Chestnut", lat: 30.278, lng: -97.712, era: [1930, 1960], zip: "78722" },
    { name: "Windsor Park", lat: 30.312, lng: -97.69, era: [1955, 1970], zip: "78723" },
    { name: "Montopolis", lat: 30.235, lng: -97.69, era: [1960, 2010], zip: "78741" },
  ],
  south: [
    { name: "Travis Heights", lat: 30.245, lng: -97.743, era: [1925, 1960], zip: "78704" },
    { name: "Bouldin Creek", lat: 30.252, lng: -97.756, era: [1925, 1955], zip: "78704" },
    { name: "Zilker", lat: 30.257, lng: -97.768, era: [1935, 1965], zip: "78704" },
    { name: "Galindo", lat: 30.232, lng: -97.765, era: [1950, 1975], zip: "78704" },
    { name: "St. Elmo", lat: 30.212, lng: -97.758, era: [1960, 2020], zip: "78745" },
    { name: "Circle C Ranch", lat: 30.195, lng: -97.885, era: [1990, 2010], zip: "78739" },
  ],
  west: [
    { name: "Tarrytown", lat: 30.295, lng: -97.772, era: [1935, 1970], zip: "78703" },
    { name: "Westlake Hills", lat: 30.29, lng: -97.81, era: [1965, 2000], zip: "78746" },
    { name: "Rob Roy", lat: 30.305, lng: -97.83, era: [1985, 2010], zip: "78746" },
    { name: "Barton Creek", lat: 30.27, lng: -97.85, era: [1985, 2015], zip: "78735" },
    { name: "Lake Austin", lat: 30.33, lng: -97.8, era: [1960, 2005], zip: "78731" },
  ],
};

/** Price per sqft by region (2026-ish Austin, rough). */
const REGION_PPSF: Record<RegionId, number> = { west: 520, central: 480, south: 400, east: 360, north: 300 };

const STREETS = [
  "Avenue F", "Duval St", "Speedway", "Elm St", "Shoal Creek Blvd", "Woodrow Ave", "Burnet Rd", "Arroyo Seco",
  "Payne Ave", "Pecan Grove Rd", "Cherrywood Rd", "Manor Rd", "Haskell St", "Santa Rita St", "Alamo St",
  "Live Oak St", "Kenwood Ave", "Eastside Dr", "Gibson St", "Annie St", "Bluebonnet Ln", "Oltorf St",
  "Windsor Rd", "Exposition Blvd", "Mount Bonnell Rd", "Bee Cave Rd", "Westlake Dr", "Red Bud Trl",
  "Escarpment Blvd", "Slaughter Ln", "Aldrich St", "Berkman Dr", "Wilshire Blvd", "Cameron Rd",
  "Rockwood Ln", "Barton Hills Dr", "Thornton Rd", "Hether St", "Ramble Ln", "Peach Tree St",
];

// ---------------------------------------------------------------------------
// Photo illustrations (inline SVG, 320x200 = 16:10)
// ---------------------------------------------------------------------------

const svgUri = (body: string, bg: string) =>
  "data:image/svg+xml;utf8," +
  encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200"><rect width="320" height="200" fill="${bg}"/>${body}</svg>`);

/** HSL helper; `l` in 0..100. */
const hsl = (h: number, s: number, l: number) => `hsl(${Math.round(h)},${Math.round(s)}%,${Math.round(l)}%)`;

interface Look {
  /** 0..1, lighter walls and bigger windows. */
  bright: number;
  /** 1..6, finish quality (dated wood vs. crisp white). */
  q: number;
  bodyHue: number;
  accentHue: number;
  type: HomeType;
  pool: boolean;
}

function wall(look: Look): string {
  return hsl(look.accentHue, 18, 62 + look.bright * 30);
}

function front(look: Look): string {
  const body = hsl(look.bodyHue, 35, 72);
  const roof = hsl(look.bodyHue, 25, 32);
  const trim = "#fbfaf6";
  const sky = `<defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#9cc9ee"/><stop offset="1" stop-color="#e3f1fb"/></linearGradient></defs><rect width="320" height="200" fill="url(#s)"/>`;
  const ground = `<rect y="160" width="320" height="40" fill="#8fbf6a"/><rect x="150" y="160" width="22" height="40" fill="#d9d2c3"/>`;
  const tree = `<rect x="268" y="112" width="8" height="50" fill="#6b4f3a"/><circle cx="272" cy="104" r="28" fill="#5d9a4a"/>`;
  if (look.type === "condo") {
    let win = "";
    for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) win += `<rect x="${102 + c * 30}" y="${46 + r * 28}" width="18" height="16" fill="#cfe6f5"/>`;
    return svgUri(`${sky}${ground}<rect x="90" y="30" width="134" height="132" fill="${body}"/><rect x="86" y="24" width="142" height="8" fill="${roof}"/>${win}<rect x="146" y="140" width="22" height="22" fill="${roof}"/>${tree}`, "#9cc9ee");
  }
  if (look.type === "townhome") {
    let units = "";
    for (let i = 0; i < 3; i++) {
      const x = 46 + i * 70;
      const c = hsl(look.bodyHue + i * 18, 30, 70 + i * 4);
      units += `<rect x="${x}" y="70" width="70" height="92" fill="${c}"/><polygon points="${x},70 ${x + 35},44 ${x + 70},70" fill="${roof}"/><rect x="${x + 26}" y="128" width="18" height="34" fill="${roof}"/><rect x="${x + 12}" y="84" width="18" height="18" fill="#cfe6f5" stroke="${trim}" stroke-width="3"/><rect x="${x + 40}" y="84" width="18" height="18" fill="#cfe6f5" stroke="${trim}" stroke-width="3"/>`;
    }
    return svgUri(`${sky}${ground}${units}${tree}`, "#9cc9ee");
  }
  return svgUri(
    `${sky}${ground}<rect x="70" y="88" width="170" height="74" fill="${body}"/><polygon points="58,90 155,40 252,90" fill="${roof}"/>` +
      `<rect x="146" y="118" width="20" height="44" fill="${hsl(look.accentHue, 45, 38)}"/>` +
      `<rect x="90" y="104" width="36" height="28" fill="#cfe6f5" stroke="${trim}" stroke-width="4"/><rect x="186" y="104" width="36" height="28" fill="#cfe6f5" stroke="${trim}" stroke-width="4"/>${tree}`,
    "#9cc9ee",
  );
}

function kitchen(look: Look): string {
  const modern = look.q >= 4;
  const cab = modern ? ["#2f4b6e", "#7f9a7a", "#fafaf7"][Math.floor(look.accentHue) % 3] : hsl(30, 40, 38 + look.q * 3);
  const counter = modern ? "#e9e6e1" : "#b9a27e";
  const w = modern && cab === "#fafaf7" ? hsl(look.accentHue, 22, 70) : wall(look); // keep white cabinets visible
  return svgUri(
    `<rect x="110" y="20" width="${70 + look.bright * 50}" height="58" fill="#d8ecfa" stroke="#fff" stroke-width="4"/>` +
      `<rect x="20" y="24" width="80" height="50" fill="${cab}"/><rect x="${200 + look.bright * 0}" y="24" width="100" height="50" fill="${cab}"/>` +
      `<rect x="0" y="118" width="320" height="10" fill="${counter}"/><rect x="0" y="128" width="320" height="52" fill="${cab}"/>` +
      `<rect x="80" y="150" width="160" height="10" fill="${counter}"/><rect x="88" y="160" width="144" height="40" fill="${cab}" opacity=".9"/>` +
      `<line x1="130" y1="0" x2="130" y2="96" stroke="#555" stroke-width="2"/><circle cx="130" cy="100" r="8" fill="#f5c64a"/>` +
      `<line x1="190" y1="0" x2="190" y2="96" stroke="#555" stroke-width="2"/><circle cx="190" cy="100" r="8" fill="#f5c64a"/>`,
    w,
  );
}

function living(look: Look): string {
  const sofa = hsl(look.accentHue, 30, 45);
  const winW = 70 + look.bright * 90;
  return svgUri(
    `<rect x="${160 - winW / 2}" y="22" width="${winW}" height="80" fill="#d8ecfa" stroke="#fff" stroke-width="5"/>` +
      `<rect y="160" width="320" height="40" fill="${look.q >= 4 ? "#c9a77c" : "#8c6a4a"}"/>` +
      `<ellipse cx="160" cy="176" rx="110" ry="14" fill="${hsl(look.bodyHue, 30, 78)}"/>` +
      `<rect x="80" y="118" width="160" height="40" rx="10" fill="${sofa}"/><rect x="70" y="112" width="22" height="46" rx="8" fill="${sofa}"/><rect x="228" y="112" width="22" height="46" rx="8" fill="${sofa}"/>` +
      `<rect x="270" y="80" width="4" height="80" fill="#444"/><path d="M256 80h32l-8-22h-16z" fill="#f2e2b3"/>` +
      `<rect x="32" y="136" width="20" height="24" fill="#b5774e"/><circle cx="42" cy="122" r="18" fill="#5d9a4a"/>`,
    wall(look),
  );
}

function bathroom(look: Look): string {
  const tile = look.q >= 4 ? "#eef1f2" : hsl(150 + look.accentHue / 6, 25, 72);
  return svgUri(
    `<rect y="0" width="320" height="120" fill="${tile}"/><path d="M0 40h320M0 80h320M40 0v120M80 0v120M120 0v120M160 0v120M200 0v120M240 0v120M280 0v120" stroke="#fff" stroke-width="2" opacity=".7"/>` +
      `<rect x="40" y="26" width="80" height="62" rx="6" fill="#dcebf3" stroke="#bbb" stroke-width="3"/>` +
      `<rect x="30" y="112" width="100" height="56" fill="${look.q >= 4 ? "#2f3a44" : "#a07850"}"/><rect x="26" y="106" width="108" height="8" fill="#f4f2ee"/>` +
      `<rect x="170" y="112" width="130" height="56" rx="18" fill="#fbfbfb" stroke="#ccc" stroke-width="2"/>` +
      `<rect y="168" width="320" height="32" fill="#d3d0ca"/>`,
    wall(look),
  );
}

function bedroom(look: Look): string {
  const bed = hsl(look.accentHue, 25, 52);
  return svgUri(
    `<rect x="210" y="26" width="${60 + look.bright * 40}" height="70" fill="#d8ecfa" stroke="#fff" stroke-width="4"/>` +
      `<rect y="166" width="320" height="34" fill="${look.q >= 4 ? "#cdb08a" : "#8c6a4a"}"/>` +
      `<rect x="40" y="88" width="150" height="40" rx="6" fill="${bed}"/><rect x="40" y="124" width="150" height="40" fill="#f6f4ef"/>` +
      `<rect x="40" y="150" width="150" height="20" fill="${hsl(look.bodyHue, 35, 62)}"/>` +
      `<rect x="54" y="112" width="44" height="16" rx="6" fill="#fff"/><rect x="132" y="112" width="44" height="16" rx="6" fill="#fff"/>` +
      `<rect x="200" y="132" width="30" height="34" fill="#9b6b45"/><circle cx="215" cy="124" r="8" fill="#f2e2b3"/>`,
    wall(look),
  );
}

function backyard(look: Look): string {
  const pool = look.pool ? `<rect x="120" y="140" width="150" height="40" rx="14" fill="#5ec4e6" stroke="#e6f6fb" stroke-width="5"/>` : "";
  return svgUri(
    `<rect width="320" height="120" fill="#a9d4f2"/><rect y="110" width="320" height="90" fill="#86b960"/>` +
      `<path d="M0 86h320v30H0z" fill="#b48a5e"/><path d="M0 86v30M20 86v30M40 86v30M60 86v30M80 86v30M100 86v30M120 86v30M140 86v30M160 86v30M180 86v30M200 86v30M220 86v30M240 86v30M260 86v30M280 86v30M300 86v30" stroke="#8d6a46" stroke-width="2"/>` +
      `<rect x="56" y="70" width="10" height="70" fill="#6b4f3a"/><circle cx="60" cy="58" r="38" fill="#4f8a3e"/>${pool}` +
      `<rect x="20" y="150" width="50" height="24" fill="#c9c2b4"/>`,
    "#a9d4f2",
  );
}

const PAINTERS: Record<string, (l: Look) => string> = {
  "front of structure": front,
  kitchen,
  "living room": living,
  bathroom,
  bedroom,
  backyard,
};

// ---------------------------------------------------------------------------
// Attrs and description text
// ---------------------------------------------------------------------------

/** Share of listings with each flag true in the real Austin pool (1,204 living listings). */
const FLAG_SHARE: Readonly<Record<FlagAttr, number>> = {
  primary_on_main: 0.62, private_pool: 0.14, covered_patio: 0.49, porch: 0.47, deck: 0.19,
  floor_wood: 0.53, floor_tile: 0.75, floor_carpet: 0.41, floor_vinyl_laminate: 0.34,
  stone_counters: 0.53, center_island: 0.32, high_ceilings: 0.4, primary_walk_in_closet: 0.3,
  primary_double_vanity: 0.41, primary_walk_in_shower: 0.14, fireplace: 0.29, home_office: 0.38,
  ext_brick: 0.32, ext_stone: 0.26, ext_hardiplank: 0.35, ext_stucco: 0.19, ext_wood: 0.31,
  view_trees: 0.22, view_hill_country: 0.1, view_city: 0.14, view_water: 0.06,
  lot_large_trees: 0.25, lot_greenbelt: 0.09, lot_cul_de_sac: 0.09, lot_corner: 0.12, lot_private: 0.1,
  amen_pool: 0.24, amen_park_trails: 0.24, amen_dog_park: 0.12, amen_gated: 0.14, amen_gym: 0.09,
  kw_natural_light: 0.4, kw_open_floor_plan: 0.35, kw_remodeled: 0.31, kw_chefs_kitchen: 0.17,
  kw_new_construction: 0.08, kw_original_character: 0.09, kw_quiet_street: 0.09, kw_walkable: 0.12,
  kw_guest_house: 0.08, kw_game_media_room: 0.16, kw_views: 0.21,
};

/** Share of listings where each non-text flag is unknown (null) in the real pool. */
const NULL_SHARE: Partial<Record<FlagAttr, number>> = {
  primary_on_main: 0.12, stone_counters: 0.1, center_island: 0.1, primary_walk_in_closet: 0.11,
  primary_double_vanity: 0.11, primary_walk_in_shower: 0.11, covered_patio: 0.02, porch: 0.02, deck: 0.02,
  ext_brick: 0.03, ext_stone: 0.03, ext_hardiplank: 0.03, ext_stucco: 0.03, ext_wood: 0.03,
  view_trees: 0.03, view_hill_country: 0.03, view_city: 0.03, view_water: 0.03,
  lot_large_trees: 0.03, lot_greenbelt: 0.03, lot_cul_de_sac: 0.03, lot_corner: 0.03, lot_private: 0.03,
  amen_pool: 0.06, amen_park_trails: 0.06, amen_dog_park: 0.06, amen_gated: 0.06, amen_gym: 0.06,
};

/** One sentence per text flag, used only when the flag is on. */
const TEXT_SENTENCES: Partial<Record<FlagAttr, string[]>> = {
  kw_natural_light: ["Large windows fill the living area with natural light.", "The rooms are bright and airy all day.", "A sun-drenched breakfast nook faces east."],
  kw_open_floor_plan: ["An open floor plan connects kitchen, dining and living.", "The open concept main level is made for hosting."],
  kw_remodeled: ["The home was fully renovated last year.", "Bathrooms were recently remodeled with new tile.", "Updated lighting and paint throughout."],
  kw_chefs_kitchen: ["A chef's kitchen anchors the home with a gas range and walk-in pantry.", "The gourmet kitchen has a six-burner range."],
  kw_new_construction: ["New construction, never lived in.", "Built by a local builder with a transferable warranty."],
  kw_original_character: ["Original hardwoods and built-ins keep its character.", "A true craftsman bungalow on a historic block.", "Mid-century lines and clerestory windows."],
  kw_quiet_street: ["It sits on a quiet street lined with oaks.", "Tucked at the end of a cul-de-sac."],
  kw_walkable: ["Walk to coffee shops, parks and restaurants.", "Steps from neighborhood shops and the trail."],
  kw_guest_house: ["A detached casita works as a guest suite or rental.", "The backyard ADU has its own kitchenette."],
  kw_game_media_room: ["A separate game room gives everyone space.", "A media room with blackout shades is wired for surround sound."],
  kw_views: ["The back deck overlooks the greenbelt.", "Enjoy sweeping views of the hills from the living room."],
  fireplace: ["A wood-burning fireplace warms the living room.", "Gather around the gas fireplace on winter nights."],
  home_office: ["A dedicated home office sits off the entry.", "The front study makes a quiet workspace."],
  high_ceilings: ["High ceilings make the main level feel open.", "Vaulted ceilings rise over the family room."],
};

const TEXT_FLAGS = Object.keys(TEXT_SENTENCES) as FlagAttr[];

function describe(l: Listing, on: Set<FlagAttr>): string {
  const kind = l.home_type === "condo" ? "condo" : l.home_type === "townhome" ? "townhome" : "home";
  const k = l.quality.kitchen ?? 3;
  const parts = [`Welcome to this ${l.beds}-bedroom ${kind} in ${l.neighborhood}.`];
  for (const f of TEXT_FLAGS) if (on.has(f)) parts.push(pick(TEXT_SENTENCES[f]!));
  parts.push(
    k >= 4.5 ? "The kitchen has quartz counters and soft-close cabinetry." : k >= 3 ? "The kitchen has good storage and room for a breakfast table." : "The kitchen is ready for your personal touch.",
    l.attrs.private_pool ? "Out back, a pool and patio make summer evenings easy." : (l.lot_acres ?? 0) > 0.2 ? "The generous lot leaves space for a garden or play area." : "A low-maintenance yard means more time to enjoy the neighborhood.",
    `Minutes to ${pick(["Lady Bird Lake trails", "Barton Springs", "the Domain", "downtown", "Mueller Lake Park", "South Congress shops", "Zilker Park"])} and ${pick(["local coffee shops", "great schools", "neighborhood breweries", "food trucks", "MetroRail", "weekend farmers markets"])}.`,
    "Schedule a private showing today.",
  );
  return parts.join(" ");
}

/** Draw the flags (structured flags may be null) with a few realistic dependencies. */
function drawFlags(type: HomeType, year: number, lotAcres: number, region: RegionId): Partial<Record<FlagAttr, boolean | null>> {
  const p = (f: FlagAttr): number => {
    let s = FLAG_SHARE[f];
    const isCondo = type === "condo";
    if (f === "private_pool") s = isCondo ? 0 : type === "townhome" ? 0.04 : region === "west" ? 0.35 : 0.16;
    if (f.startsWith("amen_")) s = isCondo ? Math.min(0.9, s * 2.2) : s * 0.7;
    if (f === "kw_new_construction") s = year >= 2023 ? 0.6 : 0.02;
    if (f === "kw_original_character") s = year < 1960 ? 0.35 : 0.03;
    if (f === "kw_guest_house") s = isCondo ? 0 : lotAcres > 0.2 ? 0.18 : 0.05;
    if (f === "primary_on_main") s = type === "townhome" ? 0.25 : isCondo ? 0.85 : 0.62;
    if (f === "lot_large_trees") s = year < 1990 ? 0.4 : 0.15;
    if (f === "view_city") s = isCondo ? 0.45 : 0.08;
    if (f === "view_hill_country") s = region === "west" ? 0.35 : 0.05;
    if (f.startsWith("lot_") && isCondo) s *= 0.3;
    return clamp(s, 0, 1);
  };
  const out: Partial<Record<FlagAttr, boolean | null>> = {};
  for (const f of Object.keys(FLAG_SHARE) as FlagAttr[]) {
    if (f.startsWith("kw_") || TEXT_FLAGS.includes(f)) continue; // written into the text, read back later
    out[f] = chance(NULL_SHARE[f] ?? 0) ? null : chance(p(f));
  }
  for (const f of TEXT_FLAGS) out[f] = chance(p(f));
  return out;
}

// ---------------------------------------------------------------------------
// Listing generation
// ---------------------------------------------------------------------------

function placeIn(region: RegionId, hood: Hood): [number, number] {
  for (let i = 0; i < 60; i++) {
    const lat = hood.lat + gauss() * 0.006;
    const lng = hood.lng + gauss() * 0.006;
    if (regionFor(lat, lng) === region) return [lat, lng];
  }
  // Fallback: rejection-sample anywhere inside the region polygon.
  const ring = getRegion(region).polygon;
  const xs = ring.map((p) => p[0]);
  const ys = ring.map((p) => p[1]);
  for (;;) {
    const lng = between(Math.min(...xs), Math.max(...xs));
    const lat = between(Math.min(...ys), Math.max(...ys));
    if (pointInPolygon(lng, lat, ring) && regionFor(lat, lng) === region) return [lat, lng];
  }
}

function makeListing(i: number, region: RegionId, now: number): Listing {
  const hood = pick(HOODS[region]);
  const [lat, lng] = placeIn(region, hood);
  const home_type: HomeType = hood.name === "Downtown" ? (chance(0.85) ? "condo" : "townhome") : chance(0.66) ? "house" : chance(0.55) ? "townhome" : "condo";

  const newBuild = chance(0.15);
  const year_built = newBuild ? int(2015, 2025) : int(hood.era[0], hood.era[1]);

  const sqft =
    home_type === "condo" ? int(700, 1600) : home_type === "townhome" ? int(1100, 2400) : Math.round(clamp(1900 + gauss() * 700, 900, 4000));
  const beds = clamp(Math.round(sqft / 600 + gauss() * 0.9), 1, 5);
  const baths = clamp(Math.round((beds * 0.7 + (year_built > 1990 ? 0.6 : 0) + gauss() * 0.3) * 2) / 2, 1, 4);
  const lot_acres =
    home_type === "condo" ? round2(between(0.03, 0.05)) : home_type === "townhome" ? round2(between(0.04, 0.12)) : round2(clamp(between(0.12, 0.35) + (region === "west" ? between(0, 0.45) : 0), 0.08, 0.8));

  // Finish quality: newer or renovated homes score higher. 1..6, a few nulls (as on Repliers).
  const renovated = chance(0.35);
  const base = clamp(2 + (year_built - 1925) / 40 + (renovated ? 1.4 : 0) + gauss() * 0.6, 1, 6);
  const q = (k: QualityKey, spread: number): number | null => (k !== "overall" && chance(0.08) ? null : round1(clamp(base + gauss() * spread, 1, 6)));
  const quality: Record<QualityKey, number | null> = {
    kitchen: q("kitchen", 0.8),
    bathroom: q("bathroom", 0.8),
    bedroom: q("bedroom", 0.7),
    living: q("living", 0.6),
    dining: chance(0.55) ? null : q("dining", 0.7), // dining is rated on ~40% of real listings
    exterior: q("exterior", 0.7),
    overall: q("overall", 0.3),
  };

  const ppsf = REGION_PPSF[region] * (1 + (base - 3.5) * 0.08) * (newBuild ? 1.1 : 1) * between(0.88, 1.12);
  const price = Math.round(clamp(sqft * ppsf + lot_acres * 250_000, 250_000, 1_800_000) / 5_000) * 5_000;

  const days_on_market = int(0, 89);
  const list_date = new Date(now - days_on_market * 86_400_000).toISOString();
  const id = `FX${String(1000 + i)}`;
  const flags = drawFlags(home_type, year_built, lot_acres, region);
  const has_pool = flags.private_pool === true;
  const bright = flags.kw_natural_light ? between(0.65, 1) : between(0, 0.6); // illustration only
  const half_baths = home_type === "condo" ? (chance(0.2) ? 1 : 0) : chance(0.45) ? 1 : 0;
  const stories = flags.primary_on_main === null ? null : home_type === "condo" ? 1 : home_type === "townhome" ? (chance(0.7) ? 2 : 3) : chance(0.55) ? 1 : 2;
  const garage_spaces = chance(0.2) ? null : home_type === "condo" ? (chance(0.5) ? 1 : 0) : int(0, 3);
  const hoa_fee = home_type === "condo" ? (chance(0.05) ? null : int(250, 650)) : home_type === "townhome" ? int(80, 300) : chance(0.45) ? int(30, 120) : 0;

  const facts: Listing["facts"] = {
    has_pool: has_pool ? "yes" : "no",
    pool: has_pool ? "In Ground" : null,
    garage_spaces,
    hoa_fee_monthly: hoa_fee,
    half_baths,
    flooring: [flags.floor_wood && "Wood", flags.floor_tile && "Tile", flags.floor_carpet && "Carpet", flags.floor_vinyl_laminate && "Vinyl"].filter(Boolean).join(", ") || "Concrete",
    heating: pick(["Central, Natural Gas", "Central, Electric", "Heat Pump"]),
    cooling: pick(["Central Air", "Central Air, Ceiling Fan(s)"]),
    roof: pick(["Composition", "Metal", "Shingle"]),
    foundation: pick(["Slab", "Pillar/Post/Pier"]),
    fireplaces: flags.fireplace ? 1 : 0,
    appliances: pick(["Dishwasher, Range, Refrigerator", "Gas Range, Dishwasher, Microwave", "Built-In Oven, Cooktop, Disposal"]),
    view: [flags.view_trees && "Trees/Woods", flags.view_hill_country && "Hill Country", flags.view_city && "City", flags.view_water && "Lake"].filter(Boolean).join(", ") || "None",
    lot_sqft: Math.round(lot_acres * 43_560),
    lot_features: [flags.lot_large_trees && "Trees-Large (Over 40 Ft)", flags.lot_greenbelt && "Greenbelt", flags.lot_cul_de_sac && "Cul-De-Sac", flags.lot_corner && "Corner Lot", flags.lot_private && "Private", "Back Yard"].filter(Boolean).join(", "),
    price_per_sqft: Math.round(price / sqft),
    days_on_market,
  };

  const estimate_value = Math.round((price * between(0.9, 1.08)) / 1000) * 1000;
  const original_price = chance(0.3) ? Math.round((price * between(1.02, 1.12)) / 5000) * 5000 : price;
  const attrs: ListingAttrs = { ...flags, half_baths, stories, garage_spaces, hoa_fee, estimate_value, original_price, days_on_market };

  const look: Look = { bright, q: quality.kitchen ?? base, bodyHue: rand() * 360, accentHue: rand() * 360, type: home_type, pool: has_pool };
  const rooms = ["front of structure", "kitchen", "living room"];
  const extras = ["bathroom", "bedroom", "backyard"].filter(() => chance(0.75));
  if (has_pool && !extras.includes("backyard")) extras.push("backyard");
  if (extras.length === 0) extras.push("bathroom");
  const photos: ListingPhoto[] = [...rooms, ...extras].map((room) => ({ url: PAINTERS[room](look), room }));
  if (photos.length < 7 && chance(0.3)) photos.push({ url: bedroom({ ...look, accentHue: look.accentHue + 60 }), room: "bedroom" });

  const listing: Listing = {
    id,
    address: `${int(100, 9800)} ${pick(STREETS)}`,
    city: "Austin",
    zip: hood.zip,
    neighborhood: hood.name,
    lat: Math.round(lat * 1e5) / 1e5,
    lng: Math.round(lng * 1e5) / 1e5,
    region,
    price,
    beds,
    baths,
    sqft,
    year_built,
    lot_acres,
    home_type,
    property_type_label: home_type === "condo" ? "Condominium" : home_type === "townhome" ? "Townhouse" : "Single Family Residence",
    list_date,
    days_on_market,
    quality,
    photos,
    description: "",
    facts,
    attrs,
    under_contract: chance(0.15),
  };
  const on = new Set((Object.keys(flags) as FlagAttr[]).filter((f) => flags[f] === true));
  listing.description = describe(listing, on);
  // Read the text flags back the way normalize() does, so text and attrs always agree.
  Object.assign(attrs, matchKeywords(listing.description), {
    fireplace: !!flags.fireplace || mentionsFireplace(listing.description),
    home_office: mentionsHomeOffice(listing.description),
    high_ceilings: mentionsHighCeilings(listing.description),
  });
  return listing;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

/** Build the fixture set. `perRegion` x 5 listings; `now` pins list dates (defaults to today). */
export function makeFixtures(perRegion = 32, now = Date.now()): Listing[] {
  const out: Listing[] = [];
  let i = 0;
  for (const region of REGION_IDS) for (let n = 0; n < perRegion; n++) out.push(makeListing(i++, region, now));
  return out;
}

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------

export class FixtureProvider implements ListingProvider {
  readonly listings: Listing[];
  private byId: Map<string, Listing>;

  constructor(listings: Listing[] = makeFixtures()) {
    this.listings = listings;
    this.byId = new Map(listings.map((l) => [l.id, l]));
  }

  /** Every ListingQuery filter the real provider honors (pushdown + post-filter). */
  private filter(q: ListingQuery): Listing[] {
    const regions = new Set(q.regions?.length ? q.regions : REGION_IDS);
    const types = new Set(q.home_types?.length ? q.home_types : HOME_TYPES);
    const excluded = new Set((q.exclude_neighborhoods ?? []).map((n) => n.trim().toLowerCase()));
    return this.listings.filter((l) => {
      if (q.price_min != null && l.price < q.price_min) return false;
      if (q.price_max != null && l.price > q.price_max) return false;
      if (q.beds_min != null && (l.beds ?? 0) < q.beds_min) return false;
      if (q.baths_min != null && (l.baths ?? 0) < q.baths_min) return false;
      if (q.year_built_min != null && (l.year_built ?? 0) < q.year_built_min) return false;
      if (q.year_built_max != null && (l.year_built ?? Infinity) > q.year_built_max) return false;
      if (q.sqft_min != null && (l.sqft ?? 0) < q.sqft_min) return false;
      if (q.sqft_max != null && (l.sqft ?? Infinity) > q.sqft_max) return false;
      if (!l.region || !regions.has(l.region)) return false;
      if (!l.home_type || !types.has(l.home_type)) return false;
      if (l.neighborhood && excluded.has(l.neighborhood.toLowerCase())) return false;
      return true;
    });
  }

  async search(q: ListingQuery): Promise<ListingPage> {
    // Newest first, like the Repliers default sort.
    const all = this.filter(q).sort((a, b) => (a.days_on_market ?? 0) - (b.days_on_market ?? 0) || a.id.localeCompare(b.id));
    const size = Math.max(1, Math.floor(q.page_size ?? 100));
    const page = Math.max(1, Math.floor(q.page ?? 1));
    return {
      listings: all.slice((page - 1) * size, page * size).map(copy),
      page,
      num_pages: Math.max(1, Math.ceil(all.length / size)),
      total: all.length,
      cached: false,
    };
  }

  async getListing(id: string): Promise<Listing | null> {
    const l = this.byId.get(id);
    return l ? copy(l) : null;
  }
}

/** Fresh copy so the session layer can mutate freely. */
function copy(l: Listing): Listing {
  return { ...l, quality: { ...l.quality }, photos: l.photos.map((p) => ({ ...p })), facts: { ...l.facts }, attrs: { ...l.attrs } };
}
