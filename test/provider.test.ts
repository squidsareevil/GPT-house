import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppConfig } from "../src/config.js";
import { REGIONS, regionFor, regionsForWidget } from "../src/regions.js";
import {
  CDN_BASE,
  attrsFor,
  formatAddress,
  homeTypeFor,
  normalizeListing,
  stripSampleData,
  titleCase,
  tokenSet,
  type RawListing,
} from "../src/provider/normalize.js";
import { KEYWORD_FLAGS, matchKeywords, mentionsFireplace, mentionsHighCeilings, mentionsHomeOffice } from "../src/engine/keywords.js";
import { FLAG_ATTRS, NUMERIC_ATTRS } from "../src/types.js";
import {
  LISTING_FIELDS,
  ProviderError,
  RepliersProvider,
  buildFilterParams,
  mapParamFor,
} from "../src/provider/RepliersProvider.js";
import { HttpError, RequestQueue, parseRetryAfter } from "../src/provider/requestQueue.js";
import { ResponseCache, cacheKey } from "../src/provider/responseCache.js";

const fixture: RawListing[] = JSON.parse(
  readFileSync(new URL("./fixtures/repliers-listings.json", import.meta.url), "utf8"),
);
/** HOUSE: house filed as class=condo (Parker Station). CONDO: Kramer condo. DUPLEX: excluded type, no rooms[]. UC: under-contract house with pool. */
const [HOUSE, CONDO, DUPLEX, UC] = fixture;

// ---------------------------------------------------------------------------
// normalize
// ---------------------------------------------------------------------------

describe("normalize", () => {
  it("strips SAMPLE DATA markers in any case / asterisk form and tidies whitespace", () => {
    expect(stripSampleData("**** SAMPLE DATA **** Lovely home.  \r\n\r\n\r\nBig yard. **** SAMPLE DATA ****")).toBe(
      "Lovely home.\n\nBig yard.",
    );
    expect(stripSampleData("*sample data* Nice   place **SAMPLE  DATA**")).toBe("Nice place");
    expect(stripSampleData(null)).toBe("");
    for (const raw of fixture) {
      const l = normalizeListing(raw);
      expect(l.description).not.toMatch(/sample\s*data/i);
      expect(l.description).not.toMatch(/^\s|\s$/);
      expect(l.description.length).toBeGreaterThan(50);
    }
  });

  it("maps propertyType/style to home types and excludes non-living types", () => {
    expect(normalizeListing(HOUSE).home_type).toBe("house");
    expect(normalizeListing(CONDO).home_type).toBe("condo");
    expect(normalizeListing(DUPLEX).home_type).toBeNull(); // Residential Income / Duplex
    expect(homeTypeFor("Residential", "Townhouse")).toBe("townhome");
    expect(homeTypeFor("Residential", "Mobile Home")).toBeNull();
    expect(homeTypeFor("Residential", "See Remarks")).toBeNull();
    expect(homeTypeFor("Land", "Lot")).toBeNull();
  });

  it("reads quantitative quality; exterior = front, falling back to back of structure; overall 0 = null", () => {
    const house = normalizeListing(HOUSE);
    const f = HOUSE.imageInsights!.summary!.quality!.quantitative!.features!;
    expect(house.quality.kitchen).toBeCloseTo(Number(f.kitchen));
    expect(house.quality.living).toBeCloseTo(Number(f.livingRoom));
    expect(house.quality.bedroom).toBeCloseTo(Number(f.bedroom));
    expect(house.quality.dining).toBeCloseTo(Number(f.diningRoom));
    expect(house.quality.overall).toBeCloseTo(Number(HOUSE.imageInsights!.summary!.quality!.quantitative!.overall));

    const q = (features: Record<string, number>, overall: number) =>
      normalizeListing({ mlsNumber: "XQ", imageInsights: { summary: { quality: { quantitative: { features, overall } } } } }).quality;
    expect(q({ frontOfStructure: 3, backOfStructure: 5 }, 4).exterior).toBe(3);
    expect(q({ backOfStructure: 5 }, 4).exterior).toBe(5);
    expect(q({}, 0).overall).toBeNull();

    expect(normalizeListing(CONDO).quality.exterior).toBeNull();
    expect(normalizeListing({ mlsNumber: "X1" }).quality).toEqual({
      kitchen: null, bathroom: null, bedroom: null, living: null, dining: null, exterior: null, overall: null,
    });
  });

  it("builds CDN photo URLs with room labels and leads with the front of the house", () => {
    for (const raw of fixture) {
      const l = normalizeListing(raw);
      expect(l.photos).toHaveLength(raw.images!.length);
      for (const p of l.photos) expect(p.url.startsWith(CDN_BASE + "sample/")).toBe(true);
      const labeled = new Map(raw.imageInsights!.images!.map((i) => [CDN_BASE + i.image, i.classification!.imageOf!.toLowerCase()]));
      for (const p of l.photos) expect(p.room).toBe(labeled.get(p.url) ?? null);
      if (l.photos.some((p) => p.room === "front of structure")) expect(l.photos[0].room).toBe("front of structure");
    }
    const synthetic = normalizeListing({
      mlsNumber: "X2",
      images: ["a.jpg", "b.jpg", "c.jpg"],
      imageInsights: {
        images: [
          { image: "a.jpg", classification: { imageOf: "Kitchen" } },
          { image: "c.jpg", classification: { imageOf: "Front of Structure" } },
        ],
      },
    });
    expect(synthetic.photos.map((p) => [p.url.slice(CDN_BASE.length), p.room])).toEqual([
      ["c.jpg", "front of structure"],
      ["a.jpg", "kitchen"],
      ["b.jpg", null],
    ]);
  });

  it("formats address, neighborhood, numbers and region", () => {
    const house = normalizeListing(HOUSE);
    expect(house.id).toBe(HOUSE.mlsNumber);
    expect(house.address).toBe("7701 Saddle Up Dr");
    expect(house.neighborhood).toBe("Parker Station");
    expect(house.region).toBe(regionFor(house.lat, house.lng));
    expect(house.region).not.toBeNull();
    expect(house).not.toHaveProperty("image_score");
    expect(typeof house.sqft).toBe("number");
    expect(typeof house.year_built).toBe("number");
    expect(house.list_date).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    const condo = normalizeListing(CONDO);
    expect(condo.address).toMatch(/^\d+ Kramer \w+ #19$/);
    expect(condo.facts.listing_class).toBe("CondoProperty");

    expect(normalizeListing(DUPLEX).address).toBe("4408 Scottsdale Rd");
    expect(normalizeListing(DUPLEX).neighborhood).toBe("Hill & Dale Addn");
    expect(titleCase("MIRABEL PARK PH 1 SEC 2C")).toBe("Mirabel Park Ph 1 Sec 2C");
    expect(titleCase("ESTATES OF FLINTROCK THE")).toBe("Estates of Flintrock the");
    expect(formatAddress({ streetNumber: "1200", streetDirectionPrefix: "W", streetName: "6TH", streetSuffix: "ST", unitNumber: "305" })).toBe(
      "1200 W 6th St #305",
    );
  });

  it("collects facts", () => {
    const f = normalizeListing(HOUSE).facts;
    expect(f).toHaveProperty("garage_spaces");
    expect(f).toHaveProperty("hoa_fee_monthly");
    expect(f).toHaveProperty("flooring");
    expect(["yes", "no", null]).toContain(f.has_pool);
    expect(f.days_on_market).toBe(HOUSE.daysOnMarket ?? null);
  });

  it("flags under contract from lastStatus Sc", () => {
    expect(UC.lastStatus).toBe("Sc");
    expect(normalizeListing(UC).under_contract).toBe(true);
    expect(normalizeListing(HOUSE).under_contract).toBe(false);
    expect(normalizeListing({ mlsNumber: "X3" }).under_contract).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// attrs
// ---------------------------------------------------------------------------

describe("attrs", () => {
  it("fills every FLAG_ATTR and NUMERIC_ATTR key", () => {
    for (const raw of fixture) {
      const a = normalizeListing(raw).attrs;
      for (const k of [...FLAG_ATTRS, ...NUMERIC_ATTRS]) expect(a, `${raw.mlsNumber} ${k}`).toHaveProperty(k);
      for (const k of FLAG_ATTRS) expect([true, false, null]).toContain(a[k]);
    }
  });

  it("reads rooms[]: stories, primary on main, counters, island, primary bath, ceilings", () => {
    const h = normalizeListing(HOUSE).attrs; // primary suite on Second, quartz in primary bath, high ceilings
    expect(h).toMatchObject({
      stories: 2, primary_on_main: false, stone_counters: true, center_island: false, high_ceilings: true,
      primary_double_vanity: true, primary_walk_in_closet: false, primary_walk_in_shower: false,
    });
    const uc = normalizeListing(UC).attrs; // primary on Main, center island, Main + Second
    expect(uc).toMatchObject({ stories: 2, primary_on_main: true, center_island: true, stone_counters: true });
    const c = normalizeListing(CONDO).attrs; // rooms on Second and Third
    expect(c).toMatchObject({ stories: 2, primary_on_main: false, center_island: true, high_ceilings: true });

    // No rooms[] -> room-derived attrs unknown; text-derived ones default to false
    const d = normalizeListing(DUPLEX).attrs;
    expect(DUPLEX.rooms).toEqual([]);
    expect(d).toMatchObject({ stories: null, primary_on_main: null, stone_counters: null, center_island: null, primary_double_vanity: null });
    expect(d.high_ceilings).toBe(false);
    expect(d.fireplace).toBe(false);
    expect(d.home_office).toBe(false);

    // Main and First are the same floor
    const levels = attrsFor({ mlsNumber: "XL", rooms: [{ description: "Primary Bedroom", level: "First" }, { level: "Main" }, { level: "Upper" }] }, "house", "");
    expect(levels).toMatchObject({ stories: 2, primary_on_main: true });
  });

  it("maps comma-list fields; None = false, See Remarks / missing = null", () => {
    const h = normalizeListing(HOUSE).attrs;
    expect(h).toMatchObject({
      covered_patio: true, porch: false, deck: false,
      floor_carpet: true, floor_vinyl_laminate: true, floor_wood: false,
      ext_stone: true, ext_hardiplank: true, ext_wood: true, ext_brick: false, // Frame counts as wood
      view_trees: true, view_hill_country: true, view_city: true, view_water: false,
      lot_greenbelt: true, lot_cul_de_sac: true, lot_corner: true, lot_private: true, lot_large_trees: false,
      amen_park_trails: true, amen_dog_park: true, amen_pool: false, amen_gated: false,
      private_pool: false,
    });
    const uc = normalizeListing(UC).attrs;
    expect(uc.private_pool).toBe(true); // "In Ground, Pool/Spa Combo"
    expect(uc.amen_pool).toBeNull(); // nearby.amenities ["See Remarks"]
    expect(uc.view_city).toBe(false); // viewType "None"

    expect(tokenSet("See Remarks")).toBeNull();
    expect(tokenSet(null, "")).toBeNull();
    expect(tokenSet("None")).toEqual(new Set());
    expect(tokenSet("Tile, See Remarks")).toEqual(new Set(["tile"]));
    const blank = attrsFor({ mlsNumber: "XB", details: { swimmingPool: "See Remarks", viewType: "None", flooringType: "No Carpet, Tile" } }, "house", "");
    expect(blank).toMatchObject({ private_pool: null, view_water: false, floor_carpet: false, floor_tile: true, covered_patio: null, ext_brick: null, lot_corner: null, amen_gym: null });
  });

  it("treats a condo's listed pool as the building pool", () => {
    const a = attrsFor({ mlsNumber: "XC", details: { swimmingPool: "In Ground" }, nearby: { amenities: ["None"] } }, "condo", "");
    expect(a).toMatchObject({ private_pool: false, amen_pool: true });
  });

  it("applies blank rules for HOA and half baths", () => {
    expect(normalizeListing(UC).attrs).toMatchObject({ hoa_fee: 0, half_baths: 0 }); // blank on a house
    expect(normalizeListing(HOUSE).attrs).toMatchObject({ hoa_fee: 60, half_baths: 1 });
    expect(attrsFor({ mlsNumber: "XH", details: {} }, "condo", "").hoa_fee).toBeNull();
    expect(attrsFor({ mlsNumber: "XH", details: {} }, "townhome", "").hoa_fee).toBeNull();
    expect(attrsFor({ mlsNumber: "XH", details: { HOAFee: "325" } }, "condo", "").hoa_fee).toBe(325);
    expect(attrsFor({ mlsNumber: "XH", details: { numBathroomsHalf: 2 } }, "house", "").half_baths).toBe(2);
  });

  it("reads estimate, original price, days on market, garage", () => {
    const a = normalizeListing(UC).attrs;
    expect(a.estimate_value).toBe(UC.estimate!.value);
    expect(a.original_price).toBe(UC.originalPrice);
    expect(a.days_on_market).toBe(UC.simpleDaysOnMarket);
    expect(a.garage_spaces).toBe(Number(UC.details!.numGarageSpaces));
  });

  it("derives fireplace, home office and high ceilings from fields, photos and text", () => {
    const base = { mlsNumber: "XF" } as RawListing;
    expect(attrsFor({ ...base, details: { numFireplaces: 1 } }, "house", "").fireplace).toBe(true);
    expect(attrsFor({ ...base, details: { heating: "Central, Fireplace(s)" } }, "house", "").fireplace).toBe(true);
    expect(attrsFor(base, "house", "Cozy living room with a wood-burning fireplace.").fireplace).toBe(true);
    expect(attrsFor(base, "house", "Fire pit in the yard.").fireplace).toBe(false);
    expect(attrsFor({ ...base, imageInsights: { images: [{ image: "a.jpg", classification: { imageOf: "Office" } }] } }, "house", "").home_office).toBe(true);
    expect(attrsFor({ ...base, rooms: [{ description: "Office", level: "Main" }] }, "house", "").home_office).toBe(true);
    expect(attrsFor(base, "house", "Vaulted ceilings in the family room.").high_ceilings).toBe(true);
  });

  it("reads kw_* flags from the description", () => {
    const uc = normalizeListing(UC);
    expect(uc.attrs).toMatchObject(matchKeywords(uc.description));
  });
});

// ---------------------------------------------------------------------------
// keywords
// ---------------------------------------------------------------------------

describe("keywords", () => {
  const on = (text: string) => Object.entries(matchKeywords(text)).filter(([, v]) => v).map(([k]) => k).sort();

  it("matches each flag's phrases, case-insensitive", () => {
    for (const [flag, phrases] of Object.entries(KEYWORD_FLAGS)) {
      for (const p of phrases) expect(matchKeywords(`Lovely home. ${p.toUpperCase()} throughout.`)[flag as keyof typeof KEYWORD_FLAGS], `${flag}: ${p}`).toBe(true);
    }
    expect(Object.values(matchKeywords(""))).toEqual(Object.keys(KEYWORD_FLAGS).map(() => false));
  });

  it("handles apostrophe and spacing variants", () => {
    expect(on("A chefs kitchen")).toEqual(["kw_chefs_kitchen"]);
    expect(on("A chef’s kitchen")).toEqual(["kw_chefs_kitchen"]);
    expect(on("Open floorplan")).toEqual(["kw_open_floor_plan"]);
    expect(on("open-concept living")).toEqual(["kw_open_floor_plan"]);
    expect(on("at the end of a cul de sac")).toEqual(["kw_quiet_street"]);
    expect(on("Light filled rooms")).toEqual(["kw_natural_light"]);
    expect(on("Midcentury modern")).toEqual(["kw_original_character"]);
  });

  it("respects word boundaries", () => {
    expect(on("Located in Brighton Estates near Brightwood")).toEqual([]);
    expect(on("Quality craftsmanship and characteristic details")).toEqual([]);
    expect(on("A casual padua courtyard")).toEqual([]); // "adu" inside words
    expect(on("Brightness and an overlook")).toEqual([]);
    expect(on("Custom builder finishes")).toEqual(["kw_new_construction"]);
    expect(on("Historic Hyde Park; walk to UT")).toEqual(["kw_original_character", "kw_walkable"]);
  });

  it("text helpers skip obvious false positives", () => {
    expect(mentionsHomeOffice("A dedicated home office")).toBe(true);
    expect(mentionsHomeOffice("Private study with French doors")).toBe(true);
    expect(mentionsHomeOffice("Near the post office")).toBe(false);
    expect(mentionsHomeOffice("Across from an office park")).toBe(false);
    expect(mentionsHomeOffice("Ground-floor office/retail space")).toBe(false);
    expect(mentionsHomeOffice("Land Study and survey available")).toBe(false);
    expect(mentionsHomeOffice("The primary suite is a study in comfort")).toBe(false);
    expect(mentionsFireplace("Two fireplaces")).toBe(true);
    expect(mentionsFireplace("No fireplace")).toBe(false);
    expect(mentionsHighCeilings("10-foot ceilings throughout")).toBe(true);
    expect(mentionsHighCeilings("soaring ceilings")).toBe(true);
    expect(mentionsHighCeilings("ceiling fans in every room")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// regions
// ---------------------------------------------------------------------------

describe("regions", () => {
  it.each([
    ["downtown", 30.2672, -97.7431, "central"],
    ["Hyde Park", 30.305, -97.728, "central"],
    ["Mueller", 30.2984, -97.7046, "east"],
    ["Travis Heights", 30.2468, -97.7438, "south"],
    ["Circle C", 30.195, -97.88, "south"],
    ["Tarrytown", 30.2955, -97.7745, "west"],
    ["Westlake", 30.29, -97.81, "west"],
    ["Wells Branch", 30.4455, -97.6795, "north"],
    ["Northwest Hills", 30.365, -97.76, "north"],
  ])("%s -> %s", (_name, lat, lng, region) => {
    expect(regionFor(lat, lng)).toBe(region);
  });

  it("returns null outside all polygons and for missing coords", () => {
    expect(regionFor(30.31, -98.02)).toBeNull(); // Lakeway / Bee Cave
    expect(regionFor(null, -97.74)).toBeNull();
  });

  it("has symmetric adjacency with central touching all others", () => {
    const byId = new Map(REGIONS.map((r) => [r.id, r]));
    expect([...byId.get("central")!.neighbors].sort()).toEqual(["east", "north", "south", "west"]);
    for (const r of REGIONS) for (const n of r.neighbors) expect(byId.get(n)!.neighbors).toContain(r.id);
  });

  it("exports closed rings for the widget", () => {
    const w = regionsForWidget();
    expect(w.regions).toHaveLength(5);
    for (const r of w.regions) expect(r.polygon[0]).toEqual(r.polygon[r.polygon.length - 1]);
    const [minX, minY, maxX, maxY] = w.viewBox;
    expect(minX).toBeLessThan(maxX);
    expect(minY).toBeLessThan(maxY);
  });
});

// ---------------------------------------------------------------------------
// response cache
// ---------------------------------------------------------------------------

describe("responseCache", () => {
  afterEach(() => vi.useRealTimers());

  it("hashes canonically: param order and repeated-value order don't matter", () => {
    const a = cacheKey({ method: "get", path: "/listings", params: { b: 1, a: "x", class: ["residential", "condo"] }, page: 1 });
    const b = cacheKey({ method: "GET", path: "/listings", params: { class: ["condo", "residential"], a: "x", b: 1, c: undefined }, page: 1 });
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(cacheKey({ method: "GET", path: "/listings", params: { a: "x" }, page: 2 })).not.toBe(
      cacheKey({ method: "GET", path: "/listings", params: { a: "x" }, page: 1 }),
    );
    expect(cacheKey({ method: "POST", path: "/listings", body: { y: 1, x: [1, 2] } })).toBe(
      cacheKey({ method: "POST", path: "/listings", body: { x: [1, 2], y: 1 } }),
    );
    expect(cacheKey({ method: "POST", path: "/listings", body: { q: "light" } })).not.toBe(
      cacheKey({ method: "POST", path: "/listings", body: { q: "dark" } }),
    );
  });

  it("serves hits within the TTL and reloads after it", async () => {
    vi.useFakeTimers();
    const cache = new ResponseCache({ ttlSeconds: 60 });
    const load = vi.fn(async () => "v");
    expect(await cache.getOrLoad("k", load)).toEqual({ value: "v", cached: false });
    vi.advanceTimersByTime(59_000);
    expect(await cache.getOrLoad("k", load)).toEqual({ value: "v", cached: true });
    vi.advanceTimersByTime(2_000);
    expect(await cache.getOrLoad("k", load)).toEqual({ value: "v", cached: false });
    expect(load).toHaveBeenCalledTimes(2);
    expect(cache.stats()).toMatchObject({ hits: 1, misses: 2 });
  });

  it("coalesces identical in-flight loads and never caches failures", async () => {
    const cache = new ResponseCache({ ttlSeconds: 60 });
    let resolve!: (v: string) => void;
    const load = vi.fn(() => new Promise<string>((r) => (resolve = r)));
    const p1 = cache.getOrLoad("k", load);
    const p2 = cache.getOrLoad("k", load);
    resolve("shared");
    expect(await p1).toEqual({ value: "shared", cached: false });
    expect(await p2).toEqual({ value: "shared", cached: true });
    expect(load).toHaveBeenCalledTimes(1);
    expect(cache.stats().coalesced).toBe(1);

    const failing = vi.fn(async () => {
      throw new Error("boom");
    });
    await expect(cache.getOrLoad("bad", failing)).rejects.toThrow("boom");
    await expect(cache.getOrLoad("bad", failing)).rejects.toThrow("boom");
    expect(failing).toHaveBeenCalledTimes(2);
  });
});

// ---------------------------------------------------------------------------
// request queue
// ---------------------------------------------------------------------------

describe("requestQueue", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("spaces request starts by 1/rps in FIFO order", async () => {
    const q = new RequestQueue({ rps: 1, marginMs: 0 });
    const t0 = Date.now();
    const starts: [string, number][] = [];
    const job = (name: string) => q.run(async () => void starts.push([name, Date.now() - t0]));
    const all = Promise.all([job("a"), job("b"), job("c")]);
    expect(q.stats().queued).toBe(2);
    await vi.advanceTimersByTimeAsync(2_500);
    await all;
    expect(starts).toEqual([["a", 0], ["b", 1000], ["c", 2000]]);
    expect(q.stats()).toMatchObject({ queued: 0, inflight: 0, total: 3, retries: 0 });
  });

  it("retries 429 honoring Retry-After, then succeeds", async () => {
    const q = new RequestQueue({ rps: 1, marginMs: 0 });
    const t0 = Date.now();
    const times: number[] = [];
    const fn = vi.fn(async () => {
      times.push(Date.now() - t0);
      if (times.length === 1) throw new HttpError(429, 5_000);
      return "ok";
    });
    const p = q.run(fn);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await p).toBe("ok");
    expect(times).toEqual([0, 5_000]);
    expect(q.stats()).toMatchObject({ retries: 1, total: 2, failures: 0 });
  });

  it("backs off exponentially on 5xx / network errors and gives up after maxRetries", async () => {
    const q = new RequestQueue({ rps: 100, marginMs: 0, maxRetries: 3, baseDelayMs: 100, random: () => 0.5 });
    const fn = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    const p = q.run(fn).catch((e) => e);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await p).toBeInstanceOf(TypeError);
    expect(fn).toHaveBeenCalledTimes(4);
    expect(q.stats()).toMatchObject({ retries: 3, failures: 1 });
  });

  it("does not retry 4xx other than 429", async () => {
    const q = new RequestQueue({ rps: 100, marginMs: 0 });
    const fn = vi.fn(async () => {
      throw new HttpError(400);
    });
    await expect(q.run(fn)).rejects.toBeInstanceOf(HttpError);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("parses Retry-After seconds and dates", () => {
    expect(parseRetryAfter("2")).toBe(2000);
    expect(parseRetryAfter(new Date(10_000).toUTCString(), 4_000)).toBe(6_000);
    expect(parseRetryAfter(null)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// RepliersProvider (mock fetch, no network)
// ---------------------------------------------------------------------------

const TEST_CONFIG: AppConfig = {
  repliersApiKey: "test-key",
  repliersBaseUrl: "https://api.test",
  port: 0,
  cacheTtlSeconds: 60,
  repliersRps: 1000,
  poolSize: 150,
  publicHost: null,
};

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

function makeProvider(fetchImpl: typeof fetch) {
  return new RepliersProvider({
    config: TEST_CONFIG,
    fetch: fetchImpl,
    queue: new RequestQueue({ rps: 1000, marginMs: 0, baseDelayMs: 1, maxDelayMs: 5 }),
  });
}

describe("RepliersProvider", () => {
  it("pushes filters down: both classes, styles, multipolygon map, newest first", () => {
    const p = buildFilterParams({ price_max: 600_000, beds_min: 3, baths_min: 2.5, home_types: ["house", "condo"] });
    expect(p).toMatchObject({
      status: "A", type: "sale", city: "Austin", class: ["residential", "condo"], propertyType: "Residential",
      style: ["Single Family Residence", "Condominium", "Apartment"],
      maxPrice: 600000, minBeds: 3, minBaths: 2,
    });
    // No quality pushdown, no under-contract exclusion (engine filters those)
    expect(Object.keys(p).filter((k) => /quality|lastStatus/i.test(k))).toEqual([]);
    for (const f of ["rooms", "nearby.amenities", "estimate.value", "lastStatus", "originalPrice", "simpleDaysOnMarket", "details", "lot", "imageInsights"])
      expect(LISTING_FIELDS.split(",")).toContain(f);
    expect(LISTING_FIELDS).not.toMatch(/score/);
    const map = JSON.parse(mapParamFor(["central", "east"]));
    expect(map).toHaveLength(2);
    expect(map[0][0][0]).toEqual(map[0][0][map[0][0].length - 1]);
  });

  it("fetches a 150 pool as two 100-row pages, post-filters, and caches", async () => {
    const urls: string[] = [];
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      urls.push(String(url));
      const page = Number(new URL(String(url)).searchParams.get("pageNum"));
      // page 1: house, condo, duplex (dropped: not a living type) + 97 house clones = 100 rows;
      // page 2: house again (deduped) + one more clone.
      const clone = (i: number): RawListing => ({ ...HOUSE, mlsNumber: `ACTCLONE${i}` });
      const listings = page === 1 ? [HOUSE, CONDO, DUPLEX, ...Array.from({ length: 97 }, (_, i) => clone(i))] : [HOUSE, clone(999)];
      return jsonResponse({ page, numPages: 2, count: 102, listings });
    }) as unknown as typeof fetch;
    const provider = makeProvider(fetchImpl);

    const res = await provider.search({ exclude_neighborhoods: [] });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const u = new URL(urls[0]);
    expect(u.pathname).toBe("/listings");
    expect(u.searchParams.getAll("class")).toEqual(["residential", "condo"]);
    expect(u.searchParams.get("resultsPerPage")).toBe("100");
    expect(u.searchParams.get("sortBy")).toBe("statusAscListDateDesc");
    expect(JSON.parse(u.searchParams.get("map")!)).toHaveLength(5);
    expect(res.listings).toHaveLength(100); // 102 rows - duplex - duplicate
    expect(res.listings.slice(0, 2).map((l) => l.id)).toEqual([HOUSE.mlsNumber, CONDO.mlsNumber]);
    expect(res.listings.at(-1)!.id).toBe("ACTCLONE999");
    expect(res.total).toBe(100);
    expect(res.num_pages).toBe(1);
    expect(res.cached).toBe(false);

    const again = await provider.search({ exclude_neighborhoods: [] });
    expect(again.cached).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(provider.stats().cache.hits).toBe(2);

    const excl = await provider.search({ exclude_neighborhoods: ["parker station"] });
    expect(excl.listings.map((l) => l.id)).toEqual([CONDO.mlsNumber]); // all houses are in Parker Station
  });

  it("has no image search", () => {
    const provider = makeProvider(vi.fn() as unknown as typeof fetch);
    expect((provider as unknown as Record<string, unknown>).rankByImage).toBeUndefined();
  });

  it("retries a 429 then succeeds; maps hard failures to ProviderError", async () => {
    let calls = 0;
    const flaky = vi.fn(async () =>
      ++calls === 1 ? jsonResponse({ error: "slow down" }, 429, { "retry-after": "0" }) : jsonResponse({ count: 0, numPages: 1, listings: [] }),
    ) as unknown as typeof fetch;
    const ok = await makeProvider(flaky).search({});
    expect(ok.listings).toEqual([]);
    expect(flaky).toHaveBeenCalledTimes(2);

    const bad = vi.fn(async () => jsonResponse([{ param: "minBaths", msg: "must be an integer" }], 400)) as unknown as typeof fetch;
    const err = await makeProvider(bad).search({}).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.code).toBe("bad_request");
    expect(err.message).not.toMatch(/test-key/);
    expect(bad).toHaveBeenCalledTimes(1);
  });

  it("getListing returns null on 404", async () => {
    const f = vi.fn(async () => new Response("", { status: 404 })) as unknown as typeof fetch;
    expect(await makeProvider(f).getListing("ACT0000000")).toBeNull();
    expect(await makeProvider(f).getListing("../etc")).toBeNull();
  });
});
