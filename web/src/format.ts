/** Display formatting. Pure functions, no DOM. */
import type { Criteria, HomeCard, HomeType, Pill, RegionId, Strength, Weight } from "./contract";

export const REGION_LABEL: Record<RegionId, string> = {
  central: "Central",
  north: "North",
  east: "East",
  south: "South",
  west: "West",
};

export const HOME_TYPE_LABEL: Record<HomeType, string> = { house: "House", townhome: "Townhome", condo: "Condo" };

/** $525k, $1.25M, $900 */
export function money(n: number | null | undefined): string {
  if (n == null) return "—";
  if (n >= 1_000_000) return `$${trim(n / 1_000_000, 2)}M`;
  if (n >= 1_000) return `$${Math.round(n / 1_000)}k`;
  return `$${Math.round(n)}`;
}

/** $525,000 */
export function moneyFull(n: number): string {
  return `$${Math.round(n).toLocaleString("en-US")}`;
}

function trim(n: number, digits: number): string {
  return n.toFixed(digits).replace(/\.?0+$/, "");
}

export function int(n: number | null | undefined): string {
  return n == null ? "—" : Math.round(n).toLocaleString("en-US");
}

/** "3 bd · 2 ba · 1,850 sq ft" with unknowns left out. */
export function specLine(h: Pick<HomeCard, "beds" | "baths" | "sqft">): string {
  return [
    h.beds != null ? `${h.beds} bd` : null,
    h.baths != null ? `${trim(h.baths, 1)} ba` : null,
    h.sqft != null ? `${int(h.sqft)} sq ft` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function placeLine(h: Pick<HomeCard, "neighborhood" | "region" | "year_built">): string {
  const where = h.neighborhood ?? (h.region ? `${REGION_LABEL[h.region]} Austin` : "Austin");
  return h.year_built ? `${where} · Built ${h.year_built}` : where;
}

/** "$350k – $650k", "Under $650k", "$350k+", "Any price" */
export function priceRange(min?: number | null, max?: number | null): string {
  if (min && max) return `${money(min)} – ${money(max)}`;
  if (max) return `Under ${money(max)}`;
  if (min) return `${money(min)}+`;
  return "Any price";
}

/** Short criteria recap for the fullscreen rail. */
export function criteriaLines(c: Criteria): string[] {
  const regions = c.regions?.length && c.regions.length < 5 ? c.regions.map((r) => REGION_LABEL[r]).join(", ") : "All of Austin";
  const types =
    c.home_types?.length && c.home_types.length < 3 ? c.home_types.map((t) => HOME_TYPE_LABEL[t]).join(", ") : "Any home type";
  return [
    priceRange(c.price_min, c.price_max),
    regions,
    [c.beds_min ? `${c.beds_min}+ beds` : "Any beds", c.baths_min ? `${c.baths_min}+ baths` : "Any baths"].join(", "),
    types,
  ];
}

/** Quality score 0..6 as a word. */
export const QUALITY_WORDS = ["Poor", "Below average", "Average", "Good", "Excellent"] as const;

/** Repliers' 0-6 room score as a 1-5 step (Poor..Excellent); null when not rated. */
export function qualityLevel(q: number | null | undefined): number | null {
  if (q == null) return null;
  if (q >= 5) return 5;
  if (q >= 4) return 4;
  if (q >= 3) return 3;
  if (q >= 2) return 2;
  return 1;
}

export function qualityWord(q: number | null | undefined): string | null {
  const l = qualityLevel(q);
  return l == null ? null : QUALITY_WORDS[l - 1];
}

/** "front of structure" -> "Front of structure" */
export function sentenceCase(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// Learned weights ------------------------------------------------------------

/** 1, 2 or 3 dots for slight / strong / very strong. */
export function strengthLevel(s: Strength): 1 | 2 | 3 {
  return s === "very strong" ? 3 : s === "strong" ? 2 : 1;
}

/** Split a pill label ("+ Updated kitchens") into its sign and text; the tone follows the weight. */
export function pillParts(p: Pick<Pill, "label" | "weight">): { sign: "+" | "−"; text: string; tone: "like" | "pass" } {
  const m = /^\s*([+\-−])\s*(.*)$/.exec(p.label);
  const tone = p.weight < 0 ? "pass" : "like";
  const sign = m ? (m[1] === "+" ? "+" : "−") : tone === "pass" ? "−" : "+";
  return { sign, text: m ? m[2] : p.label, tone };
}

/** "Prefer more · strong", "Prefer this area · slight" for the fullscreen rail. */
export function weightLean(w: Pick<Weight, "feature" | "direction" | "strength">): string {
  const area = w.feature.startsWith("neighborhood:");
  const lean = area
    ? w.direction === "more" ? "Prefer this area" : "Less keen on this area"
    : w.direction === "more" ? "Prefer more" : "Prefer less";
  return `${lean} · ${w.strength}`;
}
