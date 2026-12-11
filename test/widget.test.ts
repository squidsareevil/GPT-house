/** Widget logic that doesn't need a DOM: the follow-up message and display formatting. */
import { describe, expect, it } from "vitest";
import type { BatchOutput, HomeCard } from "../web/src/contract";
import { roundMessage } from "../web/src/followup";
import { criteriaLines, money, priceRange, specLine } from "../web/src/format";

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
