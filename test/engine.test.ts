import { describe, expect, it } from "vitest";
import type { Chip, Criteria, Listing, ListingAttrs, RegionId, WeightEvent } from "../src/types.js";
import { FEATURE_IDS, LIKE_CHIPS, PASS_CHIPS } from "../src/types.js";
import { CHIP_EVENTS, FEATURE_CATALOG, featureLabel, leanFor } from "../src/engine/featureCatalog.js";
import { buildPoolStats, percentile, standardize, baselineOf } from "../src/engine/standardize.js";
import {
  applyDelta,
  chipEvents,
  currentWeights,
  foldWeights,
  implicitEvents,
  IMPLICIT_EXCLUDED,
  modelEvent,
  removeEvents,
} from "../src/engine/weights.js";
import { scoreListing, whyLine } from "../src/engine/scoring.js";
import { checkHardCriteria, widenForQuery } from "../src/engine/criteria.js";
import { ALSO_WORTH_A_LOOK, LOW_POOL_THRESHOLD, pickBatch, poolCounts, rankAll, type BatchInput } from "../src/engine/batch.js";
import { learnedSummary, pills } from "../src/engine/summary.js";
import { REGION_NEIGHBORS } from "../src/engine/regionAdjacency.js";

const NOW = Date.parse("2026-12-11T12:00:00Z");
const DAY = 86_400_000;

type HomeOpts = Partial<Listing> & {
  kitchen?: number | null;
  bathroom?: number | null;
  overall?: number | null;
  daysAgo?: number;
  a?: ListingAttrs;
};

let seq = 0;
function home(o: HomeOpts = {}): Listing {
  seq++;
  const { kitchen, bathroom, overall, daysAgo, a, ...rest } = o;
  const d = daysAgo ?? seq;
  return {
    id: `L${seq}`,
    address: `${seq} Test St`,
    city: "Austin",
    zip: "78702",
    neighborhood: "Mueller",
    lat: null,
    lng: null,
    region: "central",
    price: 500_000,
    beds: 3,
    baths: 2,
    sqft: 1800,
    year_built: 2000,
    lot_acres: 0.2,
    home_type: "house",
    property_type_label: "Single Family",
    list_date: new Date(NOW - d * DAY).toISOString(),
    days_on_market: d,
    quality: {
      kitchen: kitchen === undefined ? 3 : kitchen,
      bathroom: bathroom === undefined ? 3 : bathroom,
      bedroom: 3,
      living: 3,
      dining: 3,
      exterior: 3,
      overall: overall === undefined ? 3 : overall,
    },
    photos: [],
    description: "",
    facts: {},
    attrs: { ...a },
    under_contract: false,
    ...rest,
  };
}

const NEIGHBORHOODS = ["Mueller", "Hyde Park", "Zilker", "Crestview", "Montopolis"];
const REGIONS: RegionId[] = ["central", "north", "east", "south", "west"];

/** n varied listings, deterministic; listed 1..n days ago in order. */
function syntheticPool(n = 40): Listing[] {
  const out: Listing[] = [];
  for (let i = 0; i < n; i++) {
    out.push(
      home({
        price: 350_000 + ((i * 37_000) % 330_000),
        beds: 2 + (i % 3),
        baths: 1 + (i % 3) * 0.5 + (i % 2),
        sqft: 1100 + ((i * 173) % 1600),
        year_built: 1950 + ((i * 7) % 72),
        lot_acres: 0.1 + ((i * 3) % 30) / 100,
        kitchen: 2 + ((i * 5) % 9) / 2.5,
        bathroom: 2 + ((i * 3) % 9) / 2.5,
        overall: 2 + ((i * 4) % 9) / 2.5,
        neighborhood: NEIGHBORHOODS[i % NEIGHBORHOODS.length],
        region: REGIONS[i % 2 === 0 ? 0 : 1 + (i % 4)],
        daysAgo: i + 1,
        a: {
          stone_counters: i % 3 === 0,
          center_island: i % 4 === 0 ? true : i % 4 === 1 ? false : null,
          kw_natural_light: i % 5 === 0,
          garage_spaces: i % 4,
        },
      }),
    );
  }
  return out;
}

const allCriteria: Criteria = { regions: [...REGIONS], home_types: ["house", "townhome", "condo"] };

function input(o: Partial<BatchInput>): BatchInput {
  return { pool: [], criteria: allCriteria, events: [], shownIds: new Set(), now: NOW, ...o };
}

const ids = (ls: { listing: Listing }[]) => ls.map((h) => h.listing.id);
const chipOf = (chip: Chip, l: Listing, t = NOW) => chipEvents(chip, l, t);

// ---------------------------------------------------------------------------

describe("featureCatalog", () => {
  it("has an entry for every FeatureId and every chip", () => {
    for (const f of FEATURE_IDS) {
      expect(FEATURE_CATALOG[f]).toMatchObject({ id: f });
      expect(FEATURE_CATALOG[f].label.length).toBeGreaterThan(0);
    }
    for (const c of [...LIKE_CHIPS, ...PASS_CHIPS]) expect(CHIP_EVENTS[c].length).toBeGreaterThan(0);
    expect(featureLabel("neighborhood:Mueller")).toBe("Mueller");
    expect(leanFor("year_built", 1)).toEqual({ toward: false, text: "older homes" });
  });
});

describe("standardize", () => {
  it("percentile ranks with ties averaged", () => {
    expect(percentile([1, 2, 2, 3], 2)).toBe(0.5);
    expect(percentile([1, 2, 2, 3], 1)).toBe(0);
    expect(percentile([1, 2, 2, 3], 3)).toBe(1);
    expect(percentile([5], 5)).toBe(0.5);
    expect(percentile([1, 3], 2)).toBe(0.5); // not in pool: as if inserted
  });

  it("standardizes each feature to 0..1 and leaves unknowns out", () => {
    const pool = [
      home({ sqft: 1000, daysAgo: 4, lot_acres: 0.1, a: { hoa_fee: 0, estimate_value: 550_000, original_price: 550_000 } }),
      home({ sqft: 2000, daysAgo: 3, lot_acres: 1, a: { hoa_fee: 100, stone_counters: true } }),
      home({ sqft: 2000, daysAgo: 2, lot_acres: 0.2, a: { hoa_fee: 50, stone_counters: false } }),
      home({ sqft: 3000, daysAgo: 1, lot_acres: 0.3, home_type: "condo", beds: 5, baths: 1, a: { half_baths: 1, stories: 2, garage_spaces: 6 } }),
      home({ sqft: null, home_type: null, beds: null, kitchen: null, daysAgo: 5, a: { stone_counters: null } }),
    ];
    const stats = buildPoolStats(pool);
    const x = pool.map((l) => standardize(l, stats));
    expect(x.slice(0, 4).map((v) => v.sqft)).toEqual([0, 0.5, 0.5, 1]);
    expect(x[4].sqft).toBeUndefined();
    expect(x[4].q_kitchen).toBeUndefined();
    expect(x[4].beds).toBeUndefined();
    expect(x[4].type_house).toBeUndefined();
    expect(x[4].stone_counters).toBeUndefined();
    expect(x[0].q_kitchen).toBe(0.5);
    expect(x[0].beds).toBe(0.5); // 3 on 1..5
    expect(x[3].beds).toBe(1);
    expect(x[3].baths).toBe(0);
    expect(x[0].baths).toBeCloseTo(1 / 3);
    expect(x[3]).toMatchObject({ half_baths: 0.5, stories: 0.5, garage_spaces: 1, type_condo: 1, type_house: 0 });
    expect(x[1].stone_counters).toBe(1);
    expect(x[2].stone_counters).toBe(0);
    expect(x[0].hoa_fee).toBe(0); // 0 = none, included
    expect(x[1].hoa_fee).toBe(1);
    expect(x[0].price_cut).toBeCloseTo(0.0909 / 0.3, 2); // 50k off 550k
    expect(x[1].price_cut).toBe(0);
    expect(x[0].below_estimate).toBe(0.5); // only one with an estimate
    expect(x[1].below_estimate).toBeUndefined();
    expect(x[1].lot_size).toBe(1); // largest lot
    // baseline: newest list_date = 1
    expect(baselineOf(pool[3], stats)).toBe(1);
    expect(baselineOf(pool[4], stats)).toBe(0);
    expect(baselineOf(pool[1], stats)).toBeCloseTo(0.5);
  });
});

describe("weight events", () => {
  const h = home({ address: "4408 Scottsdale Rd", neighborhood: "Montopolis" });

  it("every chip produces its table events", () => {
    for (const chip of [...LIKE_CHIPS, ...PASS_CHIPS]) {
      const evs = chipOf(chip, h);
      const want = CHIP_EVENTS[chip].map((s) => ({
        feature: s.feature === "neighborhood" ? "neighborhood:Montopolis" : s.feature,
        delta: s.delta,
      }));
      expect(evs.map((e) => ({ feature: e.feature, delta: e.delta }))).toEqual(want);
      for (const e of evs) {
        expect(e).toMatchObject({ source: "chip", chip, from_listing_id: h.id, created_at: NOW, reason: `${chip} on 4408 Scottsdale Rd` });
      }
    }
    expect(chipOf("Great kitchen", h).map((e) => [e.feature, e.delta])).toEqual([
      ["q_kitchen", 0.5],
      ["stone_counters", 0.25],
      ["center_island", 0.25],
    ]);
    expect(chipOf("Wrong area", h)).toMatchObject([{ feature: "neighborhood:Montopolis", delta: -0.75 }]);
    expect(chipOf("Great location", home({ neighborhood: null }))).toEqual([]);
    const all = [...LIKE_CHIPS, ...PASS_CHIPS].flatMap((c) => chipOf(c, h));
    expect(new Set(all.map((e) => e.id)).size).toBe(all.length);
  });

  it("diminishing returns and clamp", () => {
    expect(applyDelta(0, 0.5)).toBe(0.5);
    expect(applyDelta(0.5, 0.5)).toBeCloseTo(0.5 + 0.5 * (1 - 0.5 / 3));
    expect(applyDelta(1.5, -0.5)).toBe(1); // toward 0: full delta
    expect(applyDelta(-1.5, 0.5)).toBe(-1);
    expect(applyDelta(0.2, -1)).toBeCloseTo(-0.8);
    expect(applyDelta(2.99, 3)).toBeLessThanOrEqual(3);
    expect(applyDelta(3, 1)).toBe(3);
    const many: WeightEvent[] = Array.from({ length: 60 }, (_, i) => modelEvent({ feature: "sqft", delta: 1, reason: "big" }, NOW + i));
    const w = foldWeights(many).get("sqft")!;
    expect(w).toBeGreaterThan(2.9);
    expect(w).toBeLessThanOrEqual(3);
    // created_at order, not array order
    const a = modelEvent({ feature: "sqft", delta: 1, reason: "a" }, NOW + 10);
    const b = modelEvent({ feature: "sqft", delta: -0.5, reason: "b" }, NOW);
    expect(foldWeights([a, b]).get("sqft")).toBeCloseTo(-0.5 + 1); // b first, then a moves toward 0 (full) and past it
    expect(foldWeights([b, a]).get("sqft")).toBeCloseTo(0.5);
  });

  it("removeEvents by id and by feature", () => {
    const evs = [...chipOf("Great kitchen", h), ...chipOf("Too old", h)];
    expect(removeEvents(evs, { eventIds: [evs[0].id] })).toHaveLength(evs.length - 1);
    expect(removeEvents(evs, { features: ["year_built"] }).map((e) => e.feature)).not.toContain("year_built");
  });

  it("model events: validates feature, delta and reason", () => {
    const e = modelEvent({ feature: "q_kitchen", delta: 0.5, reason: "cooks a lot" }, NOW);
    expect(e).toMatchObject({ feature: "q_kitchen", delta: 0.5, source: "text", created_at: NOW, reason: "cooks a lot" });
    expect(modelEvent({ feature: "neighborhood:Hyde Park", delta: -1, reason: "too busy" }, NOW).feature).toBe("neighborhood:Hyde Park");
    expect(() => modelEvent({ feature: "kitchen_quality", delta: 0.5, reason: "x" })).toThrow(/Unknown feature.*q_kitchen/);
    expect(() => modelEvent({ feature: "neighborhood:", delta: 0.5, reason: "x" })).toThrow(/Unknown feature/);
    expect(() => modelEvent({ feature: "sqft", delta: 1.5, reason: "x" })).toThrow(/between -1 and 1.*0\.25 mild/);
    expect(() => modelEvent({ feature: "sqft", delta: 0, reason: "x" })).toThrow(/delta/);
    expect(() => modelEvent({ feature: "sqft", delta: Number.NaN, reason: "x" })).toThrow(/delta/);
    expect(() => modelEvent({ feature: "sqft", delta: 0.5, reason: "  " })).toThrow(/reason is required/);
    expect(() => modelEvent({ feature: "sqft", delta: 0.5, reason: "x".repeat(121) })).toThrow(/120/);
  });

  it("implicit nudges: ±0.15 on the 3 standout features, never price or type", () => {
    const pool = syntheticPool(20);
    const odd = home({
      sqft: 4000,
      lot_acres: 2,
      price: 900_000,
      kitchen: 3.4,
      year_built: 1990,
      a: { private_pool: true },
    });
    pool.push(odd);
    for (const l of pool.slice(0, 20)) l.attrs.private_pool = false;
    const stats = buildPoolStats(pool);
    const liked = implicitEvents("like", odd, stats, NOW);
    expect(liked).toHaveLength(3);
    expect(liked.map((e) => e.feature).sort()).toEqual(["lot_size", "private_pool", "sqft"]);
    for (const e of liked) {
      expect(e.delta).toBe(0.15);
      expect(e).toMatchObject({ source: "implicit", reason: `liked ${odd.address}`, from_listing_id: odd.id });
      expect(IMPLICIT_EXCLUDED.has(e.feature as never)).toBe(false);
    }
    const passed = implicitEvents("pass", odd, stats, NOW);
    expect(passed.every((e) => e.delta === -0.15 && e.reason === `passed ${odd.address}`)).toBe(true);
    // a home that stands out by being small: like => prefer smaller
    const tiny = pool.find((l) => l.sqft === Math.min(...pool.map((p) => p.sqft ?? Infinity)))!;
    const ev = implicitEvents("like", tiny, stats, NOW).find((e) => e.feature === "sqft");
    if (ev) expect(ev.delta).toBe(-0.15);
  });
});

describe("scoring", () => {
  it("baseline plus weighted deviations; unknown adds 0", () => {
    const pool = [home({ kitchen: 6, daysAgo: 2 }), home({ kitchen: 0, daysAgo: 1 }), home({ kitchen: null, daysAgo: 3 })];
    const stats = buildPoolStats(pool);
    const weights = new Map([["q_kitchen", 1]]);
    const [a, b, c] = pool.map((l) => scoreListing(l, { stats, weights }));
    expect(a.score).toBeCloseTo(0.5 + 0.5);
    expect(b.score).toBeCloseTo(1 - 0.5);
    expect(c.score).toBe(0);
    expect(a.top_factors).toEqual([{ feature: "q_kitchen", label: "kitchen excellent", contribution: 0.5 }]);
    expect(b.top_factors).toEqual([]);
    expect(c.contributions).toEqual({});
  });

  it("neighborhood bonus and penalty, never removal", () => {
    const m = home({ neighborhood: "Mueller", daysAgo: 2 });
    const z = home({ neighborhood: "Montopolis", daysAgo: 1 });
    const pool = [m, z, home({ neighborhood: "Zilker", daysAgo: 3 }), home({ neighborhood: "Zilker", daysAgo: 4 }), home({ neighborhood: "Zilker", daysAgo: 5 })];
    const stats = buildPoolStats(pool);
    const plus = foldWeights(chipOf("Great location", m));
    expect(scoreListing(m, { stats, weights: plus }).score - baselineOf(m, stats)).toBeCloseTo(0.25);
    expect(baselineOf(z, stats) - baselineOf(m, stats)).toBeCloseTo(0.25);
    expect(scoreListing(z, { stats, weights: plus }).score).toBe(baselineOf(z, stats));
    expect(scoreListing(m, { stats, weights: plus }).top_factors[0]).toMatchObject({ feature: "neighborhood:Mueller", label: "in Mueller" });
    const minusEvents = chipOf("Wrong area", z);
    const minus = foldWeights(minusEvents);
    expect(scoreListing(z, { stats, weights: minus }).score - baselineOf(z, stats)).toBeCloseTo(-0.375);
    const ranked = rankAll(input({ pool, events: minusEvents }));
    expect(ids(ranked)).toContain(z.id);
    // z was the newest home; the penalty drops it below m, but it stays in the list
    expect(ids(ranked).indexOf(z.id)).toBeGreaterThan(ids(ranked).indexOf(m.id));
    expect(ids(rankAll(input({ pool })))[0]).toBe(z.id);
  });

  it("why line: notable facts with no weights, top factors after", () => {
    const pool = syntheticPool(10);
    const stats = buildPoolStats(pool);
    const l = pool[0];
    expect(whyLine(l, scoreListing(l, { stats, weights: new Map() }), NOW)).toMatch(/^Listed 1 day ago/);
    const k = home({ kitchen: 5.5, year_built: 2016, a: { stone_counters: true } });
    const s2 = buildPoolStats([...pool, k]);
    const w = foldWeights([...chipOf("Great kitchen", k), ...chipOf("Too old", k)]);
    const scored = scoreListing(k, { stats: s2, weights: w });
    expect(scored.top_factors.map((f) => f.feature)).toEqual(["q_kitchen", "year_built", "stone_counters"]);
    expect(whyLine(k, scored, NOW)).toBe("Kitchen excellent, built 2016, stone counters");
  });
});

describe("criteria", () => {
  const c: Criteria = { regions: ["central"], home_types: ["house"], price_min: 300_000, price_max: 500_000, beds_min: 3, baths_min: 2 };
  it("reports misses with margin and human text", () => {
    expect(checkHardCriteria(home({ price: 535_000 }), c).misses).toEqual([
      { kind: "price_over", amount: 35_000, withinMargin: true, text: "$35k over your max" },
    ]);
    expect(checkHardCriteria(home({ price: 560_000 }), c).misses[0].withinMargin).toBe(false);
    expect(checkHardCriteria(home({ beds: 2 }), c).misses[0]).toMatchObject({ kind: "beds", withinMargin: true, text: "2 beds, 1 under your minimum" });
    expect(checkHardCriteria(home({ region: "east" }), c).misses[0]).toMatchObject({ kind: "region", withinMargin: true, text: "in East, next to Central" });
    expect(checkHardCriteria(home({ home_type: "condo" }), c).misses[0]).toMatchObject({ kind: "home_type", withinMargin: false });
    expect(checkHardCriteria(home({ beds: null }), c).ok).toBe(true);
  });
  it("widens for the query", () => {
    const q = widenForQuery({ ...c, regions: ["north"] });
    expect(q).toMatchObject({ price_max: 550_000, price_min: 270_000, beds_min: 2, baths_min: 1, home_types: ["house"] });
    expect(q.regions?.sort()).toEqual(["central", "east", "north", "west"]);
    expect(REGION_NEIGHBORS.central).toHaveLength(4);
  });
});

describe("pickBatch", () => {
  it("round 1: newest first, 3 homes, no repeats across rounds, running_low", () => {
    const pool = syntheticPool();
    const r1 = pickBatch(input({ pool }));
    expect(r1.homes.map((h) => h.slot)).toEqual(["close", "close", "stretch"]);
    expect(ids(r1.homes)).toEqual([pool[0].id, pool[1].id, pool[2].id]);
    expect(r1.homes[2].stretch_reason).toBe(ALSO_WORTH_A_LOOK);
    expect(r1.homes[0].why).toMatch(/^Listed 1 day ago/);
    expect(r1.homes[0].top_factors).toEqual([]);
    expect(r1.pool_remaining).toBe(37);

    const shown = new Set<string>();
    let last = r1;
    for (let round = 0; round < 13; round++) {
      last = pickBatch(input({ pool, shownIds: shown }));
      for (const h of last.homes) {
        expect(shown.has(h.listing.id)).toBe(false);
        shown.add(h.listing.id);
      }
      expect(last.running_low).toBe(last.pool_remaining < LOW_POOL_THRESHOLD);
    }
    expect(last.pool_remaining).toBe(1);
    expect(last.running_low).toBe(true);
    expect(poolCounts(input({ pool, shownIds: shown }))).toMatchObject({ inside: 1, buffer: 0, unseen: 1, shown: 39 });
  });

  it("one chip nudges modestly; the same chip over 4 rounds dominates", () => {
    const pool = syntheticPool();
    const k = (l: Listing) => l.quality.kitchen ?? 0;
    const order = (events: WeightEvent[]) => ids(rankAll(input({ pool, events })));
    const base = order([]);
    const rated = pool[5];
    const one = chipOf("Great kitchen", rated);
    const after1 = order(one);
    // Some strong-kitchen home moves up, but nobody jumps more than ~a third of the pool
    const strong = pool.filter((l) => k(l) >= 4.8).map((l) => l.id);
    expect(strong.some((id) => after1.indexOf(id) < base.indexOf(id))).toBe(true);
    const maxShift = Math.max(...pool.map((l) => Math.abs(after1.indexOf(l.id) - base.indexOf(l.id))));
    expect(maxShift).toBeLessThanOrEqual(14);
    // the newest home is still near the top (a nudge, not a takeover)
    expect(after1.indexOf(base[0])).toBeLessThan(5);

    // 4 rounds of "Great kitchen" (+ a pass on a dated kitchen): kitchen quality now dominates.
    const evs: WeightEvent[] = [];
    for (let r = 0; r < 4; r++) evs.push(...chipOf("Great kitchen", pool[r], NOW + r * 1000));
    const w = foldWeights(evs).get("q_kitchen")!;
    expect(w).toBeGreaterThan(1.5);
    const b4 = pickBatch(input({ pool, events: evs }));
    const KITCHEN = ["q_kitchen", "stone_counters", "center_island"];
    for (const h of b4.homes) expect(KITCHEN).toContain(h.top_factors[0]?.feature);
    expect(b4.homes.filter((h) => k(h.listing) >= 4).length).toBeGreaterThanOrEqual(2);
    expect(ids(b4.homes)).not.toEqual(ids(pickBatch(input({ pool })).homes));
    expect(b4.homes[0].why.toLowerCase()).toContain("kitchen");
  });

  it("missing data ranks lower but is never excluded", () => {
    const pool = [home({ kitchen: 5, daysAgo: 2 }), home({ kitchen: null, daysAgo: 1 }), home({ kitchen: 3, daysAgo: 3 }), home({ kitchen: 1.5, daysAgo: 4 })];
    const events = [0, 1, 2].flatMap((i) => chipOf("Great kitchen", pool[0], NOW + i));
    const ranked = rankAll(input({ pool, events }));
    expect(ids(ranked)).toHaveLength(4);
    expect(ranked[0].listing.id).toBe(pool[0].id); // known strong kitchen beats newer unknown
    expect(poolCounts(input({ pool, events })).inside).toBe(4);
    const b = pickBatch(input({ pool, events }));
    expect(ids(b.homes)).toEqual([pool[0].id, pool[1].id, pool[2].id]);
  });

  it("stretch: a buffer home within the top 10, labeled with the miss and its best factor", () => {
    const criteria: Criteria = { regions: ["central"], home_types: ["house"], price_max: 500_000 };
    const inside = Array.from({ length: 12 }, (_, i) => home({ price: 450_000, daysAgo: 3 + i }));
    const over = home({ price: 535_000, daysAgo: 1, kitchen: 5.5 });
    const east = home({ price: 450_000, region: "east", daysAgo: 2 });
    const far = home({ price: 700_000, daysAgo: 1 }); // beyond buffer: excluded
    const pool = [...inside, over, east, far];
    const b = pickBatch(input({ pool, criteria }));
    expect(b.homes[2]).toMatchObject({ slot: "stretch", stretch_reason: "Stretch: $35k over your max", misses: ["criteria:price_over"] });
    expect(ids(b.homes)).not.toContain(far.id);
    expect(ids(rankAll(input({ pool, criteria })))).not.toContain(far.id);
    const withK = pickBatch(input({ pool, criteria, events: chipOf("Great kitchen", inside[0]) }));
    expect(withK.homes[2].stretch_reason).toBe("Stretch: $35k over your max, but kitchen excellent");
    // once the price stretch is shown, the region stretch is next
    const b2 = pickBatch(input({ pool, criteria, shownIds: [over.id] }));
    expect(b2.homes[2].stretch_reason).toBe("Stretch: in East, next to Central");
    expect(poolCounts(input({ pool, criteria }))).toMatchObject({ inside: 12, buffer: 2 });
  });

  it("stretch falls back to the #3 inside home when no buffer home ranks in the top 10", () => {
    const criteria: Criteria = { regions: ["central"], home_types: ["house"], price_max: 500_000 };
    const inside = Array.from({ length: 12 }, (_, i) => home({ price: 450_000, daysAgo: 1 + i }));
    const oldOver = home({ price: 520_000, daysAgo: 40 });
    const pool = [...inside, oldOver];
    const b = pickBatch(input({ pool, criteria }));
    expect(ids(b.homes)).toEqual([inside[0].id, inside[1].id, inside[2].id]);
    expect(b.homes[2]).toMatchObject({ slot: "stretch", stretch_reason: ALSO_WORTH_A_LOOK });
  });

  it("fills close slots from buffer when fewer than 2 inside", () => {
    const criteria: Criteria = { regions: ["central"], home_types: ["house"], beds_min: 3 };
    const pool = [home({ daysAgo: 3 }), home({ beds: 2, daysAgo: 1 }), home({ beds: 2, daysAgo: 2 })];
    const b = pickBatch(input({ pool, criteria }));
    expect(b.homes.map((h) => [h.slot, h.stretch_reason])).toEqual([
      ["close", null],
      ["close", "Almost: 2 beds, 1 under your minimum"],
      ["stretch", "Stretch: 2 beds, 1 under your minimum"],
    ]);
  });

  it("under_contract: never in a batch, still in rankAll", () => {
    const pool = syntheticPool(8);
    pool[0].under_contract = true;
    const b = pickBatch(input({ pool }));
    expect(ids(b.homes)).not.toContain(pool[0].id);
    expect(ids(b.homes)[0]).toBe(pool[1].id);
    const all = rankAll(input({ pool }));
    expect(all).toHaveLength(8);
    expect(all[0].listing.id).toBe(pool[0].id);
    expect(poolCounts(input({ pool }))).toMatchObject({ inside: 7, unseen: 7 });
    expect(b.pool_remaining).toBe(4);
  });
});

describe("summary", () => {
  it("currentWeights, pills and the learned sentence", () => {
    const h = home({ address: "1 Elm St", neighborhood: "Mueller" });
    const z = home({ address: "2 Oak St", neighborhood: "Montopolis" });
    expect(learnedSummary(currentWeights([]))).toBe("");
    const events = [
      ...chipOf("Great kitchen", h, NOW),
      ...chipOf("Great kitchen", z, NOW + 1),
      ...chipOf("Love the yard", h, NOW + 2),
      ...chipOf("Too old", z, NOW + 3),
      ...chipOf("Too old", h, NOW + 4),
      ...chipOf("Wrong area", z, NOW + 5),
      ...chipOf("Great location", h, NOW + 6),
    ];
    const ws = currentWeights(events);
    for (let i = 1; i < ws.length; i++) expect(Math.abs(ws[i - 1].weight)).toBeGreaterThanOrEqual(Math.abs(ws[i].weight));
    const k = ws.find((w) => w.feature === "q_kitchen")!;
    expect(k).toMatchObject({ label: "Kitchen quality", direction: "more", strength: "strong", reasons: ["Great kitchen on 2 Oak St", "Great kitchen on 1 Elm St"] });
    expect(ws.find((w) => w.feature === "stone_counters")!.strength).toBe("slight");
    expect(ws.find((w) => w.feature === "neighborhood:Montopolis")).toMatchObject({ direction: "less", label: "Montopolis" });

    const ps = pills(ws);
    expect(ps.length).toBeLessThanOrEqual(6);
    const labels = Object.fromEntries(ps.map((p) => [p.id, p.label]));
    expect(labels.q_kitchen).toBe("+ Updated kitchens");
    expect(labels.year_built).toBe("− Older homes");
    expect(labels["neighborhood:Montopolis"]).toBe("− Montopolis");
    expect(labels["neighborhood:Mueller"]).toBe("+ Mueller");
    expect(learnedSummary(ws)).toBe("Leaning toward updated kitchens; away from older homes and Montopolis.");
    expect(learnedSummary(currentWeights([...chipOf("Great kitchen", h), ...chipOf("Love the yard", h, NOW + 1)].filter((e) => e.delta === 0.5)))).toBe(
      "Leaning toward bigger lots and updated kitchens.",
    );
  });
});
