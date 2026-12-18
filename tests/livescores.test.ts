import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  classifyStatus,
  filterLiveMatches,
  leagueTier,
  normalizeColor,
  normalizeLiveScores,
  normalizeLogoPath,
  parseMinute,
  parseUpstreamStamp,
  toUpstreamDate,
  type LiveMatch,
} from "../lib/livescores.ts";

describe("toUpstreamDate", () => {
  it("converts a real day to the compact upstream form", () => {
    assert.equal(toUpstreamDate("2026-12-18"), "20261218");
  });

  it("rejects malformed input instead of forwarding it upstream", () => {
    assert.equal(toUpstreamDate("2026-1-8"), null);
    assert.equal(toUpstreamDate("18-12-2026"), null);
    assert.equal(toUpstreamDate(""), null);
    assert.equal(toUpstreamDate("../../etc/passwd"), null);
  });

  it("rejects days that do not exist", () => {
    assert.equal(toUpstreamDate("2026-02-31"), null);
    assert.equal(toUpstreamDate("2026-13-01"), null);
    assert.equal(toUpstreamDate("2026-04-31"), null);
  });

  it("accepts a leap day", () => {
    assert.equal(toUpstreamDate("2028-02-29"), "20280229");
    assert.equal(toUpstreamDate("2026-02-29"), null);
  });
});

describe("parseUpstreamStamp", () => {
  it("reads the stamp as UTC, not as the server's local time", () => {
    const iso = parseUpstreamStamp(20261218193000);
    assert.equal(iso, "2026-12-18T19:30:00.000Z");
  });

  it("accepts a string stamp and keeps the same instant", () => {
    assert.equal(parseUpstreamStamp("20261218084000"), "2026-12-18T08:40:00.000Z");
  });

  it("returns null for junk rather than inventing a date", () => {
    assert.equal(parseUpstreamStamp(undefined), null);
    assert.equal(parseUpstreamStamp(null), null);
    assert.equal(parseUpstreamStamp(""), null);
    assert.equal(parseUpstreamStamp("2026-12-18"), null);
    assert.equal(parseUpstreamStamp(20261340000000), null);
  });
});

describe("classifyStatus", () => {
  it("treats a running clock as live", () => {
    assert.equal(classifyStatus("18'", 2), "live");
    assert.equal(classifyStatus("90+5'", 1), "live");
    assert.equal(classifyStatus("HT", 10), "live");
  });

  it("treats final states as finished", () => {
    assert.equal(classifyStatus("FT", 6), "finished");
    assert.equal(classifyStatus("AET", 6), "finished");
  });

  it("treats an empty state with the live flag as live", () => {
    assert.equal(classifyStatus("", 2), "live");
  });

  it("keeps postponed and cancelled out of the goal columns", () => {
    assert.equal(classifyStatus("Postp.", 1), "other");
    assert.equal(classifyStatus("Canc.", 1), "other");
  });

  it("defaults a blank start to scheduled", () => {
    assert.equal(classifyStatus("NS", 1), "scheduled");
    assert.equal(classifyStatus(undefined, undefined), "scheduled");
  });
});

describe("parseMinute", () => {
  it("adds stoppage time to the minute", () => {
    assert.equal(parseMinute("90+5'"), 95);
    assert.equal(parseMinute("45+2'"), 47);
  });

  it("returns null when there is no clock", () => {
    assert.equal(parseMinute("FT"), null);
    assert.equal(parseMinute(undefined), null);
  });
});

describe("normalizeColor", () => {
  it("lowercases a six-digit hex and adds the hash", () => {
    assert.equal(normalizeColor("DC052D"), "#dc052d");
    assert.equal(normalizeColor("#DC052D"), "#dc052d");
  });

  it("drops anything that is not a colour", () => {
    assert.equal(normalizeColor("red"), null);
    assert.equal(normalizeColor("12345"), null);
    assert.equal(normalizeColor(undefined), null);
  });
});

describe("normalizeLogoPath", () => {
  it("keeps a plain crest path", () => {
    assert.equal(normalizeLogoPath("enet/9823.png"), "enet/9823.png");
    assert.equal(normalizeLogoPath("/enet/9823.png"), "enet/9823.png");
  });

  it("rejects traversal, hosts and schemes", () => {
    // The value reaches a server-side fetch, so anything that is not a local
    // path has to die here rather than be sanitised downstream.
    assert.equal(normalizeLogoPath("../../etc/passwd"), null);
    assert.equal(normalizeLogoPath("enet/../../secret.png"), null);
    assert.equal(normalizeLogoPath("http://evil.example/x.png"), null);
    assert.equal(normalizeLogoPath("//evil.example/x.png"), null);
    assert.equal(normalizeLogoPath("enet//9823.png"), null);
  });

  it("rejects non-png and empty values", () => {
    assert.equal(normalizeLogoPath("enet/9823.svg"), null);
    assert.equal(normalizeLogoPath(""), null);
    assert.equal(normalizeLogoPath(undefined), null);
  });
});

const SAMPLE = {
  Ts: 1797606052,
  Stages: [
    {
      Sid: "25705",
      Snm: "Bundesliga",
      Cnm: "Germany",
      Events: [
        {
          Eid: "1812789",
          T1: [{ Nm: "Bayern Munich", Abr: "BAY", Fc: "DC052D" }],
          T2: [{ Nm: "Werder Bremen", Abr: "SVW", Fc: "009655" }],
          Eps: "FT",
          Esid: 6,
          Esd: 20261218193000,
          Tr1: "3",
          Tr2: "1",
        },
        {
          Eid: "1812790",
          T1: [{ Nm: "Union Berlin", Abr: "FCU" }],
          T2: [{ Nm: "Freiburg", Abr: "SCF" }],
          Eps: "18'",
          Esid: 2,
          Esd: 20261218173000,
          Tr1: "0",
          Tr2: "0",
        },
      ],
    },
    {
      Sid: "25458",
      Snm: "Serie A",
      Cnm: "Italy",
      Events: [
        {
          Eid: "1785468",
          T1: [{ Nm: "Lazio" }],
          T2: [{ Nm: "Roma" }],
          Eps: "NS",
          Esid: 1,
          Esd: 20261218204500,
          Tr1: "0",
          Tr2: "0",
        },
      ],
    },
    { Sid: "empty", Snm: "Empty Cup", Events: [] },
  ],
};

describe("normalizeLiveScores", () => {
  it("groups leagues and drops the ones with no fixtures", () => {
    const payload = normalizeLiveScores(SAMPLE, "2026-12-18");
    assert.deepEqual(
      payload.leagues.map((league) => league.name),
      ["Bundesliga", "Serie A"]
    );
    assert.equal(payload.matches.length, 3);
  });

  it("sorts live matches first, then finished, then scheduled", () => {
    const payload = normalizeLiveScores(SAMPLE, "2026-12-18");
    assert.deepEqual(
      payload.matches.map((match) => match.status),
      ["live", "finished", "scheduled"]
    );
  });

  it("keeps a scheduled 0-0 out of the score column", () => {
    const payload = normalizeLiveScores(SAMPLE, "2026-12-18");
    const scheduled = payload.matches.find((match) => match.status === "scheduled")!;
    assert.equal(scheduled.home.score, null);
    assert.equal(scheduled.away.score, null);
  });

  it("carries the real score for a finished match", () => {
    const payload = normalizeLiveScores(SAMPLE, "2026-12-18");
    const finished = payload.matches.find((match) => match.status === "finished")!;
    assert.equal(finished.home.score, 3);
    assert.equal(finished.away.score, 1);
    assert.equal(finished.home.short, "BAY");
    assert.equal(finished.home.color, "#dc052d");
  });

  it("derives a short code when the feed has no abbreviation", () => {
    const payload = normalizeLiveScores(SAMPLE, "2026-12-18");
    const serieA = payload.matches.find((match) => match.leagueId === "25458")!;
    assert.equal(serieA.home.short, "L");
  });

  it("converts the snapshot time to milliseconds", () => {
    const payload = normalizeLiveScores(SAMPLE, "2026-12-18");
    assert.equal(payload.updatedAt, 1797606052000);
  });

  it("skips a fixture that is missing a side", () => {
    const broken = {
      Stages: [
        {
          Sid: "x",
          Snm: "Broken",
          Events: [{ Eid: "1", T1: [{ Nm: "Only Home" }], Eps: "NS", Tr1: "0" }],
        },
      ],
    };
    assert.equal(normalizeLiveScores(broken, "2026-12-18").matches.length, 0);
  });

  it("survives a body with no stages at all", () => {
    const payload = normalizeLiveScores({}, "2026-12-18");
    assert.deepEqual(payload.matches, []);
    assert.deepEqual(payload.leagues, []);
    assert.equal(payload.ok, true);
  });
});

describe("leagueTier", () => {
  it("puts the headline European leagues in tier 0", () => {
    assert.equal(leagueTier("England", "Premier League"), 0);
    assert.equal(leagueTier("Spain", "LaLiga"), 0);
    assert.equal(leagueTier("Italy", "Serie A"), 0);
    assert.equal(leagueTier("Germany", "Bundesliga"), 0);
    assert.equal(leagueTier("France", "Ligue 1"), 0);
  });

  it("puts the continental competitions in tier 0 whatever their round", () => {
    assert.equal(leagueTier("Champions League", "League Stage"), 0);
    assert.equal(leagueTier("Europa League", "League Stage"), 0);
    assert.equal(leagueTier("Conference League", "League Stage"), 0);
  });

  it("keeps second tiers and strong non-European leagues in tier 1", () => {
    assert.equal(leagueTier("England", "Championship"), 1);
    assert.equal(leagueTier("Germany", "2. Bundesliga"), 1);
    assert.equal(leagueTier("Portugal", "Primeira Liga"), 1);
    assert.equal(leagueTier("Saudi Arabia", "Saudi Professional League"), 1);
    assert.equal(leagueTier("Spain", "Copa del Rey: Round of 32"), 1);
  });

  it("does not confuse a tier-2 league for a headline one", () => {
    // "Premier League" appears in several national names; only England's is 0.
    assert.equal(leagueTier("Egypt", "Premier League"), 2);
    assert.equal(leagueTier("England", "Premier League 2"), 2);
    assert.equal(leagueTier("England", "Northern Premier League"), 2);
    // A regional division must not inherit Serie A's tier.
    assert.equal(leagueTier("Italy", "Serie D: Group A"), 2);
    assert.equal(leagueTier("Romania", "Liga 1"), 2);
  });

  it("folds accents so the same competition always ranks the same", () => {
    // The feed sends "Süper Lig" with a real umlaut on some days.
    assert.equal(leagueTier("Türkiye", "Süper Lig"), 1);
    assert.equal(leagueTier("Turkiye", "S\u00fcper Lig"), 1);
  });
});

describe("filterLiveMatches", () => {
  const matches: LiveMatch[] = normalizeLiveScores(SAMPLE, "2026-12-18").matches;

  it("returns everything with no filter", () => {
    assert.equal(filterLiveMatches(matches, {}).length, 3);
  });

  it("filters by competition", () => {
    assert.equal(filterLiveMatches(matches, { leagueId: "25458" }).length, 1);
  });

  it("matches either side, ignoring case", () => {
    assert.equal(filterLiveMatches(matches, { query: "bayern" }).length, 1);
    assert.equal(filterLiveMatches(matches, { query: "ROMA" }).length, 1);
  });

  it("matches the short code as well as the full name", () => {
    assert.equal(filterLiveMatches(matches, { query: "scf" }).length, 1);
  });

  it("combines live-only with a search", () => {
    assert.equal(filterLiveMatches(matches, { liveOnly: true }).length, 1);
    assert.equal(filterLiveMatches(matches, { liveOnly: true, query: "lazio" }).length, 0);
  });
});
