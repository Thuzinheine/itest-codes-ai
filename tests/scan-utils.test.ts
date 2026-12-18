import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  cleanClockOnly,
  normalizeOddsToken,
  normalizeScannedMatches,
  parseApiKeys,
  parseJsonStrict,
  parseModelList,
  stripStrayWeekday,
  teamNameKey,
} from "../lib/scan-utils.ts";

describe("normalizeOddsToken", () => {
  it("normalizes Burmese odds spacing without altering meaning", () => {
    assert.equal(normalizeOddsToken("1-50"), "1 -50");
    assert.equal(normalizeOddsToken("=+40"), "= +40");
    assert.equal(normalizeOddsToken("2-"), "2 -");
    assert.equal(normalizeOddsToken("3="), "3 =");
    assert.equal(normalizeOddsToken("=-"), "= -");
    assert.equal(normalizeOddsToken("  3   +10 "), "3 +10");
  });

  it("leaves decimal and Asian handicap formats untouched", () => {
    assert.equal(normalizeOddsToken("-0.5"), "-0.5");
    assert.equal(normalizeOddsToken("0/0.5"), "0/0.5");
    assert.equal(normalizeOddsToken("2.5/3"), "2.5/3");
    assert.equal(normalizeOddsToken(""), "");
  });
});

describe("stripStrayWeekday", () => {
  it("strips stray weekday suffixes from Burmese team names", () => {
    assert.equal(stripStrayWeekday("ရှက်ဖီး Wed"), "ရှက်ဖီး");
    assert.equal(stripStrayWeekday("အာဆင်နယ်, Sun"), "အာဆင်နယ်");
  });

  it("preserves English-only team names containing weekday words", () => {
    assert.equal(stripStrayWeekday("Sheffield Wed"), "Sheffield Wed");
    assert.equal(stripStrayWeekday("Arsenal"), "Arsenal");
  });
});

describe("cleanClockOnly", () => {
  it("removes Burmese label and date from online match time", () => {
    assert.equal(cleanClockOnly("ပွဲချိန် : 13-12-2026 6:00 PM"), "6:00 PM");
    assert.equal(cleanClockOnly("7:30 PM"), "7:30 PM");
    assert.equal(cleanClockOnly(""), "");
  });
});

describe("teamNameKey", () => {
  it("strips zero-width spaces and collapses whitespace case-insensitively", () => {
    assert.equal(teamNameKey("  Arsenal\u200B  FC "), "arsenal fc");
    assert.equal(teamNameKey("စတမ်း\u200Dဂရုပ်"), "စတမ်းဂရုပ်");
  });
});

describe("parseJsonStrict", () => {
  it("strips markdown code fences and parses valid JSON", () => {
    const parsed = parseJsonStrict('```json\n{"scannedMatches": []}\n```', "test");
    assert.deepEqual(parsed, { scannedMatches: [] });
  });

  it("extracts JSON wrapped in conversational prose", () => {
    const parsed = parseJsonStrict(
      'Here is the extracted odds list:\n```json\n{"teams": [{"name": "Arsenal", "burmese": "အာဆင်နယ်", "aliases": []}]}\n```\nHope this helps!',
      "team list"
    );
    assert.deepEqual(parsed, {
      teams: [{ name: "Arsenal", burmese: "အာဆင်နယ်", aliases: [] }],
    });
  });

  it("recovers completed objects when a long scan array is truncated at the tail", () => {
    const truncated =
      '{"scannedMatches":[{"homeTeam":"အာဆင်နယ်","awayTeam":"ချဲလ်ဆီး"},{"homeTeam":"လီဗာပူး","awayTeam":"မန်စီးတီး"},{"homeTeam":"နယူးကာဆယ်';
    const parsed = parseJsonStrict(truncated, "local scan");
    assert.equal(parsed.scannedMatches.length, 2);
    assert.equal(parsed.scannedMatches[1].homeTeam, "လီဗာပူး");
  });

  it("throws a descriptive error on invalid JSON", () => {
    assert.throws(() => parseJsonStrict("{broken", "local scan"), /AI response format invalid during local scan/);
  });
});

describe("parseApiKeys & parseModelList", () => {
  it("splits multi-line, comma, and semicolon key lists without duplicates", () => {
    assert.deepEqual(
      parseApiKeys("sk-or-1, sk-or-2\nsk-or-1; MY_GEMINI_API_KEY\n sk-or-3 "),
      ["sk-or-1", "sk-or-2", "sk-or-3"]
    );
  });

  it("parses comma-separated OpenRouter model backups with fallback", () => {
    assert.deepEqual(
      parseModelList("google/gemini-2.5-flash, openai/gpt-4o-mini, google/gemini-2.5-flash"),
      ["google/gemini-2.5-flash", "openai/gpt-4o-mini"]
    );
    assert.deepEqual(parseModelList("", "google/gemini-2.5-flash"), ["google/gemini-2.5-flash"]);
  });
});

describe("normalizeScannedMatches", () => {
  it("normalizes local sheet rows, carries forward league headers, and keeps G ↑ / G ↓ distinct", () => {
    const rows = normalizeScannedMatches(
      [
        {
          league: "English Premier League",
          time: "12:15",
          homeTeam: "ရှက်ဖီး Wed",
          awayTeam: "ဗလန်စီယာ",
          handicap: "1-50",
          awayOdds: "1+30",
          homeHasArrow: true,
          awayHasArrow: false,
          goalLine: "3-20",
          goalDown: "3=",
          overOdds: "ignored",
          underOdds: "ignored",
          prevHandicap: "1 -40",
        },
        {
          league: "",
          time: "02:30",
          homeTeam: "လာဇီယို",
          awayTeam: "ရိုးမား",
          handicap: "=-65",
          awayOdds: "=+45",
          homeHasArrow: false,
          awayHasArrow: true,
          goalLine: "3-10",
          goalDown: "3+20",
        },
      ],
      "local"
    );

    assert.equal(rows.length, 2);
    assert.equal(rows[0].homeTeam, "ရှက်ဖီး");
    assert.equal(rows[0].handicap, "1 -50");
    assert.equal(rows[0].awayOdds, "1 +30");
    assert.equal(rows[0].goalLine, "3 -20");
    assert.equal(rows[0].goalDown, "3 =");
    assert.equal(rows[0].overOdds, "");
    assert.equal(rows[0].underOdds, "");
    assert.equal(rows[0].prevHandicap, "1 -40");

    assert.equal(rows[1].league, "English Premier League");
    assert.equal(rows[1].awayHasArrow, true);
    assert.equal(rows[1].homeHasArrow, false);
    assert.equal(rows[1].arrowPicked, true);
  });

  it("normalizes online screenshot rows and fixes swapped Body arrow placement", () => {
    const rows = normalizeScannedMatches(
      [
        {
          league: "Italy Serie A",
          time: "ပွဲချိန် : 13-12-2026 6:00 PM",
          homeTeam: "လာဇီယို",
          awayTeam: "ရိုးမား",
          handicap: "= -65",
          awayOdds: "",
          homeHasArrow: false,
          awayHasArrow: true,
          goalLine: "",
          overOdds: "3 +10",
          goalDown: "99",
        },
      ],
      "online"
    );

    assert.equal(rows[0].time, "6:00 PM");
    assert.equal(rows[0].handicap, "");
    assert.equal(rows[0].awayOdds, "= -65");
    assert.equal(rows[0].awayHasArrow, true);
    assert.equal(rows[0].homeHasArrow, false);
    assert.equal(rows[0].goalLine, "3 +10");
    assert.equal(rows[0].overOdds, "3 +10");
    assert.equal(rows[0].goalDown, "");
    assert.equal(rows[0].underOdds, "");
  });
});
