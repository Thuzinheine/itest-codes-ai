/**
 * Pure scanning, parsing, and normalization helpers shared between the server
 * routes and automated unit tests.
 */

export interface ScannedMatchRow {
  league: string;
  time: string;
  homeTeam: string;
  awayTeam: string;
  handicap: string;
  homeOdds: string;
  awayOdds: string;
  homeHasArrow: boolean;
  awayHasArrow: boolean;
  arrowPicked: boolean;
  goalLine: string;
  goalDown: string;
  overOdds: string;
  underOdds: string;
  prevHandicap: string;
  prevAwayOdds: string;
  prevGoalLine: string;
  prevGoalDown: string;
}

export function parseJsonStrict(rawText: string, contextLabel: string) {
  const cleaned = String(rawText ?? "")
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    throw new Error(`AI response format invalid during ${contextLabel}. Please try scanning again.`);
  }
}

/**
 * Normalizes a Burmese odds token to the sheet's printed spacing without
 * changing its meaning: "1-50" → "1 -50", "=+40" → "= +40", "2-" → "2 -",
 * "3=" → "3 =", "=-" → "= -". Decimal / Asian-handicap forms ("-0.5",
 * "0/0.5", "2.5/3") are left untouched.
 */
export function normalizeOddsToken(raw: string): string {
  const value = String(raw ?? "").replace(/\s+/g, " ").trim();
  if (!value) return "";
  const zeroWater = value.match(/^(\d+|=)\s*([+\-=])$/);
  if (zeroWater) return `${zeroWater[1]} ${zeroWater[2]}`;
  const withWater = value.match(/^(\d+|=)\s*([+\-=])\s*(\d+)$/);
  if (withWater) return `${withWater[1]} ${withWater[2]}${withWater[3]}`;
  return value;
}

const BURMESE_RANGE = /[\u1000-\u109F]/;
const WEEKDAY_TOKEN = /\b(mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i;

/**
 * A weekday is never part of a team name on these sheets, but the model has
 * been seen appending one to a Burmese name ("ရှက်ဖီး Wed") when the cell next
 * to it is empty. Strip a trailing weekday token, but only from a name that
 * actually contains Burmese script — English-only names are left alone.
 */
export function stripStrayWeekday(raw: string): string {
  const value = String(raw ?? "").trim();
  if (!value || !BURMESE_RANGE.test(value)) return value;
  if (!WEEKDAY_TOKEN.test(value)) return value;
  const stripped = value.replace(new RegExp(`[\\s,/-]*${WEEKDAY_TOKEN.source}\\s*$`, "i"), "").trim();
  return stripped || value;
}

/** Comparison key for a team name: NFC, no zero-width chars, single spaces. */
export function teamNameKey(raw: string): string {
  return String(raw ?? "")
    .normalize("NFC")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** Strips Burmese labels and dates from online clock strings, keeping clock only. */
export function cleanClockOnly(raw: unknown): string {
  const value = String(raw ?? "").trim();
  if (!value) return "";
  const withoutLabel = value.replace(/^[^:\d]*:\s*/, "").trim() || value;
  const clock = withoutLabel.replace(/\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}/g, " ").replace(/\s+/g, " ").trim();
  return clock || withoutLabel;
}

/**
 * Normalizes every scanned row into the exact 7-column table schema and carries
 * forward printed league headers when a row omits it.
 */
export function normalizeScannedMatches(
  rows: unknown,
  sheetType: "local" | "online"
): ScannedMatchRow[] {
  if (!Array.isArray(rows)) return [];
  let lastLeague = "";

  return rows.map((r: any) => {
    let handicap = String(r?.handicap ?? "").trim();
    let awayOdds = String(r?.awayOdds ?? "").trim();
    let goalLine = String(r?.goalLine ?? "").trim();
    let goalDown = String(r?.goalDown ?? "").trim();
    let overOdds = String(r?.overOdds ?? "").trim();
    let underOdds = String(r?.underOdds ?? "").trim();
    let homeHasArrow = r?.homeHasArrow === true || r?.homeHasArrow === "true";
    let awayHasArrow = r?.awayHasArrow === true || r?.awayHasArrow === "true";
    const time = sheetType === "online" ? cleanClockOnly(r?.time) : String(r?.time ?? "").trim();

    if (sheetType === "online") {
      if (awayHasArrow && !awayOdds && handicap) {
        awayOdds = handicap;
        handicap = "";
      } else if (homeHasArrow && !handicap && awayOdds) {
        handicap = awayOdds;
        awayOdds = "";
      }

      if (handicap && !awayOdds) {
        homeHasArrow = true;
        awayHasArrow = false;
      } else if (awayOdds && !handicap) {
        homeHasArrow = false;
        awayHasArrow = true;
      }

      if (!goalLine && overOdds) {
        goalLine = overOdds;
      }
      overOdds = goalLine;
      underOdds = "";
      goalDown = "";
    } else {
      overOdds = "";
      underOdds = "";
      if (awayHasArrow) {
        homeHasArrow = false;
      }
      handicap = normalizeOddsToken(handicap);
      awayOdds = normalizeOddsToken(awayOdds);
      goalLine = normalizeOddsToken(goalLine);
      goalDown = normalizeOddsToken(goalDown);
    }

    const arrowPicked = homeHasArrow || awayHasArrow;
    const rowLeague = String(r?.league ?? "").trim();
    if (rowLeague) lastLeague = rowLeague;

    return {
      league: rowLeague || lastLeague,
      time,
      homeTeam: stripStrayWeekday(String(r?.homeTeam ?? "").trim()),
      awayTeam: stripStrayWeekday(String(r?.awayTeam ?? "").trim()),
      handicap,
      homeOdds: String(r?.homeOdds ?? "").trim(),
      awayOdds,
      homeHasArrow,
      awayHasArrow,
      arrowPicked,
      goalLine,
      goalDown,
      overOdds,
      underOdds,
      prevHandicap: String(r?.prevHandicap ?? "").trim(),
      prevAwayOdds: String(r?.prevAwayOdds ?? "").trim(),
      prevGoalLine: String(r?.prevGoalLine ?? "").trim(),
      prevGoalDown: String(r?.prevGoalDown ?? "").trim(),
    };
  });
}
