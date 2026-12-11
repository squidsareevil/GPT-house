/**
 * Map rules onto provider filters for refill queries, so a refill fetches homes that can
 * pass. Only rules Repliers can filter on are pushed down; the rest stay engine-side:
 *  - year_built / sqft bounds -> *_min / *_max (strict bounds rounded to the next integer)
 *  - quality > / >= on kitchen/bathroom/living/exterior/overall -> quality_min (">" adds 0.01)
 *  - neighborhood "not" -> exclude_neighborhoods
 *  - price < / <= X -> price_max, price > / >= X -> price_min (only when stricter than criteria)
 *  - beds / baths lower bounds -> beds_min / baths_min (only when stricter than criteria)
 *  - light lower bound -> rank_by_image (light is a pool rank, so it can only steer ranking)
 *  - price_per_sqft, lot_size, light upper bounds, boosts, notes: not pushed (engine filters)
 * Upper bounds on quality / beds / baths have no provider filter and are not pushed.
 * Note: pushdown narrows the refill to Pass homes; Near (stretch) supply comes from the
 * initial widened query (widenForQuery).
 */
import type { Criteria, ListingQuery, QualityKey, Rule } from "../types.js";
import { qualityKeyOf } from "./features.js";
import { ruleDirection } from "./rules.js";

export const LIGHT_IMAGE_QUERY = "bright room with lots of natural light";

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export function rulesToQuery(rules: Rule[], criteria: Criteria): Partial<ListingQuery> {
  const q: Partial<ListingQuery> = {};
  const qualityMin: Partial<Record<QualityKey, number>> = {};
  const exclude: string[] = [];
  const maxOf = (cur: number | null | undefined, v: number) => (isNum(cur) ? Math.max(cur, v) : v);
  const minOf = (cur: number | null | undefined, v: number) => (isNum(cur) ? Math.min(cur, v) : v);

  for (const r of rules) {
    const dir = ruleDirection(r);
    if (dir === "note" || dir === "boost") continue;
    if (dir === "not") {
      if (r.attribute === "neighborhood" && typeof r.value === "string" && r.value.trim()) {
        if (!exclude.some((n) => n.toLowerCase() === r.value!.toString().toLowerCase())) exclude.push(r.value as string);
      }
      continue;
    }
    const v = Number(r.value);
    if (!Number.isFinite(v)) continue;
    const strict = r.op === ">" || r.op === "<";
    const qk = qualityKeyOf(r.attribute);
    if (qk) {
      if (dir === "lower") {
        const m = Math.round((strict ? v + 0.01 : v) * 100) / 100;
        qualityMin[qk] = Math.max(qualityMin[qk] ?? 0, m);
      }
      continue;
    }
    switch (r.attribute) {
      case "year_built":
        if (dir === "lower") q.year_built_min = maxOf(q.year_built_min, strict ? Math.floor(v) + 1 : Math.ceil(v));
        else q.year_built_max = minOf(q.year_built_max, strict ? Math.ceil(v) - 1 : Math.floor(v));
        break;
      case "sqft":
        if (dir === "lower") q.sqft_min = maxOf(q.sqft_min, strict ? Math.floor(v) + 1 : Math.ceil(v));
        else q.sqft_max = minOf(q.sqft_max, strict ? Math.ceil(v) - 1 : Math.floor(v));
        break;
      case "price":
        if (dir === "upper") {
          const pm = strict ? Math.ceil(v) - 1 : Math.floor(v);
          if (!isNum(criteria.price_max) || pm < criteria.price_max) q.price_max = minOf(q.price_max, pm);
        } else {
          const pm = strict ? Math.floor(v) + 1 : Math.ceil(v);
          if (!isNum(criteria.price_min) || pm > criteria.price_min) q.price_min = maxOf(q.price_min, pm);
        }
        break;
      case "beds":
      case "baths":
        if (dir === "lower") {
          const m = strict ? Math.floor(v) + (r.attribute === "baths" ? 0.5 : 1) : v;
          const cur = r.attribute === "beds" ? criteria.beds_min : criteria.baths_min;
          if (!isNum(cur) || m > cur) {
            if (r.attribute === "beds") q.beds_min = maxOf(q.beds_min, m);
            else q.baths_min = maxOf(q.baths_min, m);
          }
        }
        break;
      case "light":
        if (dir === "lower") q.rank_by_image = LIGHT_IMAGE_QUERY;
        break;
      default:
        // price_per_sqft, lot_size: no provider filter; enforced by the engine.
        break;
    }
  }
  if (Object.keys(qualityMin).length) q.quality_min = qualityMin;
  if (exclude.length) q.exclude_neighborhoods = exclude;
  return q;
}
