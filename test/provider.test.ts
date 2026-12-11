import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppConfig } from "../src/config.js";
import { REGIONS, regionFor, regionsForWidget } from "../src/regions.js";
import {
  CDN_BASE,
  formatAddress,
  homeTypeFor,
  normalizeListing,
  stripSampleData,
  titleCase,
  type RawListing,
} from "../src/provider/normalize.js";
import {
  ProviderError,
  RepliersProvider,
  buildFilterParams,
  mapParamFor,
  qualityBinsAtLeast,
} from "../src/provider/RepliersProvider.js";
import { HttpError, RequestQueue, parseRetryAfter } from "../src/provider/requestQueue.js";
import { ResponseCache, cacheKey } from "../src/provider/responseCache.js";

const fixture: RawListing[] = JSON.parse(
  readFileSync(new URL("./fixtures/repliers-listings.json", import.meta.url), "utf8"),
);
const [HOUSE, CONDO, DUPLEX] = fixture;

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

  it("reads quantitative quality; exterior = front, falling back to back of structure", () => {
    const house = normalizeListing(HOUSE);
    const f = HOUSE.imageInsights!.summary!.quality!.quantitative!.features!;
    expect(house.quality.kitchen).toBeCloseTo(Number(f.kitchen));
    expect(house.quality.living).toBeCloseTo(Number(f.livingRoom));
    expect(house.quality.exterior).toBeCloseTo(Number(f.frontOfStructure));
    expect(house.quality.overall).toBeCloseTo(Number(HOUSE.imageInsights!.summary!.quality!.quantitative!.overall));

    const duplex = normalizeListing(DUPLEX);
    const df = DUPLEX.imageInsights!.summary!.quality!.quantitative!.features!;
    expect(duplex.quality.exterior).toBeCloseTo(Number(df.backOfStructure));

    expect(normalizeListing(CONDO).quality.exterior).toBeNull();
    expect(normalizeListing({ mlsNumber: "X1" }).quality).toEqual({
      kitchen: null, bathroom: null, living: null, exterior: null, overall: null,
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

  it("formats address, neighborhood, numbers, region and image score", () => {
    const house = normalizeListing(HOUSE);
    expect(house.id).toBe(HOUSE.mlsNumber);
    expect(house.address).toBe("7701 Saddle Up Dr");
    expect(house.neighborhood).toBe("Parker Station");
    expect(house.region).toBe(regionFor(house.lat, house.lng));
    expect(house.region).not.toBeNull();
    expect(house.image_score).toBeCloseTo(0.65026283);
    expect(typeof house.sqft).toBe("number");
    expect(typeof house.year_built).toBe("number");
    expect(house.list_date).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    const condo = normalizeListing(CONDO);
    expect(condo.address).toMatch(/^\d+ Kramer \w+ #19$/);
    expect(condo.image_score).toBeNull();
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
    const p = buildFilterParams({ price_max: 600_000, beds_min: 3, baths_min: 2.5, home_types: ["house", "condo"], quality_min: { kitchen: 4, overall: 3.5 } });
    expect(p).toMatchObject({
      status: "A", type: "sale", city: "Austin", class: ["residential", "condo"], propertyType: "Residential",
      style: ["Single Family Residence", "Condominium", "Apartment"],
      maxPrice: 600000, minBeds: 3, minBaths: 2, minQuality: 3.5,
      kitchenQuality: ["above average", "excellent"],
    });
    expect(qualityBinsAtLeast(3.5)).toEqual(["average", "above average", "excellent"]);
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

  it("sends imageSearchItems in one POST with the same filters", async () => {
    let req: { url: string; init: RequestInit } | null = null;
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      req = { url: String(url), init: init! };
      return jsonResponse({ page: 1, numPages: 1, count: 50, listings: [HOUSE] });
    }) as unknown as typeof fetch;
    const provider = makeProvider(fetchImpl);
    const res = await provider.rankByImage("bright airy natural light", { price_max: 600_000, regions: ["east"] });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(req!.init.method).toBe("POST");
    const body = JSON.parse(String(req!.init.body));
    expect(body.imageSearchItems).toEqual([{ type: "text", value: "bright airy natural light", boost: 1 }]);
    expect(JSON.parse(body.map)).toHaveLength(1);
    const u = new URL(req!.url);
    expect(u.searchParams.get("maxPrice")).toBe("600000");
    expect(u.searchParams.get("resultsPerPage")).toBe("50");
    expect(u.searchParams.has("pageNum")).toBe(false);
    const headers = req!.init.headers as Record<string, string>;
    expect(headers["REPLIERS-API-KEY"]).toBe("test-key");
    // HOUSE is in east? only kept if regionFor agrees
    const expected = normalizeListing(HOUSE).region === "east" ? 1 : 0;
    expect(res.listings).toHaveLength(expected);
    if (expected) expect(res.listings[0].image_score).toBeCloseTo(0.65026283);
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
