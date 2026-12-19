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
const FULLWIDTH_SIGN_MAP: Record<string, string> = {
  "\uFF0B": "+",
  "\uFF0D": "-",
  "\uFF1D": "=",
  "\uFF0E": ".",
  "\u2212": "-",
  "\u2012": "-",
  "\u2013": "-",
  "\u2014": "-",
};

/** Folds full-width digits/signs and Unicode dashes into sheet notation. */
function foldWidthCharacters(raw: string): string {
  return raw
    .replace(/[\uFF10-\uFF19]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/[\uFF0B\uFF0D\uFF1D\uFF0E\u2212\u2012\u2013\u2014]/g, (ch) => FULLWIDTH_SIGN_MAP[ch] || ch);
}

export function normalizeOddsToken(raw: string): string {
  const value = foldWidthCharacters(String(raw ?? "")).replace(/\s+/g, " ").trim();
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

const TIME_IN_TEXT_RE = /(^|[^\d./-])(\d{1,2})\s*[:.]\s*(\d{2})(?=$|[^\d./-])/g;

/**
 * Counts how many match rows a transcription visibly contains, so a partially
 * parsed result (rows silently dropped by the fast parser) is never accepted as
 * the finished scan. Dates such as "( 12.12.2026 )" are ignored.
 */
export function countMatchTimeLines(rawText: string, sheetType: "local" | "online"): number {
  const text = String(rawText ?? "").replace(/\r/g, "");
  if (!text.trim()) return 0;
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);

  if (sheetType === "online") {
    const headers = lines.filter(
      (line) => /^\[?\s*time\s*\]/i.test(line) || /ပွဲချိန်/.test(line)
    ).length;
    if (headers > 0) return headers;
  }

  let count = 0;
  for (const line of lines) {
    for (const match of line.matchAll(TIME_IN_TEXT_RE)) {
      const hour = Number(match[2]);
      const minute = Number(match[3]);
      if (hour > 24 || minute > 59) continue;
      count += 1;
    }
  }
  return count;
}

/**
 * A scan result is complete when the number of parsed rows covers every match
 * time the transcription shows. Gives up only when the text has no times at all.
 */
export function isCompleteScanResult(
  rows: unknown,
  ocrText: string,
  sheetType: "local" | "online"
): boolean {
  if (!Array.isArray(rows) || rows.length === 0) return false;
  const expected = countMatchTimeLines(ocrText, sheetType);
  if (expected === 0) return true;
  return rows.length >= expected;
}

/** Base goals of a Burmese odds token: "=" → 0, "2 +65" → 2, else null. */
function parsedOddsBase(token: string): number | null {
  const match = String(token ?? "").match(/^(=|\d{1,2})(?:\s|[+\-=]|$)/);
  if (!match) return null;
  if (match[1] === "=") return 0;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
}

/**
 * When OCR drops one cell of a local row, the neighbouring value slides into
 * the wrong column (G ↑ into Body 1, or G ↓ into Body 2). The base-goal number
 * is the tell: a slid value matches the base of the opposite line, not the
 * base of its own market partner. These guards move the value back.
 */
function repairLocalOddsColumns(cells: {
  handicap: string;
  awayOdds: string;
  goalLine: string;
  goalDown: string;
}): { handicap: string; awayOdds: string; goalLine: string; goalDown: string } {
  let { handicap, awayOdds, goalLine, goalDown } = cells;

  // Body 1 dropped → G ↑ slid into handicap.
  if (!goalLine && handicap && awayOdds && goalDown) {
    const hBase = parsedOddsBase(handicap);
    const aBase = parsedOddsBase(awayOdds);
    const gdBase = parsedOddsBase(goalDown);
    if (
      hBase !== null &&
      aBase !== null &&
      gdBase !== null &&
      Math.abs(hBase - aBase) >= 2 &&
      Math.abs(hBase - gdBase) <= 1
    ) {
      goalLine = handicap;
      handicap = "";
    }
  }

  // Body 2 dropped → G ↓ slid into awayOdds. Only move it when the two Body
  // bases differ by at least two goals: Body lines can legitimately differ by
  // one, so a smaller gap is not proof of a missing cell.
  if (goalLine && awayOdds && !goalDown && handicap) {
    const gBase = parsedOddsBase(goalLine);
    const aBase = parsedOddsBase(awayOdds);
    const hBase = parsedOddsBase(handicap);
    if (
      gBase !== null &&
      aBase !== null &&
      hBase !== null &&
      gBase === aBase &&
      Math.abs(hBase - aBase) >= 2
    ) {
      goalDown = awayOdds;
      awayOdds = "";
    }
  }

  return { handicap, awayOdds, goalLine, goalDown };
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
      handicap = normalizeOddsToken(handicap);
      awayOdds = normalizeOddsToken(awayOdds);
      goalLine = normalizeOddsToken(goalLine);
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
      const repaired = repairLocalOddsColumns({ handicap, awayOdds, goalLine, goalDown });
      handicap = repaired.handicap;
      awayOdds = repaired.awayOdds;
      goalLine = repaired.goalLine;
      goalDown = repaired.goalDown;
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

const PIPE_BLANK_RE = /^\(?\s*(?:blank|empty|n\/a|none|[-—–])\s*\)?$/i;
const PIPE_ARROW_RE = /[↑▲^⇧⬆]/g;
const PIPE_TIME_RE = /^\(?\s*\d{1,2}\s*[:.]\s*\d{2}(?:\s*(?:am|pm|နာရီ))?\s*\)?$/i;
const PIPE_ODDS_RE = /^(?:=|\d{1,2})\s*(?:[+\-=]\s*(?:\d{1,3}|=)?)$|^=$/;
const PIPE_DATE_LINE_RE = /^\s*\(?\s*\d{1,2}[./-]\d{1,2}[./-]\d{2,4}\s*\)?/;

function cleanPipeCell(raw: string): string {
  const val = foldWidthCharacters(String(raw ?? ""))
    .replace(/\s+/g, " ")
    .trim();
  if (!val || PIPE_BLANK_RE.test(val)) return "";
  return val;
}

function stripArrowAndFlag(raw: string): { text: string; hasArrow: boolean } {
  const hasArrow = PIPE_ARROW_RE.test(raw);
  PIPE_ARROW_RE.lastIndex = 0;
  const text = raw.replace(PIPE_ARROW_RE, "").replace(/\s+/g, " ").trim();
  return { text, hasArrow };
}

function looksLikeHeaderLine(cells: string[]): boolean {
  const joined = cells.join(" ").toLowerCase();
  if (/^g\s*[↑↓]?\b/.test(joined) && /\bbody\b/.test(joined)) return true;
  if (cells.length === 1 && PIPE_DATE_LINE_RE.test(cells[0])) return true;
  return false;
}

/**
 * Deterministically parses Step 1 plain-text OCR pipe lines into normalized
 * match rows in <1ms without making a second slow LLM JSON-generation call.
 * Uses the central match-time cell as an anchor for local sheets so blank
 * G↑/G↓ cells or extra narrow arrow columns never shift odds columns.
 */
export function parseOcrPipeText(
  rawText: string,
  sheetType: "local" | "online"
): ScannedMatchRow[] {
  const cleaned = String(rawText ?? "")
    .replace(/^```[a-z]*\s*/i, "")
    .replace(/\s*```\s*$/, "")
    .replace(/\r/g, "");
  if (!cleaned.trim()) return [];

  const lines = cleaned.split("\n").map((l) => l.trim()).filter(Boolean);
  let currentLeague = "";
  let currentTime = "";
  const drafts: Array<Record<string, any>> = [];

  if (sheetType === "local") {
    for (const line of lines) {
      const leagueMatch = line.match(/^\[?\s*league\s*\]?\s*[:\-]?\s*(.+)$/i);
      if (leagueMatch) {
        currentLeague = leagueMatch[1].trim();
        continue;
      }

      if (!line.includes("|")) {
        const plain = line.replace(PIPE_ARROW_RE, "").trim();
        if (plain && !PIPE_DATE_LINE_RE.test(plain) && !/^g\s*[↑↓]/i.test(plain) && plain.length <= 80) {
          currentLeague = plain;
        }
        continue;
      }

      const cells = line.split("|").map(cleanPipeCell);
      if (looksLikeHeaderLine(cells)) continue;

      // Locate the central time cell (anchor between left/home and right/away).
      const timeIdx = cells.findIndex((c, idx) => idx >= 1 && idx <= cells.length - 2 && PIPE_TIME_RE.test(c));
      if (timeIdx === -1) continue;

      const time = cells[timeIdx];
      const leftCells = cells.slice(0, timeIdx);
      const rightCells = cells.slice(timeIdx + 1);

      let homeHasArrow = false;
      let awayHasArrow = false;
      let homeTeam = "";
      let awayTeam = "";
      let handicap = "";
      let awayOdds = "";
      let goalLine = "";
      let goalDown = "";

      // Parse LEFT side: [G↑?, Body1, arrow?, HomeTeam] (trailing blanks ignored).
      const leftNonEmpty: string[] = [];
      for (let i = 0; i < leftCells.length; i += 1) {
        const c = leftCells[i];
        if (!c) continue;
        const { text, hasArrow } = stripArrowAndFlag(c);
        if (hasArrow) homeHasArrow = true;
        if (text) leftNonEmpty.push(text);
      }
      if (leftNonEmpty.length === 0) continue;
      // Home team is the rightmost non-odds cell on the left side.
      homeTeam = leftNonEmpty.pop() || "";
      const leftOdds = leftNonEmpty.filter((t) => PIPE_ODDS_RE.test(t));
      if (leftOdds.length >= 2) {
        handicap = leftOdds[leftOdds.length - 1];
        goalLine = leftOdds[leftOdds.length - 2];
      } else if (leftOdds.length === 1) {
        // When only one number is left of Home, check whether column 0 was blank
        // (i.e. blank G↑, Body1 filled) — Body1 is always present on local sheets.
        handicap = leftOdds[0];
        if (leftCells.length >= 3 && leftCells[0] && !leftCells[1] && PIPE_ODDS_RE.test(stripArrowAndFlag(leftCells[0]).text)) {
          goalLine = handicap;
          handicap = "";
        }
      }

      // Parse RIGHT side: [AwayTeam, arrow?, Body2, G↓?] (leading blanks ignored).
      const rightNonEmpty: string[] = [];
      for (let i = 0; i < rightCells.length; i += 1) {
        const c = rightCells[i];
        if (!c) continue;
        const { text, hasArrow } = stripArrowAndFlag(c);
        if (hasArrow) awayHasArrow = true;
        if (text) rightNonEmpty.push(text);
      }
      if (rightNonEmpty.length === 0) continue;
      awayTeam = rightNonEmpty.shift() || "";
      const rightOdds = rightNonEmpty.filter((t) => PIPE_ODDS_RE.test(t));
      if (rightOdds.length >= 2) {
        awayOdds = rightOdds[0];
        goalDown = rightOdds[1];
      } else if (rightOdds.length === 1) {
        awayOdds = rightOdds[0];
      }

      if (!homeTeam || !awayTeam || PIPE_ODDS_RE.test(homeTeam) || PIPE_ODDS_RE.test(awayTeam)) {
        continue;
      }

      // Mathematical Burmese-sheet guard: if Body1 (e.g. "= -") was dropped by OCR
      // and G↑ slid into handicap (e.g. "3 =" with awayOdds "= +80" and goalDown "3 -20"),
      // move it back to goalLine where it belongs.
      if (!goalLine && handicap && awayOdds && goalDown) {
        const baseOf = (tok: string): number | null => {
          const m = tok.match(/^(=|\d{1,2})(?:\s|[+\-=]|$)/);
          if (!m) return null;
          return m[1] === "=" ? 0 : Number(m[1]);
        };
        const hBase = baseOf(handicap);
        const aBase = baseOf(awayOdds);
        const gdBase = baseOf(goalDown);
        if (
          hBase !== null &&
          aBase !== null &&
          gdBase !== null &&
          Math.abs(hBase - aBase) >= 2 &&
          Math.abs(hBase - gdBase) <= 1
        ) {
          goalLine = handicap;
          handicap = "";
        }
      }

      drafts.push({
        league: currentLeague,
        time,
        homeTeam,
        awayTeam,
        handicap,
        awayOdds,
        homeHasArrow,
        awayHasArrow,
        goalLine,
        goalDown,
      });
    }
  } else {
    for (const line of lines) {
      const leagueMatch = line.match(/^\[?\s*league\s*\]?\s*[:\-]?\s*(.+)$/i);
      if (leagueMatch) {
        currentLeague = leagueMatch[1].trim();
        continue;
      }
      const timeMatch = line.match(/^\[?\s*time\s*\]?\s*[:\-]?\s*(.+)$/i);
      if (timeMatch) {
        currentTime = cleanClockOnly(timeMatch[1].trim());
        continue;
      }
      if (!line.includes("|")) {
        if (/ပွဲချိန်/.test(line)) {
          currentTime = cleanClockOnly(line);
        } else if (line.length <= 80 && !/^(over|under)$/i.test(line)) {
          currentLeague = line;
        }
        continue;
      }

      const cells = line.split("|").map(cleanPipeCell);
      if (cells.length >= 2 && /^over$/i.test(cells[0])) {
        const last = drafts[drafts.length - 1];
        if (last) {
          const val = cells.slice(1).find((c) => c && !/^under$/i.test(c)) || "";
          if (val) {
            last.goalLine = val;
            last.overOdds = val;
          }
        }
        continue;
      }

      if (cells.length >= 3) {
        const homeTeam = cells[0] || "";
        const middle = cells[1] || "";
        const awayTeam = cells[2] || "";
        const farRight = cells[3] || "";
        if (!homeTeam || !awayTeam || /^over$/i.test(homeTeam) || /^under$/i.test(awayTeam)) {
          continue;
        }
        const hasMiddle = Boolean(middle && PIPE_ODDS_RE.test(middle));
        const hasRight = Boolean(farRight && PIPE_ODDS_RE.test(farRight));
        drafts.push({
          league: currentLeague,
          time: currentTime,
          homeTeam,
          awayTeam,
          handicap: hasMiddle ? middle : "",
          awayOdds: !hasMiddle && hasRight ? farRight : hasRight ? farRight : "",
          homeHasArrow: hasMiddle && !hasRight,
          awayHasArrow: hasRight && !hasMiddle,
          goalLine: "",
          goalDown: "",
          overOdds: "",
          underOdds: "",
        });
      }
    }
  }

  return normalizeScannedMatches(drafts, sheetType);
}

