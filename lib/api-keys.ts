import { createHash } from "crypto";

/**
 * Normalize an API-key input into a clean list.
 *
 * A user may paste one key per line, comma/semicolon separated values, a mix
 * of both, or an array. None of those separators can appear inside a real key,
 * so splitting on all of them is safe. Blanks and the `.env.example`
 * placeholder are dropped, and duplicates are removed by digest so the same
 * quota is never spent twice.
 */
export function parseApiKeyList(value: unknown): string[] {
  const raw: string[] = [];
  const collect = (entry: unknown) => {
    if (Array.isArray(entry)) {
      entry.forEach(collect);
      return;
    }
    const text = String(entry ?? "");
    for (const part of text.split(/[\s,;]+/)) raw.push(part);
  };
  collect(value);

  const seen = new Set<string>();
  const keys: string[] = [];
  for (const part of raw) {
    const key = part.trim();
    if (!key || key === "MY_GEMINI_API_KEY") continue;
    const fingerprint = keyFingerprint(key);
    if (seen.has(fingerprint)) continue;
    seen.add(fingerprint);
    keys.push(key);
  }
  return keys;
}

export function keyFingerprint(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

/**
 * Default cooldowns for a key that failed for account-level reasons. Being out
 * of credit or blocked does not fix itself for a while; a rate limit usually
 * clears inside a minute. A plain model failure (404, timeout) is handled by
 * the model chain instead and must not cool the key down.
 */
export const DEFAULT_KEY_COOLDOWN_MS: Record<number, number> = {
  401: 10 * 60_000,
  402: 10 * 60_000,
  403: 10 * 60_000,
  429: 60_000,
};

/**
 * Round-robin rotation with a short per-key cooldown.
 *
 * Every call to `order()` starts on the next key, so consecutive requests share
 * a pool evenly. A key that just failed account-level is moved behind the
 * healthy ones until its cooldown expires; if every key is cooling down the
 * request still gets the full list so a recovered key can prove itself.
 */
export class ApiKeyPool {
  private cursor = 0;
  private readonly cooldownUntil = new Map<string, number>();
  private readonly cooldownMs: Record<number, number>;

  constructor(cooldownMs: Record<number, number> = DEFAULT_KEY_COOLDOWN_MS) {
    this.cooldownMs = cooldownMs;
  }

  order(keys: string[], now = Date.now()): string[] {
    return this.orderBy(keys, keyFingerprint, now);
  }

  /**
   * Same round-robin rotation over arbitrary items, identified by `identity`.
   * OpenRouter connections use this so a key + URL + model bundle rotates as
   * one unit and one failed bundle cools down without touching the others.
   */
  orderBy<T>(items: T[], identity: (item: T) => string, now = Date.now()): T[] {
    if (items.length === 0) return [];
    const start = this.cursor % items.length;
    this.cursor = (this.cursor + 1) % items.length;

    const rotated = [...items.slice(start), ...items.slice(0, start)];
    const ready: T[] = [];
    const cooling: T[] = [];
    for (const item of rotated) {
      if ((this.cooldownUntil.get(identity(item)) || 0) > now) cooling.push(item);
      else ready.push(item);
    }
    return [...ready, ...cooling];
  }

  noteFailure(key: string, status: number | string | undefined, now = Date.now()): void {
    this.noteIdentityFailure(keyFingerprint(key), status, now);
  }

  /** Record an account-level failure against an already-hashed identity. */
  noteIdentityFailure(identity: string, status: number | string | undefined, now = Date.now()): void {
    const cooldown = this.cooldownMs[Number(status)];
    if (!cooldown) return;
    this.cooldownUntil.set(identity, now + cooldown);
    if (this.cooldownUntil.size > 100) {
      for (const [entry, until] of this.cooldownUntil) {
        if (until <= now) this.cooldownUntil.delete(entry);
      }
    }
  }
}
