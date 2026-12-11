/**
 * Process-wide FIFO rate limiter + retry for outbound Repliers calls.
 *
 * Every attempt (first try and each retry) takes a start slot; slots are handed out in
 * call order and spaced `1000 / rps + marginMs` apart, so all users together never exceed
 * the plan's rate (Preview: 1 req/s). Requests may overlap in flight; only starts are spaced.
 *
 * Retries: HTTP 429 and 5xx (thrown as `HttpError`) and network errors / timeouts, with
 * exponential backoff + jitter. A 429/503 `Retry-After` is honored and also pushes the
 * shared slot clock forward, so other queued requests back off too.
 */

/** Thrown by request functions for non-2xx responses so the queue can decide to retry. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    /** Parsed Retry-After in ms, if the server sent one. */
    readonly retryAfterMs: number | null = null,
    /** Short, key-free response body excerpt for logs. */
    readonly bodyExcerpt: string = "",
  ) {
    super(`HTTP ${status}`);
    this.name = "HttpError";
  }
}

/** Parse a Retry-After header (delta-seconds or HTTP date) to ms. */
export function parseRetryAfter(value: string | null | undefined, now = Date.now()): number | null {
  if (!value) return null;
  const secs = Number(value);
  if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, at - now) : null;
}

export interface RequestQueueOptions {
  /** Requests per second across the whole process. */
  rps: number;
  /** Extra spacing per slot, ms (absorbs clock skew vs. the server's window). Default 100. */
  marginMs?: number;
  /** Max retries after the first attempt. Default 4. */
  maxRetries?: number;
  /** Backoff base, ms. Attempt n waits base * 2^n * jitter(0.5..1.5). Default 1000. */
  baseDelayMs?: number;
  /** Cap for any single wait (backoff or Retry-After), ms. Default 30000. */
  maxDelayMs?: number;
  /** Injected for tests. */
  random?: () => number;
}

export interface QueueStats {
  /** Attempts waiting for a start slot (including retries waiting on backoff). */
  queued: number;
  /** Attempts started and not yet settled. */
  inflight: number;
  /** Attempts started since boot (first tries + retries). */
  total: number;
  /** Retries performed. */
  retries: number;
  /** run() calls that ultimately failed. */
  failures: number;
  rps: number;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function isRetryable(err: unknown): boolean {
  if (err instanceof HttpError) return err.status === 429 || err.status >= 500;
  if (err instanceof Error) {
    // fetch() network failures are TypeErrors; AbortSignal.timeout() raises TimeoutError.
    return err.name === "TypeError" || err.name === "TimeoutError" || err.name === "AbortError";
  }
  return false;
}

export class RequestQueue {
  private readonly intervalMs: number;
  private readonly maxRetries: number;
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly random: () => number;
  private nextSlotAt = 0;
  private counters = { queued: 0, inflight: 0, total: 0, retries: 0, failures: 0 };

  constructor(private readonly opts: RequestQueueOptions) {
    if (!(opts.rps > 0)) throw new Error("RequestQueue: rps must be > 0");
    this.intervalMs = 1000 / opts.rps + (opts.marginMs ?? 100);
    this.maxRetries = opts.maxRetries ?? 4;
    this.baseDelayMs = opts.baseDelayMs ?? 1000;
    this.maxDelayMs = opts.maxDelayMs ?? 30_000;
    this.random = opts.random ?? Math.random;
  }

  /** Run `fn` under the shared rate limit, retrying transient failures. */
  async run<T>(fn: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      await this.acquireSlot();
      this.counters.inflight++;
      this.counters.total++;
      let error: unknown;
      try {
        return await fn();
      } catch (err) {
        error = err;
      } finally {
        this.counters.inflight--;
      }

      if (attempt >= this.maxRetries || !isRetryable(error)) {
        this.counters.failures++;
        throw error;
      }
      this.counters.retries++;
      const wait = this.retryDelay(error, attempt);
      if (error instanceof HttpError && error.retryAfterMs != null) {
        // The server says the whole key is throttled: hold everyone, not just this caller.
        this.nextSlotAt = Math.max(this.nextSlotAt, Date.now() + wait);
      }
      this.counters.queued++;
      try {
        await sleep(wait);
      } finally {
        this.counters.queued--;
      }
    }
  }

  stats(): QueueStats {
    return { ...this.counters, rps: this.opts.rps };
  }

  /** Reserve the next start slot synchronously (FIFO), then wait for it. */
  private async acquireSlot(): Promise<void> {
    const now = Date.now();
    const at = Math.max(now, this.nextSlotAt);
    this.nextSlotAt = at + this.intervalMs;
    if (at > now) {
      this.counters.queued++;
      try {
        await sleep(at - now);
      } finally {
        this.counters.queued--;
      }
    }
  }

  private retryDelay(err: unknown, attempt: number): number {
    if (err instanceof HttpError && err.retryAfterMs != null) {
      return Math.min(this.maxDelayMs, err.retryAfterMs);
    }
    const jitter = 0.5 + this.random(); // 0.5 .. 1.5
    return Math.min(this.maxDelayMs, this.baseDelayMs * 2 ** attempt * jitter);
  }
}
