import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseCloudVisionAnnotation, type VisionWord } from "../lib/vision-ocr.ts";

function word(text: string, x0: number, y0: number, x1: number, y1: number, spaceAfter = true): VisionWord {
  const symbols = [...text].map((ch, idx) => ({
    text: ch,
    ...(idx === [...text].length - 1 && spaceAfter
      ? { property: { detectedBreak: { type: "SPACE" } } }
      : {}),
  }));
  return {
    symbols,
    boundingBox: {
      vertices: [
        { x: x0, y: y0 },
        { x: x1, y: y0 },
        { x: x1, y: y1 },
        { x: x0, y: y1 },
      ],
    },
  };
}

function makePage(width: number, height: number, words: VisionWord[]) {
  return {
    text: words.map((w) => (w.symbols ?? []).map((s) => s.text).join("")).join(" "),
    pages: [
      {
        width,
        height,
        blocks: [{ paragraphs: [{ words }] }],
      },
    ],
  };
}

describe("parseCloudVisionAnnotation", () => {
  it("reconstructs dense Burmese local odds rows using X-column anchors", () => {
    const words: VisionWord[] = [
      // Date banner & header (should be skipped)
      word("(", 360, 20, 370, 38),
      word("12.12.2026", 375, 20, 470, 38),
      word(")", 475, 20, 485, 38),
      word("စနေနေ့", 495, 20, 560, 38),
      word("G", 30, 50, 45, 68),
      word("↑", 50, 50, 62, 68),
      word("Body", 120, 50, 175, 68),
      word("Body", 790, 50, 845, 68),
      word("G", 900, 50, 915, 68),
      word("↓", 920, 50, 932, 68),

      // League header
      word("အင်္ဂလန်", 390, 80, 465, 98),
      word("ပရီးမီးယားလိဂ်", 475, 80, 600, 98),

      // Row 1: full row, away arrow ↑ beside = -60
      word("3", 20, 115, 32, 133),
      word("+70", 36, 115, 72, 133),
      word("=", 115, 115, 128, 133),
      word("+40", 132, 115, 170, 133),
      word("ဖူဟမ်", 240, 115, 305, 133),
      word("9:30", 470, 115, 515, 133),
      word("ဘရင်းဖို့ဒ်", 590, 115, 685, 133),
      word("↑", 760, 115, 774, 133),
      word("=", 790, 115, 802, 133),
      word("-60", 806, 115, 844, 133),
      word("3", 892, 115, 904, 133),
      word("-90", 908, 115, 945, 133),

      // Row 2: blank G↑ and blank G↓, home arrow ↑
      word("2", 115, 150, 128, 168),
      word("+80", 132, 150, 170, 168),
      word("↑", 220, 150, 232, 168),
      word("ဟာသာဘာလင်", 240, 150, 360, 168),
      word("6:30", 470, 150, 515, 168),
      word("ဒမ်းစတက်", 590, 150, 690, 168),
      word("2", 790, 150, 802, 168),
      word("-", 806, 150, 820, 168),

      // Row 3: mixed English/Burmese club name + 3:00am + = =
      word("3", 20, 185, 32, 203),
      word("=", 36, 185, 50, 203),
      word("=", 115, 185, 128, 203),
      word("-", 132, 185, 146, 203),
      word("↑", 220, 185, 232, 203),
      word("ရှက်ဖီး", 240, 185, 305, 203),
      word("Utd", 312, 185, 350, 203),
      word("3:00", 462, 185, 502, 203, false),
      word("am", 504, 185, 534, 203),
      word("RB", 590, 185, 620, 203),
      word("လစ်ဇီ", 628, 185, 690, 203),
      word("=", 790, 185, 802, 203),
      word("=", 806, 185, 820, 203),
      word("3", 892, 185, 904, 203),
      word("-20", 908, 185, 945, 203),
    ];

    const result = parseCloudVisionAnnotation(makePage(972, 1600, words), "local");
    assert.equal(result.rows.length, 3);

    assert.equal(result.rows[0].league, "အင်္ဂလန် ပရီးမီးယားလိဂ်");
    assert.equal(result.rows[0].goalLine, "3 +70");
    assert.equal(result.rows[0].handicap, "= +40");
    assert.equal(result.rows[0].homeTeam, "ဖူဟမ်");
    assert.equal(result.rows[0].time, "9:30");
    assert.equal(result.rows[0].awayTeam, "ဘရင်းဖို့ဒ်");
    assert.equal(result.rows[0].awayOdds, "= -60");
    assert.equal(result.rows[0].goalDown, "3 -90");
    assert.equal(result.rows[0].awayHasArrow, true);
    assert.equal(result.rows[0].homeHasArrow, false);

    assert.equal(result.rows[1].goalLine, "");
    assert.equal(result.rows[1].handicap, "2 +80");
    assert.equal(result.rows[1].homeHasArrow, true);
    assert.equal(result.rows[1].awayOdds, "2 -");
    assert.equal(result.rows[1].goalDown, "");

    assert.equal(result.rows[2].goalLine, "3 =");
    assert.equal(result.rows[2].handicap, "= -");
    assert.equal(result.rows[2].homeTeam, "ရှက်ဖီး Utd");
    assert.equal(result.rows[2].time, "3:00am");
    assert.equal(result.rows[2].awayTeam, "RB လစ်ဇီ");
    assert.equal(result.rows[2].awayOdds, "= =");
    assert.equal(result.rows[2].goalDown, "3 -20");
  });

  it("reconstructs online betting screenshots with home vs away direct odds", () => {
    const words: VisionWord[] = [
      word("Italy", 30, 30, 80, 48),
      word("Serie", 86, 30, 140, 48),
      word("A", 146, 30, 162, 48),
      word("ပွဲချိန်", 30, 62, 95, 80),
      word(":", 100, 62, 108, 80),
      word("13-12-2026", 114, 62, 220, 80),
      word("6:00", 228, 62, 268, 80),
      word("PM", 274, 62, 304, 80),

      // Away upper team (= -65 on far right)
      word("လာဇီယို", 40, 100, 130, 120),
      word("ရိုးမား", 540, 100, 620, 120),
      word("=", 860, 100, 875, 120),
      word("-65", 880, 100, 922, 120),
      word("Over", 40, 134, 95, 152),
      word("3", 460, 134, 475, 152),
      word("+10", 480, 134, 522, 152),
      word("Under", 860, 134, 925, 152),

      // Home upper team (2 +65 between teams)
      word("အင်တာမီလန်", 40, 185, 180, 205),
      word("2", 420, 185, 435, 205),
      word("+65", 440, 185, 482, 205),
      word("တိုရီနို", 620, 185, 700, 205),
      word("Over", 40, 219, 95, 237),
      word("3", 460, 219, 475, 237),
      word("-55", 480, 219, 522, 237),
      word("Under", 860, 219, 925, 237),
    ];

    const result = parseCloudVisionAnnotation(makePage(980, 400, words), "online");
    assert.equal(result.rows.length, 2);
    assert.equal(result.rows[0].league, "Italy Serie A");
    assert.equal(result.rows[0].time, "6:00 PM");
    assert.equal(result.rows[0].handicap, "");
    assert.equal(result.rows[0].awayOdds, "= -65");
    assert.equal(result.rows[0].awayHasArrow, true);
    assert.equal(result.rows[0].goalLine, "3 +10");
    assert.equal(result.rows[0].goalDown, "");

    assert.equal(result.rows[1].handicap, "2 +65");
    assert.equal(result.rows[1].awayOdds, "");
    assert.equal(result.rows[1].homeHasArrow, true);
    assert.equal(result.rows[1].goalLine, "3 -55");
  });
});
