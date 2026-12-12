/**
 * Description keyword flags (the kw_* attrs) and the text helpers normalize() uses for the
 * three text-assisted flags (fireplace, home_office, high_ceilings).
 *
 * Matching is case-insensitive and word-boundary aware: a phrase only matches when it is not
 * glued to other letters/digits ("bright" does not match "Brighton" or "brightness";
 * "craftsman" does not match "craftsmanship"). In a phrase, a space or hyphen matches any run
 * of spaces/hyphens or none ("open floor plan" = "open floorplan" = "open-floor-plan"), and an
 * apostrophe is optional and may be curly ("chef's" = "chefs" = "chef’s").
 */
import type { FlagAttr } from "../types.js";

export type KeywordFlag = Extract<FlagAttr, `kw_${string}`>;

/** Phrase list per kw_* flag. Order follows FLAG_ATTRS. */
export const KEYWORD_FLAGS: Readonly<Record<KeywordFlag, readonly string[]>> = {
  kw_natural_light: ["natural light", "light-filled", "light filled", "sun-drenched", "sunlit", "sun-lit", "bright"],
  kw_open_floor_plan: ["open floor plan", "open floorplan", "open concept", "open layout"],
  kw_remodeled: ["remodeled", "remodelled", "renovated", "updated", "new kitchen"],
  kw_chefs_kitchen: ["chef's kitchen", "chef kitchen", "chef's dream kitchen", "chef-inspired kitchen", "gourmet kitchen"],
  kw_new_construction: ["new construction", "never lived in", "never been lived in", "builder"],
  kw_original_character: ["original hardwoods", "original hardwood", "character", "historic", "craftsman", "mid-century", "midcentury"],
  kw_quiet_street: ["quiet street", "cul-de-sac", "culdesac", "tree-lined"],
  kw_walkable: ["walkable", "walk to", "steps from"],
  kw_guest_house: ["ADU", "casita", "casitas", "guest house", "guest suite"],
  kw_game_media_room: ["game room", "media room", "bonus room"],
  kw_views: ["views of", "view of", "overlooks", "overlooking"],
};

export const KEYWORD_FLAG_IDS = Object.keys(KEYWORD_FLAGS) as KeywordFlag[];

const B = "(?<![\\p{L}\\p{N}])"; // left word boundary (Unicode-aware)
const E = "(?![\\p{L}\\p{N}])"; // right word boundary

/** Phrase -> regex source (no boundaries). */
function phraseSource(phrase: string): string {
  let out = "";
  for (const ch of phrase.trim()) {
    if (ch === " " || ch === "-") out += out.endsWith("[\\s\\-]*") ? "" : "[\\s\\-]*";
    else if (ch === "'" || ch === "’") out += "['’]?";
    else out += ch.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  }
  return out;
}

/** One case-insensitive, word-bounded regex matching any of `phrases`. */
export function phraseRegex(phrases: readonly string[]): RegExp {
  // Longest first so alternation prefers the fuller phrase (only matters for match text).
  const alts = [...phrases].sort((a, b) => b.length - a.length).map(phraseSource);
  return new RegExp(`${B}(?:${alts.join("|")})${E}`, "iu");
}

const KEYWORD_REGEX: Readonly<Record<KeywordFlag, RegExp>> = Object.fromEntries(
  KEYWORD_FLAG_IDS.map((k) => [k, phraseRegex(KEYWORD_FLAGS[k])]),
) as Record<KeywordFlag, RegExp>;

/** Every kw_* flag for a description: true when any of its phrases appears. */
export function matchKeywords(description: string | null | undefined): Record<KeywordFlag, boolean> {
  const text = description ?? "";
  const out = {} as Record<KeywordFlag, boolean>;
  for (const k of KEYWORD_FLAG_IDS) out[k] = text.length > 0 && KEYWORD_REGEX[k].test(text);
  return out;
}

// ---------------------------------------------------------------------------
// Text-assisted flags used by normalize()
// ---------------------------------------------------------------------------

const FIREPLACE_RE = new RegExp(`${B}fire[\\s\\-]*places?${E}`, "iu");
const NO_FIREPLACE_RE = new RegExp(`${B}(?:no|without)\\s+(?:a\\s+)?fire[\\s\\-]*places?${E}`, "iu");

/** "fireplace(s)" in text, unless the only mention is "no fireplace". */
export function mentionsFireplace(text: string | null | undefined): boolean {
  if (!text) return false;
  const all = text.match(new RegExp(FIREPLACE_RE.source, "giu"))?.length ?? 0;
  const neg = text.match(new RegExp(NO_FIREPLACE_RE.source, "giu"))?.length ?? 0;
  return all > neg;
}

/**
 * A home office or study. Skips non-room uses: "post office", "office park", "leasing/sales
 * office", "office/retail", "office building", "Land Study", "a study in contrast"...
 */
const OFFICE_RE = new RegExp(
  `${B}(?<!post\\s)(?<!leasing\\s)(?<!sales\\s)(?<!medical\\s)(?<!doctor['’]?s\\s)(?<!front\\s)(?<!dental\\s)(?<!business\\s)` +
    `offices?${E}(?!\\s*(?:park|parks|building|buildings|complex|center|centre|tower|towers|campus|/\\s*retail|space\\s+for\\s+lease))`,
  "iu",
);
const STUDY_RE = new RegExp(
  `${B}(?<!land\\s)(?<!tree\\s)(?<!feasibility\\s)(?<!traffic\\s)(?<!case\\s)(?<!environmental\\s)study${E}(?!\\s+(?:in|of)\\s)`,
  "iu",
);

export function mentionsHomeOffice(text: string | null | undefined): boolean {
  if (!text) return false;
  return OFFICE_RE.test(text) || STUDY_RE.test(text);
}

/** High / vaulted / cathedral / soaring ceilings, or 10+ ft ceilings. */
const CEILINGS_RE = new RegExp(
  `${B}(?:(?:high|higher|tall|soaring|vaulted|cathedral|volume|lofty|double[\\s\\-]*height|two[\\s\\-]*story)` +
    `(?:\\s+(?:wood|beamed|beam|shiplap|tongue[\\s\\-]and[\\s\\-]groove))?[\\s\\-]+ceilings?` +
    `|(?:1\\d|2\\d)\\s*(?:['’]|ft\\.?|foot|feet|-foot|-ft)\\s*(?:tall\\s+|high\\s+)?ceilings?)${E}`,
  "iu",
);

export function mentionsHighCeilings(text: string | null | undefined): boolean {
  return !!text && CEILINGS_RE.test(text);
}
