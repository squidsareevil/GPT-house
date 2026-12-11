/** Human summaries of the learned rules: one sentence, and the pill strip. */
import { LIKE_CHIPS, PASS_CHIPS, type Rule } from "../types.js";
import { fmtAcres, fmtInt, fmtMoney, qualityKeyOf } from "./features.js";
import { ruleDirection } from "./rules.js";

export const MAX_PILLS = 6;

const PLURAL_ROOM: Record<string, string> = {
  kitchen: "kitchens",
  bathroom: "bathrooms",
  living: "living rooms",
  exterior: "exteriors",
  overall: "finishes",
};

type Phrase = { kind: "lean" | "avoid"; text: string };

function phraseFor(r: Rule): Phrase | null {
  const dir = ruleDirection(r);
  if (dir === "note") return null;
  if (r.attribute === "neighborhood") {
    return { kind: dir === "boost" ? "lean" : "avoid", text: String(r.value) };
  }
  const v = Number(r.value);
  const qk = qualityKeyOf(r.attribute);
  if (qk) {
    if (dir === "lower") return { kind: "lean", text: `updated ${PLURAL_ROOM[qk]}` };
    return { kind: "lean", text: `simpler ${PLURAL_ROOM[qk]}` };
  }
  switch (r.attribute) {
    case "light":
      return dir === "lower" ? { kind: "lean", text: "bright rooms" } : { kind: "lean", text: "softer light" };
    case "year_built":
      return dir === "lower"
        ? { kind: "avoid", text: `pre-${Math.round(v)} homes` }
        : { kind: "lean", text: `older homes (${Math.round(v)} or earlier)` };
    case "sqft":
      return dir === "lower"
        ? { kind: "lean", text: `${fmtInt(v)}+ sq ft` }
        : { kind: "avoid", text: `homes over ${fmtInt(v)} sq ft` };
    case "lot_size":
      return dir === "lower" ? { kind: "lean", text: "bigger yards" } : { kind: "lean", text: `lots under ${fmtAcres(v)} acres` };
    case "price":
      return dir === "upper" ? { kind: "avoid", text: `homes over ${fmtMoney(v)}` } : { kind: "lean", text: `homes ${fmtMoney(v)}+` };
    case "price_per_sqft":
      return dir === "upper" ? { kind: "lean", text: "good value per sq ft" } : null;
    case "beds":
      return dir === "lower" ? { kind: "lean", text: `${v}+ beds` } : null;
    case "baths":
      return dir === "lower" ? { kind: "lean", text: `${v}+ baths` } : null;
    default:
      return null;
  }
}

function joinList(xs: string[]): string {
  if (xs.length <= 1) return xs.join("");
  return `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;
}

function newestFirst(rules: Rule[]): Rule[] {
  return rules
    .map((r, i) => ({ r, i }))
    .sort((a, b) => b.r.created_at - a.r.created_at || b.i - a.i)
    .map((x) => x.r);
}

/** One short sentence: "Leaning into updated kitchens and bright rooms; avoiding pre-1978 homes." */
export function learnedSummary(rules: Rule[]): string {
  const lean: string[] = [];
  const avoid: string[] = [];
  for (const r of newestFirst(rules)) {
    const p = phraseFor(r);
    if (!p) continue;
    const list = p.kind === "lean" ? lean : avoid;
    if (!list.includes(p.text) && list.length < 3) list.push(p.text);
  }
  const parts: string[] = [];
  if (lean.length) parts.push(`leaning into ${joinList(lean)}`);
  if (avoid.length) parts.push(`avoiding ${joinList(avoid)}`);
  if (!parts.length) {
    return rules.some((r) => r.attribute === "note") ? "Noted your feedback; no filters yet." : "Nothing learned yet.";
  }
  const s = parts.join("; ");
  return `${s.charAt(0).toUpperCase()}${s.slice(1)}.`;
}

export interface Pill {
  id: string;
  label: string;
  kind: "rule" | "note";
  /** "like" / "pass" when the rule came from a chip; null otherwise. */
  tone: "like" | "pass" | null;
}

/** Pill strip: at most 6, newest first; note rules read "Noted: …". */
export function pills(rules: Rule[], max: number = MAX_PILLS): Pill[] {
  return newestFirst(rules)
    .slice(0, max)
    .map((r) => {
      const note = r.attribute === "note";
      const chip = r.chip ?? null;
      const tone = chip && (LIKE_CHIPS as readonly string[]).includes(chip)
        ? "like"
        : chip && (PASS_CHIPS as readonly string[]).includes(chip)
          ? "pass"
          : null;
      return { id: r.id, label: note ? `Noted: ${r.label}` : r.label, kind: note ? "note" : "rule", tone };
    });
}
