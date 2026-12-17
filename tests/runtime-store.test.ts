import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { MemoryRateLimiter, ModelHealthTracker } from "../lib/runtime-store.ts";

describe("MemoryRateLimiter", () => {
  it("allows requests up to the quota and resets after the window", () => {
    const limiter = new MemoryRateLimiter();
    const t0 = 1_000_000;

    const r1 = limiter.check("scan:1.2.3.4", 60_000, 2, t0);
    const r2 = limiter.check("scan:1.2.3.4", 60_000, 2, t0 + 100);
    const r3 = limiter.check("scan:1.2.3.4", 60_000, 2, t0 + 200);

    assert.equal(r1.allowed, true);
    assert.equal(r1.remaining, 1);
    assert.equal(r2.allowed, true);
    assert.equal(r2.remaining, 0);
    assert.equal(r3.allowed, false);
    assert.equal(r3.remaining, 0);

    const r4 = limiter.check("scan:1.2.3.4", 60_000, 2, t0 + 60_001);
    assert.equal(r4.allowed, true);
    assert.equal(r4.remaining, 1);
  });
});

describe("ModelHealthTracker", () => {
  it("moves slow models down the chain and expires retired models after TTL", () => {
    const tracker = new ModelHealthTracker(
      () => ["gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.5-flash-lite"],
      10_000,
      5_000
    );

    const moved = tracker.rememberSlow("gemini-3.8-flash", 6_500, 1_000);
    assert.equal(moved, true);
    assert.deepEqual(tracker.getChain(1_000), [
      "gemini-3.6-flash",
      "gemini-3.5-flash-lite",
      "gemini-3.8-flash",
    ]);

    tracker.markRetired("gemini-3.6-flash", 2_000);
    assert.deepEqual(tracker.getChain(5_000), ["gemini-3.5-flash-lite", "gemini-3.8-flash"]);
    assert.equal(tracker.isRetired("gemini-3.6-flash", 12_001), false);
  });
});
