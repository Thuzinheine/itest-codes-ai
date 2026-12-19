import {
  cleanClockOnly,
  normalizeScannedMatches,
  type ScannedMatchRow,
} from "./scan-utils.ts";

export interface VisionVertex {
  x?: number;
  y?: number;
}

export interface VisionSymbol {
  text?: string;
  property?: {
    detectedBreak?: {
      type?: string;
    };
  };
}

export interface VisionWord {
  symbols?: VisionSymbol[];
  boundingBox?: {
    vertices?: VisionVertex[];
  };
}

export interface VisionParagraph {
  words?: VisionWord[];
}

export interface VisionBlock {
  paragraphs?: VisionParagraph[];
}

export interface VisionPage {
  width?: number;
  height?: number;
  blocks?: VisionBlock[];
}

export interface VisionAnnotateResponse {
  fullTextAnnotation?: {
    text?: string;
    pages?: VisionPage[];
  };
  error?: {
    code?: number;
    message?: string;
  };
}

interface BoxToken {
  text: string;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  cx: number;
  cy: number;
  h: number;
  hasSpaceAfter: boolean;
}

interface OddsChunk {
  text: string;
  x0: number;
  x1: number;
  cx: number;
}

const ARROW_ONLY_RE = /^[↑▲^⇧⬆]+$/;
const ARROW_ANY_RE = /[↑▲^⇧⬆]/g;
const TIME_RE = /^\d{1,2}:\d{2}(?:\s*(?:am|pm))?$/i;
const ODDS_FULL_RE = /^(?:=|\d{1,2})\s*(?:[+\-=]\s*(?:\d{1,3}|=)?)$/;
const ODDS_PART_RE = /^(?:=|\d{1,3}|[+\-=]|[+\-=]\d{1,3})$/;
const HAS_LETTER_RE = /[\u1000-\u109FA-Za-z]/;
const HAS_MYANMAR_RE = /[\u1000-\u109F]/;
const DATE_BANNER_RE = /^\s*\(?\s*\d{1,2}[./-]\d{1,2}[./-]\d{2,4}\s*\)?/;

function normalizeTokenText(raw: string): string {
  return String(raw ?? "")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/\u2212/g, "-")
    .replace(/\u2013|\u2014/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function extractWordTokens(annotation: VisionAnnotateResponse["fullTextAnnotation"]): {
  tokens: BoxToken[];
  pageWidth: number;
  pageHeight: number;
} {
  const pages = annotation?.pages ?? [];
  const tokens: BoxToken[] = [];
  let maxX = 0;
  let maxY = 0;
  let pageWidth = 0;
  let pageHeight = 0;

  for (const page of pages) {
    if (typeof page.width === "number" && page.width > pageWidth) pageWidth = page.width;
    if (typeof page.height === "number" && page.height > pageHeight) pageHeight = page.height;

    for (const block of page.blocks ?? []) {
      for (const para of block.paragraphs ?? []) {
        for (const word of para.words ?? []) {
          const symbols = word.symbols ?? [];
          const rawText = symbols.map((s) => s.text ?? "").join("");
          const text = normalizeTokenText(rawText);
          if (!text) continue;

          const lastBreak = symbols[symbols.length - 1]?.property?.detectedBreak?.type ?? "";
          const hasSpaceAfter = lastBreak !== "" && lastBreak !== "HYPHEN";

          const verts = word.boundingBox?.vertices ?? [];
          if (verts.length === 0) continue;
          const xs = verts.map((v) => Number(v.x ?? 0));
          const ys = verts.map((v) => Number(v.y ?? 0));
          const x0 = Math.min(...xs);
          const x1 = Math.max(...xs);
          const y0 = Math.min(...ys);
          const y1 = Math.max(...ys);
          if (x1 > maxX) maxX = x1;
          if (y1 > maxY) maxY = y1;

          tokens.push({
            text,
            x0,
            x1,
            y0,
            y1,
            cx: (x0 + x1) / 2,
            cy: (y0 + y1) / 2,
            h: Math.max(1, y1 - y0),
            hasSpaceAfter,
          });
        }
      }
    }
  }

  return {
    tokens,
    pageWidth: pageWidth || maxX || 1000,
    pageHeight: pageHeight || maxY || 1000,
  };
}

function groupIntoRows(tokens: BoxToken[]): BoxToken[][] {
  if (tokens.length === 0) return [];
  const medH = median(tokens.map((t) => t.h)) || 14;
  const tol = Math.max(4, medH * 0.58);

  const sorted = [...tokens].sort((a, b) => a.cy - b.cy || a.cx - b.cx);
  const rows: Array<{ sumCy: number; count: number; items: BoxToken[] }> = [];

  for (const tok of sorted) {
    let best: (typeof rows)[number] | null = null;
    let bestDist = Infinity;
    for (const r of rows) {
      const meanCy = r.sumCy / r.count;
      const dist = Math.abs(tok.cy - meanCy);
      if (dist <= tol && dist < bestDist) {
        best = r;
        bestDist = dist;
      }
    }
    if (best) {
      best.items.push(tok);
      best.sumCy += tok.cy;
      best.count += 1;
    } else {
      rows.push({ sumCy: tok.cy, count: 1, items: [tok] });
    }
  }

  return rows
    .sort((a, b) => a.sumCy / a.count - b.sumCy / b.count)
    .map((r) => r.items.sort((a, b) => a.cx - b.cx));
}

function joinSmartText(tokens: BoxToken[], medH: number): string {
  if (tokens.length === 0) return "";
  let out = tokens[0].text;
  for (let i = 1; i < tokens.length; i += 1) {
    const prev = tokens[i - 1];
    const curr = tokens[i];
    const gap = curr.x0 - prev.x1;
    const bothMyanmar = HAS_MYANMAR_RE.test(prev.text) && HAS_MYANMAR_RE.test(curr.text);
    const shouldTightJoin = bothMyanmar && gap < medH * 0.45 && !prev.hasSpaceAfter;
    out += shouldTightJoin ? curr.text : ` ${curr.text}`;
  }
  return out.replace(/\s+/g, " ").trim();
}

function mergeTimeTokens(row: BoxToken[]): Array<{ token: BoxToken; text: string; consumed: Set<number> }> {
  const results: Array<{ token: BoxToken; text: string; consumed: Set<number> }> = [];
  for (let i = 0; i < row.length; i += 1) {
    const tok = row[i];
    if (TIME_RE.test(tok.text)) {
      const consumed = new Set<number>([i]);
      let combined = tok.text;
      const next = row[i + 1];
      if (next && /^(?:am|pm)$/i.test(next.text) && next.x0 - tok.x1 <= tok.h * 2.5) {
        combined = `${tok.text}${next.text.toLowerCase()}`;
        consumed.add(i + 1);
      }
      results.push({ token: tok, text: combined, consumed });
    } else if (
      /^\d{1,2}$/.test(tok.text) &&
      row[i + 1]?.text === ":" &&
      /^\d{2}(?:am|pm)?$/i.test(row[i + 2]?.text ?? "")
    ) {
      const consumed = new Set<number>([i, i + 1, i + 2]);
      let combined = `${tok.text}:${row[i + 2].text}`;
      if (row[i + 3] && /^(?:am|pm)$/i.test(row[i + 3].text)) {
        combined = `${combined}${row[i + 3].text.toLowerCase()}`;
        consumed.add(i + 3);
      }
      results.push({ token: tok, text: combined, consumed });
    }
  }
  return results;
}

function groupOddsChunks(tokens: BoxToken[], gapLimit: number): OddsChunk[] {
  const oddsTokens = tokens.filter((t) => ODDS_PART_RE.test(t.text) && !HAS_LETTER_RE.test(t.text));
  if (oddsTokens.length === 0) return [];

  const groups: BoxToken[][] = [];
  for (const tok of oddsTokens) {
    const lastGroup = groups[groups.length - 1];
    if (lastGroup) {
      const prev = lastGroup[lastGroup.length - 1];
      if (tok.x0 - prev.x1 <= gapLimit) {
        lastGroup.push(tok);
        continue;
      }
    }
    groups.push([tok]);
  }

  const chunks: OddsChunk[] = [];
  for (const group of groups) {
    const joined = group.map((g) => g.text).join(" ").replace(/\s*([+\-=])\s*/g, " $1").trim();
    const cleaned = joined.replace(/\s+/g, " ");
    // Normalize forms like "3 + 70" -> "3 +70", "= - 60" -> "= -60", "= =" -> "= ="
    const canonical = cleaned
      .replace(/^(=|\d{1,2})\s*([+\-=])\s*(\d{1,3})$/, "$1 $2$3")
      .replace(/^(=|\d{1,2})\s*([+\-=])$/, "$1 $2");
    if (ODDS_FULL_RE.test(canonical)) {
      const x0 = Math.min(...group.map((g) => g.x0));
      const x1 = Math.max(...group.map((g) => g.x1));
      chunks.push({ text: canonical, x0, x1, cx: (x0 + x1) / 2 });
    }
  }
  return chunks;
}

function isLocalHeaderRow(rowText: string): boolean {
  const lower = rowText.toLowerCase();
  if (DATE_BANNER_RE.test(rowText)) return true;
  if (/\bbody\b/.test(lower) && /\bg\b/.test(lower)) return true;
  if (/^g\s*[↑↓]?\s*body/i.test(lower)) return true;
  return false;
}

function stripArrow(tok: BoxToken): { text: string; hasArrow: boolean } {
  const hasArrow = ARROW_ANY_RE.test(tok.text);
  ARROW_ANY_RE.lastIndex = 0;
  return {
    text: tok.text.replace(ARROW_ANY_RE, "").trim(),
    hasArrow,
  };
}

function baseGoalOf(tok: string): number | null {
  const m = tok.match(/^(=|\d{1,2})(?:\s|[+\-=]|$)/);
  if (!m) return null;
  return m[1] === "=" ? 0 : Number(m[1]);
}

function parseLocalVisionRows(
  tokens: BoxToken[],
  pageWidth: number
): ScannedMatchRow[] {
  const rows = groupIntoRows(tokens);
  if (rows.length === 0) return [];

  const medH = median(tokens.map((t) => t.h)) || 14;

  // Pass 1: find central Time column anchor across all match rows.
  const timeCandidates: number[] = [];
  for (const row of rows) {
    const times = mergeTimeTokens(row);
    for (const tm of times) {
      // Only consider tokens reasonably near the horizontal middle of the sheet.
      if (tm.token.cx >= pageWidth * 0.25 && tm.token.cx <= pageWidth * 0.75) {
        timeCandidates.push(tm.token.cx);
      }
    }
  }
  if (timeCandidates.length === 0) return [];
  const timeCenterX = median(timeCandidates);

  // Pass 2: learn exact column split points (G↑ vs Body1, Body2 vs G↓) from rows
  // that have 2 clear odds cells on either side.
  const oddsGapLimit = Math.max(medH * 1.4, pageWidth * 0.028);
  const gUpXs: number[] = [];
  const body1Xs: number[] = [];
  const body2Xs: number[] = [];
  const gDownXs: number[] = [];
  let minContentX = pageWidth;
  let maxContentX = 0;

  interface MatchRowPlan {
    row: BoxToken[];
    timeText: string;
    consumed: Set<number>;
    leftOdds: OddsChunk[];
    rightOdds: OddsChunk[];
    leftTextTokens: BoxToken[];
    rightTextTokens: BoxToken[];
    homeHasArrow: boolean;
    awayHasArrow: boolean;
  }

  const parsedByRow: Array<{ type: "skip" } | { type: "league"; text: string } | ({ type: "match" } & MatchRowPlan)> = [];

  for (const row of rows) {
    const fullText = joinSmartText(row, medH);
    if (!fullText || isLocalHeaderRow(fullText)) {
      parsedByRow.push({ type: "skip" });
      continue;
    }

    const times = mergeTimeTokens(row).filter(
      (tm) => Math.abs(tm.token.cx - timeCenterX) <= Math.max(pageWidth * 0.14, medH * 5)
    );

    if (times.length === 0) {
      const cleanedLeague = fullText.replace(ARROW_ANY_RE, "").trim();
      if (cleanedLeague && HAS_LETTER_RE.test(cleanedLeague) && cleanedLeague.length <= 80) {
        parsedByRow.push({ type: "league", text: cleanedLeague });
      } else {
        parsedByRow.push({ type: "skip" });
      }
      continue;
    }

    // Pick the time candidate closest to median timeCenterX.
    times.sort((a, b) => Math.abs(a.token.cx - timeCenterX) - Math.abs(b.token.cx - timeCenterX));
    const bestTime = times[0];

    const leftRaw: BoxToken[] = [];
    const rightRaw: BoxToken[] = [];
    let homeHasArrow = false;
    let awayHasArrow = false;

    for (let i = 0; i < row.length; i += 1) {
      if (bestTime.consumed.has(i)) continue;
      const original = row[i];
      if (original.x0 < minContentX) minContentX = original.x0;
      if (original.x1 > maxContentX) maxContentX = original.x1;

      const { text, hasArrow } = stripArrow(original);
      const isLeft = original.cx < bestTime.token.cx;
      if (hasArrow) {
        if (isLeft) homeHasArrow = true;
        else awayHasArrow = true;
      }
      if (!text || ARROW_ONLY_RE.test(original.text)) continue;

      const cleanTok: BoxToken = { ...original, text };
      if (isLeft) leftRaw.push(cleanTok);
      else rightRaw.push(cleanTok);
    }

    const leftOdds = groupOddsChunks(leftRaw, oddsGapLimit);
    const rightOdds = groupOddsChunks(rightRaw, oddsGapLimit);
    const leftTextTokens = leftRaw.filter((t) => HAS_LETTER_RE.test(t.text));
    const rightTextTokens = rightRaw.filter((t) => HAS_LETTER_RE.test(t.text));

    // Include short club suffix tokens like "B" or "Utd" when next to letters (already matched HAS_LETTER_RE).
    if (leftOdds.length >= 2) {
      gUpXs.push(leftOdds[0].cx);
      body1Xs.push(leftOdds[leftOdds.length - 1].cx);
    }
    if (rightOdds.length >= 2) {
      body2Xs.push(rightOdds[0].cx);
      gDownXs.push(rightOdds[rightOdds.length - 1].cx);
    }

    parsedByRow.push({
      type: "match",
      row,
      timeText: bestTime.text,
      consumed: bestTime.consumed,
      leftOdds,
      rightOdds,
      leftTextTokens,
      rightTextTokens,
      homeHasArrow,
      awayHasArrow,
    });
  }

  const leftSpan = Math.max(100, timeCenterX - minContentX);
  const rightSpan = Math.max(100, maxContentX - timeCenterX);
  const leftSplitX =
    gUpXs.length > 0 && body1Xs.length > 0
      ? (median(gUpXs) + median(body1Xs)) / 2
      : minContentX + leftSpan * 0.25;
  const rightSplitX =
    body2Xs.length > 0 && gDownXs.length > 0
      ? (median(body2Xs) + median(gDownXs)) / 2
      : maxContentX - rightSpan * 0.25;

  let currentLeague = "";
  const drafts: Array<Record<string, any>> = [];

  for (const entry of parsedByRow) {
    if (entry.type === "skip") continue;
    if (entry.type === "league") {
      currentLeague = entry.text;
      continue;
    }

    const homeTeam = joinSmartText(entry.leftTextTokens, medH);
    const awayTeam = joinSmartText(entry.rightTextTokens, medH);
    if (!homeTeam || !awayTeam) continue;

    let goalLine = "";
    let handicap = "";
    let awayOdds = "";
    let goalDown = "";

    if (entry.leftOdds.length >= 2) {
      goalLine = entry.leftOdds[0].text;
      handicap = entry.leftOdds[entry.leftOdds.length - 1].text;
    } else if (entry.leftOdds.length === 1) {
      if (entry.leftOdds[0].cx < leftSplitX) {
        goalLine = entry.leftOdds[0].text;
      } else {
        handicap = entry.leftOdds[0].text;
      }
    }

    if (entry.rightOdds.length >= 2) {
      awayOdds = entry.rightOdds[0].text;
      goalDown = entry.rightOdds[entry.rightOdds.length - 1].text;
    } else if (entry.rightOdds.length === 1) {
      if (entry.rightOdds[0].cx >= rightSplitX) {
        goalDown = entry.rightOdds[0].text;
      } else {
        awayOdds = entry.rightOdds[0].text;
      }
    }

    // Domain invariant fallback guard (matches parseOcrPipeText).
    if (!goalLine && handicap && awayOdds && goalDown) {
      const hBase = baseGoalOf(handicap);
      const aBase = baseGoalOf(awayOdds);
      const gdBase = baseGoalOf(goalDown);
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
      time: entry.timeText,
      homeTeam,
      awayTeam,
      handicap,
      awayOdds,
      homeHasArrow: entry.homeHasArrow,
      awayHasArrow: entry.awayHasArrow,
      goalLine,
      goalDown,
    });
  }

  return normalizeScannedMatches(drafts, "local");
}

function parseOnlineVisionRows(
  tokens: BoxToken[],
  pageWidth: number
): ScannedMatchRow[] {
  const rows = groupIntoRows(tokens);
  if (rows.length === 0) return [];
  const medH = median(tokens.map((t) => t.h)) || 14;
  const oddsGapLimit = Math.max(medH * 1.6, pageWidth * 0.04);

  let currentLeague = "";
  let currentTime = "";
  const drafts: Array<Record<string, any>> = [];

  for (const row of rows) {
    const fullText = joinSmartText(row, medH);
    if (!fullText) continue;

    if (/ပွဲချိန်/.test(fullText) || /\b\d{1,2}:\d{2}\s*(?:am|pm)\b/i.test(fullText)) {
      if (fullText.length <= 45) {
        currentTime = cleanClockOnly(fullText);
        continue;
      }
    }

    if (/^over\b/i.test(fullText) || (/\bover\b/i.test(fullText) && /\bunder\b/i.test(fullText))) {
      const last = drafts[drafts.length - 1];
      const odds = groupOddsChunks(row, oddsGapLimit);
      if (last && odds.length > 0) {
        last.goalLine = odds[0].text;
        last.overOdds = odds[0].text;
      }
      continue;
    }

    const odds = groupOddsChunks(row, oddsGapLimit);
    const letterTokens = row.filter(
      (t) => HAS_LETTER_RE.test(t.text) && !/^(over|under)$/i.test(t.text)
    );

    if (odds.length === 0) {
      if (letterTokens.length > 0 && fullText.length <= 80) {
        currentLeague = fullText.replace(/[★☆⭐]/g, "").trim();
      }
      continue;
    }

    // Split team names into Home (left) and Away (right) by the largest horizontal gap
    // OR around the middle odds token.
    const bodyOdds = odds[0];
    const farRightOdds = odds.length >= 2 ? odds[odds.length - 1] : null;

    let homeTokens: BoxToken[] = [];
    let awayTokens: BoxToken[] = [];

    if (odds.length === 1 && bodyOdds.cx < pageWidth * 0.78) {
      // Price sits between Home and Away → Home is upper team (↑).
      homeTokens = letterTokens.filter((t) => t.cx < bodyOdds.cx);
      awayTokens = letterTokens.filter((t) => t.cx > bodyOdds.cx);
      if (homeTokens.length > 0 && awayTokens.length > 0) {
        drafts.push({
          league: currentLeague,
          time: currentTime,
          homeTeam: joinSmartText(homeTokens, medH),
          awayTeam: joinSmartText(awayTokens, medH),
          handicap: bodyOdds.text,
          awayOdds: "",
          homeHasArrow: true,
          awayHasArrow: false,
          goalLine: "",
          goalDown: "",
          overOdds: "",
          underOdds: "",
        });
        continue;
      }
    }

    // Otherwise price sits at the far right after Away → Away is upper team (↑).
    const rightPrice = farRightOdds ?? bodyOdds;
    const teamPool = letterTokens.filter((t) => t.cx < rightPrice.x0);
    if (teamPool.length >= 2) {
      let splitIdx = 1;
      let maxGap = -1;
      for (let i = 1; i < teamPool.length; i += 1) {
        const gap = teamPool[i].x0 - teamPool[i - 1].x1;
        if (gap > maxGap) {
          maxGap = gap;
          splitIdx = i;
        }
      }
      homeTokens = teamPool.slice(0, splitIdx);
      awayTokens = teamPool.slice(splitIdx);
      const isMiddle = odds.length >= 2;
      drafts.push({
        league: currentLeague,
        time: currentTime,
        homeTeam: joinSmartText(homeTokens, medH),
        awayTeam: joinSmartText(awayTokens, medH),
        handicap: isMiddle ? bodyOdds.text : "",
        awayOdds: rightPrice.text,
        homeHasArrow: isMiddle,
        awayHasArrow: !isMiddle,
        goalLine: "",
        goalDown: "",
        overOdds: "",
        underOdds: "",
      });
    }
  }

  return normalizeScannedMatches(drafts, "online");
}

export function parseCloudVisionAnnotation(
  annotation: VisionAnnotateResponse["fullTextAnnotation"] | undefined,
  sheetType: "local" | "online"
): { rows: ScannedMatchRow[]; rawText: string; wordCount: number } {
  const rawText = String(annotation?.text ?? "").trim();
  if (!annotation?.pages?.length) {
    return { rows: [], rawText, wordCount: 0 };
  }
  const { tokens, pageWidth } = extractWordTokens(annotation);
  const rows =
    sheetType === "online"
      ? parseOnlineVisionRows(tokens, pageWidth)
      : parseLocalVisionRows(tokens, pageWidth);
  return { rows, rawText, wordCount: tokens.length };
}

export async function callCloudVisionOcr(
  apiKey: string,
  imageDataUrl: string,
  sheetType: "local" | "online",
  timeoutMs = 20_000
): Promise<{ rows: ScannedMatchRow[]; rawText: string; wordCount: number }> {
  const base64Data = imageDataUrl.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/i, "");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const endpoint = "https://vision.googleapis.com/v1/images:annotate";
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": apiKey,
      },
      body: JSON.stringify({
        requests: [
          {
            image: { content: base64Data },
            features: [{ type: "DOCUMENT_TEXT_DETECTION" }],
            imageContext: { languageHints: ["my", "en"] },
          },
        ],
      }),
      signal: controller.signal,
    });

    const data: any = await response.json().catch(() => ({}));
    if (!response.ok) {
      const apiErr = data?.error || {};
      const detail = Array.isArray(apiErr.details) ? apiErr.details[0] : undefined;
      const reason = detail?.reason ? ` [${detail.reason}]` : "";
      const status = apiErr.status ? ` (${apiErr.status})` : ` (HTTP ${response.status})`;
      const meta =
        detail?.metadata && typeof detail.metadata === "object"
          ? ` ${Object.entries(detail.metadata)
              .filter(([k]) => !/key|token|secret/i.test(k))
              .map(([k, v]) => `${k}=${v}`)
              .join(", ")}`
          : "";
      const msg = apiErr.message || `HTTP ${response.status}`;
      const err: any = new Error(`Cloud Vision OCR failed:${status}${reason} ${msg}${meta}`.trim());
      err.status = response.status;
      throw err;
    }

    const first: VisionAnnotateResponse | undefined = data?.responses?.[0];
    if (first?.error?.message) {
      const err: any = new Error(`Cloud Vision OCR error: ${first.error.message}`);
      err.status = first.error.code || 502;
      throw err;
    }

    return parseCloudVisionAnnotation(first?.fullTextAnnotation, sheetType);
  } finally {
    clearTimeout(timer);
  }
}
