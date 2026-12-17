/**
 * Hybrid runtime store for rate limits and AI model health state.
 *
 * Uses Upstash Redis / Vercel KV REST API when `UPSTASH_REDIS_REST_URL` +
 * `UPSTASH_REDIS_REST_TOKEN` (or `KV_REST_API_URL` + `KV_REST_API_TOKEN`) are
 * configured, so serverless instances share counters and retired-model state
 * across cold starts. Falls back seamlessly to bounded in-memory Maps with
 * zero external dependencies when no KV store is configured.
 */

export interface KvConfig {
  url: string;
  token: string;
}

export function resolveKvConfig(): KvConfig | null {
  const url = String(process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || "").trim();
  const token = String(process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || "").trim();
  if (!url || !token) return null;
  return { url: url.replace(/\/+$/, ""), token };
}

async function kvPipeline(config: KvConfig, commands: Array<Array<string | number>>, timeoutMs = 800): Promise<any[] | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(`${config.url}/pipeline`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(commands),
      signal: controller.signal,
    });
    if (!resp.ok) return null;
    const data = await resp.json().catch(() => null);
    return Array.isArray(data) ? data : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export interface RateLimitDecision {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAt: number;
  source: "kv" | "memory";
}

export class MemoryRateLimiter {
  private readonly hits = new Map<string, { count: number; resetAt: number }>();

  check(key: string, windowMs: number, max: number, now = Date.now()): RateLimitDecision {
    if (this.hits.size > 5000) {
      for (const [k, entry] of this.hits) {
        if (entry.resetAt <= now) this.hits.delete(k);
      }
    }
    const existing = this.hits.get(key);
    if (!existing || existing.resetAt <= now) {
      const resetAt = now + windowMs;
      this.hits.set(key, { count: 1, resetAt });
      return {
        allowed: true,
        limit: max,
        remaining: Math.max(0, max - 1),
        resetAt,
        source: "memory",
      };
    }
    existing.count += 1;
    return {
      allowed: existing.count <= max,
      limit: max,
      remaining: Math.max(0, max - existing.count),
      resetAt: existing.resetAt,
      source: "memory",
    };
  }
}

export async function checkDistributedRateLimit(
  fallback: MemoryRateLimiter,
  name: string,
  clientKey: string,
  windowMs: number,
  max: number,
  now = Date.now()
): Promise<RateLimitDecision> {
  const kv = resolveKvConfig();
  if (!kv) {
    return fallback.check(`${name}:${clientKey}`, windowMs, max, now);
  }

  const bucket = Math.floor(now / windowMs);
  const resetAt = (bucket + 1) * windowMs;
  const redisKey = `fom:rl:${name}:${clientKey}:${bucket}`;
  const results = await kvPipeline(kv, [
    ["INCR", redisKey],
    ["PEXPIRE", redisKey, Math.max(1000, resetAt - now + 1000), "NX"],
  ]);
  const count = Number(results?.[0]?.result);
  if (Number.isFinite(count) && count > 0) {
    return {
      allowed: count <= max,
      limit: max,
      remaining: Math.max(0, max - count),
      resetAt,
      source: "kv",
    };
  }
  return fallback.check(`${name}:${clientKey}`, windowMs, max, now);
}

const MODEL_STATE_KEY = "fom:model_health_v1";
const MODEL_STATE_SYNC_MS = 20_000;

export class ModelHealthTracker {
  private readonly retiredModels = new Map<string, number>();
  private modelChain: string[] | null = null;
  private lastKvSyncAt = 0;
  private syncInFlight: Promise<void> | null = null;

  constructor(
    private readonly getBaseModels: () => string[],
    private readonly retiredTtlMs = 30 * 60 * 1000,
    private readonly slowModelMs = 15_000
  ) {}

  isRetired(model: string, now = Date.now()): boolean {
    const retiredAt = this.retiredModels.get(model);
    if (retiredAt === undefined) return false;
    if (now - retiredAt < this.retiredTtlMs) return true;
    this.retiredModels.delete(model);
    return false;
  }

  markRetired(model: string, now = Date.now()): void {
    this.retiredModels.set(model, now);
    void this.persistToKv();
  }

  getChain(now = Date.now()): string[] {
    if (!this.modelChain) {
      this.modelChain = this.getBaseModels();
    }
    this.modelChain = this.modelChain.filter((m) => !this.isRetired(m, now));
    return this.modelChain.length > 0 ? this.modelChain : this.getBaseModels();
  }

  rememberSlow(model: string, elapsedMs: number, now = Date.now()): boolean {
    const chain = this.getChain(now);
    const index = chain.indexOf(model);
    if (index < 0 || index >= chain.length - 1 || elapsedMs < this.slowModelMs) {
      return false;
    }
    this.modelChain = [...chain.slice(0, index), ...chain.slice(index + 1), model];
    void this.persistToKv();
    return true;
  }

  async syncFromKv(now = Date.now()): Promise<void> {
    const kv = resolveKvConfig();
    if (!kv) return;
    if (now - this.lastKvSyncAt < MODEL_STATE_SYNC_MS) return;
    if (this.syncInFlight) return this.syncInFlight;

    this.syncInFlight = (async () => {
      try {
        const res = await kvPipeline(kv, [["GET", MODEL_STATE_KEY]]);
        this.lastKvSyncAt = Date.now();
        const raw = res?.[0]?.result;
        if (typeof raw !== "string" || !raw) return;
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed.retired === "object" && parsed.retired !== null) {
          for (const [model, ts] of Object.entries(parsed.retired)) {
            const retiredAt = Number(ts);
            if (Number.isFinite(retiredAt) && Date.now() - retiredAt < this.retiredTtlMs) {
              this.retiredModels.set(model, retiredAt);
            }
          }
        }
        if (Array.isArray(parsed?.chain) && parsed.chain.length > 0) {
          const baseSet = new Set(this.getBaseModels());
          const valid = parsed.chain.filter((m: unknown): m is string => typeof m === "string" && baseSet.has(m));
          const missing = this.getBaseModels().filter((m) => !valid.includes(m));
          if (valid.length > 0) {
            this.modelChain = [...valid, ...missing];
          }
        }
      } catch {
        // Non-fatal: in-memory state remains active.
      } finally {
        this.syncInFlight = null;
      }
    })();

    return this.syncInFlight;
  }

  private async persistToKv(): Promise<void> {
    const kv = resolveKvConfig();
    if (!kv) return;
    const now = Date.now();
    const retired: Record<string, number> = {};
    for (const [model, ts] of this.retiredModels) {
      if (now - ts < this.retiredTtlMs) retired[model] = ts;
    }
    const payload = JSON.stringify({
      retired,
      chain: this.modelChain ?? this.getBaseModels(),
    });
    await kvPipeline(kv, [["SET", MODEL_STATE_KEY, payload, "PX", this.retiredTtlMs]]);
  }

  reset(): void {
    this.retiredModels.clear();
    this.modelChain = null;
    this.lastKvSyncAt = 0;
  }
}
