import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ApiKeyPool, parseApiKeyList } from "../lib/api-keys.ts";

describe("parseApiKeyList", () => {
  it("accepts one key per line, comma or semicolon separated values", () => {
    assert.deepEqual(parseApiKeyList(" sk-a \n sk-b,sk-c;sk-d "), ["sk-a", "sk-b", "sk-c", "sk-d"]);
  });

  it("deduplicates, drops blanks and ignores the .env placeholder", () => {
    assert.deepEqual(parseApiKeyList("sk-a\n\nsk-a, MY_GEMINI_API_KEY ,sk-b"), ["sk-a", "sk-b"]);
  });

  it("accepts arrays including nested lists", () => {
    assert.deepEqual(parseApiKeyList(["sk-a", ["sk-b", "sk-c"], "sk-a"]), ["sk-a", "sk-b", "sk-c"]);
  });

  it("returns an empty list for empty or missing input", () => {
    assert.deepEqual(parseApiKeyList(undefined), []);
    assert.deepEqual(parseApiKeyList("   \n , ; "), []);
  });
});

describe("ApiKeyPool", () => {
  it("starts each request on the next key so the pool is shared evenly", () => {
    const pool = new ApiKeyPool();
    assert.deepEqual(pool.order(["a", "b", "c"]), ["a", "b", "c"]);
    assert.deepEqual(pool.order(["a", "b", "c"]), ["b", "c", "a"]);
    assert.deepEqual(pool.order(["a", "b", "c"]), ["c", "a", "b"]);
    assert.deepEqual(pool.order(["a", "b", "c"]), ["a", "b", "c"]);
  });

  it("moves a rate-limited key behind healthy keys until the cooldown expires", () => {
    const pool = new ApiKeyPool();
    pool.noteFailure("a", 429, 1_000);
    assert.deepEqual(pool.order(["a", "b", "c"], 2_000), ["b", "c", "a"]);

    const afterCooldown = new ApiKeyPool();
    afterCooldown.noteFailure("a", "429", 1_000);
    assert.deepEqual(afterCooldown.order(["a", "b", "c"], 62_000), ["a", "b", "c"]);
  });

  it("still tries every key when all of them are cooling down", () => {
    const pool = new ApiKeyPool();
    pool.noteFailure("a", 429, 0);
    pool.noteFailure("b", 402, 0);
    pool.noteFailure("c", 401, 0);
    assert.deepEqual(pool.order(["a", "b", "c"], 1_000), ["a", "b", "c"]);
  });

  it("does not cool a key down for a model-level failure", () => {
    const pool = new ApiKeyPool();
    pool.noteFailure("a", 404, 1_000);
    pool.noteFailure("a", 504, 1_000);
    assert.deepEqual(pool.order(["a", "b"], 2_000), ["a", "b"]);
  });

  it("rotates whole connections (key + endpoint + model) as one unit", () => {
    type Connection = { key: string; model: string };
    const pool = new ApiKeyPool();
    const connections: Connection[] = [
      { key: "k1", model: "model-a" },
      { key: "k2", model: "model-b" },
    ];
    const identity = (connection: Connection) => `${connection.key}|${connection.model}`;

    assert.deepEqual(pool.orderBy(connections, identity), [
      { key: "k1", model: "model-a" },
      { key: "k2", model: "model-b" },
    ]);
    assert.deepEqual(pool.orderBy(connections, identity), [
      { key: "k2", model: "model-b" },
      { key: "k1", model: "model-a" },
    ]);

    // An out-of-credit connection moves behind the healthy one until cooldown ends.
    pool.noteIdentityFailure("k2|model-b", 402, 1_000);
    assert.deepEqual(pool.orderBy(connections, identity, 2_000), [
      { key: "k1", model: "model-a" },
      { key: "k2", model: "model-b" },
    ]);
    // Both entries are still available; a recovered connection returns to rotation.
    assert.deepEqual(pool.orderBy(connections, identity, 700_000), [
      { key: "k2", model: "model-b" },
      { key: "k1", model: "model-a" },
    ]);
  });
});
