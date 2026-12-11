/**
 * ListingProvider backed by the Repliers API.
 *
 * Request shape (all verified against the live Preview API):
 *  - GET /listings with status=A, type=sale, city=Austin, class=residential AND class=condo
 *    (Austin condos, townhomes and ~40% of single-family houses are filed under class=condo),
 *    propertyType=Residential and style=<per home type>, numeric pushdowns, and `map` as a
 *    GeoJSON multipolygon of the requested regions (Repliers ORs the polygons).
 *    sortBy=statusAscListDateDesc == newest listDate first (status is always A).
 *  - Repliers caps resultsPerPage at 100, so a page_size of 150 costs 2 upstream calls.
 *  - Image ranking: POST /listings with the same query string and
 *    {imageSearchItems:[{type:"text",value,boost}], map} in the body. Filters still apply,
 *    results come back in score order with a listing-level `score`, BUT the response is
 *    capped at the top 50 matches (count = 50, pageNum > 1 is a 400, sortBy is ignored).
 *
 * Post-filters applied after fetch (Repliers can't express them exactly):
 *  exclude_neighborhoods, exterior quality, non-integer quality/baths thresholds, and
 *  region/home-type sanity checks.
 */
import { config as appConfig, type AppConfig } from "../config.js";
import { getRegion } from "../regions.js";
import {
  HOME_TYPES,
  REGION_IDS,
  type HomeType,
  type Listing,
  type ListingPage,
  type ListingQuery,
  type QualityKey,
  type RegionId,
} from "../types.js";
import type { ListingProvider } from "./ListingProvider.js";
import { HOME_TYPE_STYLES, LIVING_PROPERTY_TYPE, normalizeListing, type RawListing } from "./normalize.js";
import { HttpError, RequestQueue, parseRetryAfter, type QueueStats } from "./requestQueue.js";
import { ResponseCache, cacheKey, type CacheStats, type ParamValue } from "./responseCache.js";

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export type ProviderErrorCode = "config" | "auth" | "rate_limited" | "bad_request" | "unavailable" | "network";

/** The only error the provider throws. `message` is safe to show to end users. */
export class ProviderError extends Error {
  constructor(
    readonly code: ProviderErrorCode,
    message: string,
    /** Upstream HTTP status, if any. */
    readonly status: number | null = null,
    /** Internal detail for logs (never contains the API key). */
    readonly detail: string | null = null,
  ) {
    super(message);
    this.name = "ProviderError";
  }

  /** Worth retrying later (as opposed to a bug in our request or config). */
  get transient(): boolean {
    return this.code === "rate_limited" || this.code === "unavailable" || this.code === "network";
  }
}

function toProviderError(err: unknown): ProviderError {
  if (err instanceof ProviderError) return err;
  if (err instanceof HttpError) {
    const s = err.status;
    if (s === 401 || s === 403)
      return new ProviderError("auth", "The listings service rejected our credentials. Please try again later.", s, err.bodyExcerpt);
    if (s === 429)
      return new ProviderError("rate_limited", "The listings service is busy right now. Please try again in a minute.", s, err.bodyExcerpt);
    if (s >= 500)
      return new ProviderError("unavailable", "The listings service is temporarily unavailable. Please try again shortly.", s, err.bodyExcerpt);
    return new ProviderError("bad_request", "That search couldn't be run against the listings service.", s, err.bodyExcerpt);
  }
  const detail = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  return new ProviderError("network", "Couldn't reach the listings service. Please try again shortly.", null, detail);
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Repliers' resultsPerPage ceiling. */
export const REPLIERS_MAX_PAGE_SIZE = 100;
/** imageSearchItems responses return at most this many listings, single page only. */
export const REPLIERS_IMAGE_SEARCH_MAX = 50;

/**
 * Only the fields normalize() reads. Cuts ~40% of the payload (agents, office, history,
 * rooms, taxes, nearby, estimate...). `score` is needed explicitly or image-search
 * responses drop it once `fields` is set.
 */
export const LISTING_FIELDS = [
  "mlsNumber", "class", "listPrice", "listDate", "daysOnMarket", "address", "map", "images",
  "details", "lot", "condominium", "imageInsights", "score",
].join(",");

/** Repliers qualitative bins and the quantitative range each covers (derived from Austin data). */
const QUALITY_BINS: { label: string; min: number }[] = [
  { label: "poor", min: 0 },
  { label: "below average", min: 2 },
  { label: "average", min: 3 },
  { label: "above average", min: 4 },
  { label: "excellent", min: 4.7 },
];

/** Room quality filter param per QualityKey. exterior has no exact equivalent (front OR back) -> post-filter only. */
const QUALITY_PARAM: Partial<Record<QualityKey, string>> = {
  kitchen: "kitchenQuality",
  bathroom: "bathroomQuality",
  living: "livingRoomQuality",
};

/** Bins whose range reaches `min` or above (superset; exact threshold is post-filtered). */
export function qualityBinsAtLeast(min: number): string[] {
  return QUALITY_BINS.filter((b, i) => {
    const next = QUALITY_BINS[i + 1]?.min ?? Infinity;
    return next > min;
  }).map((b) => b.label);
}

// ---------------------------------------------------------------------------
// Query building
// ---------------------------------------------------------------------------

type Params = Record<string, ParamValue>;

const uniq = <T>(xs: T[]) => [...new Set(xs)];

function effectiveRegions(q: ListingQuery): RegionId[] {
  const r = uniq((q.regions ?? []).filter((x): x is RegionId => (REGION_IDS as readonly string[]).includes(x)));
  return r.length ? r : [...REGION_IDS];
}

function effectiveHomeTypes(q: ListingQuery): HomeType[] {
  const t = uniq((q.home_types ?? []).filter((x): x is HomeType => (HOME_TYPES as readonly string[]).includes(x)));
  return t.length ? t : [...HOME_TYPES];
}

/** GeoJSON multipolygon string for the `map` param: [[ring], [ring], ...]. */
export function mapParamFor(regions: RegionId[]): string {
  return JSON.stringify(regions.map((id) => [getRegion(id).polygon]));
}

/** Hard filters shared by plain and image searches (no paging, no sort). */
export function buildFilterParams(q: ListingQuery): Params {
  const p: Params = {
    status: "A",
    type: "sale",
    city: "Austin",
    class: ["residential", "condo"],
    propertyType: LIVING_PROPERTY_TYPE,
    style: effectiveHomeTypes(q).flatMap((t) => HOME_TYPE_STYLES[t]),
    fields: LISTING_FIELDS,
  };
  const int = (v: number | null | undefined, round: (n: number) => number = Math.round) =>
    v == null || !Number.isFinite(v) ? undefined : round(v);
  p.minPrice = int(q.price_min);
  p.maxPrice = int(q.price_max);
  p.minBeds = int(q.beds_min, Math.ceil);
  p.minBaths = int(q.baths_min, Math.floor); // Repliers wants an integer; exact value post-filtered
  p.minYearBuilt = int(q.year_built_min, Math.ceil);
  p.maxYearBuilt = int(q.year_built_max, Math.floor);
  p.minSqft = int(q.sqft_min, Math.ceil);
  p.maxSqft = int(q.sqft_max, Math.floor);

  const qm = q.quality_min ?? {};
  if (qm.overall != null && qm.overall > 0) p.minQuality = Math.min(qm.overall, 5.99);
  for (const [key, param] of Object.entries(QUALITY_PARAM) as [QualityKey, string][]) {
    const min = qm[key];
    if (min != null && min > 0) p[param] = qualityBinsAtLeast(min);
  }
  for (const k of Object.keys(p)) if (p[k] === undefined) delete p[k];
  return p;
}

/** Filters Repliers can't apply exactly. Returns true to keep. */
function postFilter(q: ListingQuery, regions: Set<RegionId>, types: Set<HomeType>) {
  const excluded = new Set((q.exclude_neighborhoods ?? []).map((n) => n.trim().toLowerCase()).filter(Boolean));
  const qm = q.quality_min ?? {};
  return (l: Listing): boolean => {
    if (!l.home_type || !types.has(l.home_type)) return false;
    if (!l.region || !regions.has(l.region)) return false;
    if (l.neighborhood && excluded.has(l.neighborhood.toLowerCase())) return false;
    if (q.baths_min != null && (l.baths ?? 0) < q.baths_min) return false;
    for (const key of Object.keys(qm) as QualityKey[]) {
      const min = qm[key];
      if (min == null || min <= 0) continue;
      const v = l.quality[key];
      if (v == null || v < min) return false;
    }
    return true;
  };
}

// ---------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------

interface RawSearchResponse {
  page?: number;
  numPages?: number;
  pageSize?: number;
  count?: number;
  listings?: RawListing[];
}

export interface RepliersProviderOptions {
  config?: AppConfig;
  queue?: RequestQueue;
  cache?: ResponseCache;
  fetch?: typeof fetch;
  /** Per-attempt timeout, ms. Default 20000. */
  timeoutMs?: number;
}

export class RepliersProvider implements ListingProvider {
  readonly queue: RequestQueue;
  readonly cache: ResponseCache;
  private readonly cfg: AppConfig;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(opts: RepliersProviderOptions = {}) {
    this.cfg = opts.config ?? appConfig;
    this.queue = opts.queue ?? new RequestQueue({ rps: this.cfg.repliersRps });
    this.cache = opts.cache ?? new ResponseCache({ ttlSeconds: this.cfg.cacheTtlSeconds });
    this.fetchImpl = opts.fetch ?? globalThis.fetch.bind(globalThis);
    this.timeoutMs = opts.timeoutMs ?? 20_000;
  }

  async search(query: ListingQuery): Promise<ListingPage> {
    try {
      return query.rank_by_image?.trim() ? await this.imageSearch(query, query.rank_by_image.trim()) : await this.plainSearch(query);
    } catch (err) {
      throw toProviderError(err);
    }
  }

  rankByImage(text: string, query: ListingQuery): Promise<ListingPage> {
    return this.search({ ...query, rank_by_image: text });
  }

  async getListing(id: string): Promise<Listing | null> {
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(id)) return null;
    try {
      const { value } = await this.request<RawListing | null>("GET", `/listings/${id}`, { fields: LISTING_FIELDS }, undefined, {
        notFoundAsNull: true,
      });
      return value ? normalizeListing(value) : null;
    } catch (err) {
      throw toProviderError(err);
    }
  }

  /** Queue + cache stats for /health. */
  stats(): { queue: QueueStats; cache: CacheStats } {
    return { queue: this.queue.stats(), cache: this.cache.stats() };
  }

  // -- plain search ---------------------------------------------------------------------

  /**
   * Maps the caller's (page, page_size) window onto Repliers' 100-per-page pages and
   * fetches only the upstream pages that overlap it (each cached separately).
   */
  private async plainSearch(q: ListingQuery): Promise<ListingPage> {
    const page = Math.max(1, Math.floor(q.page ?? 1));
    const size = Math.max(1, Math.floor(q.page_size ?? this.cfg.poolSize));
    const regions = effectiveRegions(q);
    const params: Params = {
      ...buildFilterParams(q),
      map: mapParamFor(regions),
      sortBy: "statusAscListDateDesc",
    };

    const start = (page - 1) * size; // 0-based offset of the window
    const upstreamSize = Math.min(size, REPLIERS_MAX_PAGE_SIZE);
    const firstUp = Math.floor(start / upstreamSize) + 1;
    const lastUp = Math.floor((start + size - 1) / upstreamSize) + 1;

    const raws: RawListing[] = [];
    let count = 0;
    let allCached = true;
    for (let up = firstUp; up <= lastUp; up++) {
      const { value, cached } = await this.request<RawSearchResponse>("GET", "/listings", {
        ...params,
        resultsPerPage: upstreamSize,
        pageNum: up,
      });
      allCached &&= cached;
      count = value.count ?? count;
      const got = value.listings ?? [];
      const offset = (up - 1) * upstreamSize;
      got.forEach((r, i) => {
        const abs = offset + i;
        if (abs >= start && abs < start + size) raws.push(r);
      });
      if (got.length < upstreamSize || up >= (value.numPages ?? up)) break; // ran out of results
    }
    return this.toPage(q, raws, page, size, count, allCached);
  }

  // -- image-ranked search --------------------------------------------------------------

  private async imageSearch(q: ListingQuery, text: string): Promise<ListingPage> {
    const page = Math.max(1, Math.floor(q.page ?? 1));
    const size = Math.min(REPLIERS_IMAGE_SEARCH_MAX, Math.max(1, Math.floor(q.page_size ?? REPLIERS_IMAGE_SEARCH_MAX)));
    // Repliers rejects pageNum > 1 for image search: there is no page 2.
    if (page > 1) return { listings: [], page, num_pages: 1, total: 0, cached: false };

    const regions = effectiveRegions(q);
    const params: Params = { ...buildFilterParams(q), resultsPerPage: size, imagesOrder: "original" };
    const body = {
      imageSearchItems: [{ type: "text", value: text, boost: 1 }],
      map: mapParamFor(regions), // body keeps the URL short; query string has no `map` so no precedence clash
    };
    const { value, cached } = await this.request<RawSearchResponse>("POST", "/listings", params, body);
    return this.toPage(q, value.listings ?? [], 1, size, value.count ?? 0, cached, true);
  }

  private toPage(
    q: ListingQuery,
    raws: RawListing[],
    page: number,
    size: number,
    count: number,
    cached: boolean,
    single = false,
  ): ListingPage {
    const keep = postFilter(q, new Set(effectiveRegions(q)), new Set(effectiveHomeTypes(q)));
    const seen = new Set<string>();
    const listings: Listing[] = [];
    for (const raw of raws) {
      if (!raw?.mlsNumber || seen.has(raw.mlsNumber)) continue;
      seen.add(raw.mlsNumber);
      const l = normalizeListing(raw);
      if (keep(l)) listings.push(l);
    }
    // `total` is Repliers' server-side count less what we dropped from this window; exact
    // whenever the whole result fits in one window (the usual pool case).
    const dropped = raws.length - listings.length; // post-filtered + duplicates across pages
    const total = Math.max(listings.length, count - dropped);
    return { listings, page, num_pages: single ? 1 : Math.max(1, Math.ceil(total / size)), total, cached };
  }

  // -- HTTP -----------------------------------------------------------------------------

  /** One cached, coalesced, rate-limited, retried call. */
  private async request<T>(
    method: "GET" | "POST",
    path: string,
    params: Params,
    body?: unknown,
    opts: { notFoundAsNull?: boolean } = {},
  ): Promise<{ value: T; cached: boolean }> {
    if (!this.cfg.repliersApiKey) {
      throw new ProviderError("config", "The listings service isn't configured.", null, "REPLIERS_API_KEY is not set");
    }
    const key = cacheKey({ method, path, params, body, page: typeof params.pageNum === "number" ? params.pageNum : undefined });
    return this.cache.getOrLoad<T>(key, () =>
      this.queue.run(async () => {
        const res = await this.fetchImpl(this.cfg.repliersBaseUrl + path + toQueryString(params), {
          method,
          headers: {
            "REPLIERS-API-KEY": this.cfg.repliersApiKey,
            accept: "application/json",
            ...(body !== undefined ? { "content-type": "application/json" } : {}),
          },
          body: body !== undefined ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        if (res.status === 404 && opts.notFoundAsNull) return null as T;
        if (!res.ok) {
          const text = await res.text().catch(() => "");
          // Retry-After is only meaningful on throttling responses (Repliers sends it on every reply).
          const ra = res.status === 429 || res.status === 503 ? parseRetryAfter(res.headers.get("retry-after")) : null;
          throw new HttpError(res.status, ra, text.slice(0, 300));
        }
        return (await res.json()) as T;
      }),
    );
  }
}

/** Repeated keys for arrays (class=residential&class=condo), as Repliers expects. */
export function toQueryString(params: Params): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v == null) continue;
    if (Array.isArray(v)) v.forEach((x) => sp.append(k, String(x)));
    else sp.append(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : "";
}

// ---------------------------------------------------------------------------
// Singleton
// ---------------------------------------------------------------------------

let singleton: RepliersProvider | null = null;

/** Process-wide provider sharing one queue and one cache across all users. */
export function getProvider(): RepliersProvider {
  singleton ??= new RepliersProvider();
  return singleton;
}

/** For /health: { queue: {queued, inflight, total, retries, failures, rps}, cache: {hits, misses, coalesced, size, ttlSeconds} }. */
export function getProviderStats(): { queue: QueueStats; cache: CacheStats } {
  return getProvider().stats();
}
