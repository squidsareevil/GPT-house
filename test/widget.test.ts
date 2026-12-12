/** Widget logic that doesn't need a DOM: the follow-up message and display formatting. */
import { describe, expect, it } from "vitest";
import type { BatchOutput, HomeCard } from "../web/src/contract";
import { notesMessage, roundMessage } from "../web/src/followup";
import { criteriaLines, money, pillParts, priceRange, specLine, strengthLevel, weightLean } from "../web/src/format";

const home = (id: string, address: string): HomeCard =>
  ({ listing_id: id, address, chips: [], note: null, rating: null }) as unknown as HomeCard;

const batch = (round: number, notes: string | null = null) =>
  ({ round, notes, homes: [home("a", "1204 Elm St"), home("b", "88 Oak Ln"), home("c", "5 Pine Rd")] }) as unknown as BatchOutput;

describe("roundMessage", () => {
  it("writes likes and passes with chips and notes, like the contract example", () => {
    const ratings: Record<string, { verdict: string; chips: string[]; note: string | null }> = {
      a: { verdict: "like", chips: ["Great kitchen"], note: "love the light" },
      b: { verdict: "pass", chips: ["Too old"], note: null },
    };
    expect(roundMessage(batch(2), (h) => ratings[h.listing_id] ?? null)).toBe(
      'Round 2: Liked 1204 Elm St (Great kitchen; "love the light"). Passed on 88 Oak Ln (Too old). Show me the next batch.',
    );
  });

  it("says so when nothing was rated, and passes the form's notes in round 1", () => {
    expect(roundMessage(batch(1, "walkable, big trees"), () => null)).toBe(
      'Round 1: No ratings this round. From my search form: "walkable, big trees". Show me the next batch.',
    );
  });

  it("leaves the notes out when they were already sent at search start (defer_batch)", () => {
    expect(roundMessage(batch(1, "walkable, big trees"), () => null, true)).toBe("Round 1: No ratings this round. Show me the next batch.");
  });

  it("never repeats the form's notes after round 1", () => {
    expect(roundMessage(batch(2, "walkable"), () => null)).toBe("Round 2: No ratings this round. Show me the next batch.");
  });
});

describe("notesMessage", () => {
  it("hands the form's notes to the model in one plain line", () => {
    expect(notesMessage("home office, big trees")).toBe('Find homes. My notes: "home office, big trees".');
  });

  it("flattens newlines and inner quotes", () => {
    expect(notesMessage('  a "quiet" street\n\nnear parks ')).toBe(`Find homes. My notes: "a 'quiet' street near parks".`);
  });
});

describe("learned weights", () => {
  it("splits pill labels into sign and text, toned by the weight", () => {
    expect(pillParts({ label: "+ Updated kitchens", weight: 1.2 })).toEqual({ sign: "+", text: "Updated kitchens", tone: "like" });
    expect(pillParts({ label: "− Older homes", weight: -0.5 })).toEqual({ sign: "−", text: "Older homes", tone: "pass" });
    expect(pillParts({ label: "Mueller", weight: -1 })).toEqual({ sign: "−", text: "Mueller", tone: "pass" });
  });

  it("maps strength to 1-3 dots", () => {
    expect([strengthLevel("slight"), strengthLevel("strong"), strengthLevel("very strong")]).toEqual([1, 2, 3]);
  });

  it("describes a weight's lean for the rail", () => {
    expect(weightLean({ feature: "kitchen_quality", direction: "more", strength: "strong" })).toBe("Prefer more · strong");
    expect(weightLean({ feature: "neighborhood:Mueller", direction: "less", strength: "slight" })).toBe("Less keen on this area · slight");
  });
});

describe("format", () => {
  it("formats prices and ranges", () => {
    expect(money(525_000)).toBe("$525k");
    expect(money(1_250_000)).toBe("$1.25M");
    expect(priceRange(null, 650_000)).toBe("Under $650k");
    expect(priceRange(350_000, null)).toBe("$350k+");
    expect(priceRange(null, null)).toBe("Any price");
  });

  it("leaves unknown specs out", () => {
    expect(specLine({ beds: 3, baths: 2.5, sqft: 1850 })).toBe("3 bd · 2.5 ba · 1,850 sq ft");
    expect(specLine({ beds: null, baths: 2, sqft: null })).toBe("2 ba");
  });

  it("summarizes criteria for the rail", () => {
    expect(criteriaLines({ regions: ["east", "central"], beds_min: 3, home_types: ["house", "townhome", "condo"] })).toEqual([
      "Any price",
      "East, Central",
      "3+ beds, Any baths",
      "Any home type",
    ]);
  });
});
