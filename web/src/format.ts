/** Display formatting. Pure functions, no DOM. */
import type { Criteria, HomeCard, HomeType, RegionId } from "./contract";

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
export function qualityWord(q: number | null | undefined): string | null {
  if (q == null) return null;
  if (q >= 5) return "Excellent";
  if (q >= 4) return "Good";
  if (q >= 3) return "Average";
  if (q >= 2) return "Below average";
  return "Poor";
}

/** "front of structure" -> "Front of structure" */
export function sentenceCase(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
