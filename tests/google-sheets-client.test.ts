import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  extractSpreadsheetId,
  GoogleAuthExpiredError,
  saveTeamNamesViaGoogleSheetsApi,
} from "../src/lib/googleSheetsClient.ts";

describe("googleSheetsClient", () => {
  it("extracts spreadsheet IDs from Google Sheets URLs and raw IDs", () => {
    assert.equal(
      extractSpreadsheetId("https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz1234567890/edit#gid=0"),
      "1AbCdEfGhIjKlMnOpQrStUvWxYz1234567890"
    );
    assert.equal(
      extractSpreadsheetId("  1AbCdEfGhIjKlMnOpQrStUvWxYz1234567890  "),
      "1AbCdEfGhIjKlMnOpQrStUvWxYz1234567890"
    );
    assert.equal(extractSpreadsheetId("https://example.com/not-a-sheet"), "");
    assert.equal(extractSpreadsheetId("short"), "");
  });

  it("throws GoogleAuthExpiredError on HTTP 401 from Sheets API", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: { code: 401, message: "Invalid Credentials" } }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      })) as typeof fetch;

    try {
      await assert.rejects(
        () =>
          saveTeamNamesViaGoogleSheetsApi(
            "expired-token",
            "1AbCdEfGhIjKlMnOpQrStUvWxYz1234567890",
            "English Premier League",
            [{ name: "Arsenal", burmese: "အာဆင်နယ်", aliases: ["Gunners"] }]
          ),
        (err: unknown) => err instanceof GoogleAuthExpiredError
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("deduplicates existing teams and appends only new rows via Sheets API", async () => {
    const originalFetch = globalThis.fetch;
    const calls: Array<{ url: string; method: string; body?: any }> = [];

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method || "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method, body });

      if (method === "GET" && url.includes("fields=properties.title")) {
        return new Response(
          JSON.stringify({
            properties: { title: "My Team Sheet" },
            sheets: [
              { properties: { title: "Leagues" } },
              { properties: { title: "Teams" } },
              { properties: { title: "Aliases" } },
            ],
          }),
          { status: 200 }
        );
      }

      if (method === "GET" && url.includes("/values:batchGet")) {
        return new Response(
          JSON.stringify({
            valueRanges: [
              { values: [["league", "leagueAliases"], ["English Premier League", "EPL"]] },
              { values: [["league", "name"], ["English Premier League", "အာဆင်နယ်"]] },
              { values: [["league", "team", "alias"], ["English Premier League", "အာဆင်နယ်", "Arsenal"]] },
            ],
          }),
          { status: 200 }
        );
      }

      return new Response(JSON.stringify({ updates: { updatedRows: 1 } }), { status: 200 });
    }) as typeof fetch;

    try {
      const res = await saveTeamNamesViaGoogleSheetsApi(
        "valid-token",
        "https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz1234567890/edit",
        "EPL",
        [
          { name: "Arsenal", burmese: "အာဆင်နယ်", aliases: ["Gunners"] },
          { name: "Chelsea", burmese: "ချဲလ်ဆီး", aliases: ["Blues"] },
        ]
      );

      assert.equal(res.spreadsheetTitle, "My Team Sheet");
      assert.equal(res.addedTeams, 1);
      assert.equal(res.addedAliases, 3);

      const appendCalls = calls.filter((c) => c.url.includes(":append"));
      assert.equal(appendCalls.length, 2);
      assert.deepEqual(appendCalls[0].body.values, [["English Premier League", "ချဲလ်ဆီး"]]);
      assert.deepEqual(appendCalls[1].body.values, [
        ["English Premier League", "အာဆင်နယ်", "Gunners"],
        ["English Premier League", "ချဲလ်ဆီး", "Chelsea"],
        ["English Premier League", "ချဲလ်ဆီး", "Blues"],
      ]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
