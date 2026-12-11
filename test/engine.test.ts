import { describe, expect, it } from "vitest";
import type { Chip, Criteria, Listing, RegionId, Rule } from "../src/types.js";
import { LIKE_CHIPS, PASS_CHIPS } from "../src/types.js";
import { buildContext, lightPercentiles, type EngineContext } from "../src/engine/features.js";
import {
  chipToRules,
  evaluateRule,
  mergeRules,
  normalizeModelRule,
  ruleLabel,
} from "../src/engine/rules.js";
import { checkHardCriteria, widenForQuery } from "../src/engine/criteria.js";
import { LOW_POOL_THRESHOLD, pickBatch, poolCounts, rankAll, type BatchInput } from "../src/engine/batch.js";
import { rulesToQuery } from "../src/engine/pushdown.js";
import { learnedSummary, pills } from "../src/engine/summary.js";
import { REGION_NEIGHBORS } from "../src/engine/regionAdjacency.js";

const NOW = Date.parse("2026-12-11T12:00:00Z");
const DAY = 86_400_000;

let seq = 0;
function home(o: Partial<Listing> & { kitchen?: number | null; bathroom?: number | null; overall?: number | null } = {}): Listing {
  seq++;
  const { kitchen, bathroom, overall, ...rest } = o;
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
    list_date: new Date(NOW - seq * DAY).toISOString(),
    days_on_market: seq,
    quality: {
      kitchen: kitchen === undefined ? 3 : kitchen,
      bathroom: bathroom === undefined ? 3 : bathroom,
      living: 3,
      exterior: 3,
      overall: overall === undefined ? 3 : overall,
    },
    photos: [],
    description: "",
    facts: {},
    image_score: null,
    ...rest,
  };
}

/** The doc's rated home H: built 1978, 1500 sqft, $520k, kitchen 3.0. */
function H(o: Partial<Listing> = {}): Listing {
  return home({ year_built: 1978, sqft: 1500, price: 520_000, kitchen: 3, bathroom: 3, overall: 3, lot_acres: 0.2, neighborhood: "Montopolis", image_score: 0.5, ...o });
}

const NEIGHBORHOODS = ["Mueller", "Hyde Park", "Zilker", "Crestview", "Montopolis"];
const REGIONS: RegionId[] = ["central", "north", "east", "south", "west"];

/** ~40 varied listings, deterministic. */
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
        image_score: i % 7 === 0 ? null : (i * 13) % 40,
        list_date: new Date(NOW - (i + 1) * DAY).toISOString(),
      }),
    );
  }
  return out;
}

const ctxFor = (ls: Listing[]): EngineContext => ({ ...buildContext(ls), now: NOW });
const allCriteria: Criteria = { regions: ["central", "north", "east", "south", "west"], home_types: ["house", "townhome", "condo"] };

function input(o: Partial<BatchInput>): BatchInput {
  return { pool: [], criteria: allCriteria, rules: [], likes: [], passes: [], shownIds: new Set(), now: NOW, ...o };
}

// ---------------------------------------------------------------------------

describe("chipToRules", () => {
  const h = H();
  const ctx = ctxFor([h, home({ image_score: 0.1 }), home({ image_score: 0.9 })]);
  const one = (chip: Chip, l = h) => chipToRules(chip, LIKE_CHIPS.includes(chip as never) ? "like" : "pass", l, ctx);

  it("maps each chip per the table", () => {
    expect(one("Great kitchen")).toMatchObject([{ attribute: "kitchen_quality", op: ">=", value: 4, label: "Kitchen good or better" }]);
    expect(one("Great kitchen", H({ quality: { kitchen: 4.6, bathroom: 3, living: 3, exterior: 3, overall: 3 } }))[0].value).toBe(4.6);
    expect(one("Dated kitchen")).toMatchObject([{ attribute: "kitchen_quality", op: ">", value: 3, label: "Kitchen above average" }]);
    expect(one("Nice bathrooms")).toMatchObject([{ attribute: "bathroom_quality", op: ">=", value: 4 }]);
    expect(one("Dated bathrooms")).toMatchObject([{ attribute: "bathroom_quality", op: ">", value: 3 }]);
    const modern = one("Modern and updated");
    expect(modern).toHaveLength(2);
    expect(modern).toMatchObject([
      { attribute: "overall_quality", op: ">=", value: 3 },
      { attribute: "year_built", op: ">=", value: 1968 },
    ]);
    expect(one("Too old")).toMatchObject([{ attribute: "year_built", op: ">", value: 1978, label: "Built after 1978" }]);
    expect(one("Old-home charm")).toMatchObject([{ attribute: "year_built", op: "<=", value: 1993 }]);
    expect(one("Too plain")).toMatchObject([{ attribute: "overall_quality", op: ">", value: 3 }]);
    expect(one("Love the yard")).toMatchObject([{ attribute: "lot_size", op: ">=", value: 0.18, label: "Lot 0.18+ acres" }]);
    expect(one("Small or no yard")).toMatchObject([{ attribute: "lot_size", op: ">", value: 0.2 }]);
    expect(one("Good size")).toMatchObject([{ attribute: "sqft", op: ">=", value: 1350, label: "1,350+ sq ft" }]);
    expect(one("Too small")).toMatchObject([{ attribute: "sqft", op: ">", value: 1500 }]);
    expect(one("Good value")).toMatchObject([{ attribute: "price_per_sqft", op: "<=", value: 381, label: "≤ $381/sq ft" }]);
    expect(one("Too pricey")).toMatchObject([{ attribute: "price", op: "<", value: 520_000, label: "Under $520k" }]);
    expect(one("Bright and airy")).toMatchObject([{ attribute: "light", op: ">=", value: 0.5, label: "Brighter rooms" }]);
    expect(one("Too dark")).toMatchObject([{ attribute: "light", op: ">", value: 0.5 }]);
    expect(one("Wrong area")).toMatchObject([{ attribute: "neighborhood", op: "not", value: "Montopolis", label: "Not in Montopolis" }]);
    expect(one("Great location", H({ neighborhood: "Mueller" }))).toMatchObject([
      { attribute: "neighborhood", op: "boost", value: "Mueller", label: "Mueller first" },
    ]);
  });

  it("every chip yields at least one rule with source/chip/from_listing_id", () => {
    for (const chip of [...LIKE_CHIPS, ...PASS_CHIPS]) {
      const rs = one(chip);
      expect(rs.length).toBeGreaterThan(0);
      for (const r of rs) {
        expect(r).toMatchObject({ source: "chip", chip, from_listing_id: h.id, created_at: NOW });
        expect(r.id).toMatch(/^r_/);
      }
    }
  });

  it("missing data on H gives a note rule, not a numeric one", () => {
    const bare = H({ year_built: null, sqft: null, lot_acres: null, neighborhood: null, image_score: null, quality: { kitchen: null, bathroom: null, living: null, exterior: null, overall: null } });
    const c = ctxFor([bare]);
    for (const chip of ["Too old", "Great kitchen", "Good size", "Good value", "Too dark", "Wrong area", "Modern and updated"] as Chip[]) {
      const rs = chipToRules(chip, "pass", bare, c);
      expect(rs).toHaveLength(1);
      expect(rs[0]).toMatchObject({ attribute: "note", label: chip });
    }
    expect(pills(chipToRules("Too old", "pass", bare, c))[0].label).toBe("Noted: Too old");
  });
});

describe("mergeRules", () => {
  const ctx = ctxFor([]);
  it("newest wins on same attribute and direction (1500 -> 1980)", () => {
    const tooSmall = chipToRules("Too small", "pass", H({ sqft: 1500 }), { ...ctx, now: NOW });
    const goodSize = chipToRules("Good size", "like", H({ sqft: 2200 }), { ...ctx, now: NOW + 1 });
    const merged = mergeRules(tooSmall, goodSize);
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ attribute: "sqft", op: ">=", value: 1980 });
  });
  it("opposite directions coexist as a range", () => {
    const lo = chipToRules("Too old", "pass", H({ year_built: 1978 }), ctx);
    const hi = chipToRules("Old-home charm", "like", H({ year_built: 1990 }), ctx);
    const merged = mergeRules(lo, hi);
    expect(merged.map((r) => `${r.op}${r.value}`).sort()).toEqual(["<=2005", ">1978"]);
  });
  it("drops the older bound when the newer one empties the range", () => {
    const lo = normalizeModelRule({ attribute: "sqft", op: ">", value: 2000 }, NOW);
    const hi = normalizeModelRule({ attribute: "sqft", op: "<=", value: 1500 }, NOW + 1);
    expect(mergeRules([lo], [hi])).toEqual([hi]);
  });
  it("not/boost per neighborhood; same neighborhood replaces", () => {
    const a = normalizeModelRule({ attribute: "neighborhood", op: "not", value: "Montopolis" });
    const b = normalizeModelRule({ attribute: "neighborhood", op: "not", value: "Zilker" });
    const c = normalizeModelRule({ attribute: "neighborhood", op: "boost", value: "montopolis" });
    const m = mergeRules(mergeRules([a], [b]), [c]);
    expect(m.map((r) => r.label)).toEqual(["Not in Zilker", "Montopolis first"]);
  });
});

describe("evaluateRule", () => {
  it("pass / fail / unknown", () => {
    const ctx = ctxFor([]);
    const r = normalizeModelRule({ attribute: "year_built", op: ">", value: 1978 });
    expect(evaluateRule(r, home({ year_built: 1990 }), ctx)).toBe("pass");
    expect(evaluateRule(r, home({ year_built: 1978 }), ctx)).toBe("fail");
    expect(evaluateRule(r, home({ year_built: null }), ctx)).toBe("unknown");
    const light = normalizeModelRule({ attribute: "light", op: ">=", value: 0.5 });
    expect(evaluateRule(light, home({ image_score: null }), ctx)).toBe("unknown");
    const boost = normalizeModelRule({ attribute: "neighborhood", op: "boost", value: "Mueller" });
    expect(evaluateRule(boost, home({ neighborhood: "Zilker" }), ctx)).toBe("pass");
  });
  it("light percentile ranks image_score", () => {
    const ls = [home({ image_score: 1 }), home({ image_score: 5 }), home({ image_score: 3 }), home({ image_score: null })];
    const m = lightPercentiles(ls);
    expect(m.get(ls[0].id)).toBe(0);
    expect(m.get(ls[1].id)).toBe(1);
    expect(m.get(ls[2].id)).toBe(0.5);
    expect(m.has(ls[3].id)).toBe(false);
  });
});

describe("normalizeModelRule", () => {
  it("fills id, label, created_at, source", () => {
    const r = normalizeModelRule({ attribute: "price", op: "<", value: 520000 }, NOW);
    expect(r).toMatchObject({ label: "Under $520k", source: "text", created_at: NOW });
    expect(r.id).toBeTruthy();
    expect(normalizeModelRule({ attribute: "note", value: "Wants a pool" }).label).toBe("Wants a pool");
    expect(normalizeModelRule({ attribute: "year_built", op: ">", value: "1978" as never }).value).toBe(1978);
  });
  it("rejects nonsense with clear errors", () => {
    expect(() => normalizeModelRule({ attribute: "pool" as never, op: ">", value: 1 })).toThrow(/Unknown rule attribute/);
    expect(() => normalizeModelRule({ attribute: "sqft", op: "~" as never, value: 1 })).toThrow(/Unknown rule op/);
    expect(() => normalizeModelRule({ attribute: "kitchen_quality", op: ">=", value: 9 })).toThrow(/0\.\.6/);
    expect(() => normalizeModelRule({ attribute: "light", op: ">=", value: 50 })).toThrow(/percentile/);
    expect(() => normalizeModelRule({ attribute: "sqft", op: "not", value: 1 })).toThrow(/only applies to neighborhood/);
    expect(() => normalizeModelRule({ attribute: "neighborhood", op: ">=", value: "Zilker" })).toThrow(/"not" or "boost"/);
    expect(() => normalizeModelRule({ attribute: "sqft", op: ">=", value: "big" as never })).toThrow(/numeric/);
    expect(() => normalizeModelRule({ attribute: "note" })).toThrow(/note rule needs/);
  });
  it("labels", () => {
    expect(ruleLabel({ attribute: "year_built", op: ">", value: 1978 })).toBe("Built after 1978");
    expect(ruleLabel({ attribute: "price", op: "<", value: 1_250_000 })).toBe("Under $1.25M");
  });
});

describe("criteria", () => {
  const c: Criteria = { regions: ["central"], home_types: ["house"], price_min: 300_000, price_max: 500_000, beds_min: 3, baths_min: 2 };
  it("reports misses with margin and human text", () => {
    expect(checkHardCriteria(home({ price: 535_000 }), c).misses).toEqual([
      { kind: "price_over", amount: 35_000, withinMargin: true, text: "$35k over your max" },
    ]);
    expect(checkHardCriteria(home({ price: 560_000 }), c).misses[0].withinMargin).toBe(false);
    expect(checkHardCriteria(home({ price: 280_000 }), c).misses[0]).toMatchObject({ kind: "price_under", withinMargin: true });
    expect(checkHardCriteria(home({ beds: 2 }), c).misses[0]).toMatchObject({ kind: "beds", withinMargin: true, text: "2 beds, 1 under your minimum" });
    expect(checkHardCriteria(home({ beds: 1 }), c).misses[0].withinMargin).toBe(false);
    expect(checkHardCriteria(home({ region: "east" }), c).misses[0]).toMatchObject({ kind: "region", withinMargin: true, text: "in East, next to Central" });
    expect(checkHardCriteria(home({ home_type: "condo" }), c).misses[0]).toMatchObject({ kind: "home_type", withinMargin: false });
    expect(checkHardCriteria(home({}), c).ok).toBe(true);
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
  it("round 1: 2 close + 1 stretch, newest first, nothing shown twice", () => {
    const pool = syntheticPool();
    const criteria: Criteria = { ...allCriteria, price_max: 600_000 };
    const r1 = pickBatch(input({ pool, criteria }));
    expect(r1.homes).toHaveLength(3);
    expect(r1.homes.map((h) => h.slot)).toEqual(["close", "close", "stretch"]);
    // newest list_date first among Pass homes
    const passIds = pool.filter((l) => l.price <= 600_000).map((l) => l.id);
    expect(r1.homes[0].listing.id).toBe(passIds[0]);
    expect(r1.homes[0].why).toMatch(/Listed \d+ days? ago|Listed today/);
    expect(r1.homes[2].stretch_reason).toMatch(/^Stretch: \$\d+k over your max/);

    // play 8 rounds; never repeat
    const shown = new Set<string>();
    for (let round = 0; round < 8; round++) {
      const b = pickBatch(input({ pool, criteria, shownIds: shown }));
      for (const h of b.homes) {
        expect(shown.has(h.listing.id)).toBe(false);
        shown.add(h.listing.id);
      }
    }
  });

  it("a home failing one rule only appears as stretch", () => {
    const pool = syntheticPool();
    const rule = normalizeModelRule({ attribute: "year_built", op: ">", value: 1990 }, NOW);
    const shown = new Set<string>();
    let sawStretchFail = false;
    const ctx = ctxFor(pool);
    for (let round = 0; round < 12; round++) {
      const b = pickBatch(input({ pool, rules: [rule], shownIds: shown }));
      for (const h of b.homes) {
        shown.add(h.listing.id);
        const fails = evaluateRule(rule, h.listing, ctx) === "fail";
        if (h.slot === "close" && h.stretch_reason === null) expect(fails).toBe(false);
        if (h.slot === "stretch" && fails) {
          sawStretchFail = true;
          expect(h.stretch_reason).toMatch(/^Stretch: built \d{4}/);
          expect(h.misses).toEqual([rule.id]);
        }
      }
    }
    expect(sawStretchFail).toBe(true);
  });

  it("homes missing two things are excluded entirely", () => {
    const pool = [home({ year_built: 1950, price: 700_000 }), home({ year_built: 2010 }), home({ year_built: 2011 })];
    const rule = normalizeModelRule({ attribute: "year_built", op: ">", value: 1978 });
    const b = pickBatch(input({ pool, rules: [rule], criteria: { ...allCriteria, price_max: 600_000 } }));
    expect(b.homes.map((h) => h.listing.id)).not.toContain(pool[0].id);
    expect(poolCounts(input({ pool, rules: [rule], criteria: { ...allCriteria, price_max: 600_000 } }))).toMatchObject({ pass: 2, near: 0, excluded: 1 });
  });

  it("similarity moves ranking after likes/passes", () => {
    const big = [home({ sqft: 2600, price: 600_000, kitchen: 5 }), home({ sqft: 2500, price: 590_000, kitchen: 5 })];
    const small = [home({ sqft: 1000, price: 350_000, kitchen: 2 }), home({ sqft: 1100, price: 360_000, kitchen: 2 })];
    const pool = [...small, ...big, home({ sqft: 1800 }), home({ sqft: 1700 })];
    const before = pickBatch(input({ pool, size: { close: 2, stretch: 0 } }));
    expect(before.homes.map((h) => h.listing.id)).toEqual([big[0].id, big[1].id]); // newest first
    const likedSmall = home({ sqft: 1050, price: 355_000, kitchen: 2 });
    const passedBig = home({ sqft: 2550, price: 595_000, kitchen: 5 });
    const after = pickBatch(input({ pool, likes: [likedSmall], passes: [passedBig], size: { close: 2, stretch: 0 } }));
    expect(after.homes.map((h) => h.listing.id).sort()).toEqual(small.map((b) => b.id).sort());
    expect(after.homes[0].why).not.toBe("");
  });

  it("stretch bends price when likes sit near the top of budget", () => {
    const criteria: Criteria = { regions: ["central"], home_types: ["house"], price_max: 500_000, beds_min: 3 };
    const pool = [
      ...Array.from({ length: 4 }, () => home({ price: 480_000 })),
      home({ price: 530_000, sqft: 1500 }), // price stretch
      home({ price: 480_000, region: "east" }), // region stretch
      home({ price: 480_000, beds: 2 }), // beds stretch
    ];
    const priceHome = pool[4];
    const likes = [home({ price: 470_000 }), home({ price: 495_000 })];
    const b = pickBatch(input({ pool, criteria, likes }));
    const s = b.homes.find((h) => h.slot === "stretch")!;
    expect(s.listing.id).toBe(priceHome.id);
    expect(s.stretch_reason).toMatch(/^Stretch: \$30k over your max/);

    // likes spanning two regions -> bend region instead
    const likes2 = [home({ price: 380_000, region: "central" }), home({ price: 390_000, region: "east" })];
    const b2 = pickBatch(input({ pool, criteria, likes: likes2 }));
    expect(b2.homes.find((h) => h.slot === "stretch")!.listing.region).toBe("east");
  });

  it("stretch label names what it misses and what it matches", () => {
    const pool = [home({ year_built: 2010, kitchen: 4.2 }), home({ year_built: 2012, kitchen: 4.1 }), home({ year_built: 1975, kitchen: 4.3 })];
    const rules = [
      normalizeModelRule({ attribute: "kitchen_quality", op: ">=", value: 4 }, NOW),
      normalizeModelRule({ attribute: "year_built", op: ">", value: 1978 }, NOW + 1),
    ];
    const b = pickBatch(input({ pool, rules }));
    expect(b.homes[2].stretch_reason).toBe("Stretch: built 1975, but has the updated kitchen you keep picking.");
    expect(b.homes[0].why).toMatch(/Kitchen above average/);
    expect(b.homes[0].why).toMatch(/built 20\d\d/i);
  });

  it("fills close slots from Near and uses a 3rd Pass when no Near", () => {
    const rule = normalizeModelRule({ attribute: "sqft", op: ">=", value: 2000 });
    const onlyNear = pickBatch(input({ pool: [home({ sqft: 2100 }), home({ sqft: 1500 }), home({ sqft: 1400 })], rules: [rule] }));
    expect(onlyNear.homes.map((h) => h.slot)).toEqual(["close", "close", "stretch"]);
    expect(onlyNear.homes[1].stretch_reason).toMatch(/^Almost: 1,\d00 sq ft/);
    const noNear = pickBatch(input({ pool: [home(), home(), home()] }));
    expect(noNear.homes.map((h) => h.slot)).toEqual(["close", "close", "close"]);
  });

  it("pool_remaining and running_low", () => {
    const pool = Array.from({ length: 14 }, () => home());
    const b = pickBatch(input({ pool }));
    expect(b.pool_remaining).toBe(11);
    expect(b.running_low).toBe(false);
    const b2 = pickBatch(input({ pool, shownIds: new Set(pool.slice(0, 3).map((l) => l.id)) }));
    expect(b2.pool_remaining).toBe(8);
    expect(b2.running_low).toBe(8 < LOW_POOL_THRESHOLD);
  });

  it("missing data is unknown: passes grouping, ranks lower, never cited", () => {
    const rule = normalizeModelRule({ attribute: "year_built", op: ">", value: 1978 });
    const unknown = home({ year_built: null });
    const known = home({ year_built: 1999 });
    const pool = [unknown, known]; // unknown is newer
    const b = pickBatch(input({ pool, rules: [rule], size: { close: 2, stretch: 0 } }));
    expect(b.homes.map((h) => h.listing.id)).toEqual([known.id, unknown.id]);
    expect(b.homes[1].stretch_reason).toBeNull();
    expect(b.homes[1].why).not.toMatch(/built/i);
    expect(b.homes[0].why).toMatch(/built 1999/i);
  });

  it("Great location boosts but does not filter", () => {
    const pool = [home({ neighborhood: "Zilker" }), home({ neighborhood: "Hyde Park" }), home({ neighborhood: "Mueller" })];
    const boost = normalizeModelRule({ attribute: "neighborhood", op: "boost", value: "Mueller" });
    const b = pickBatch(input({ pool, rules: [boost] }));
    expect(b.homes[0].listing.neighborhood).toBe("Mueller");
    expect(b.homes[0].why).toMatch(/^In Mueller/);
    expect(b.homes.every((h) => h.slot === "close")).toBe(true);
  });

  it("rankAll orders pass, near, out", () => {
    const rule = normalizeModelRule({ attribute: "year_built", op: ">", value: 1978 });
    const pool = [home({ year_built: 1960, price: 900_000 }), home({ year_built: 1960 }), home({ year_built: 2000 })];
    const all = rankAll(input({ pool, rules: [rule], criteria: { ...allCriteria, price_max: 600_000 } }));
    expect(all.map((a) => a.group)).toEqual(["pass", "near", "out"]);
    expect(all[1].misses[0]).toBe("built 1960 (Built after 1978)");
  });
});

describe("pushdown", () => {
  it("maps rules to refill filters", () => {
    const rules: Rule[] = [
      normalizeModelRule({ attribute: "year_built", op: ">", value: 1978 }),
      normalizeModelRule({ attribute: "sqft", op: ">=", value: 1350 }),
      normalizeModelRule({ attribute: "kitchen_quality", op: ">=", value: 4 }),
      normalizeModelRule({ attribute: "bathroom_quality", op: ">", value: 3 }),
      normalizeModelRule({ attribute: "neighborhood", op: "not", value: "Montopolis" }),
      normalizeModelRule({ attribute: "price", op: "<", value: 520_000 }),
      normalizeModelRule({ attribute: "light", op: ">=", value: 0.5 }),
      normalizeModelRule({ attribute: "price_per_sqft", op: "<=", value: 381 }),
    ];
    const q = rulesToQuery(rules, { ...allCriteria, price_max: 600_000 });
    expect(q).toMatchObject({
      year_built_min: 1979,
      sqft_min: 1350,
      quality_min: { kitchen: 4, bathroom: 3.01 },
      exclude_neighborhoods: ["Montopolis"],
      price_max: 519_999,
    });
    expect(q.rank_by_image).toBeTruthy();
    expect(rulesToQuery([normalizeModelRule({ attribute: "price", op: "<", value: 700_000 })], { ...allCriteria, price_max: 600_000 }).price_max).toBeUndefined();
  });
});

describe("summary", () => {
  it("learned sentence and pills", () => {
    const h = H();
    const ctx = ctxFor([h]);
    const rules = mergeRules(
      [],
      [
        ...chipToRules("Great kitchen", "like", h, { ...ctx, now: NOW }),
        ...chipToRules("Bright and airy", "like", h, { ...ctx, now: NOW + 1 }),
        ...chipToRules("Too old", "pass", h, { ...ctx, now: NOW + 2 }),
      ],
    );
    expect(learnedSummary(rules)).toBe("Leaning into bright rooms and updated kitchens; avoiding pre-1978 homes.");
    expect(learnedSummary([])).toBe("Nothing learned yet.");
    const p = pills(rules);
    expect(p.map((x) => x.label)).toEqual(["Built after 1978", "Brighter rooms", "Kitchen good or better"]);
    const many = Array.from({ length: 9 }, (_, i) => normalizeModelRule({ attribute: "note", value: `n${i}` }, NOW + i));
    expect(pills(many)).toHaveLength(6);
    expect(pills(many)[0].label).toBe("Noted: n8");
  });
});
