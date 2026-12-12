/** Human summaries of the current weights: the pill strip and one sentence. */
import type { Weight } from "../types.js";
import { leanFor } from "./featureCatalog.js";
import { joinList } from "./format.js";

export { currentWeights } from "./weights.js";

export const MAX_PILLS = 6;
export const SUMMARY_TOP = 3;

export interface Pill {
  /** The feature id (or "neighborhood:<Name>"). */
  id: string;
  /** "+ Updated kitchens", "− Older homes", "+ Mueller". */
  label: string;
  weight: number;
  strength: Weight["strength"];
}

const byMagnitude = (ws: Weight[]) => [...ws].filter((w) => w.weight !== 0).sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight));

function pillText(w: Weight): string {
  const lean = leanFor(w.feature, w.weight);
  const t = lean.text;
  return `${lean.toward ? "+" : "−"} ${t.charAt(0).toUpperCase()}${t.slice(1)}`;
}

/** At most 6 pills, largest |weight| first. */
export function pills(weights: Weight[], max: number = MAX_PILLS): Pill[] {
  return byMagnitude(weights)
    .slice(0, max)
    .map((w) => ({ id: w.feature, label: pillText(w), weight: w.weight, strength: w.strength }));
}

/** "Leaning toward updated kitchens and bigger lots; away from older homes." ("" when none). */
export function learnedSummary(weights: Weight[]): string {
  const toward: string[] = [];
  const away: string[] = [];
  for (const w of byMagnitude(weights).slice(0, SUMMARY_TOP)) {
    const lean = leanFor(w.feature, w.weight);
    const list = lean.toward ? toward : away;
    if (!list.includes(lean.text)) list.push(lean.text);
  }
  const parts: string[] = [];
  if (toward.length) parts.push(`toward ${joinList(toward)}`);
  if (away.length) parts.push(`away from ${joinList(away)}`);
  return parts.length ? `Leaning ${parts.join("; ")}.` : "";
}
