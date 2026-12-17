/**
 * Deterministic Myanmar & Asian Handicap Odds Math Engine.
 *
 * Converts traditional Burmese odds notation ("=", "1 -50", "2 +65", "3 -",
 * "3 =", "G ↑ / G ↓") and Asian Handicap / decimal lines ("-0.75", "0/0.5",
 * "2.5/3") onto a single comparable 200-point-per-goal scale:
 *   - 1 full goal = 200 water points (because 100% water = 0.5 goal step:
 *     "= -50" = 0.25, "= -100 / 1 +100" = 0.50, "1 +50" = 0.75, "1 =" = 1.00).
 *   - All discrepancy flags, water gaps, and bilingual analysis notes are
 *     computed deterministically in code with zero LLM math hallucination.
 */

import type { LeagueTeamNames } from "./team-names-types.ts";
import { registryKey } from "./team-names-types.ts";
import { teamNameKey, type ScannedMatchRow } from "./scan-utils.ts";

export interface ParsedOddsValue {
  raw: string;
  format: "myanmar" | "asian";
  baseGoals: number;
  water: number;
  /** Magnitude in 200-points-per-goal units (1 goal = 200, 10% water = 10). */
  score200: number;
  /** Sign from Asian Handicap if explicit ("-0.75" -> -1, "+0.5" -> +1), else 1. */
  sign: 1 | -1;
}

export interface OddsComparisonDetail {
  handicap: string;
  homeOdds: string;
  awayOdds: string;
  goalLine: string;
  goalDown: string;
  overOdds: string;
  underOdds: string;
}

export interface MatchComparisonItem {
  id: string;
  time: string;
  homeTeam: string;
  awayTeam: string;
  local: OddsComparisonDetail;
  online: OddsComparisonDetail;
  status: "MATCHED" | "UNMATCHED_ONLINE";
  hasDiscrepancy: boolean;
  discrepancyNote: string;
  bodyGapWater?: number | null;
  goalGapWater?: number | null;
  bodyAdvantageSide?: "local" | "online" | "even" | "flip" | null;
  bodyAdvantagePct?: number | null;
  bodyFavSide?: "home" | "away" | "level" | null;
  goalAdvantageSide?: "local" | "online" | "even" | null;
  goalAdvantagePct?: number | null;
  matchMethod?: "exact" | "registry" | "fuzzy" | "ai" | "unmatched";
}

export interface ComparisonSummaryOutput {
  summary: string;
  matches: MatchComparisonItem[];
  stats: {
    totalLocal: number;
    matched: number;
    unmatched: number;
    discrepant: number;
    aiMatchedCount: number;
  };
}

/**
 * Parses a Myanmar odds token ("=", "= -50", "1 -70", "2 +65", "3 -", "3 =")
 * or an Asian/decimal handicap ("-0.75", "0/0.5", "2.5/3", "2.75").
 */
export function parseOddsLine(raw?: string | null): ParsedOddsValue | null {
  const cleaned = String(raw ?? "").replace(/\s+/g, " ").trim();
  if (!cleaned) return null;

  // Asian split line e.g. "0/0.5", "-0.5/1", "2.5/3"
  const splitMatch = cleaned.match(/^([+-]?\d+(?:\.\d+)?)\s*\/\s*([+-]?\d+(?:\.\d+)?)$/);
  if (splitMatch) {
    const a = Number(splitMatch[1]);
    const b = Number(splitMatch[2]);
    if (Number.isFinite(a) && Number.isFinite(b)) {
      const sign: 1 | -1 = a < 0 || cleaned.startsWith("-") ? -1 : 1;
      const magA = Math.abs(a);
      const magB = Math.abs(b);
      const avg = (magA + magB) / 2;
      return {
        raw: cleaned,
        format: "asian",
        baseGoals: avg,
        water: 0,
        score200: Math.round(avg * 200),
        sign,
      };
    }
  }

  // Myanmar zero-water shorthand: "=", "= =", "= -", "1 =", "2 -", "3 +"
  const mmZero = cleaned.match(/^(\d+|=)\s*([+\-=])?$/);
  if (mmZero) {
    const baseGoals = mmZero[1] === "=" ? 0 : Number(mmZero[1]);
    if (Number.isFinite(baseGoals)) {
      return {
        raw: cleaned,
        format: "myanmar",
        baseGoals,
        water: 0,
        score200: Math.round(baseGoals * 200),
        sign: 1,
      };
    }
  }

  // Myanmar standard notation: "1 -50", "2 +65", "= -65", "= +40", "3 -20"
  const mmStd = cleaned.match(/^(\d+|=)\s*([+\-=])\s*(\d+)$/);
  if (mmStd) {
    const baseGoals = mmStd[1] === "=" ? 0 : Number(mmStd[1]);
    const op = mmStd[2];
    const pts = Number(mmStd[3]);
    if (Number.isFinite(baseGoals) && Number.isFinite(pts)) {
      const water = op === "+" ? pts : op === "-" ? -pts : 0;
      return {
        raw: cleaned,
        format: "myanmar",
        baseGoals,
        water,
        score200: Math.round(baseGoals * 200 - water),
        sign: 1,
      };
    }
  }

  // Decimal Asian line e.g. "-0.75", "+1.25", "2.75"
  const decMatch = cleaned.match(/^([+-]?\d+(?:\.\d+)?)$/);
  if (decMatch) {
    const num = Number(decMatch[1]);
    if (Number.isFinite(num)) {
      const sign: 1 | -1 = num < 0 ? -1 : 1;
      const mag = Math.abs(num);
      return {
        raw: cleaned,
        format: "asian",
        baseGoals: mag,
        water: 0,
        score200: Math.round(mag * 200),
        sign,
      };
    }
  }

  return null;
}

/**
 * Converts Local `G ↓` (Goal Under) into Over-equivalent 200-pt scale so it
 * can be compared directly with `G ↑` and Online `G`:
 *   "3 +30" (Under wins +30% at 3) → Over-equivalent 630 (3 -30 fair)
 *   "3 -80" (Under loses 80% at 3) → Over-equivalent 520 (3 +80 fair)
 */
export function parseGoalUnderOverEquivalent(raw?: string | null): ParsedOddsValue | null {
  const parsed = parseOddsLine(raw);
  if (!parsed) return null;
  if (parsed.format !== "myanmar") return parsed;
  return {
    ...parsed,
    score200: Math.round(parsed.baseGoals * 200 + parsed.water),
  };
}

export interface BodyPosition {
  upperSide: "home" | "away" | "level";
  /** Home-perspective signed score200: + means Home gives goals, - means Away gives goals. */
  upperSigned200: number | null;
  /** Secondary (lower-side) Home-perspective signed score200 if Local sheet provides both Body 1 & Body 2. */
  lowerSigned200: number | null;
  upperRaw: string;
}

/** Extracts Home-perspective signed Body line(s) from a 7-column scanned row. */
export function extractBodyPosition(row: Partial<ScannedMatchRow>): BodyPosition {
  const homeBody = String(row.handicap ?? "").trim();
  const awayBody = String(row.awayOdds ?? "").trim();
  const homeArrow = row.homeHasArrow === true;
  const awayArrow = row.awayHasArrow === true;

  let upperSide: "home" | "away" | "level" = "level";
  if (awayArrow && !homeArrow) upperSide = "away";
  else if (homeArrow && !awayArrow) upperSide = "home";
  else if (homeBody && !awayBody) upperSide = "home";
  else if (awayBody && !homeBody) upperSide = "away";

  const pHome = parseOddsLine(homeBody);
  const pAway = parseOddsLine(awayBody);

  if (upperSide === "home") {
    const upperSigned200 = pHome ? pHome.score200 : null;
    // Lower side is Away: "+water" on lower means easier for Away = tighter Home line?
    // On Local: Home "1 -70" (270), Away "1 +50" -> lower line is 1*200 + 50 = 250.
    const lowerSigned200 = pAway
      ? pAway.format === "myanmar"
        ? Math.round(pAway.baseGoals * 200 + pAway.water)
        : pAway.score200
      : null;
    return { upperSide, upperSigned200, lowerSigned200, upperRaw: homeBody };
  }

  if (upperSide === "away") {
    const upperSigned200 = pAway ? -pAway.score200 : null;
    const lowerSigned200 = pHome
      ? pHome.format === "myanmar"
        ? -Math.round(pHome.baseGoals * 200 + pHome.water)
        : -pHome.score200
      : null;
    return { upperSide, upperSigned200, lowerSigned200, upperRaw: awayBody };
  }

  // Level ball ("= -10" / "= -10"): upperSide = "level", score ~ 0..small
  const levelParsed = pHome ?? pAway;
  const upperSigned200 = levelParsed
    ? levelParsed.format === "asian"
      ? levelParsed.sign * levelParsed.score200
      : levelParsed.score200 === 0
      ? 0
      : levelParsed.score200
    : null;
  return { upperSide: "level", upperSigned200, lowerSigned200: null, upperRaw: homeBody || awayBody };
}

export interface GoalPosition {
  over200: number | null;
  underEquiv200: number | null;
}

export function extractGoalPosition(row: Partial<ScannedMatchRow>): GoalPosition {
  const gUp = parseOddsLine(row.goalLine || row.overOdds);
  const gDown = parseGoalUnderOverEquivalent(row.goalDown || row.underOdds);
  return {
    over200: gUp ? gUp.score200 : null,
    underEquiv200: gDown ? gDown.score200 : null,
  };
}

const DISCREPANCY_THRESHOLD_WATER = 15; // 15% water (~0.075 goal); natural midpoint of 20% spread is 10%.

function formatWaterGap(points: number): string {
  const abs = Math.abs(Math.round(points));
  return `${abs}%`;
}

export interface PairEvaluation {
  hasDiscrepancy: boolean;
  bodyGapWater: number | null;
  goalGapWater: number | null;
  bodyAdvantageSide: "local" | "online" | "even" | "flip" | null;
  bodyAdvantagePct: number | null;
  bodyFavSide: "home" | "away" | "level" | null;
  goalAdvantageSide: "local" | "online" | "even" | null;
  goalAdvantagePct: number | null;
  discrepancyNote: string;
}

/**
 * Evaluates Body + Goal Line differences between a Local baseline row and an
 * Online direct-odds row. Deterministic and exact.
 */
export function evaluateOddsPair(
  localRow: Partial<ScannedMatchRow>,
  onlineRow: Partial<ScannedMatchRow>,
  language: "mm" | "en" = "mm"
): PairEvaluation {
  const localBody = extractBodyPosition(localRow);
  const onlineBody = extractBodyPosition(onlineRow);
  const localGoal = extractGoalPosition(localRow);
  const onlineGoal = extractGoalPosition(onlineRow);

  const notes: string[] = [];
  let hasDiscrepancy = false;
  let bodyGapWater: number | null = null;
  let goalGapWater: number | null = null;
  let bodyAdvantageSide: "local" | "online" | "even" | "flip" | null = null;
  let bodyAdvantagePct: number | null = null;
  let bodyFavSide: "home" | "away" | "level" | null = localBody.upperSide ?? null;
  let goalAdvantageSide: "local" | "online" | "even" | null = null;
  let goalAdvantagePct: number | null = null;

  // ── 1. Body Comparison ──
  if (localBody.upperSigned200 !== null && onlineBody.upperSigned200 !== null) {
    const diffSigned = onlineBody.upperSigned200 - localBody.upperSigned200;
    bodyGapWater = diffSigned;

    const flippedUpper =
      localBody.upperSide !== "level" &&
      onlineBody.upperSide !== "level" &&
      localBody.upperSide !== onlineBody.upperSide &&
      (Math.abs(localBody.upperSigned200) > 0 || Math.abs(onlineBody.upperSigned200) > 0);

    // Check if Online sits inside Local's two-sided spread (when both Body 1 & Body 2 exist)
    let outsideSpread = true;
    if (localBody.lowerSigned200 !== null && !flippedUpper) {
      const lo = Math.min(localBody.upperSigned200, localBody.lowerSigned200);
      const hi = Math.max(localBody.upperSigned200, localBody.lowerSigned200);
      if (onlineBody.upperSigned200 >= lo && onlineBody.upperSigned200 <= hi) {
        outsideSpread = false;
      }
    }

    const absGap = Math.abs(diffSigned);
    const bodyDiscrepant = flippedUpper || (absGap >= DISCREPANCY_THRESHOLD_WATER && outsideSpread) || absGap >= 25;
    bodyFavSide = localBody.upperSide;
    bodyAdvantagePct = Math.round(absGap);
    if (flippedUpper) {
      bodyAdvantageSide = "flip";
    } else if (absGap === 0) {
      bodyAdvantageSide = "even";
    } else {
      const onlineEasierForFav = localBody.upperSide === "away" ? diffSigned > 0 : diffSigned < 0;
      bodyAdvantageSide = onlineEasierForFav ? "online" : "local";
    }

    if (flippedUpper) {
      hasDiscrepancy = true;
      notes.push(
        language === "mm"
          ? `Body အပေါ်အသင်းပြောင်း (Local: ${localBody.upperSide === "home" ? "အိမ် ↑" : "ဧည့် ↑"} ${localBody.upperRaw} vs Online: ${onlineBody.upperSide === "home" ? "အိမ် ↑" : "ဧည့် ↑"} ${onlineBody.upperRaw}, ကွာဟချက် ${formatWaterGap(diffSigned)})`
          : `Body favorite flipped (Local ${localBody.upperSide} ${localBody.upperRaw} vs Online ${onlineBody.upperSide} ${onlineBody.upperRaw}, ${formatWaterGap(diffSigned)} swing)`
      );
    } else if (bodyDiscrepant) {
      hasDiscrepancy = true;
      const onlineEasierForFav =
        localBody.upperSide === "away" ? diffSigned > 0 : diffSigned < 0;
      const favorText =
        language === "mm"
          ? onlineEasierForFav
            ? "Online ကြေးပိုသက်သာ"
            : "Local ကြေးပိုသက်သာ"
          : onlineEasierForFav
          ? "Online cheaper for favorite"
          : "Local cheaper for favorite";
      notes.push(
        language === "mm"
          ? `Body ${formatWaterGap(diffSigned)} ကွာ (${localBody.upperRaw || "-"} vs ${onlineBody.upperRaw || "-"} — ${favorText})`
          : `Body ${formatWaterGap(diffSigned)} gap (${localBody.upperRaw || "-"} vs ${onlineBody.upperRaw || "-"} — ${favorText})`
      );
    } else if (absGap > 0) {
      notes.push(
        language === "mm"
          ? `Body တူညီနီးပါး (${formatWaterGap(diffSigned)} ကွာ, Local ဘောင်အတွင်း)`
          : `Body aligned (${formatWaterGap(diffSigned)} within Local spread)`
      );
    } else {
      notes.push(language === "mm" ? "Body တူညီ (0%)" : "Body matched (0%)");
    }
  } else if (localBody.upperRaw || onlineBody.upperRaw) {
    notes.push(
      language === "mm"
        ? `Body ဂဏန်းတစ်ဖက်သာရှိ (${localBody.upperRaw || "-"} vs ${onlineBody.upperRaw || "-"})`
        : `Body partial (${localBody.upperRaw || "-"} vs ${onlineBody.upperRaw || "-"})`
    );
  }

  // ── 2. Goal Line Comparison ──
  if (localGoal.over200 !== null && onlineGoal.over200 !== null) {
    const goalDiff = onlineGoal.over200 - localGoal.over200;
    goalGapWater = goalDiff;

    let outsideGoalSpread = true;
    if (localGoal.underEquiv200 !== null) {
      const lo = Math.min(localGoal.over200, localGoal.underEquiv200);
      const hi = Math.max(localGoal.over200, localGoal.underEquiv200);
      if (onlineGoal.over200 >= lo && onlineGoal.over200 <= hi) {
        outsideGoalSpread = false;
      }
    }

    const absGoalGap = Math.abs(goalDiff);
    const goalDiscrepant = (absGoalGap >= DISCREPANCY_THRESHOLD_WATER && outsideGoalSpread) || absGoalGap >= 25;
    goalAdvantagePct = Math.round(absGoalGap);
    goalAdvantageSide = absGoalGap === 0 ? "even" : goalDiff < 0 ? "online" : "local";
    const localGLabel = localRow.goalDown
      ? `${localRow.goalLine || "-"} / ${localRow.goalDown}`
      : localRow.goalLine || "-";
    const onlineGLabel = onlineRow.goalLine || onlineRow.overOdds || "-";

    if (goalDiscrepant) {
      hasDiscrepancy = true;
      const valueHint =
        language === "mm"
          ? goalDiff < 0
            ? "Online ဂိုးပေါ်ကြေး ပိုနိမ့်/သက်သာ"
            : "Local ဂိုးပေါ်ကြေး ပိုနိမ့်/သက်သာ"
          : goalDiff < 0
          ? "Online Over cheaper"
          : "Local Over cheaper";
      notes.push(
        language === "mm"
          ? `Goal ${formatWaterGap(goalDiff)} ကွာ (${localGLabel} vs ${onlineGLabel} — ${valueHint})`
          : `Goal ${formatWaterGap(goalDiff)} gap (${localGLabel} vs ${onlineGLabel} — ${valueHint})`
      );
    } else if (absGoalGap > 0) {
      notes.push(
        language === "mm"
          ? `Goal တူညီနီးပါး (${formatWaterGap(goalDiff)} ကွာ)`
          : `Goal aligned (${formatWaterGap(goalDiff)})`
      );
    } else {
      notes.push(language === "mm" ? "Goal တူညီ (0%)" : "Goal matched (0%)");
    }
  } else if (localRow.goalLine || onlineRow.goalLine) {
    notes.push(
      language === "mm"
        ? `Goal ဂဏန်းတစ်ဖက်သာရှိ (${localRow.goalLine || "-"} vs ${onlineRow.goalLine || "-"})`
        : `Goal partial (${localRow.goalLine || "-"} vs ${onlineRow.goalLine || "-"})`
    );
  }

  return {
    hasDiscrepancy,
    bodyGapWater,
    goalGapWater,
    bodyAdvantageSide,
    bodyAdvantagePct,
    bodyFavSide,
    goalAdvantageSide,
    goalAdvantagePct,
    discrepancyNote: notes.join(" | "),
  };
}

/** Builds a lookup map from any known alias/canonical team spelling to its canonical registry key. */
export function buildTeamAliasIndex(leagues: LeagueTeamNames[]): Map<string, string> {
  const index = new Map<string, string>();
  for (const group of leagues) {
    for (const team of group.teams) {
      const canonical = registryKey(team.name);
      if (!canonical) continue;
      index.set(canonical, canonical);
      for (const alias of team.aliases || []) {
        const ak = registryKey(alias);
        if (ak && !index.has(ak)) index.set(ak, canonical);
      }
    }
  }
  return index;
}

function similarityScore(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.includes(b) || b.includes(a)) {
    return Math.min(a.length, b.length) / Math.max(a.length, b.length);
  }
  // Bigram Dice coefficient (works cleanly for both Burmese syllables & Latin)
  const bigrams = (s: string) => {
    const out = new Map<string, number>();
    for (let i = 0; i < s.length - 1; i++) {
      const g = s.slice(i, i + 2);
      out.set(g, (out.get(g) || 0) + 1);
    }
    return out;
  };
  if (a.length < 2 || b.length < 2) return 0;
  const ba = bigrams(a);
  const bb = bigrams(b);
  let overlap = 0;
  for (const [g, countA] of ba) {
    overlap += Math.min(countA, bb.get(g) || 0);
  }
  return (2 * overlap) / (a.length - 1 + (b.length - 1));
}

export interface DeterministicMatchPlan {
  /** localIndex -> { onlineIndex, method } */
  matched: Map<number, { onlineIndex: number; method: "exact" | "registry" | "fuzzy" }>;
  unmatchedLocalIndices: number[];
  unmatchedOnlineIndices: number[];
}

export function matchRowsDeterministically(
  localRows: Array<Partial<ScannedMatchRow>>,
  onlineRows: Array<Partial<ScannedMatchRow>>,
  leagues: LeagueTeamNames[] = []
): DeterministicMatchPlan {
  const aliasIndex = buildTeamAliasIndex(leagues);
  const canon = (name?: string) => {
    const k = teamNameKey(name || "");
    return aliasIndex.get(k) || k;
  };

  const matched = new Map<number, { onlineIndex: number; method: "exact" | "registry" | "fuzzy" }>();
  const usedOnline = new Set<number>();

  // Pass 1: exact normalized string match
  for (let li = 0; li < localRows.length; li++) {
    const lHome = teamNameKey(localRows[li].homeTeam || "");
    const lAway = teamNameKey(localRows[li].awayTeam || "");
    if (!lHome || !lAway) continue;
    for (let oi = 0; oi < onlineRows.length; oi++) {
      if (usedOnline.has(oi)) continue;
      if (
        teamNameKey(onlineRows[oi].homeTeam || "") === lHome &&
        teamNameKey(onlineRows[oi].awayTeam || "") === lAway
      ) {
        matched.set(li, { onlineIndex: oi, method: "exact" });
        usedOnline.add(oi);
        break;
      }
    }
  }

  // Pass 2: canonical team registry alias match
  for (let li = 0; li < localRows.length; li++) {
    if (matched.has(li)) continue;
    const lHome = canon(localRows[li].homeTeam);
    const lAway = canon(localRows[li].awayTeam);
    if (!lHome || !lAway) continue;
    for (let oi = 0; oi < onlineRows.length; oi++) {
      if (usedOnline.has(oi)) continue;
      if (canon(onlineRows[oi].homeTeam) === lHome && canon(onlineRows[oi].awayTeam) === lAway) {
        matched.set(li, { onlineIndex: oi, method: "registry" });
        usedOnline.add(oi);
        break;
      }
    }
  }

  // Pass 3: high-confidence fuzzy match within the same script/spelling drift
  for (let li = 0; li < localRows.length; li++) {
    if (matched.has(li)) continue;
    const lHome = canon(localRows[li].homeTeam);
    const lAway = canon(localRows[li].awayTeam);
    if (!lHome || !lAway) continue;

    let bestOi = -1;
    let bestScore = 0;
    for (let oi = 0; oi < onlineRows.length; oi++) {
      if (usedOnline.has(oi)) continue;
      const sHome = similarityScore(lHome, canon(onlineRows[oi].homeTeam));
      const sAway = similarityScore(lAway, canon(onlineRows[oi].awayTeam));
      if (sHome >= 0.65 && sAway >= 0.65) {
        const avg = (sHome + sAway) / 2;
        if (avg > bestScore) {
          bestScore = avg;
          bestOi = oi;
        }
      }
    }
    if (bestOi >= 0) {
      matched.set(li, { onlineIndex: bestOi, method: "fuzzy" });
      usedOnline.add(bestOi);
    }
  }

  const unmatchedLocalIndices: number[] = [];
  for (let li = 0; li < localRows.length; li++) {
    if (!matched.has(li)) unmatchedLocalIndices.push(li);
  }
  const unmatchedOnlineIndices: number[] = [];
  for (let oi = 0; oi < onlineRows.length; oi++) {
    if (!usedOnline.has(oi)) unmatchedOnlineIndices.push(oi);
  }

  return { matched, unmatchedLocalIndices, unmatchedOnlineIndices };
}

function toOddsDetail(row?: Partial<ScannedMatchRow>): OddsComparisonDetail {
  return {
    handicap: String(row?.handicap ?? ""),
    homeOdds: String(row?.homeOdds || row?.handicap || ""),
    awayOdds: String(row?.awayOdds ?? ""),
    goalLine: String(row?.goalLine ?? ""),
    goalDown: String(row?.goalDown ?? ""),
    overOdds: String(row?.overOdds ?? ""),
    underOdds: String(row?.underOdds ?? ""),
  };
}

export function buildDeterministicComparison(
  localRows: Array<Partial<ScannedMatchRow>>,
  onlineRows: Array<Partial<ScannedMatchRow>>,
  finalMatches: Map<number, { onlineIndex: number; method: "exact" | "registry" | "fuzzy" | "ai" }>,
  language: "mm" | "en" = "mm"
): ComparisonSummaryOutput {
  let matchedCount = 0;
  let unmatchedCount = 0;
  let discrepantCount = 0;
  let aiMatchedCount = 0;

  const matches: MatchComparisonItem[] = localRows.map((localRow, idx) => {
    const link = finalMatches.get(idx);
    if (!link) {
      unmatchedCount++;
      return {
        id: String(idx + 1),
        time: String(localRow.time ?? ""),
        homeTeam: String(localRow.homeTeam ?? ""),
        awayTeam: String(localRow.awayTeam ?? ""),
        local: toOddsDetail(localRow),
        online: {
          handicap: "",
          homeOdds: "",
          awayOdds: "",
          goalLine: "",
          goalDown: "",
          overOdds: "",
          underOdds: "",
        },
        status: "UNMATCHED_ONLINE",
        hasDiscrepancy: false,
        discrepancyNote:
          language === "mm"
            ? "Online ဇယားတွင် ဤပွဲစဉ် မတွေ့ပါ"
            : "Match not found in Online sheet",
        bodyGapWater: null,
        goalGapWater: null,
        bodyAdvantageSide: null,
        bodyAdvantagePct: null,
        bodyFavSide: null,
        goalAdvantageSide: null,
        goalAdvantagePct: null,
        matchMethod: "unmatched",
      };
    }

    matchedCount++;
    if (link.method === "ai") aiMatchedCount++;
    const onlineRow = onlineRows[link.onlineIndex];
    const evalResult = evaluateOddsPair(localRow, onlineRow, language);
    if (evalResult.hasDiscrepancy) discrepantCount++;

    return {
      id: String(idx + 1),
      time: String(localRow.time || onlineRow.time || ""),
      homeTeam: String(localRow.homeTeam ?? ""),
      awayTeam: String(localRow.awayTeam ?? ""),
      local: toOddsDetail(localRow),
      online: toOddsDetail(onlineRow),
      status: "MATCHED",
      hasDiscrepancy: evalResult.hasDiscrepancy,
      discrepancyNote: evalResult.discrepancyNote,
      bodyGapWater: evalResult.bodyGapWater,
      goalGapWater: evalResult.goalGapWater,
      bodyAdvantageSide: evalResult.bodyAdvantageSide,
      bodyAdvantagePct: evalResult.bodyAdvantagePct,
      bodyFavSide: evalResult.bodyFavSide,
      goalAdvantageSide: evalResult.goalAdvantageSide,
      goalAdvantagePct: evalResult.goalAdvantagePct,
      matchMethod: link.method,
    };
  });

  const summary =
    language === "mm"
      ? `စုစုပေါင်း ${localRows.length} ပွဲအနက် ${matchedCount} ပွဲ တွဲမိပြီး ကြေးဟနေသောပွဲ ${discrepantCount} ပွဲ တွေ့ရှိပါသည်${unmatchedCount > 0 ? ` (Online တွင် မတွေ့သောပွဲ ${unmatchedCount} ပွဲ)` : ""}။`
      : `Matched ${matchedCount} of ${localRows.length} local matches: ${discrepantCount} discrepant, ${matchedCount - discrepantCount} aligned${unmatchedCount > 0 ? `, ${unmatchedCount} unmatched in Online` : ""}.`;

  return {
    summary,
    matches,
    stats: {
      totalLocal: localRows.length,
      matched: matchedCount,
      unmatched: unmatchedCount,
      discrepant: discrepantCount,
      aiMatchedCount,
    },
  };
}
