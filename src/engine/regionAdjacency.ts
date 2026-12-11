import type { RegionId } from "../types.js";

/** Which regions border each region. Used only for the stretch margin on region. */
export const REGION_NEIGHBORS: Record<RegionId, RegionId[]> = {
  central: ["north", "east", "south", "west"],
  north: ["central", "east", "west"],
  east: ["north", "central", "south"],
  south: ["central", "east", "west"],
  west: ["north", "central", "south"],
};

export const REGION_NAMES: Record<RegionId, string> = {
  central: "Central",
  north: "North",
  east: "East",
  south: "South",
  west: "West",
};

/** Selected regions plus every region bordering one of them (deduped, original order first). */
export function regionsWithNeighbors(regions: RegionId[]): RegionId[] {
  const out: RegionId[] = [...regions];
  for (const r of regions) for (const n of REGION_NEIGHBORS[r] ?? []) if (!out.includes(n)) out.push(n);
  return out;
}
