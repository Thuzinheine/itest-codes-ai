import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildDeterministicComparison,
  evaluateOddsPair,
  matchRowsDeterministically,
  parseGoalUnderOverEquivalent,
  parseOddsLine,
} from "../lib/odds-math.ts";
import type { LeagueTeamNames } from "../lib/team-names-types.ts";

describe("parseOddsLine", () => {
  it("maps Myanmar handicap notation onto a continuous 200-pt-per-goal scale", () => {
    assert.equal(parseOddsLine("=")?.score200, 0);
    assert.equal(parseOddsLine("= -50")?.score200, 50);
    assert.equal(parseOddsLine("1 +50")?.score200, 150);
    assert.equal(parseOddsLine("1 =")?.score200, 200);
    assert.equal(parseOddsLine("1 -50")?.score200, 250);
    assert.equal(parseOddsLine("2 +65")?.score200, 335);
    assert.equal(parseOddsLine("3 -20")?.score200, 620);
    assert.equal(parseOddsLine("3 -")?.score200, 600);
  });

  it("matches equivalent Asian Handicap and split-goal notations", () => {
    assert.equal(parseOddsLine("-0.75")?.score200, parseOddsLine("1 +50")?.score200);
    assert.equal(parseOddsLine("0/0.5")?.score200, parseOddsLine("= -50")?.score200);
    assert.equal(parseOddsLine("2.5/3")?.score200, parseOddsLine("3 +50")?.score200);
  });

  it("converts Goal Under (G ↓) into Over-equivalent scale", () => {
    assert.equal(parseGoalUnderOverEquivalent("3 +30")?.score200, 630);
    assert.equal(parseGoalUnderOverEquivalent("3 -80")?.score200, 520);
  });
});

describe("evaluateOddsPair", () => {
  it("treats Online midpoint inside Local 20% spread as aligned", () => {
    const res = evaluateOddsPair(
      {
        handicap: "1 -70",
        awayOdds: "1 +50",
        homeHasArrow: true,
        awayHasArrow: false,
        goalLine: "3 -50",
        goalDown: "3 +30",
      },
      {
        handicap: "1 -60",
        awayOdds: "",
        homeHasArrow: true,
        awayHasArrow: false,
        goalLine: "3 -40",
        goalDown: "",
      },
      "en"
    );
    assert.equal(res.hasDiscrepancy, false);
    assert.equal(res.bodyGapWater, -10);
    assert.equal(res.goalGapWater, -10);
  });

  it("detects meaningful Body and Goal discrepancies outside Local spread", () => {
    const res = evaluateOddsPair(
      {
        handicap: "1 -70",
        awayOdds: "1 +50",
        homeHasArrow: true,
        awayHasArrow: false,
        goalLine: "3 -50",
        goalDown: "3 +30",
      },
      {
        handicap: "1 -30",
        awayOdds: "",
        homeHasArrow: true,
        awayHasArrow: false,
        goalLine: "3 +10",
        goalDown: "",
      },
      "en"
    );
    assert.equal(res.hasDiscrepancy, true);
    assert.equal(res.bodyGapWater, -40);
    assert.equal(res.goalGapWater, -60);
    assert.equal(res.bodyAdvantageSide, "online");
    assert.equal(res.bodyAdvantagePct, 40);
    assert.equal(res.goalAdvantageSide, "online");
    assert.equal(res.goalAdvantagePct, 60);
    assert.match(res.discrepancyNote, /Body 40% gap/);
    assert.match(res.discrepancyNote, /Goal 60% gap/);
  });

  it("flags flipped favorite team even on small water numbers", () => {
    const res = evaluateOddsPair(
      {
        handicap: "= -20",
        awayOdds: "= =",
        homeHasArrow: true,
        awayHasArrow: false,
        goalLine: "3 =",
        goalDown: "3 -",
      },
      {
        handicap: "",
        awayOdds: "= -30",
        homeHasArrow: false,
        awayHasArrow: true,
        goalLine: "3 =",
        goalDown: "",
      },
      "mm"
    );
    assert.equal(res.hasDiscrepancy, true);
    assert.equal(res.bodyGapWater, -50);
    assert.match(res.discrepancyNote, /အပေါ်အသင်းပြောင်း/);
  });

  it("equates Asian -0.75 with Myanmar 1 +50", () => {
    const res = evaluateOddsPair(
      {
        handicap: "1 +50",
        awayOdds: "1 -70",
        homeHasArrow: true,
        awayHasArrow: false,
        goalLine: "3 +50",
        goalDown: "3 -70",
      },
      {
        handicap: "-0.75",
        awayOdds: "",
        homeHasArrow: true,
        awayHasArrow: false,
        goalLine: "2.5/3",
        goalDown: "",
      },
      "en"
    );
    assert.equal(res.hasDiscrepancy, false);
    assert.equal(res.bodyGapWater, 0);
    assert.equal(res.goalGapWater, 0);
  });
});

describe("matchRowsDeterministically & buildDeterministicComparison", () => {
  const leagues: LeagueTeamNames[] = [
    {
      league: "English Premier League",
      leagueAliases: ["EPL"],
      teams: [
        { name: "Arsenal", aliases: ["အာဆင်နယ်"] },
        { name: "Liverpool", aliases: ["လီဗာပူး"] },
      ],
    },
  ];

  it("matches exact, registry-alias, and leaves unknown rows unmatched", () => {
    const localRows = [
      {
        time: "8:30 PM",
        homeTeam: "အာဆင်နယ်",
        awayTeam: "လီဗာပူး",
        handicap: "1 -50",
        awayOdds: "1 +30",
        homeHasArrow: true,
        awayHasArrow: false,
        goalLine: "3 -20",
        goalDown: "3 =",
      },
      {
        time: "10:00 PM",
        homeTeam: "Unknown FC",
        awayTeam: "Mystery Utd",
        handicap: "= -40",
        awayOdds: "= +20",
        homeHasArrow: true,
        awayHasArrow: false,
        goalLine: "2 -50",
        goalDown: "2 +30",
      },
    ];
    const onlineRows = [
      {
        time: "8:30 PM",
        homeTeam: "Arsenal",
        awayTeam: "Liverpool",
        handicap: "1 -20",
        awayOdds: "",
        homeHasArrow: true,
        awayHasArrow: false,
        goalLine: "3 -20",
        goalDown: "",
      },
    ];

    const plan = matchRowsDeterministically(localRows, onlineRows, leagues);
    assert.equal(plan.matched.get(0)?.onlineIndex, 0);
    assert.equal(plan.matched.get(0)?.method, "registry");
    assert.deepEqual(plan.unmatchedLocalIndices, [1]);

    const result = buildDeterministicComparison(localRows, onlineRows, plan.matched, "en");
    assert.equal(result.stats.totalLocal, 2);
    assert.equal(result.stats.matched, 1);
    assert.equal(result.stats.unmatched, 1);
    assert.equal(result.stats.discrepant, 1);
    assert.equal(result.matches[0].status, "MATCHED");
    assert.equal(result.matches[0].hasDiscrepancy, true);
    assert.equal(result.matches[0].bodyGapWater, -30);
    assert.equal(result.matches[1].status, "UNMATCHED_ONLINE");
    assert.equal(result.matches[1].hasDiscrepancy, false);
  });
});
