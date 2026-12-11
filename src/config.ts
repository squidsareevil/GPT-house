/**
 * Typed runtime config, read once from the environment (.env via dotenv).
 * The API key is never logged; use `config.repliersApiKey` only to set the request header.
 */
import "dotenv/config";

function num(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw == null || raw.trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`Config: ${name} must be a positive number`);
  return n;
}

function str(name: string): string | null {
  const raw = process.env[name]?.trim();
  return raw ? raw : null;
}

export interface AppConfig {
  /** Repliers API key. Empty string if unset (provider throws a ProviderError on first use). */
  repliersApiKey: string;
  repliersBaseUrl: string;
  port: number;
  /** Response cache time limit, seconds. */
  cacheTtlSeconds: number;
  /** Shared Repliers request rate across all users, requests per second. */
  repliersRps: number;
  /** Candidate pool size for a new search. */
  poolSize: number;
  /** Public tunnel hostname (e.g. abc123.ngrok-free.app), or null. */
  publicHost: string | null;
}

export const config: AppConfig = Object.freeze({
  repliersApiKey: str("REPLIERS_API_KEY") ?? "",
  repliersBaseUrl: str("REPLIERS_BASE_URL") ?? "https://api.repliers.io",
  port: num("PORT", 3000),
  cacheTtlSeconds: num("CACHE_TTL_SECONDS", 86400),
  repliersRps: num("REPLIERS_RPS", 1),
  poolSize: Math.floor(num("POOL_SIZE", 100)),
  publicHost: str("PUBLIC_HOST"),
});
