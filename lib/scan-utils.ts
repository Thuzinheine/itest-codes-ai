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

export function parseApiKeys(input?: string | string[]): string[] {
  const rawList = Array.isArray(input) ? input : [String(input ?? "")];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const chunk of rawList) {
    for (const part of String(chunk ?? "").split(/[\r\n,;]+/)) {
      const key = part.trim();
      if (!key || key === "MY_GEMINI_API_KEY" || seen.has(key)) continue;
      seen.add(key);
      out.push(key);
    }
  }
  return out;
}

export function parseModelList(input?: string, fallback = ""): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of String(input ?? "").split(/[\r\n,]+/)) {
    const model = part.trim();
    if (!model || seen.has(model)) continue;
    seen.add(model);
    out.push(model);
  }
  if (out.length === 0 && fallback.trim()) {
    out.push(fallback.trim());
  }
  return out;
}

function tryParseJson(candidate: string): { ok: true; value: any } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(candidate) };
  } catch {
    return { ok: false };
  }
}

function extractOutermostJsonSlice(text: string): string | null {
  const objStart = text.indexOf("{");
  const arrStart = text.indexOf("[");
  if (objStart === -1 && arrStart === -1) return null;
  const isArrayFirst = arrStart !== -1 && (objStart === -1 || arrStart < objStart);
  const start = isArrayFirst ? arrStart : objStart;
  const end = isArrayFirst ? text.lastIndexOf("]") : text.lastIndexOf("}");
  if (end <= start) return null;
  return text.slice(start, end + 1);
}

function recoverTruncatedJson(text: string): any | null {
  const keyMatch = text.match(/"(scannedMatches|teams|clubs|roster|names|pairs)"\s*:\s*\[/);
  const arrayStart = keyMatch ? (keyMatch.index ?? 0) + keyMatch[0].length - 1 : text.indexOf("[");
  if (arrayStart === -1) return null;

  const objects: any[] = [];
  let inString = false;
  let escaped = false;
  let depth = 0;
  let objStart = -1;

  for (let i = arrayStart + 1; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "{") {
      if (depth === 0) objStart = i;
      depth += 1;
    } else if (ch === "}") {
      if (depth > 0) {
        depth -= 1;
        if (depth === 0 && objStart !== -1) {
          const parsedObj = tryParseJson(text.slice(objStart, i + 1));
          if (parsedObj.ok && parsedObj.value && typeof parsedObj.value === "object") {
            objects.push(parsedObj.value);
          }
          objStart = -1;
        }
      }
    } else if (ch === "]" && depth === 0) {
      break;
    }
  }

  if (objects.length === 0) return null;
  if (keyMatch) {
    return { [keyMatch[1]]: objects };
  }
  return objects;
}

export function parseJsonStrict(rawText: string, contextLabel: string) {
  const raw = String(rawText ?? "").trim();
  const cleaned = raw
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```\s*$/i, "")
    .trim();

  const direct = tryParseJson(cleaned);
  if (direct.ok) return direct.value;

  const fenceMatch = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch?.[1]) {
    const fenced = tryParseJson(fenceMatch[1].trim());
    if (fenced.ok) return fenced.value;
  }

  const sliced = extractOutermostJsonSlice(fenceMatch?.[1]?.trim() || cleaned);
  if (sliced) {
    const slicedAttempt = tryParseJson(sliced);
    if (slicedAttempt.ok) return slicedAttempt.value;
  }

  const recovered = recoverTruncatedJson(fenceMatch?.[1] || cleaned);
  if (recovered !== null) return recovered;

  throw new Error(`AI response format invalid during ${contextLabel}. Please try scanning again.`);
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
