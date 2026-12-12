/**
 * Live smoke test for the provider layer. Never prints the API key.
 *
 *   npx tsx scripts/probe-repliers.ts   # pool search + cache check + attrs fill + getListing
 *
 * Costs 3 Repliers calls (2 pool pages + 1 getListing), spaced by the queue.
 */
import { config } from "../src/config.js";
import { RepliersProvider } from "../src/provider/RepliersProvider.js";
import { FLAG_ATTRS, NUMERIC_ATTRS, REGION_IDS, type Listing, type ListingQuery } from "../src/types.js";

function regionCounts(listings: Listing[]): Record<string, number> {
  const c: Record<string, number> = Object.fromEntries([...REGION_IDS, "none"].map((r) => [r, 0]));
  for (const l of listings) c[l.region ?? "none"]++;
  return c;
}

function sample(l: Listing) {
  return {
    ...l,
    description: l.description.slice(0, 160) + (l.description.length > 160 ? "..." : ""),
    photos: [...l.photos.slice(0, 3), `(${l.photos.length} total)`],
  };
}

async function timed<T>(label: string, fn: () => Promise<T>): Promise<T> {
  const t0 = performance.now();
  const out = await fn();
  console.log(`${label}: ${Math.round(performance.now() - t0)} ms`);
  return out;
}

async function main() {
  if (!config.repliersApiKey) {
    console.error("REPLIERS_API_KEY is not set (.env)");
    process.exit(1);
  }
  const provider = new RepliersProvider();
  const query: ListingQuery = {
    price_min: 300_000,
    price_max: 900_000,
    beds_min: 2,
    regions: [...REGION_IDS],
    home_types: ["house", "townhome", "condo"],
  };

  const first = await timed("search #1 (cold)", () => provider.search(query));
  console.log(`  total=${first.total} returned=${first.listings.length} num_pages=${first.num_pages} cached=${first.cached}`);
  console.log("  per region:", regionCounts(first.listings));
  const types: Record<string, number> = {};
  for (const l of first.listings) types[l.home_type ?? "null"] = (types[l.home_type ?? "null"] ?? 0) + 1;
  console.log("  per home type:", types);

  const second = await timed("search #2 (identical)", () => provider.search(query));
  console.log(`  cached=${second.cached} returned=${second.listings.length}`);

  if (first.listings[0]) {
    console.log("normalized sample:\n" + JSON.stringify(sample(first.listings[0]), null, 2));
  }

  // attrs fill rate on the pool (non-null share per attr)
  const fill: Record<string, string> = {};
  for (const k of [...FLAG_ATTRS, ...NUMERIC_ATTRS]) {
    const n = first.listings.filter((l) => l.attrs[k] != null).length;
    fill[k] = `${Math.round((100 * n) / Math.max(1, first.listings.length))}%`;
  }
  console.log("  attrs non-null:", fill);
  console.log(`  under_contract=${first.listings.filter((l) => l.under_contract).length}`);

  const id = first.listings[0]?.id;
  if (id) {
    const one = await timed(`getListing(${id})`, () => provider.getListing(id));
    console.log(`  found=${!!one} photos=${one?.photos.length} quality=${JSON.stringify(one?.quality)}`);
  }

  console.log("stats:", JSON.stringify(provider.stats()));
}

main().catch((err) => {
  console.error("probe failed:", err?.name, err?.code ?? "", err?.message, err?.status ?? "", err?.detail ?? "");
  process.exit(1);
});
