import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  cleanClockOnly,
  countMatchTimeLines,
  isCompleteScanResult,
  normalizeOddsToken,
  normalizeScannedMatches,
  parseApiKeys,
  parseJsonStrict,
  parseModelList,
  parseOcrPipeText,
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

  it("folds full-width digits and signs into sheet notation", () => {
    assert.equal(normalizeOddsToken("２＋６５"), "2 +65");
    assert.equal(normalizeOddsToken("＝ −６５"), "= -65");
    assert.equal(normalizeOddsToken("３＝"), "3 =");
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

  it("repairs a dropped Body 1 when G ↑ slid into the handicap column", () => {
    const rows = normalizeScannedMatches(
      [
        {
          league: "English Premier League",
          time: "12:15",
          homeTeam: "ဖူဟမ်",
          awayTeam: "ဘရင်းဖို့ဒ်",
          handicap: "3 -50",
          awayOdds: "1 +30",
          goalLine: "",
          goalDown: "3 +20",
          homeHasArrow: true,
          awayHasArrow: false,
        },
      ],
      "local"
    );

    assert.equal(rows[0].goalLine, "3 -50");
    assert.equal(rows[0].handicap, "");
    assert.equal(rows[0].awayOdds, "1 +30");
    assert.equal(rows[0].goalDown, "3 +20");
  });

  it("repairs a dropped Body 2 when G ↓ slid into the awayOdds column", () => {
    const rows = normalizeScannedMatches(
      [
        {
          league: "English Premier League",
          time: "12:15",
          homeTeam: "ဖူဟမ်",
          awayTeam: "ဘရင်းဖို့ဒ်",
          handicap: "1 -70",
          awayOdds: "3 -90",
          goalLine: "3 -50",
          goalDown: "",
          homeHasArrow: false,
          awayHasArrow: true,
        },
      ],
      "local"
    );

    assert.equal(rows[0].handicap, "1 -70");
    assert.equal(rows[0].awayOdds, "");
    assert.equal(rows[0].goalLine, "3 -50");
    assert.equal(rows[0].goalDown, "3 -90");
  });

  it("normalizes full-width online prices to sheet notation", () => {
    const rows = normalizeScannedMatches(
      [
        {
          league: "Italy Serie A",
          time: "6:00 PM",
          homeTeam: "အင်တာမီလန်",
          awayTeam: "တိုရီနို",
          handicap: "２＋６５",
          awayOdds: "",
          homeHasArrow: true,
          awayHasArrow: false,
          goalLine: "３＋１０",
          overOdds: "３＋１０",
        },
      ],
      "online"
    );

    assert.equal(rows[0].handicap, "2 +65");
    assert.equal(rows[0].goalLine, "3 +10");
    assert.equal(rows[0].overOdds, "3 +10");
  });
});

describe("scan completeness gate", () => {
  it("counts local match times and ignores the date banner", () => {
    const localText = [
      "( 12.12.2026 ) စနေနေ့",
      "[LEAGUE] အင်္ဂလန် ပရီးမီးယားလိဂ်",
      "3 +70 | = +40 | ဖူဟမ် | 9:30 | ဘရင်းဖို့ဒ် | = -60 | 3 -90",
      "3 +40 | = +80 | အစ်ဝှစ် | 9:30 | နယူးကာဆယ် | = - | 3 -60",
    ].join("\n");
    assert.equal(countMatchTimeLines(localText, "local"), 2);
  });

  it("counts online fixtures by their time headers, not by every clock line", () => {
    const onlineText = [
      "[LEAGUE] Italy Serie A",
      "[TIME] ပွဲချိန် : 13-12-2026 6:00 PM",
      "လာဇီယို | ( blank ) | ရိုးမား | = -65",
      "Over | 3 +10 | Under",
      "[TIME] ပွဲချိန် : 13-12-2026 8:30 PM",
      "အင်တာမီလန် | 2 +65 | တိုရီနို | ( blank )",
      "Over | 3 -55 | Under",
    ].join("\n");
    assert.equal(countMatchTimeLines(onlineText, "online"), 2);
  });

  it("rejects a partial parse instead of accepting silently dropped rows", () => {
    const ocr = ["a | 12:15 | b", "c | 12:15 | d", "e | 12:15 | f"].join("\n");
    assert.equal(isCompleteScanResult([{}], ocr, "local"), false);
    assert.equal(isCompleteScanResult([], ocr, "local"), false);
    assert.equal(isCompleteScanResult([{}, {}, {}], ocr, "local"), true);
    assert.equal(isCompleteScanResult([{}, {}], "no times here", "local"), true);
  });
});

describe("parseOcrPipeText", () => {
  it("parses dense Burmese local odds sheets including separate arrow cells, blank G cells, and special tokens", () => {
    const sample = [
      "( 12.12.2026 ) စနေနေ့",
      "G ↑ | Body | | Home | Time | Away | | Body | G ↓",
      "[LEAGUE] အင်္ဂလန် ပရီးမီးယားလိဂ်",
      "3 +70 | = +40 | | ဖူဟမ် | 9:30 | ဘရင်းဖို့ဒ် | ↑ | = -60 | 3 -90",
      "3 +40 | = +80 | | အစ်ဝှစ် | 9:30 | နယူးကာဆယ် | ↑ | = - | 3 -60",
      "3 +20 | 1 +90 | ↑ လီဗာပူး | 9:30 | လိဒ် | = +90 | 3 -40",
      "[LEAGUE] ပြင်သစ်လီဂူး",
      "3 +90 | = -20 | ↑ လီဟာဗရီ | 2:15 | လီမန်း | = = | 2 +90",
      "[LEAGUE] ဂျာမန် ဘွန်ဒက်လီဂါ - 2",
      "(blank) | 2 +80 | ↑ ဟာသာဘာလင် | 6:30 | ဒမ်းစတက် | 2 - | (blank)",
      "[LEAGUE] အင်္ဂလန် ချန်ပီယံရှစ်",
      "3 +50 | 1 +50 | ↑ရှက်ဖီး Utd | 9:30 | ဘန်လေ | 1 -70 | 3 -70",
      "[LEAGUE] ပေါ်တူဂီလိဂ်",
      "3 +90 | 1 -80 | ဗီစင်တီ | 3:00am | စပိုတင်းလစ္စဘွန်း | ↑ 1 +60 | 2 +90",
    ].join("\n");

    const rows = parseOcrPipeText(sample, "local");
    assert.equal(rows.length, 7);

    assert.equal(rows[0].league, "အင်္ဂလန် ပရီးမီးယားလိဂ်");
    assert.equal(rows[0].homeTeam, "ဖူဟမ်");
    assert.equal(rows[0].awayTeam, "ဘရင်းဖို့ဒ်");
    assert.equal(rows[0].handicap, "= +40");
    assert.equal(rows[0].awayOdds, "= -60");
    assert.equal(rows[0].goalLine, "3 +70");
    assert.equal(rows[0].goalDown, "3 -90");
    assert.equal(rows[0].awayHasArrow, true);
    assert.equal(rows[0].homeHasArrow, false);

    assert.equal(rows[1].awayOdds, "= -");
    assert.equal(rows[1].awayHasArrow, true);

    assert.equal(rows[2].homeTeam, "လီဗာပူး");
    assert.equal(rows[2].homeHasArrow, true);
    assert.equal(rows[2].awayHasArrow, false);

    assert.equal(rows[3].awayOdds, "= =");
    assert.equal(rows[4].goalLine, "");
    assert.equal(rows[4].goalDown, "");
    assert.equal(rows[4].handicap, "2 +80");
    assert.equal(rows[4].awayOdds, "2 -");

    assert.equal(rows[5].homeTeam, "ရှက်ဖီး Utd");
    assert.equal(rows[5].homeHasArrow, true);

    assert.equal(rows[6].time, "3:00am");
    assert.equal(rows[6].awayOdds, "1 +60");
    assert.equal(rows[6].awayHasArrow, true);
  });

  it("parses online screenshot pipe lines and keeps far-right = -65 in awayOdds", () => {
    const sample = [
      "[LEAGUE] Italy Serie A",
      "[TIME] ပွဲချိန် : 13-12-2026 6:00 PM",
      "လာဇီယို | (blank) | ရိုးမား | = -65",
      "Over | 3 +10 | Under",
      "[TIME] ပွဲချိန် : 13-12-2026 8:30 PM",
      "အင်တာမီလန် | 2 +65 | တိုရီနို | (blank)",
      "Over | 3 -55 | Under",
    ].join("\n");

    const rows = parseOcrPipeText(sample, "online");
    assert.equal(rows.length, 2);
    assert.equal(rows[0].league, "Italy Serie A");
    assert.equal(rows[0].time, "6:00 PM");
    assert.equal(rows[0].handicap, "");
    assert.equal(rows[0].awayOdds, "= -65");
    assert.equal(rows[0].awayHasArrow, true);
    assert.equal(rows[0].goalLine, "3 +10");
    assert.equal(rows[0].goalDown, "");

    assert.equal(rows[1].handicap, "2 +65");
    assert.equal(rows[1].awayOdds, "");
    assert.equal(rows[1].homeHasArrow, true);
    assert.equal(rows[1].goalLine, "3 -55");
  });

  it("recovers goalLine when Body1 '= -' is dropped and G↑ slides into handicap", () => {
    const sample = [
      "[LEAGUE] ဂျာမန် ဘွန်ဒက်လီဂါ - 2",
      "(blank) | 3 = | ↑ဘရက်ချက်ဗီ | 6:30 | ကာရူးဟီ | = +80 | 3 -20",
      "[LEAGUE] ပေါ်တူဂီလိဂ်",
      "(blank) | 2 - | ↑မာရီတိုမို | 12:30 | ရိုယ့်အေ | = +80 | 2 +80",
    ].join("\n");

    const rows = parseOcrPipeText(sample, "local");
    assert.equal(rows.length, 2);

    assert.equal(rows[0].goalLine, "3 =");
    assert.equal(rows[0].handicap, "");
    assert.equal(rows[0].awayOdds, "= +80");
    assert.equal(rows[0].goalDown, "3 -20");
    assert.equal(rows[0].homeHasArrow, true);

    assert.equal(rows[1].goalLine, "2 -");
    assert.equal(rows[1].handicap, "");
    assert.equal(rows[1].awayOdds, "= +80");
    assert.equal(rows[1].goalDown, "2 +80");
    assert.equal(rows[1].homeHasArrow, true);
  });

  it("accepts '( blank )' variants and dotted times from model output", () => {
    const sample = [
      "[LEAGUE] Italy Serie A",
      "[TIME] ပွဲချိန် : 13-12-2026 6:00 PM",
      "လာဇီယို | ( blank ) | ရိုးမား | = -65",
      "Over | 3 +10 | Under",
      "[TIME] ပွဲချိန် : 13-12-2026 8.30 PM",
      "အင်တာမီလန် | ２＋６５ | တိုရီနို | (blank)",
      "Over | 3 -55 | Under",
    ].join("\n");

    const rows = parseOcrPipeText(sample, "online");
    assert.equal(rows.length, 2);
    assert.equal(rows[0].awayOdds, "= -65");
    assert.equal(rows[0].goalLine, "3 +10");
    assert.equal(rows[1].handicap, "2 +65");
    assert.equal(rows[1].goalLine, "3 -55");
  });

  it("treats a lone dash placeholder as an empty cell on local rows", () => {
    const sample = [
      "[LEAGUE] အင်္ဂလန် ပရီးမီးယားလိဂ်",
      "3 +70 | 1 -70 | ဖူဟမ် | 9:30 | ဘရင်းဖို့ဒ် | 1 +50 | -",
    ].join("\n");

    const rows = parseOcrPipeText(sample, "local");
    assert.equal(rows.length, 1);
    assert.equal(rows[0].goalLine, "3 +70");
    assert.equal(rows[0].handicap, "1 -70");
    assert.equal(rows[0].awayOdds, "1 +50");
    assert.equal(rows[0].goalDown, "");
  });
});

