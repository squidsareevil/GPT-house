/**
 * Follow-up messages the widget sends for the model to act on. Pure, so they are unit tested.
 *  - notesMessage: right after a deferred start_search, so the model turns the form's notes into
 *    starting weights before calling next_batch for batch 1.
 *  - roundMessage: "Show me a new batch"; the model turns notes into weight changes and calls next_batch.
 */
import type { BatchOutput, HomeCard } from "./contract";

type RatingOf = (h: HomeCard) => { verdict: string; chips: string[]; note: string | null } | null;

/** One line, no double quotes, so it reads cleanly inside "…". */
const quoteSafe = (s: string) => s.replace(/\s+/g, " ").replace(/"/g, "'").trim();

/** `Find homes. My notes: "home office, big trees".` */
export function notesMessage(notes: string): string {
  return `Find homes. My notes: "${quoteSafe(notes)}".`;
}

/** The follow-up message for the model, e.g.
 *  `Round 1: Liked 1204 Elm St (Great kitchen; "love the light"). Passed on 88 Oak Ln (Too old). Show me the next batch.`
 *  The form's notes ride along in round 1 only if they weren't already sent when the search started. */
export function roundMessage(batch: BatchOutput, ratingOf: RatingOf, notesAlreadySent = false): string {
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
  const notes = batch.round === 1 && batch.notes && !notesAlreadySent ? ` From my search form: "${quoteSafe(batch.notes)}".` : "";
  return `Round ${batch.round}: ${feedback}${notes} Show me the next batch.`;
}
