/**
 * TTL response cache with in-flight coalescing.
 *
 * Keys are sha256 of a canonical JSON form of the request (method, path, params with sorted
 * keys and sorted repeated values, body with sorted object keys, page), so logically equal
 * requests share an entry regardless of argument order. Two users issuing the same request
 * at the same time share one upstream call. Failures are never cached.
 */
import { createHash } from "node:crypto";

export type ParamValue = string | number | boolean | null | undefined | (string | number)[];

export interface CacheKeyParts {
  method: string;
  path: string;
  params?: Record<string, ParamValue>;
  body?: unknown;
  page?: number;
}

/** JSON with object keys sorted recursively. Arrays keep their order. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as object).sort()) {
      const val = (v as Record<string, unknown>)[k];
      if (val !== undefined) out[k] = sortKeys(val);
    }
    return out;
  }
  return v;
}

/** Params: drop null/undefined, stringify scalars, sort repeated values (order-insensitive). */
function canonicalParams(params: Record<string, ParamValue> = {}): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const k of Object.keys(params).sort()) {
    const v = params[k];
    if (v == null) continue;
    out[k] = Array.isArray(v) ? v.map(String).sort() : String(v);
  }
  return out;
}

export function cacheKey(parts: CacheKeyParts): string {
  const canonical = canonicalJson({
    method: parts.method.toUpperCase(),
    path: parts.path,
    params: canonicalParams(parts.params),
    body: parts.body ?? null,
    page: parts.page ?? null,
  });
  return createHash("sha256").update(canonical).digest("hex");
}

export interface CacheStats {
  hits: number;
  misses: number;
  /** Callers that joined an identical in-flight request instead of calling upstream. */
  coalesced: number;
  size: number;
  ttlSeconds: number;
}

export interface ResponseCacheOptions {
  ttlSeconds: number;
  /** Max entries before the oldest are evicted. Default 500. */
  maxEntries?: number;
}

export class ResponseCache {
  private readonly store = new Map<string, { value: unknown; expiresAt: number }>();
  private readonly inflight = new Map<string, Promise<unknown>>();
  private counters = { hits: 0, misses: 0, coalesced: 0 };
  private readonly ttlMs: number;
  private readonly maxEntries: number;

  constructor(private readonly opts: ResponseCacheOptions) {
    this.ttlMs = opts.ttlSeconds * 1000;
    this.maxEntries = opts.maxEntries ?? 500;
  }

  /**
   * Return the cached value for `key`, or run `load` once (shared by concurrent callers).
   * `cached` is true for cache hits and for callers that joined an in-flight load.
   */
  async getOrLoad<T>(key: string, load: () => Promise<T>): Promise<{ value: T; cached: boolean }> {
    const hit = this.get<T>(key);
    if (hit !== undefined) {
      this.counters.hits++;
      return { value: hit, cached: true };
    }
    const pending = this.inflight.get(key);
    if (pending) {
      this.counters.coalesced++;
      return { value: (await pending) as T, cached: true };
    }
    this.counters.misses++;
    const p = load().then((value) => {
      this.set(key, value);
      return value;
    });
    this.inflight.set(key, p);
    try {
      return { value: await p, cached: false };
    } finally {
      this.inflight.delete(key);
    }
  }

  get<T>(key: string): T | undefined {
    const e = this.store.get(key);
    if (!e) return undefined;
    if (Date.now() >= e.expiresAt) {
      this.store.delete(key);
      return undefined;
    }
    return e.value as T;
  }

  set(key: string, value: unknown): void {
    this.store.delete(key); // re-insert so Map order tracks recency of writes
    this.store.set(key, { value, expiresAt: Date.now() + this.ttlMs });
    while (this.store.size > this.maxEntries) {
      const oldest = this.store.keys().next().value as string;
      this.store.delete(oldest);
    }
  }

  clear(): void {
    this.store.clear();
  }

  stats(): CacheStats {
    return { ...this.counters, size: this.store.size, ttlSeconds: this.opts.ttlSeconds };
  }
}
