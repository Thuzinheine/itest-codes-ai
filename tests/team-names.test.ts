import { describe, it } from "node:test";
import assert from "node:assert/strict";
import path from "path";
import { readRegistry, validateRegistry } from "../lib/team-names.ts";
import { normalizeRegistryText, registryKey } from "../lib/team-names-types.ts";

describe("team-names-types helpers", () => {
  it("normalizes zero-width chars and whitespace", () => {
    assert.equal(normalizeRegistryText("  Arsenal\u200B FC  "), "Arsenal FC");
    assert.equal(registryKey("  MANCHESTER\uFEFF  United "), "manchester united");
  });
});

describe("validateRegistry", () => {
  it("accepts a clean v1 registry", () => {
    const result = validateRegistry({
      schemaVersion: 1,
      updatedAt: "2026-12-16",
      leagues: [
        {
          league: "English Premier League",
          leagueAliases: ["EPL"],
          teams: [
            { name: "Arsenal", aliases: ["အာဆင်နယ်"] },
            { name: "Chelsea", aliases: ["ချဲလ်ဆီး"] },
          ],
        },
      ],
    });
    assert.equal(result.ok, true);
    assert.equal(result.errors.length, 0);
    assert.equal(result.registry?.leagues[0].teams.length, 2);
  });

  it("rejects unnormalized whitespace, invalid dates, and duplicate team/alias keys", () => {
    const result = validateRegistry({
      schemaVersion: 1,
      updatedAt: "2026-99-99",
      leagues: [
        {
          league: "English Premier League",
          leagueAliases: [],
          teams: [
            { name: "Arsenal ", aliases: ["အာဆင်နယ်"] },
            { name: "Arsenal", aliases: ["အာဆင်နယ်"] },
            { name: "Chelsea", aliases: ["အာဆင်နယ်"] },
          ],
        },
      ],
    });
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((e) => e.includes("updatedAt")));
    assert.ok(result.errors.some((e) => e.includes("not normalized")));
    assert.ok(result.errors.some((e) => e.includes("Duplicate team")));
    assert.ok(result.errors.some((e) => e.includes("already an alias")));
  });
});

describe("repository data/team-names.json", () => {
  it("loads and validates without errors", () => {
    const file = path.resolve(process.cwd(), "data", "team-names.json");
    const loaded = readRegistry({ file, fallbackToBundled: false });
    assert.equal(loaded.ok, true, loaded.errors.join("; "));
    assert.ok((loaded.registry?.leagues.length ?? 0) >= 1);
  });
});
