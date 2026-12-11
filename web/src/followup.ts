/**
 * The follow-up message the widget sends when the user asks for a new batch. The model reads it,
 * turns any free text into rules, and calls next_batch. Pure, so it is unit tested.
 */
import type { BatchOutput, HomeCard } from "./contract";

type RatingOf = (h: HomeCard) => { verdict: string; chips: string[]; note: string | null } | null;

/** The follow-up message for the model, e.g.
 *  `Round 1: Liked 1204 Elm St (Great kitchen; "love the light"). Passed on 88 Oak Ln (Too old). Show me the next batch.` */
export function roundMessage(batch: BatchOutput, ratingOf: RatingOf): string {
  const describe = (h: HomeCard) => {
    const r = ratingOf(h)!;
    const bits = [r.chips.join(", "), r.note ? `"${r.note}"` : ""].filter(Boolean).join("; ");
    return bits ? `${h.address} (${bits})` : h.address;
  };
  const liked = batch.homes.filter((h) => ratingOf(h)?.verdict === "like").map(describe);
  const passed = batch.homes.filter((h) => ratingOf(h)?.verdict === "pass").map(describe);
  const parts = [
    liked.length ? `Liked ${liked.join(" and ")}.` : "",
    passed.length ? `Passed on ${passed.join(" and ")}.` : "",
  ].filter(Boolean);
  const feedback = parts.length ? parts.join(" ") : "No ratings this round.";
  const notes = batch.round === 1 && batch.notes ? ` From my search form: "${batch.notes}".` : "";
  return `Round ${batch.round}: ${feedback}${notes} Show me the next batch.`;
}
