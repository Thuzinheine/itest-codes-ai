/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef, useMemo } from "react";
import {
  RefreshCw,
  FileText,
  Image as ImageIcon,
  Sparkles,
  ShieldAlert,
  TrendingUp,
  Trash2,
  ExternalLink,
  ScanText,
  Scale,
  Globe,
  Moon,
  Sun,
  Key,
  ChevronRight,
  ChevronLeft,
  ChevronDown,
  Trophy,
  X,
  History,
  CheckCheck,
  Plus,
  Pencil,
  Copy,
  Check,
  ZoomIn,
  Zap,
  Search,
  Menu,
  List,
  LayoutGrid,
  Download,
  Upload,
  LogOut,
  FileSpreadsheet
} from "lucide-react";
import { Sidebar, type AppTab } from "./components/Sidebar";
import { LiveScores } from "./components/LiveScores";
import { GlobalSearch, type SearchHit } from "./components/GlobalSearch";
import { GoogleSignInButton } from "./components/GoogleSignInButton";
import { BrandLogo } from "./components/BrandLogo";
import { ConfirmDialog } from "./components/ConfirmDialog";
import { useHideOnScroll } from "./hooks/useHideOnScroll";
import {
  apiFetch,
  setApiAuthFailureHandler,
} from "./lib/apiFetch";
import {
  clearGoogleSheetsAccessToken,
  clearFirebaseIdToken,
  continueAsGuest,
  getGoogleSheetsAccessToken,
  getGoogleSheetsTokenExpiresAt,
  getStoredGoogleProfile,
  initGoogleSheetsAuth,
  signInWithGoogleSheets,
  signOutGoogleSheets,
  type GoogleAccountProfile,
} from "./lib/googleSheetsAuth";
import {
  createTeamRegistrySpreadsheet,
  extractSpreadsheetId,
  GoogleAuthExpiredError,
  saveTeamNamesViaGoogleSheetsApi,
} from "./lib/googleSheetsClient";

interface OddsDetail {
  handicap: string;
  homeOdds: string;
  awayOdds: string;
  goalLine?: string;
  goalDown?: string;
  overOdds?: string;
  underOdds?: string;
}

interface ScannedMatch {
  league?: string;
  time: string;
  homeTeam: string;
  awayTeam: string;
  handicap: string;
  homeOdds: string;
  awayOdds: string;
  goalLine?: string;
  overOdds?: string;
  underOdds?: string;
  /**
   * Which side carries the "↑" (the ပေါ်အသင်း, i.e. the upper/favorite team).
   * `awayHasArrow: true` = Away (right), `awayHasArrow: false` = Home (left)
   * when `arrowPicked` is true.
   */
  homeHasArrow?: boolean;
  awayHasArrow?: boolean;
  /** True when either side carries the ↑ marker (scanned or user-picked). */
  arrowPicked?: boolean;
  /** The sheet's right-hand progress column (G ↓). */
  goalDown?: string;
  /**
   * Odds before the 5:30pm update. The source sheet strikes the old price
   * through and writes the new one in red, so the app keeps both.
   */
  prevHandicap?: string;
  prevHomeOdds?: string;
  prevAwayOdds?: string;
  prevGoalLine?: string;
  prevGoalDown?: string;
  prevOverOdds?: string;
  prevUnderOdds?: string;
  /**
   * Result of the independent second read of the two team-name cells:
   * "ok" = both reads agreed, "diff" = they disagreed (check the row),
   * "unchecked" = the second read did not run.
   */
  nameCheck?: "ok" | "diff" | "unchecked";
  /** What the second read saw, kept only when it disagreed. */
  nameAltHome?: string;
  nameAltAway?: string;
}

interface MatchComparison {
  id: string;
  time: string;
  homeTeam: string;
  awayTeam: string;
  local: OddsDetail;
  online: OddsDetail;
  status: string;
  hasDiscrepancy: boolean;
  discrepancyNote: string;
  bodyGapWater?: number | null;
  goalGapWater?: number | null;
  bodyAdvantageSide?: "local" | "online" | "even" | "flip" | null;
  bodyAdvantagePct?: number | null;
  bodyFavSide?: "home" | "away" | "level" | null;
  goalAdvantageSide?: "local" | "online" | "even" | null;
  goalAdvantagePct?: number | null;
  matchMethod?: string;
}

interface ComparisonResult {
  summary: string;
  matches: MatchComparison[];
}

interface SavedHistoryItem {
  id: string;
  date: string;
  summary: string;
  count: number;
  result: ComparisonResult;
  localScanned: ScannedMatch[];
  onlineScanned: ScannedMatch[];
}

// Only used for the OpenRouter / OpenAI-compatible provider, never for the Gemini API.
const DEFAULT_OPENROUTER_MODEL = "google/gemini-3.8-flash";
const DEFAULT_OPENROUTER_ENDPOINT = "https://openrouter.ai/api/v1/chat/completions";
/** One saved OpenRouter connection = one key + endpoint + model bundle. */
interface OpenRouterConnection {
  id: string;
  apiKey: string;
  endpoint: string;
  model: string;
}
interface DraftOpenRouterConnection {
  /** Existing connection id while editing; null for a new connection. */
  id: string | null;
  apiKey: string;
  endpoint: string;
  model: string;
}
const MAX_OPENROUTER_CONNECTIONS = 20;
function makeConnectionId(): string {
  return `or_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}
/** Payload shape accepted by the server: one key + endpoint + model per entry. */
function serializeOpenRouterConnections(connections: OpenRouterConnection[]) {
  return connections
    .map((connection) => ({
      apiKey: connection.apiKey.trim(),
      endpoint: connection.endpoint.trim() || DEFAULT_OPENROUTER_ENDPOINT,
      model: connection.model.trim(),
    }))
    .filter((connection) => connection.apiKey && connection.model);
}

/** Fired whenever a save fails (quota full, private mode, blocked storage). */
const STORAGE_ERROR_EVENT = "odds-storage-error";

function reportStorageError(key: string, err: unknown) {
  console.warn(`Failed to save "${key}" to browser storage:`, err);
  try {
    window.dispatchEvent(new CustomEvent(STORAGE_ERROR_EVENT, { detail: { key } }));
  } catch {
    // No window (or CustomEvent) — the console warning is enough.
  }
}

function safeSetLocalStorage(key: string, value: string): boolean {
  // An immediate write supersedes any still-pending debounced value for the
  // same key, so a fresh scan result can never be overwritten by a keystroke
  // that was queued a few hundred milliseconds earlier.
  const pending = pendingStorageWrites.get(key);
  if (pending) {
    clearTimeout(pending.timer);
    pendingStorageWrites.delete(key);
  }
  try {
    localStorage.setItem(key, value);
    return true;
  } catch (err) {
    reportStorageError(key, err);
    return false;
  }
}

function safeSetSessionStorage(key: string, value: string): boolean {
  try {
    sessionStorage.setItem(key, value);
    return true;
  } catch (err) {
    reportStorageError(key, err);
    return false;
  }
}

function safeRemoveLocalStorage(key: string) {
  try {
    localStorage.removeItem(key);
  } catch (err) {
    reportStorageError(key, err);
  }
}

// Typing in a table cell used to stringify and write the whole sheet on every
// keystroke. Coalescing the writes keeps typing responsive on a phone.
const pendingStorageWrites = new Map<
  string,
  { timer: ReturnType<typeof setTimeout>; value: string }
>();

function scheduleLocalStorageWrite(key: string, value: string, delayMs = 400) {
  const existing = pendingStorageWrites.get(key);
  if (existing) clearTimeout(existing.timer);
  const timer = setTimeout(() => {
    pendingStorageWrites.delete(key);
    safeSetLocalStorage(key, value);
  }, delayMs);
  pendingStorageWrites.set(key, { timer, value });
}

function flushScheduledStorageWrites() {
  for (const [key, entry] of pendingStorageWrites) {
    clearTimeout(entry.timer);
    safeSetLocalStorage(key, entry.value);
  }
  pendingStorageWrites.clear();
}

if (typeof window !== "undefined") {
  // A pending debounce must not be lost when the tab is closed or refreshed.
  window.addEventListener("pagehide", flushScheduledStorageWrites);
}

/**
 * Every sheet column becomes a defined string. Fields the model skipped would
 * otherwise be `undefined` and render as an empty cell with no "-" fallback.
 * Printed sheets have no Over/Under columns; online screenshots do, and their
 * values are kept so the comparison view can match on them.
 */
function normalizeRows(rows: any): ScannedMatch[] {
  if (!Array.isArray(rows)) return [];
  return rows.map((r: any) => ({
    league: r?.league || "",
    time: r?.time || "",
    homeTeam: r?.homeTeam || "",
    awayTeam: r?.awayTeam || "",
    handicap: r?.handicap || "",
    homeOdds: r?.homeOdds || "",
    awayOdds: r?.awayOdds || "",
    homeHasArrow: isSet(r?.homeHasArrow),
    awayHasArrow: isSet(r?.awayHasArrow),
    arrowPicked: isSet(r?.arrowPicked) || isSet(r?.homeHasArrow) || isSet(r?.awayHasArrow),
    goalLine: r?.goalLine || "",
    goalDown: r?.goalDown || "",
    overOdds: r?.overOdds || "",
    underOdds: r?.underOdds || "",
    prevHandicap: r?.prevHandicap || "",
    prevAwayOdds: r?.prevAwayOdds || "",
    prevGoalLine: r?.prevGoalLine || "",
    prevGoalDown: r?.prevGoalDown || "",
    nameCheck: r?.nameCheck === "ok" || r?.nameCheck === "diff" ? r.nameCheck : "unchecked",
    nameAltHome: r?.nameAltHome || "",
    nameAltAway: r?.nameAltAway || "",
  }));
}

/**
 * The columns hold strings, so a flag written as the boolean `true` becomes the
 * text "true" and survives every copy of the row. `""` / `undefined` / `false`
 * all mean "no".
 */
function isSet(v: unknown): boolean {
  return v === true || v === "true" || v === "1";
}

/**
 * The time column stays a plain clock like the printed sheet ("6:00 PM",
 * "12:15"), never the bulky `ပွဲချိန် : 13-12-2026 6:00 PM` line an online site
 * prints. Any date fragment is dropped and the clock is kept as-is.
 */
function localTimeOnly(raw?: string): string {
  const value = (raw || "").trim();
  if (!value) return "";
  // Strip a "ပွဲချိန် :" label, but never a clock such as "12:15".
  const withoutLabel = value.replace(/^[^:\d]*:\s*/, "").trim() || value;
  // Drop d-m-Y / Y-m-d date fragments; "12:15" is untouched (colons, not dashes).
  const dateLike = /\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}/g;
  const clock = withoutLabel.replace(dateLike, " ").replace(/\s+/g, " ").trim();
  return clock || withoutLabel;
}

const MAX_BATCH_IMAGES = 5;

function rowCompletenessScore(r: ScannedMatch): number {
  return [
    r.league,
    r.time,
    r.handicap,
    r.homeOdds,
    r.awayOdds,
    r.goalLine,
    r.goalDown,
    r.overOdds,
    r.underOdds,
  ].filter((v) => String(v || "").trim().length > 0).length;
}

/** Merges rows from multiple screenshots in order while deduplicating overlaps. */
function mergeScannedBatches(batches: ScannedMatch[][]): ScannedMatch[] {
  const merged: ScannedMatch[] = [];
  const indexByKey = new Map<string, number>();

  for (const batch of batches) {
    for (const row of batch) {
      const home = normalizeTeamKey(row.homeTeam).toLowerCase();
      const away = normalizeTeamKey(row.awayTeam).toLowerCase();
      if (!home && !away) continue;
      const clock = localTimeOnly(row.time).toLowerCase();
      const pairKey = `${home}::${away}`;
      const timedKey = clock ? `${pairKey}::${clock}` : pairKey;
      const existingIdx =
        indexByKey.get(timedKey) ??
        (!clock ? indexByKey.get(pairKey) : undefined) ??
        (clock && indexByKey.has(pairKey) ? indexByKey.get(pairKey) : undefined);

      if (existingIdx !== undefined) {
        const prev = merged[existingIdx];
        const preferNext = rowCompletenessScore(row) > rowCompletenessScore(prev);
        const primary = preferNext ? row : prev;
        const secondary = preferNext ? prev : row;
        merged[existingIdx] = {
          ...secondary,
          ...primary,
          league: primary.league || secondary.league || "",
          time: primary.time || secondary.time || "",
          handicap: primary.handicap || secondary.handicap || "",
          homeOdds: primary.homeOdds || secondary.homeOdds || "",
          awayOdds: primary.awayOdds || secondary.awayOdds || "",
          goalLine: primary.goalLine || secondary.goalLine || "",
          goalDown: primary.goalDown || secondary.goalDown || "",
          overOdds: primary.overOdds || secondary.overOdds || "",
          underOdds: primary.underOdds || secondary.underOdds || "",
          homeHasArrow: Boolean(primary.homeHasArrow || (!primary.awayHasArrow && secondary.homeHasArrow)),
          awayHasArrow: Boolean(primary.awayHasArrow || (!primary.homeHasArrow && secondary.awayHasArrow)),
          arrowPicked: Boolean(primary.arrowPicked || secondary.arrowPicked),
        };
        indexByKey.set(timedKey, existingIdx);
        indexByKey.set(pairKey, existingIdx);
      } else {
        const nextIdx = merged.length;
        merged.push(row);
        indexByKey.set(timedKey, nextIdx);
        if (!indexByKey.has(pairKey)) indexByKey.set(pairKey, nextIdx);
      }
    }
  }
  return merged;
}

function escapeCsvCell(value: unknown): string {
  const str = String(value ?? "").replace(/\r?\n/g, " ");
  return `"${str.replace(/"/g, '""')}"`;
}

function downloadBlobFile(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

interface WaterBadgeInfo {
  label: string;
  value: string;
  sub?: string;
  tone: "online" | "local" | "flip" | "even";
}

function resolveWaterBadges(m: MatchComparison, language: "mm" | "en"): WaterBadgeInfo[] {
  if (m.status === "UNMATCHED_ONLINE") return [];
  const badges: WaterBadgeInfo[] = [];

  const bodyGap = typeof m.bodyGapWater === "number" ? m.bodyGapWater : null;
  let bodySide = m.bodyAdvantageSide ?? null;
  let bodyPct = typeof m.bodyAdvantagePct === "number" ? m.bodyAdvantagePct : bodyGap !== null ? Math.round(Math.abs(bodyGap)) : null;

  if (!bodySide && bodyGap !== null) {
    if (bodyGap === 0) {
      bodySide = "even";
    } else if (/flipped|အပေါ်အသင်းပြောင်း/i.test(m.discrepancyNote || "")) {
      bodySide = "flip";
    } else {
      const localAwayFav = Boolean(m.local?.awayOdds?.trim() && !m.local?.handicap?.trim());
      const onlineEasier = localAwayFav ? bodyGap > 0 : bodyGap < 0;
      bodySide = onlineEasier ? "online" : "local";
    }
  }

  if (bodySide && bodyPct !== null) {
    if (bodySide === "flip") {
      badges.push({
        label: language === "mm" ? "Body · အပေါ်ပြောင်း" : "Body · Flip",
        value: `Δ${bodyPct}%`,
        tone: "flip",
      });
    } else if (bodySide === "even" || bodyPct === 0) {
      badges.push({ label: "Body", value: "0%", tone: "even" });
    } else if (bodySide === "online") {
      badges.push({
        label: "Body · Online",
        value: `+${bodyPct}%`,
        sub: `Local -${bodyPct}%`,
        tone: "online",
      });
    } else {
      badges.push({
        label: "Body · Local",
        value: `+${bodyPct}%`,
        sub: `Online -${bodyPct}%`,
        tone: "local",
      });
    }
  }

  const goalGap = typeof m.goalGapWater === "number" ? m.goalGapWater : null;
  let goalSide = m.goalAdvantageSide ?? null;
  let goalPct = typeof m.goalAdvantagePct === "number" ? m.goalAdvantagePct : goalGap !== null ? Math.round(Math.abs(goalGap)) : null;

  if (!goalSide && goalGap !== null) {
    goalSide = goalGap === 0 ? "even" : goalGap < 0 ? "online" : "local";
  }

  if (goalSide && goalPct !== null) {
    if (goalSide === "even" || goalPct === 0) {
      badges.push({ label: "Goal", value: "0%", tone: "even" });
    } else if (goalSide === "online") {
      badges.push({
        label: "Goal · Online",
        value: `+${goalPct}%`,
        sub: `Local -${goalPct}%`,
        tone: "online",
      });
    } else {
      badges.push({
        label: "Goal · Local",
        value: `+${goalPct}%`,
        sub: `Online -${goalPct}%`,
        tone: "local",
      });
    }
  }

  return badges;
}

/**
 * One saved team name. The sheet and the betting site spell teams slightly
 * differently, so the user curates a canonical list once; later scans reuse it
 * instead of guessing.
 */
type TeamName = {
  /** The canonical spelling every future scan is corrected to. */
  name: string;
  /** Every spelling seen for this team (canonical one included). */
  aliases: string[];
};

/**
 * Team names belong to a league, because the same name can mean different
 * things across competitions. `league` is the league header exactly as it is
 * printed on the sheet ("Italy Serie A", "UEFA ယူရိုပါလိဂ်", …).
 */
type LeagueTeamNames = {
  league: string;
  /** Other spellings a scan may print for this league ("Serie A"). */
  leagueAliases?: string[];
  teams: TeamName[];
};

type TeamNameSuggestion = { name: string; burmese: string; aliases: string[] };

function seasonLabel(startYear: number): string {
  const nextYear = String((startYear + 1) % 100).padStart(2, "0");
  return `${startYear}/${nextYear}`;
}

const CURRENT_SEASON_START = new Date().getFullYear();
/**
 * Two completed seasons stay selectable for historical rosters, then the
 * season in progress and ten more ahead. A competition that has already
 * published next season's clubs (or a user planning ahead) can pick it
 * without typing a label by hand.
 */
const TEAM_SEASON_OPTIONS = Array.from({ length: 13 }, (_, offset) =>
  seasonLabel(CURRENT_SEASON_START + offset - 2)
);
/** The season in progress is the useful default; "two years ago" is not. */
const DEFAULT_TEAM_SEASON = seasonLabel(CURRENT_SEASON_START);

/**
 * Server-side registry state, mirrored into localStorage so a reload can draw
 * the last known list before `/api/team-names` answers.
 */
type RegistryMeta = {
  sha: string;
  updatedAt: string;
  source: "file" | "bundled";
  stale: boolean;
  warnings: string[];
  errors: string[];
  /** When THIS browser last received the registry (`""` = never). */
  syncedAt: string;
};

const EMPTY_REGISTRY_META: RegistryMeta = {
  sha: "",
  updatedAt: "",
  source: "file",
  stale: false,
  warnings: [],
  errors: [],
  syncedAt: "",
};

/** Old editable list; read once so existing names are not lost, then removed. */
const TEAM_NAMES_KEY = "odds_team_names_v2";
/** Registry snapshot from `/api/team-names`; replaces the editable v2 list. */
const TEAM_NAMES_CACHE_KEY = "odds_team_names_cache_v3";
/** Remembers whether the Team Names page was last left in list or grid view. */
const TEAM_VIEW_KEY = "odds_team_view_mode";
const SETTINGS_KEY = "odds_app_settings";
/**
 * First-paint theme. Read once before React mounts so a saved light theme
 * renders light immediately instead of painting one dark frame and swapping.
 * `index.html` repeats this read inline to cover the gap before JS loads.
 */
function readInitialTheme(): "dark" | "light" {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed?.theme === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
}
/** HMAC-signed, one-use unlock tokens for sheet writes (`apps-script` mode). */
const TEAM_UNLOCK_KEY = "odds_team_sheet_unlock_v1";
/** Remembers whether approved saves ask for the secret key or an unlock token. */
const TEAM_SAVE_MODE_KEY = "odds_team_save_mode";
/** Optional client-side Apps Script Web App URL when not configured on server. */
const TEAM_WEB_APP_URL_KEY = "odds_team_sheet_web_app_url";
/** Optional remembered Google Sheet URL/ID (access tokens stay strictly in memory). */
const GOOGLE_SPREADSHEET_REF_KEY = "odds_google_spreadsheet_ref";
/** API keys live apart from the rest of the settings so they can default to
 *  session-only storage instead of plaintext localStorage. */
const SETTINGS_SECRETS_KEY = "odds_app_secrets";

/**
 * API keys may be pasted one per line, or comma separated. Splitting here
 * keeps the "N keys" badge and the saved value consistent with what the
 * server parses, and drops duplicates before they can spend quota twice.
 */
function splitApiKeys(value: string): string[] {
  const seen = new Set<string>();
  const keys: string[] = [];
  for (const part of String(value || "").split(/[\s,;]+/)) {
    const key = part.trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    keys.push(key);
  }
  return keys;
}

/** Never render a usable key: keep a short prefix and the last four chars. */
function maskApiKey(key: string): string {
  if (key.length <= 10) return "•".repeat(Math.max(key.length, 8));
  return `${key.slice(0, 6)}••••••${key.slice(-4)}`;
}
/** "1" when the desktop navigation drawer is collapsed to its icon rail. */
const SIDEBAR_COLLAPSED_KEY = "odds_sidebar_collapsed";

/**
 * Read an API response as JSON without blowing up on a non-JSON body.
 *
 * A serverless platform answers a crashed or mistimed function with an
 * HTML page — "A server error has occurred…" — and a proxy or the CDN can
 * do the same. Calling `res.json()` on that yields the useless
 * `Unexpected token 'A', "A server e"… is not valid JSON`, which hides the
 * real fault. This returns null instead so the caller can fall back to a
 * plain-text message with the status code attached.
 */
async function readJson(res: Response): Promise<{ data: any | null; raw: string }> {
  const raw = await res.text();
  if (!raw) return { data: null, raw };
  try {
    return { data: JSON.parse(raw), raw };
  } catch {
    return { data: null, raw };
  }
}

/**
 * Turn any scan / connection error into one readable line for the error banner.
 * Network failures (the request never reached Google or OpenRouter) get one
 * plain sentence — no raw Node codes, no doubled "try again", no model label.
 */
function friendlyErrorText(message: string): string {
  const text = String(message || "").trim();
  if (!text) return "";
  // A stray "✕" prefix would double up with the banner's own icon.
  const clean = text.replace(/^[✕✗]\s*/, "");
  const lines = Array.from(
    new Set(
      clean
        .split(/\r?\n+/)
        .map((line) => line.replace(/\s+/g, " ").trim())
        .filter(Boolean)
    )
  );
  const body = lines.join(" ");

  const isNetwork =
    /Could not reach|fetch failed|ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|UND_ERR_|socket hang up|network error/i.test(
      body
    );
  if (isNetwork) {
    if (/timed out|timeout|UND_ERR_CONNECT_TIMEOUT|ETIMEDOUT/i.test(body)) {
      return "Internet ချိတ်ဆက်မှု နှေးနေပါသည် — အင်တာနက် သို့မဟုတ် VPN ကိုစစ်ပြီး ထပ်စမ်းပါ။";
    }
    if (/DNS|ENOTFOUND|EAI_AGAIN|resolve/i.test(body)) {
      return "အင်တာနက် ချိတ်ဆက်မှု မရပါ — DNS သို့မဟုတ် VPN ကိုစစ်ပြီး ထပ်စမ်းပါ။";
    }
    if (/refused|reset|blocked|firewall|proxy|certificate|TLS|SSL/i.test(body)) {
      return "ချိတ်ဆက်မှုကို ပိတ်ထားပါသည် — Proxy၊ VPN သို့မဟုတ် Antivirus ကိုစစ်ပါ။";
    }
    return "AI ဆာဗာကို မချိတ်ဆက်နိုင်ပါ — အင်တာနက်ကိုစစ်ပြီး ထပ်စမ်းပါ။";
  }
  return lines.length > 1 ? lines.join(" · ") : clean;
}

/**
 * The provider/model label under the error banner says what the user has
 * selected, not which service failed. Showing "Gemini" for a generic network
 * error looked like Google was the culprit — keep it only when it adds context.
 */
function providerLabelForError(message: string, apiProvider: string, model: string): string {
  if (!message) return "";
  if (/Could not reach|fetch failed|ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|UND_ERR_|network/i.test(message)) {
    return "";
  }
  if (/OpenRouter/i.test(message)) return "";
  if (apiProvider === "openrouter") {
    return `OpenRouter · ${model || ""}`.trim();
  }
  return "Gemini";
}

/** A message worth showing the user when the body was not JSON. */
function describeBadResponse(res: Response, raw: string): string {
  const plain = raw
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const hint =
    res.status === 404
      ? "API route not found — the deployment may be missing its serverless function."
      : res.status === 413
      ? "The request was too large for the serverless size limit."
      : res.status === 504
      ? "The function timed out before the AI replied."
      : `HTTP ${res.status} ${res.statusText}`;
  return plain ? `${hint} — ${plain.slice(0, 200)}` : hint;
}

/**
 * Trim + collapse inner whitespace so "လာဇီယို  " matches "လာဇီယို".
 * NFC first: Myanmar text typed on different keyboards can store the same
 * letters in a different code-point order (စတမ်း vs စတမ္း, ာ vs ါ), and
 * zero-width spaces sneak in from copy/paste. Both would defeat an exact
 * match against the saved team list.
 */
function normalizeTeamKey(raw?: string): string {
  return (raw || "")
    .normalize("NFC")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Case-insensitive key: Latin team names may differ only in capitalisation. */
function teamKey(raw?: string): string {
  return normalizeTeamKey(raw).toLocaleLowerCase();
}

/** League headers are matched the same forgiving way as team names. */
function leagueKey(raw?: string): string {
  return teamKey(raw);
}

/**
 * Looks a scanned name up in the saved list. Only EXACT (whitespace/case
 * insensitive) matches are corrected — near matches are shown untouched so the
 * user decides, never the app.
 */
function resolveTeamName(raw: string, teams: TeamName[]): string {
  // This is fed hand-edited values (a pasted cell, an OCR line), so anything
  // that is not an array of objects is skipped rather than indexed blindly:
  // "Cannot read properties of undefined (reading '<team>')" means a string.
  const list = Array.isArray(teams) ? teams : [];
  const key = teamKey(raw);
  if (!key) return raw;
  for (const team of list) {
    if (!team || typeof team.name !== "string") continue;
    const aliases = Array.isArray(team.aliases) ? team.aliases : [];
    if (teamKey(team.name) === key) return team.name;
    if (aliases.some((alias) => teamKey(String(alias)) === key)) return team.name;
  }
  return raw;
}

/**
 * Normalises a registry snapshot from either the API or the localStorage
 * cache. Anything malformed is dropped rather than guessed at, so a bad cache
 * can never inject a half-parsed name into scan correction.
 */
function normalizeRegistryGroups(raw: unknown): LeagueTeamNames[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((group: any) => group && typeof group.league === "string" && group.league.trim())
    .map((group: any) => ({
      league: normalizeTeamKey(group.league),
      leagueAliases: Array.isArray(group.leagueAliases)
        ? group.leagueAliases.map((alias: any) => normalizeTeamKey(String(alias))).filter(Boolean)
        : [],
      teams: Array.isArray(group.teams)
        ? group.teams
            .filter((team: any) => team && typeof team.name === "string" && team.name.trim())
            .map((team: any) => ({
              name: normalizeTeamKey(team.name),
              aliases: Array.isArray(team.aliases)
                ? team.aliases.map((alias: any) => normalizeTeamKey(String(alias))).filter(Boolean)
                : [],
            }))
        : [],
    }))
    .filter((group) => group.league);
}

/** Reads a cached meta object defensively — a corrupt field resets to empty. */
function normalizeRegistryMeta(raw: unknown): RegistryMeta {
  const meta = raw && typeof raw === "object" ? (raw as any) : {};
  const list = (value: unknown) =>
    Array.isArray(value) ? value.map((item) => String(item)).filter(Boolean) : [];
  return {
    sha: typeof meta.sha === "string" ? meta.sha : "",
    updatedAt: typeof meta.updatedAt === "string" ? meta.updatedAt : "",
    source: meta.source === "bundled" ? "bundled" : "file",
    stale: Boolean(meta.stale),
    warnings: list(meta.warnings),
    errors: list(meta.errors),
    syncedAt: typeof meta.syncedAt === "string" ? meta.syncedAt : "",
  };
}

/** Local timestamp for "last synced"; an invalid saved value shows a dash. */
function formatSyncTime(value: string): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
}

/**
 * A scan prints either the registry's league name or one of its aliases
 * ("Serie A" for "Italy Serie A"). Both must open the same team list.
 */
function leagueMatchesGroup(league: string, group: LeagueTeamNames): boolean {
  const key = leagueKey(league);
  if (leagueKey(group.league) === key) return true;
  return (group.leagueAliases || []).some((alias) => leagueKey(alias) === key);
}

/**
 * Returns the registry entry a scanned name matches, or null. The missing-team
 * report uses this to tell "known spelling" apart from "never seen before".
 */
function findRegistryTeam(
  raw: string,
  league: string,
  groups: LeagueTeamNames[]
): TeamName | null {
  const group = groups.find((candidate) => leagueMatchesGroup(league, candidate));
  if (!group) return null;
  const key = teamKey(raw);
  if (!key) return null;
  for (const team of group.teams) {
    if (teamKey(team.name) === key) return team;
    if (team.aliases.some((alias) => teamKey(alias) === key)) return team;
  }
  return null;
}

/**
 * Resolves a team within its own league only. A name saved under another
 * league never leaks in, and a league with no list leaves the row as scanned.
 */
function resolveTeamNameInLeague(raw: string, league: string, groups: LeagueTeamNames[]): string {
  const list = Array.isArray(groups) ? groups : [];
  const group = list.find((candidate) => candidate && leagueMatchesGroup(league, candidate));
  if (!group) return raw;
  return resolveTeamName(raw, group.teams);
}

/**
 * The List ⇄ Grid switch, and what is deliberately not in it.
 *
 * Three approaches were tried and each was rejected: a staggered
 * keyframe wave, a FLIP, and a View Transition. All three shared a flaw
 * that no amount of tuning fixed — a row is 975px and a tile is 322px,
 * so anything that interpolates between the two layouts has to invent
 * positions for every card mid-flight, and it reads as cards crossing or
 * scrambling rather than as one movement.
 *
 * So the layout now commits instantly and only the contents fade. There
 * is no measured geometry, no animation of width or position, and
 * therefore nothing that can be caught half-way. `fade-swap` remounts
 * the list on each view change so the fade restarts.
 */

/**
 * One registry team, drawn read-only. Editing happens in data/team-names.txt,
 * then the validated JSON registry is regenerated and deployed.
 */
function TeamDisplay(props: {
  team: TeamName;
  index: number;
  league: string;
  isLight: boolean;
  language: "mm" | "en";
  view: "list" | "grid";
  showLeague: boolean;
}) {
  const { team, index, isLight, view, language } = props;
  const grid = view === "grid";

  return (
    <div
      className={`rounded-xl border ${
        grid ? "flex flex-col gap-1.5 p-2.5 sm:p-3" : "flex flex-wrap items-center gap-1.5 px-3 py-2"
      } ${isLight ? "border-slate-200 bg-white" : "border-slate-800 bg-slate-950/60"}`}
    >
      <div className={`flex items-center gap-2 min-w-0 ${grid ? "" : "flex-1"}`}>
        <span
          className={`shrink-0 text-right text-xs font-mono tabular-nums ${
            grid ? "w-5" : "w-6"
          } ${isLight ? "text-slate-400" : "text-slate-500"}`}
        >
          {index + 1}
        </span>
        <span
          className={`min-w-0 text-sm leading-snug break-words ${
            isLight ? "text-slate-900" : "text-slate-100"
          }`}
        >
          {team.name}
        </span>
        {grid && props.showLeague && (
          <span
            className={`shrink-0 text-[10px] px-1.5 py-0.5 rounded ${
              isLight ? "bg-slate-100 text-slate-600" : "bg-slate-800 text-slate-400"
            }`}
          >
            {props.league}
          </span>
        )}
      </div>

      {team.aliases.length > 0 && (
        <div className={`flex flex-wrap items-center gap-1 ${grid ? "mt-auto w-full" : ""}`}>
          {team.aliases.map((alias) => (
            <span
              key={alias}
              title={language === "mm" ? "data/team-names.txt မှ ပြင်ရန်" : "Edit data/team-names.txt"}
              className={`text-[11px] leading-tight px-2 py-[3px] rounded-full ${
                isLight
                  ? "bg-slate-100 text-slate-600 border border-slate-200"
                  : "bg-amber-500/15 text-warn"
              }`}
            >
              {alias}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Inline "+ alias" control used by the AI draft list.
 *
 * The draft is a plain array in App state, so this component only owns the
 * one-line input that is being typed: pressing Enter or the tick commits the
 * trimmed value upwards, and Escape closes it again. Nothing is added twice
 * or against the team's own name — the server rejects those later, and a
 * rejected save is a worse way to discover the mistake.
 */
function DraftAliasAdder(props: {
  isLight: boolean;
  language: "mm" | "en";
  /** The team's own spellings; an alias identical to one of them is ignored. */
  taken: string[];
  onAdd: (alias: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  const commit = () => {
    const value = normalizeTeamKey(draft);
    setDraft("");
    if (!value) {
      setOpen(false);
      return;
    }
    if (props.taken.some((existing) => teamKey(existing) === teamKey(value))) return;
    props.onAdd(value);
    // Stay open: adding “မန်ယူ” is usually followed by “ယူနိုက်တက်”.
    inputRef.current?.focus();
  };

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={`inline-flex min-h-11 md:min-h-0 items-center gap-0.5 rounded-full border border-dashed px-2.5 py-1 md:px-2 md:py-0.5 text-[11px] font-medium transition ${
          props.isLight
            ? "border-slate-300 text-slate-500 hover:border-amber-400 hover:text-warn"
            : "border-slate-700 text-slate-400 hover:border-amber-500/60 hover:text-warn"
        }`}
      >
        <Plus className="w-3 h-3" />
        {props.language === "mm" ? "အမည်ထည့်" : "Alias"}
      </button>
    );
  }

  return (
    <span className="inline-flex items-center gap-1">
      <input
        ref={inputRef}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commit();
          } else if (event.key === "Escape") {
            setDraft("");
            setOpen(false);
          }
        }}
        maxLength={120}
        placeholder={props.language === "mm" ? "မန်ယူ" : "Man Utd"}
        aria-label={props.language === "mm" ? "အခြားအမည် ထည့်ရန်" : "Add another name"}
        className={`w-32 md:w-28 min-h-11 md:min-h-0 rounded-full px-2.5 py-1 md:px-2 md:py-0.5 text-xs border outline-none focus:ring-1 focus:ring-emerald-400 ${
          props.isLight
            ? "bg-white border-slate-300 text-slate-900 placeholder:text-slate-400"
            : "bg-slate-950 border-slate-700 text-slate-100 placeholder:text-slate-600"
        }`}
      />
      <button
        type="button"
        onClick={commit}
        aria-label={props.language === "mm" ? "အမည် ထည့်မည်" : "Add name"}
        className={`inline-flex h-11 w-11 md:h-auto md:w-auto items-center justify-center ${"text-good hover:text-good"}`}
      >
        <Check className="w-3.5 h-3.5" />
      </button>
      <button
        type="button"
        onClick={() => { setDraft(""); setOpen(false); }}
        aria-label={props.language === "mm" ? "မထည့်တော့ပါ" : "Cancel"}
        className={`inline-flex h-11 w-11 md:h-auto md:w-auto items-center justify-center ${props.isLight ? "text-slate-400 hover:text-slate-600" : "text-slate-500 hover:text-slate-300"}`}
      >
        <X className="w-3.5 h-3.5" />
      </button>
    </span>
  );
}

/**
 * Static UI strings. Kept at module scope so a render never rebuilds the
 * dictionary — `t()` used to allocate ~50 objects on every call, dozens of
 * times per render.
 */
const TRANSLATIONS: { [k: string]: { mm: string; en: string } } = {
  appName: { mm: "ဘော်လုံးပွဲ ကြေးတိုက်စနစ်", en: "Football Odds Matcher" },
  appSub: { mm: "သပ်ရပ်သော ကြေးစာရွက် ဇယားစနစ်", en: "Clean Odds Sheet System" },
  dash: { mm: "ပင်မ", en: "Dashboard" },
  scan: { mm: "စကန်ရလဒ်", en: "Scan Result" },
  compare: { mm: "တိုက်စစ်ဇယား", en: "Comparison" },
  history: { mm: "မှတ်တမ်း", en: "History" },
  settings: { mm: "ဆက်တင်", en: "Settings" },

  localTitle: { mm: "၁။ Local ကြေးစာရွက် (Baseline)", en: "1. Local Odds Sheet (Baseline)" },
  localSub: { mm: "အဓိက အတည်ပြုမည့် မူရင်းကြေးစာရွက်", en: "Primary reference baseline sheet" },
  localUploadPrompt: { mm: "Local ပုံ သို့မဟုတ် Screenshot တင်ရန် (Click သို့မဟုတ် Ctrl+V)", en: "Upload Local image or paste (Ctrl+V)" },
  localTextPlaceholder: { mm: "သို့မဟုတ် Local ကြေးစာသား/မှတ်စုများ ရိုက်ထည့်ပါ...", en: "Or type local odds notes..." },
  scanLocalBtn: { mm: "Local ကြေး သီးသန့် Scan ဖတ်မည်", en: "Scan Local Sheet Only" },

  onlineTitle: { mm: "၂။ Online Website ကြေးစာရွက်", en: "2. Online Website Odds Sheet" },
  onlineSub: { mm: "တိုက်စစ်မည့် အင်တာနက်ဝဘ်ဆိုက် SS", en: "Website screenshot to compare" },
  onlineUploadPrompt: { mm: "Online Website SS တင်ရန် (Click သို့မဟုတ် Ctrl+V)", en: "Upload Online SS or paste (Ctrl+V)" },
  onlineTextPlaceholder: { mm: "သို့မဟုတ် Online ကြေးစာသား/မှတ်စုများ ရိုက်ထည့်ပါ...", en: "Or type online odds notes..." },
  scanOnlineBtn: { mm: "Online ကြေး သီးသန့် Scan ဖတ်မည်", en: "Scan Online Sheet Only" },

  scanBothBtn: { mm: "စာရွက်နှစ်ခုလုံး ပူးတွဲ Scan ဖတ်မည် (Scan Both)", en: "Scan Both Sheets Simultaneously" },

  // Corner badges. Both are a single line of the same type size, so neither
  // card grows taller than the other; the header keeps clear of them.
  localBadge: { mm: "Local Baseline (အတည်)", en: "LOCAL BASELINE" },
  onlineBadge: { mm: "Online Website", en: "ONLINE WEBSITE" },

  editMode: { mm: "Edit Mode (ပြင်ရန်)", en: "Edit Mode" },
  viewMode: { mm: "View Mode (ကြည့်ရန်)", en: "View Mode" },
  compareVerifiedBtn: { mm: "ဤစစ်ဆေးပြီးသား ဒေတာများကို တိုက်စစ်မည်", en: "Compare Verified Data" },
  backToScan: { mm: "Scan ဇယားသို့ ပြန်သွားရန်", en: "Back to Scan" },
  clearHistory: { mm: "မှတ်တမ်းအားလုံး ဖျက်မည်", en: "Clear All History" },
  noHistory: { mm: "သိမ်းဆည်းထားသော မှတ်တမ်း မရှိသေးပါ။", en: "No saved history records." },
  viewTable: { mm: "ဇယားကြည့်ရန်", en: "View Table" },

  apiProviderLabel: { mm: "AI API Provider ရွေးချယ်ရန်", en: "Select AI API Provider" },
  customApiKeyLabel: { mm: "Custom API Key ထည့်သွင်းရန်", en: "Custom API Key" },
  languageLabel: { mm: "ဘာသာစကား (Language)", en: "Language" },
  themeLabel: { mm: "အရောင်အသွေး (Theme Mode)", en: "Theme Mode" },
  scanModeLabel: { mm: "Scan မြန်နှုန်း (Scan Speed)", en: "Scan Speed" },
  scanModeFast: { mm: "မြန်ဆန်စွာ", en: "Fast" },
  scanModeBalanced: { mm: "မျှတစွာ", en: "Balanced" },
  scanModeAccurate: { mm: "တိကျစွာ", en: "Accurate" },
  scanModeHelp: {
    mm: "မြန်ဆန်စွာ = ပုံအရွယ်အစား ချုံ့ပြီး ၁ ကြိမ်တည်း အမြန်ဖတ်သည် (အမြန်ဆုံး)။ မျှတစွာ = အသင်းအမည် ၂ ထပ် စစ်ဆေးမှုကို တပြိုင်နက်တည်း လုပ်ဆောင်သည် (အကြံပြုထားသည်)။ တိကျစွာ = အမြင့်ဆုံး ကြည်လင်မှုနှင့် နက်နဲသော တွေးခေါ်မှုဖြင့် ဖတ်သည် (ပုံမှုန်လျှင် သင့်တော်သည်)။",
    en: "Fast = compact image + single pass, quickest. Balanced = parallel 2-pass name check (recommended). Accurate = full resolution + deeper reasoning, best for blurry sheets.",
  },
  baselineSave: { mm: "မူလကြေး သိမ်းမည်", en: "Save Baseline" },
  baselineSaved: {
    mm: "မူလကြေးအဖြစ် သိမ်းဆည်းပြီးပါပြီ။ ယခု ပြန်စကန်ပါ။",
    en: "Current prices saved as baseline. Now re-scan.",
  },
  baselineHelp: {
    mm: "ပြန်စကန်မည့်အဆင့်တွင် ဤခလုတ်ကို နှိပ်ပြီးမှ ပြန်စကန်ပါ။ ကြေးပြောင်းသွားလျှင် မူလကြေးကို ခြစ်ပြပြီး အသစ်ကို အနီဖြင့် ပြပါမည်။",
    en: "Press before re-scanning. Changed prices then show the old price struck through and the new one in red.",
  },
  clearChanges: { mm: "အပြောင်းအလဲ ရှင်းမည်", en: "Clear Changes" },
  changedRows: { mm: "ကြေးပြောင်းသည့် ပွဲစဉ်", en: "changed fixtures" },
  noChange: { mm: "မပြောင်းလဲပါ", en: "No changes" },
};

interface ConfirmRequest {
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel: string;
  tone?: "danger" | "primary";
  icon?: React.ReactNode;
  onConfirm: () => void;
}

function googleSignInErrorMessage(err: unknown, language: "mm" | "en"): string {
  const code = String((err as { code?: string } | null)?.code || "");
  const message = String((err as { message?: string } | null)?.message || "");
  if (code === "auth/popup-closed-by-user") {
    return language === "mm"
      ? "Google Sign-In ဝင်းဒိုးကို ပိတ်လိုက်ပါသည်။"
      : "Google Sign-In window was closed.";
  }
  if (code === "auth/popup-blocked") {
    return language === "mm"
      ? "Browser မှ Popup ကို ပိတ်ထားပါသည်။ Popup ခွင့်ပြုပြီး ထပ်စမ်းပါ။"
      : "Popup was blocked by your browser. Please allow popups and try again.";
  }
  if (code === "auth/unauthorized-domain") {
    const host = typeof window !== "undefined" ? window.location.hostname : "";
    return language === "mm"
      ? `ဤ Domain (${host}) ကို Firebase Authentication ၏ Authorized domains ထဲတွင် မထည့်ရသေးပါ။ Firebase Console > Authentication > Settings > Authorized domains တွင် ထည့်သွင်းပြီး ထပ်စမ်းပါ။`
      : `This domain (${host}) is not in Firebase Authorized domains. Add it under Firebase Console > Authentication > Settings > Authorized domains.`;
  }
  if (code === "auth/operation-not-allowed" || code === "auth/admin-restricted-operation") {
    return language === "mm"
      ? "Guest ဝင်ရောက်မှု မဖွင့်ရသေးပါ။ Firebase Console → Authentication → Sign-in method → Anonymous ကို Enable လုပ်ပြီး Save ပါ။"
      : "Guest sign-in is not enabled. In Firebase Console → Authentication → Sign-in method, enable Anonymous and Save.";
  }
  return (
    message ||
    (language === "mm" ? "Google Sign-In မအောင်မြင်ပါ။" : "Google Sign-In failed.")
  );
}

export default function App() {
  const [activeTab, setActiveTab] = useState<AppTab>("dashboard");
  const [confirmRequest, setConfirmRequest] = useState<ConfirmRequest | null>(null);
  const [scanSubTab, setScanSubTab] = useState<"local" | "online">("local");
  const [isEditMode, setIsEditMode] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  /** The scrolling column. The header hides on downward scroll inside it. */
  const scrollRef = useRef<HTMLDivElement>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [historyQuery, setHistoryQuery] = useState("");

  /** Desktop rail toggle; mobile keeps the full drawer. */
  const toggleSidebar = () => {
    const next = !sidebarCollapsed;
    setSidebarCollapsed(next);
    safeSetLocalStorage(SIDEBAR_COLLAPSED_KEY, next ? "1" : "0");
  };
  const [showReferenceImage, setShowReferenceImage] = useState(false);
  const [copiedSummary, setCopiedSummary] = useState(false);

  // Settings state (saved). Each provider keeps its own key so switching
  // between Gemini and OpenRouter never overwrites the other key.
  const [apiProvider, setApiProvider] = useState<"gemini" | "openrouter">("gemini");
  const [geminiApiKey, setGeminiApiKey] = useState("");
  /** Saved OpenRouter connections (key + endpoint + model). Requests rotate
   *  across them in this order and skip a failed connection automatically. */
  const [openRouterConnections, setOpenRouterConnections] = useState<OpenRouterConnection[]>([]);
  /** Keys stay in sessionStorage by default; persisting them on disk is an
   *  explicit opt-in because any script on the page can read localStorage. */
  const [rememberApiKey, setRememberApiKey] = useState(false);
  const [language, setLanguage] = useState<"mm" | "en">("mm");
  const languageRef = useRef(language);
  useEffect(() => {
    languageRef.current = language;
  }, [language]);
  const [theme, setTheme] = useState<"dark" | "light">(readInitialTheme);
  // Scan speed preset: "fast" leads with the lite models, "balanced" is the
  // default mix, "accurate" spends thinking tokens on hard-to-read photos.
  const [scanMode, setScanMode] = useState<"fast" | "balanced" | "accurate">("balanced");

  // Settings draft state (for OK / Cancel editing in Settings tab)
  const [draftApiProvider, setDraftApiProvider] = useState<"gemini" | "openrouter">("gemini");
  const [draftGeminiApiKey, setDraftGeminiApiKey] = useState("");
  const [draftRememberApiKey, setDraftRememberApiKey] = useState(false);
  /** The OpenRouter connection currently being added or edited in Settings. */
  const [connectionForm, setConnectionForm] = useState<DraftOpenRouterConnection | null>(null);
  const [showApiKey, setShowApiKey] = useState(false);
  const [settingsSavedMsg, setSettingsSavedMsg] = useState<string | null>(null);
  /** One timer for the saved-chip, so a second save cannot be cleared early by
   *  the first save's timeout. */
  const settingsSavedTimer = useRef<number | null>(null);
  const showSettingsSaved = (message: string) => {
    if (settingsSavedTimer.current !== null) {
      window.clearTimeout(settingsSavedTimer.current);
    }
    setSettingsSavedMsg(message);
    settingsSavedTimer.current = window.setTimeout(() => {
      setSettingsSavedMsg(null);
      settingsSavedTimer.current = null;
    }, 2500);
  };
  const [testLoading, setTestLoading] = useState(false);
  const [openRouterModels, setOpenRouterModels] = useState<{ id: string; name: string; vision: boolean }[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  /** The loaded list stays in memory after a save, but the picker collapses so
   *  the green "saved" message is visible and the edit feels finished. */
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [modelSearch, setModelSearch] = useState("");
  const [modelVisionOnly, setModelVisionOnly] = useState(false);
  const filteredOpenRouterModels = useMemo(() => {
    const q = modelSearch.trim().toLowerCase();
    return openRouterModels.filter((m) => {
      if (modelVisionOnly && !m.vision) return false;
      if (!q) return true;
      return m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q);
    });
  }, [openRouterModels, modelSearch, modelVisionOnly]);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    message: string;
    keys?: Array<{ index: number; ok: boolean; message: string; model?: string }>;
  } | null>(null);

  // Input state (images kept in memory only so localStorage never overflows)
  const [localImages, setLocalImages] = useState<string[]>([]);
  const [onlineImages, setOnlineImages] = useState<string[]>([]);
  const localImage = localImages[0] ?? null;
  const onlineImage = onlineImages[0] ?? null;
  const [refImageIdx, setRefImageIdx] = useState(0);
  const [localBatchStatus, setLocalBatchStatus] = useState<{ current: number; total: number } | null>(null);
  const [onlineBatchStatus, setOnlineBatchStatus] = useState<{ current: number; total: number } | null>(null);
  const localMoreInputRef = useRef<HTMLInputElement | null>(null);
  const onlineMoreInputRef = useRef<HTMLInputElement | null>(null);
  const historyImportRef = useRef<HTMLInputElement | null>(null);
  const [localText, setLocalText] = useState("");
  const [onlineText, setOnlineText] = useState("");

  // Editable Scanned Data State
  const [localScanned, setLocalScanned] = useState<ScannedMatch[]>([]);
  const [onlineScanned, setOnlineScanned] = useState<ScannedMatch[]>([]);
  // Last scan diagnostics per sheet ("Read by Cloud Vision OCR" label + errors).
  const [scanDebugByType, setScanDebugByType] = useState<{ local: any; online: any }>(() => {
    const read = (sheet: "local" | "online") => {
      try {
        return JSON.parse(localStorage.getItem(`odds_scan_debug_${sheet}`) || "null");
      } catch {
        return null;
      }
    };
    return { local: read("local"), online: read("online") };
  });

  const [loadingLocal, setLoadingLocal] = useState(false);
  const [loadingOnline, setLoadingOnline] = useState(false);
  const [loadingBoth, setLoadingBoth] = useState(false);
  const [compareLoading, setCompareLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [result, setResult] = useState<ComparisonResult | null>(null);
  const [comparisonFilter, setComparisonFilter] = useState<"all" | "discrepancy" | "matched">("all");
  const [history, setHistory] = useState<SavedHistoryItem[]>([]);
  /** Curated team spellings, grouped per league. Reused by every scan. */
  const [leagueTeams, setLeagueTeams] = useState<LeagueTeamNames[]>([]);
  /** Mirror of `leagueTeams` for handlers that must compute the next list
   *  outside a state updater (updaters must stay pure). */
  const leagueTeamsRef = useRef<LeagueTeamNames[]>([]);
  useEffect(() => {
    leagueTeamsRef.current = leagueTeams;
  }, [leagueTeams]);
  const [registryMeta, setRegistryMeta] = useState<RegistryMeta>(EMPTY_REGISTRY_META);
  const [registryLoading, setRegistryLoading] = useState(false);
  const [registryError, setRegistryError] = useState<string | null>(null);
  const [copiedMissing, setCopiedMissing] = useState(false);
  const [teamListLeague, setTeamListLeague] = useState("");
  const [teamSuggestionsLeague, setTeamSuggestionsLeague] = useState("");
  const [teamListSeason, setTeamListSeason] = useState(DEFAULT_TEAM_SEASON);
  const [teamSeasonMenuOpen, setTeamSeasonMenuOpen] = useState(false);
  const [teamSuggestionsSeason, setTeamSuggestionsSeason] = useState("");
  const [teamSuggestions, setTeamSuggestions] = useState<TeamNameSuggestion[]>([]);
  const [teamGenerationLoading, setTeamGenerationLoading] = useState(false);
  const [teamGenerationError, setTeamGenerationError] = useState<string | null>(null);
  const [teamProviderInfo, setTeamProviderInfo] = useState<{ defaultProvider: "gemini" | "openrouter"; serverOpenRouterConfigured: boolean } | null>(null);
  const [teamSaveDialogOpen, setTeamSaveDialogOpen] = useState(false);
  /**
   * How an approved save identifies itself:
   *  - "auto": the browser has nothing to supply. The server writes with its
   *            own token (TEAM_SHEETS_WRITE_TOKEN="auto", or a literal token it
   *            holds), so the dialog only asks for a confirmation. The site is
   *            already behind a login; a second password is just noise.
   *  - "key":  type the private TEAM_SHEETS_WRITE_TOKEN (shared secret).
   *  - "open": this browser remembers an unlock token that Apps Script issued
   *            once; the route redeems it instead of the secret.
   * The server reported mode decides; localStorage only remembers the choice.
   */
  const [teamSaveMode, setTeamSaveMode] = useState<"auto" | "key" | "open" | null>(null);
  const [sheetWebAppConfigured, setSheetWebAppConfigured] = useState(true);
  const [teamWebAppUrl, setTeamWebAppUrl] = useState(() => {
    try {
      return localStorage.getItem(TEAM_WEB_APP_URL_KEY) || "";
    } catch {
      return "";
    }
  });
  const [copiedSheetCsv, setCopiedSheetCsv] = useState(false);
  // Until the server answers, assume it writes for us: showing a key prompt
  // for a moment and then hiding it is worse than showing it late.
  const effectiveTeamSaveMode = teamSaveMode ?? "auto";
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await apiFetch("/api/sheet-status", { headers: { Accept: "application/json" }, cache: "no-store" });
        const data: any = await res.json();
        if (cancelled || !res.ok || data?.ok !== true) return;
        const hasUrl = typeof data.hasWebAppUrl === "boolean" ? data.hasWebAppUrl : Boolean(data.connected);
        setSheetWebAppConfigured(hasUrl);
        const serverMode = data.saveMode === "auto" ? "auto" : data.saveMode === "key" ? "key" : "";
        let stored: string | null = null;
        try {
          stored = localStorage.getItem(TEAM_SAVE_MODE_KEY);
        } catch {
          stored = null;
        }
        // "auto" from the server is final. Otherwise let the user pick between
        // typing the key and redeeming an unlock, defaulting to "key" when not configured.
        setTeamSaveMode(serverMode === "auto" ? "auto" : stored === "open" || stored === "key" ? stored : "key");
      } catch {
        setSheetWebAppConfigured(false);
        setTeamSaveMode((current) => current ?? "key");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);
  const [teamUnlockToken, setTeamUnlockToken] = useState("");
  const [teamSaveToken, setTeamSaveToken] = useState("");
  const [teamSaveLoading, setTeamSaveLoading] = useState(false);
  const [teamSaveError, setTeamSaveError] = useState<string | null>(null);
  const [teamSaveMessage, setTeamSaveMessage] = useState<string | null>(null);
  const [teamSaveFocused, setTeamSaveFocused] = useState(false);
  const teamSaveFocusedRef = useRef(false);
  const [teamSheetSaveChannel, setTeamSheetSaveChannel] = useState<"google" | "apps_script">("google");
  // Restore the account synchronously from the persisted Google session so a
  // refresh never flashes the login screen on mobile. The profile survives
  // token expiry; only a missing token requires reconnecting Sheets.
  const [googleAuthUser, setGoogleAuthUser] = useState<GoogleAccountProfile | null>(() => {
    const storedProfile = getStoredGoogleProfile();
    if (storedProfile) return storedProfile;
    return getGoogleSheetsAccessToken() ? { displayName: null, email: null, photoURL: null } : null;
  });
  const [googleAccessToken, setGoogleAccessToken] = useState<string | null>(() => getGoogleSheetsAccessToken());
  const [isCheckingAuth, setIsCheckingAuth] = useState(
    () => !getStoredGoogleProfile() && !getGoogleSheetsAccessToken()
  );
  const [needsAuth, setNeedsAuth] = useState(() => !getGoogleSheetsAccessToken());
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [googleAuthLoading, setGoogleAuthLoading] = useState(false);
  const [creatingGoogleSheet, setCreatingGoogleSheet] = useState(false);
  const [googleSpreadsheetRef, setGoogleSpreadsheetRef] = useState(() => {
    try {
      return localStorage.getItem(GOOGLE_SPREADSHEET_REF_KEY) || "";
    } catch {
      return "";
    }
  });
  const [lastSavedSheetUrl, setLastSavedSheetUrl] = useState<string | null>(null);
  useEffect(() => {
    const unsubscribe = initGoogleSheetsAuth(
      (user, token) => {
        setGoogleAuthUser(user);
        setGoogleAccessToken(token);
        setNeedsAuth(false);
        setIsCheckingAuth(false);
      },
      (user) => {
        setGoogleAuthUser(user);
        setGoogleAccessToken(null);
        setNeedsAuth(true);
        setIsCheckingAuth(false);
      },
      (error) => {
        const msg = googleSignInErrorMessage(error, languageRef.current);
        setTeamSaveError(msg);
        setAuthNotice(msg);
        setNeedsAuth(true);
        setIsCheckingAuth(false);
      }
    );
    return () => {
      unsubscribe();
    };
  }, []);
  // Any API that answers 401 means the Firebase session the server checks is
  // gone (signed out elsewhere, token revoked, storage cleared). Drop the
  // cached ID token and return to the sign-in screen instead of leaving each
  // panel to fail on its own.
  useEffect(() => {
    setApiAuthFailureHandler(() => {
      clearFirebaseIdToken();
      setGoogleAuthUser(null);
      setNeedsAuth(true);
    });
    return () => setApiAuthFailureHandler(null);
  }, []);
  // The Google access token outlives a refresh (persisted in googleSheetsAuth),
  // but still expires after about an hour. Clear it when that happens: the
  // signed-in user stays inside the app, and only the Google Sheets save
  // panel asks them to reconnect. The account stays signed in until the user
  // explicitly signs out.
  useEffect(() => {
    if (!googleAccessToken) return;
    const expiresAt = getGoogleSheetsTokenExpiresAt();
    if (!expiresAt) {
      clearGoogleSheetsAccessToken();
      setGoogleAccessToken(null);
      setNeedsAuth(true);
      return;
    }
    const timer = window.setTimeout(() => {
      clearGoogleSheetsAccessToken();
      setGoogleAccessToken(null);
      setNeedsAuth(true);
    }, Math.max(0, expiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [googleAccessToken]);
  // An unlock issued earlier keeps approved saves working from this browser.
  useEffect(() => {
    try {
      const stored = localStorage.getItem(TEAM_UNLOCK_KEY);
      if (stored) setTeamUnlockToken(stored);
    } catch {}
  }, []);
  /** Which league section is open; "" = collapsed list of leagues. */
  const [activeTeamLeague, setActiveTeamLeague] = useState<string>("");
  /** How the team list is drawn: a single column of rows, or a tile grid.
   *  Restored from the last session, so a refresh does not undo the choice. */
  const [teamViewMode, setTeamViewMode] = useState<"list" | "grid">(() => {
    try {
      const saved = localStorage.getItem(TEAM_VIEW_KEY);
      return saved === "grid" ? "grid" : "list";
    } catch {
      return "list";
    }
  });
  /** Switches and remembers the view, so a refresh reopens the same way. */
  const changeTeamView = (mode: "list" | "grid") => {
    setTeamViewMode(mode);
    try {
      localStorage.setItem(TEAM_VIEW_KEY, mode);
    } catch {}
  };
  /** Free-text filter across every league, so a name can be found without
   *  opening each league in turn once the list grows past a few hundred. */
  const [teamSearch, setTeamSearch] = useState("");
  const [localProgress, setLocalProgress] = useState(0);
  const [onlineProgress, setOnlineProgress] = useState(0);
  const [bothProgress, setBothProgress] = useState(0);
  // Real elapsed time so a long scan looks like progress, not a hang.
  const [scanElapsed, setScanElapsed] = useState(0);
  const anyScanRunning = loadingLocal || loadingOnline || loadingBoth || compareLoading;

  useEffect(() => {
    if (!anyScanRunning) {
      setScanElapsed(0);
      return;
    }
    const startedAt = Date.now();
    setScanElapsed(0);
    const interval = setInterval(() => setScanElapsed(Math.floor((Date.now() - startedAt) / 1000)), 500);
    return () => clearInterval(interval);
  }, [anyScanRunning]);

  useEffect(() => {
    let interval: ReturnType<typeof setInterval> | undefined;
    if (loadingLocal) {
      setLocalProgress(15);
      interval = setInterval(() => {
        setLocalProgress((prev) => (prev >= 95 ? 95 : prev + 12));
      }, 200);
    } else {
      setLocalProgress(100);
      const timer = setTimeout(() => setLocalProgress(0), 300);
      return () => clearTimeout(timer);
    }
    return () => {
      if (interval) clearInterval(interval);
    };
  }, [loadingLocal]);

  useEffect(() => {
    let interval: ReturnType<typeof setInterval> | undefined;
    if (loadingOnline) {
      setOnlineProgress(15);
      interval = setInterval(() => {
        setOnlineProgress((prev) => (prev >= 95 ? 95 : prev + 12));
      }, 200);
    } else {
      setOnlineProgress(100);
      const timer = setTimeout(() => setOnlineProgress(0), 300);
      return () => clearTimeout(timer);
    }
    return () => {
      if (interval) clearInterval(interval);
    };
  }, [loadingOnline]);

  useEffect(() => {
    let interval: ReturnType<typeof setInterval> | undefined;
    if (loadingBoth) {
      setBothProgress(15);
      interval = setInterval(() => {
        setBothProgress((prev) => (prev >= 95 ? 95 : prev + 10));
      }, 250);
    } else {
      setBothProgress(100);
      const timer = setTimeout(() => setBothProgress(0), 300);
      return () => clearTimeout(timer);
    }
    return () => {
      if (interval) clearInterval(interval);
    };
  }, [loadingBoth]);

  useEffect(() => {
    // Clean up legacy oversized base64 image keys if present
    safeRemoveLocalStorage("odds_local_image");
    safeRemoveLocalStorage("odds_online_image");

    try {
      if (localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "1") setSidebarCollapsed(true);
    } catch {}

    const savedSettings = localStorage.getItem(SETTINGS_KEY);
    let parsedSettings: any = {};
    if (savedSettings) {
      try {
        parsedSettings = JSON.parse(savedSettings) || {};
      } catch (e) {
        console.error(e);
      }
    }

    const remember = parsedSettings.rememberApiKey === true;
    setRememberApiKey(remember);
    setDraftRememberApiKey(remember);

    // Read keys from the store that matches the "remember" choice. Older
    // builds wrote them into the settings blob itself; those are migrated to
    // the split store and stripped from localStorage below.
    let savedSecrets: any = {};
    try {
      const rawSecrets = remember
        ? localStorage.getItem(SETTINGS_SECRETS_KEY)
        : sessionStorage.getItem(SETTINGS_SECRETS_KEY);
      if (rawSecrets) savedSecrets = JSON.parse(rawSecrets);
    } catch (e) {
      console.error(e);
    }

    // Migrate the old single-key format to the per-provider keys. The legacy
    // `customApiKey` belonged to whichever provider was selected back then, so
    // only give it to Gemini when that was the provider.
    const legacyKey = typeof parsedSettings.customApiKey === "string" ? parsedSettings.customApiKey : "";
    const legacyGeminiKey = legacyKey && parsedSettings.apiProvider !== "openrouter" ? legacyKey : "";
    const savedGeminiKey =
      typeof savedSecrets.geminiApiKey === "string"
        ? savedSecrets.geminiApiKey
        : typeof parsedSettings.geminiApiKey === "string"
        ? parsedSettings.geminiApiKey
        : legacyGeminiKey;
    const legacyOpenRouterKey =
      typeof savedSecrets.openRouterApiKey === "string"
        ? savedSecrets.openRouterApiKey
        : typeof parsedSettings.openRouterApiKey === "string"
        ? parsedSettings.openRouterApiKey
        : "";

    // Saved OpenRouter connections: [{ id, apiKey, endpoint, model }]. Older
    // builds stored one key list plus a single endpoint/model; convert that
    // into one connection per key so nothing is lost on upgrade.
    const savedConnections: OpenRouterConnection[] = [];
    const rawConnections = Array.isArray(savedSecrets.openRouterConnections)
      ? savedSecrets.openRouterConnections
      : [];
    const savedKeyFingerprints = new Set<string>();
    for (const raw of rawConnections) {
      if (!raw || typeof raw !== "object") continue;
      const apiKey = typeof raw.apiKey === "string" ? raw.apiKey.trim() : "";
      const model = typeof raw.model === "string" ? raw.model.trim() : "";
      if (apiKey && savedKeyFingerprints.has(apiKey)) continue;
      if (apiKey) savedKeyFingerprints.add(apiKey);
      if (!apiKey || !model) continue;
      const endpoint =
        typeof raw.endpoint === "string" && raw.endpoint.trim()
          ? raw.endpoint.trim()
          : DEFAULT_OPENROUTER_ENDPOINT;
      savedConnections.push({
        id: typeof raw.id === "string" && raw.id ? raw.id : makeConnectionId(),
        apiKey,
        endpoint,
        model,
      });
      if (savedConnections.length >= MAX_OPENROUTER_CONNECTIONS) break;
    }
    if (savedConnections.length === 0 && legacyOpenRouterKey) {
      const endpoint =
        typeof parsedSettings.openRouterEndpoint === "string" && parsedSettings.openRouterEndpoint.trim()
          ? parsedSettings.openRouterEndpoint.trim()
          : DEFAULT_OPENROUTER_ENDPOINT;
      const model =
        typeof parsedSettings.openRouterModel === "string" && parsedSettings.openRouterModel.trim()
          ? parsedSettings.openRouterModel.trim()
          : DEFAULT_OPENROUTER_MODEL;
      for (const key of splitApiKeys(legacyOpenRouterKey)) {
        if (savedKeyFingerprints.has(key)) continue;
        savedKeyFingerprints.add(key);
        savedConnections.push({ id: makeConnectionId(), apiKey: key, endpoint, model });
        if (savedConnections.length >= MAX_OPENROUTER_CONNECTIONS) break;
      }
    }

    if (parsedSettings.apiProvider) {
      setApiProvider(parsedSettings.apiProvider);
      setDraftApiProvider(parsedSettings.apiProvider);
    }
    setGeminiApiKey(savedGeminiKey);
    setDraftGeminiApiKey(savedGeminiKey);
    setOpenRouterConnections(savedConnections);
    if (parsedSettings.language) setLanguage(parsedSettings.language);
    if (parsedSettings.theme) setTheme(parsedSettings.theme);
    if (parsedSettings.scanMode) setScanMode(parsedSettings.scanMode);

    if (savedGeminiKey || savedConnections.length > 0) {
      const secretPayload = JSON.stringify({
        geminiApiKey: savedGeminiKey,
        openRouterConnections: savedConnections,
      });
      if (remember) safeSetLocalStorage(SETTINGS_SECRETS_KEY, secretPayload);
      else safeSetSessionStorage(SETTINGS_SECRETS_KEY, secretPayload);
    }
    if (
      parsedSettings.geminiApiKey ||
      parsedSettings.openRouterApiKey ||
      parsedSettings.customApiKey ||
      parsedSettings.openRouterEndpoint ||
      parsedSettings.openRouterModel
    ) {
      const {
        geminiApiKey: _gemini,
        openRouterApiKey: _openRouter,
        customApiKey: _legacy,
        openRouterEndpoint: _legacyEndpoint,
        openRouterModel: _legacyModel,
        ...rest
      } = parsedSettings;
      safeSetLocalStorage(SETTINGS_KEY, JSON.stringify(rest));
    }

    const savedHistory = localStorage.getItem("odds_saved_history_tables_v3");
    if (savedHistory) {
      try {
        setHistory(JSON.parse(savedHistory));
      } catch (e) {
        console.error(e);
      }
    }

    // Registry: draw the last synced copy immediately, then let the sync effect
    // below replace it. The old editable list is read once so names collected
    // before this change are not lost, and it is moved into the new cache
    // before being deleted — an offline reload must still have the names.
    let cachedGroups: LeagueTeamNames[] = [];
    try {
      const rawCache = localStorage.getItem(TEAM_NAMES_CACHE_KEY);
      if (rawCache) {
        const parsed = JSON.parse(rawCache);
        cachedGroups = normalizeRegistryGroups(parsed?.leagues);
        setRegistryMeta(normalizeRegistryMeta(parsed?.meta));
      } else {
        const legacy = localStorage.getItem(TEAM_NAMES_KEY);
        if (legacy) {
          cachedGroups = normalizeRegistryGroups(JSON.parse(legacy));
          if (cachedGroups.length) {
            safeSetLocalStorage(
              TEAM_NAMES_CACHE_KEY,
              JSON.stringify({ meta: EMPTY_REGISTRY_META, leagues: cachedGroups })
            );
          }
          safeRemoveLocalStorage(TEAM_NAMES_KEY);
          if (cachedGroups.length) {
            setToastMsg(
              language === "mm"
                ? "အသင်းနာမည်စာရင်းအဟောင်းကို ပြန်ရရှိပါပြီ။ data/team-names.txt ထဲ ကူးထည့်ပြီး npm run teams:compile လုပ်ပါ။"
                : "Imported the old local team list. Copy it into data/team-names.txt, then rebuild and deploy."
            );
            setTimeout(() => setToastMsg(null), 4200);
          }
        }
      }
    } catch {
      // A corrupt cache is ignored; the sync below replaces it.
    }
    if (cachedGroups.length) {
      leagueTeamsRef.current = cachedGroups;
      setLeagueTeams(cachedGroups);
    }
    const savedLocalScanned = localStorage.getItem("odds_local_scanned");
    if (savedLocalScanned) {
      try {
        setLocalScanned(normalizeRows(JSON.parse(savedLocalScanned)));
      } catch {}
    }
    const savedOnlineScanned = localStorage.getItem("odds_online_scanned");
    if (savedOnlineScanned) {
      try {
        setOnlineScanned(normalizeRows(JSON.parse(savedOnlineScanned)));
      } catch {}
    }
    const savedLocalText = localStorage.getItem("odds_local_text");
    if (savedLocalText) setLocalText(savedLocalText);
    const savedOnlineText = localStorage.getItem("odds_online_text");
    if (savedOnlineText) setOnlineText(savedOnlineText);
  }, []);

  // A failed write used to be swallowed, so the UI could claim "saved" while
  // nothing was stored. Surface it instead.
  useEffect(() => {
    const onStorageError = () => {
      setToastMsg(
        language === "mm"
          ? "ဘရောက်ဇာ သိမ်းဆည်းနေရာ ပြည့်နေသဖြင့် ဒေတာ မသိမ်းနိုင်ပါ။"
          : "Browser storage is full — the change was not saved."
      );
      window.setTimeout(() => setToastMsg(null), 3200);
    };
    window.addEventListener(STORAGE_ERROR_EVENT, onStorageError);
    return () => window.removeEventListener(STORAGE_ERROR_EVENT, onStorageError);
  }, [language]);

  const persistSecrets = (
    geminiKey: string,
    connections: OpenRouterConnection[],
    remember: boolean
  ) => {
    const secretPayload = JSON.stringify({
      geminiApiKey: geminiKey,
      openRouterConnections: connections,
    });
    if (remember) {
      safeSetLocalStorage(SETTINGS_SECRETS_KEY, secretPayload);
      try {
        sessionStorage.removeItem(SETTINGS_SECRETS_KEY);
      } catch {}
    } else {
      safeSetSessionStorage(SETTINGS_SECRETS_KEY, secretPayload);
      safeRemoveLocalStorage(SETTINGS_SECRETS_KEY);
    }
  };

  const saveSettings = (
    newSettings: Partial<{
      apiProvider: "gemini" | "openrouter";
      geminiApiKey: string;
      openRouterConnections: OpenRouterConnection[];
      language: "mm" | "en";
      theme: "dark" | "light";
      scanMode: "fast" | "balanced" | "accurate";
      rememberApiKey: boolean;
    }>
  ) => {
    const updated = {
      apiProvider,
      geminiApiKey,
      openRouterConnections,
      language,
      theme,
      scanMode,
      rememberApiKey,
      ...newSettings,
    };
    if (newSettings.apiProvider !== undefined) setApiProvider(newSettings.apiProvider);
    if (newSettings.geminiApiKey !== undefined) setGeminiApiKey(newSettings.geminiApiKey);
    if (newSettings.openRouterConnections !== undefined) {
      setOpenRouterConnections(newSettings.openRouterConnections);
    }
    if (newSettings.language !== undefined) setLanguage(newSettings.language);
    if (newSettings.theme !== undefined) setTheme(newSettings.theme);
    if (newSettings.scanMode !== undefined) setScanMode(newSettings.scanMode);
    if (newSettings.rememberApiKey !== undefined) setRememberApiKey(newSettings.rememberApiKey);

    // Non-secret settings go to localStorage; keys and OpenRouter connections
    // go to sessionStorage unless the user explicitly asked to remember them.
    const {
      geminiApiKey: gemini,
      openRouterConnections: connections,
      ...publicSettings
    } = updated;
    safeSetLocalStorage(SETTINGS_KEY, JSON.stringify(publicSettings));
    persistSecrets(gemini, connections, updated.rememberApiKey);
  };

  /** OpenRouter connections save one at a time as soon as their form is
   *  submitted, so the list on screen is what the next request will use. */
  const persistOpenRouterConnections = (next: OpenRouterConnection[]) => {
    setOpenRouterConnections(next);
    persistSecrets(geminiApiKey, next, rememberApiKey);
  };

  const resetModelPicker = () => {
    setOpenRouterModels([]);
    setModelPickerOpen(false);
    setModelSearch("");
    setModelVisionOnly(false);
  };

  const openNewConnectionForm = () => {
    setConnectionForm({
      id: null,
      apiKey: "",
      endpoint: DEFAULT_OPENROUTER_ENDPOINT,
      model: "",
    });
    resetModelPicker();
    setTestResult(null);
  };

  const openEditConnectionForm = (connection: OpenRouterConnection) => {
    setConnectionForm({
      id: connection.id,
      apiKey: connection.apiKey,
      endpoint: connection.endpoint,
      model: connection.model,
    });
    resetModelPicker();
    setTestResult(null);
  };

  const closeConnectionForm = () => {
    setConnectionForm(null);
    resetModelPicker();
  };

  const updateConnectionForm = (patch: Partial<DraftOpenRouterConnection>) => {
    setConnectionForm((current) => (current ? { ...current, ...patch } : current));
    setTestResult(null);
  };

  /**
   * Validate and save the open connection form. Returns the full saved list
   * (so callers can pass it straight to saveSettings without a stale state
   * read) or null when validation failed.
   */
  const commitConnectionForm = (): OpenRouterConnection[] | null => {
    if (!connectionForm) return openRouterConnections;
    const apiKey = connectionForm.apiKey.trim();
    const endpoint = connectionForm.endpoint.trim() || DEFAULT_OPENROUTER_ENDPOINT;
    const model = connectionForm.model.trim();
    // An opened-but-empty form has nothing to save; leave it open so the
    // fields can still be filled, and only close it from the explicit Cancel.
    if (!apiKey && !model) {
      return openRouterConnections;
    }
    if (!apiKey) {
      setTestResult({
        ok: false,
        message: language === "mm" ? "Custom API Key ကို အရင်ထည့်ပါ။" : "Enter the Custom API Key first.",
      });
      return null;
    }
    if (!model) {
      setTestResult({
        ok: false,
        message:
          language === "mm"
            ? "Model စာရင်းဖတ်ပြီး model တစ်ခု ရွေးပါ (သို့မဟုတ် Model ID ရိုက်ထည့်ပါ)။"
            : "Load the model list and pick a model (or type a Model ID).",
      });
      return null;
    }
    try {
      const parsed = new URL(endpoint);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("protocol");
    } catch {
      setTestResult({
        ok: false,
        message:
          language === "mm"
            ? "Endpoint URL မမှန်ပါ။ http:// သို့မဟုတ် https:// ဖြင့် စပါ။"
            : "Invalid endpoint URL. Start with http:// or https://",
      });
      return null;
    }
    const duplicate = openRouterConnections.some(
      (connection) =>
        connection.id !== connectionForm.id &&
        connection.apiKey === apiKey &&
        connection.endpoint === endpoint &&
        connection.model === model
    );
    if (duplicate) {
      setTestResult({
        ok: false,
        message:
          language === "mm"
            ? "ဒီ Key + URL + Model ပေါင်းစပ်မှုကို သိမ်းထားပြီးဖြစ်ပါသည်။"
            : "This key + URL + model combination is already saved.",
      });
      return null;
    }
    if (!connectionForm.id && openRouterConnections.length >= MAX_OPENROUTER_CONNECTIONS) {
      setTestResult({
        ok: false,
        message:
          language === "mm"
            ? `Connection အများဆုံး ${MAX_OPENROUTER_CONNECTIONS} ခုသာ ထည့်နိုင်ပါသည်။`
            : `You can save up to ${MAX_OPENROUTER_CONNECTIONS} connections.`,
      });
      return null;
    }
    const next = connectionForm.id
      ? openRouterConnections.map((connection) =>
          connection.id === connectionForm.id
            ? { ...connection, apiKey, endpoint, model }
            : connection
        )
      : [...openRouterConnections, { id: makeConnectionId(), apiKey, endpoint, model }];
    persistOpenRouterConnections(next);
    setConnectionForm(null);
    resetModelPicker();
    return next;
  };

  const handleSaveConnection = () => {
    if (!connectionForm) return;
    const savedIndex = connectionForm.id
      ? openRouterConnections.findIndex((connection) => connection.id === connectionForm.id)
      : openRouterConnections.length;
    const next = commitConnectionForm();
    if (!next) return;
    setTestResult(null);
    showSettingsSaved(
      language === "mm"
        ? `Connection #${savedIndex + 1} ကို သိမ်းဆည်းပြီးပါပြီ။ "နောက်တစ်ခု ထပ်ထည့်ရန်" ကို နှိပ်ပါ။`
        : `Connection #${savedIndex + 1} saved. Click "Add another" to add the next one.`
    );
  };

  const handleRemoveConnection = (id: string) => {
    const next = openRouterConnections.filter((connection) => connection.id !== id);
    persistOpenRouterConnections(next);
    if (connectionForm?.id === id) {
      closeConnectionForm();
    }
    setTestResult(null);
    showSettingsSaved(
      language === "mm" ? "Connection ကို ဖျက်ပြီးပါပြီ။" : "Connection removed."
    );
  };

  const hasUnsavedApiChanges =
    draftApiProvider !== apiProvider ||
    draftGeminiApiKey !== geminiApiKey ||
    draftRememberApiKey !== rememberApiKey ||
    connectionForm !== null;

  const handleSaveApiSettings = () => {
    // If a connection form is still open, finish it first so nothing typed is
    // lost and the settings never point at an older list.
    const nextConnections = commitConnectionForm();
    if (!nextConnections) return;
    const cleanedGeminiKey = splitApiKeys(draftGeminiApiKey)[0] || "";
    saveSettings({
      apiProvider: draftApiProvider,
      geminiApiKey: cleanedGeminiKey,
      openRouterConnections: nextConnections,
      rememberApiKey: draftRememberApiKey,
    });
    setDraftGeminiApiKey(cleanedGeminiKey);
    closeConnectionForm();
    setTestResult(null);
    showSettingsSaved(
      language === "mm" ? "API ဆက်တင်ကို သိမ်းဆည်းပြီးပါပြီ။" : "API settings saved."
    );
  };

  const handleCancelApiSettings = () => {
    setDraftApiProvider(apiProvider);
    setDraftGeminiApiKey(geminiApiKey);
    setDraftRememberApiKey(rememberApiKey);
    closeConnectionForm();
    // Connections save one at a time as soon as their form is submitted; Cancel
    // only discards the half-filled form, so say so instead of claiming the
    // whole provider was rolled back.
    setTestResult(null);
    showSettingsSaved(
      language === "mm"
        ? connectionForm
          ? "မသိမ်းရသေးသော Connection ကို ပယ်ဖျက်ပြီးပါပြီ။"
          : "ပြင်ဆင်မှုကို ပယ်ဖျက်ပြီးပါပြီ။"
        : connectionForm
        ? "Unfinished connection discarded."
        : "Changes reverted."
    );
  };

  const handleLoadOpenRouterModels = async () => {
    if (!connectionForm) return;
    const apiKey = connectionForm.apiKey.trim();
    const endpoint = connectionForm.endpoint.trim() || DEFAULT_OPENROUTER_ENDPOINT;
    if (!apiKey) {
      setTestResult({
        ok: false,
        message:
          language === "mm"
            ? "Model စာရင်းဖတ်ရန် Custom API Key ကို အရင်ထည့်ပါ။"
            : "Enter the Custom API Key before loading models.",
      });
      return;
    }
    setModelsLoading(true);
    setTestResult(null);
    try {
      const response = await apiFetch("/api/list-models", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          customApiKey: apiKey,
          openRouterEndpoint: endpoint,
        }),
      });
      const { data, raw } = await readJson(response);
      if (!data) throw new Error(describeBadResponse(response, raw));
      if (!response.ok) throw new Error(data.error || "Model list ဖတ်မရပါ။");
      const models = Array.isArray(data.models) ? data.models : [];
      setOpenRouterModels(models);
      setModelPickerOpen(models.length > 0);
      if (models.length === 0) {
        setTestResult({
          ok: false,
          message: language === "mm" ? "ဒီ endpoint တွင် model မရှိပါ။" : "This endpoint returned no models.",
        });
      }
    } catch (err: any) {
      setOpenRouterModels([]);
      setModelPickerOpen(false);
      setTestResult({ ok: false, message: err.message || "Model list ဖတ်မရပါ။" });
    } finally {
      setModelsLoading(false);
    }
  };

  const handleTestConnection = async () => {
    setTestLoading(true);
    setTestResult(null);
    try {
      const payload =
        draftApiProvider === "openrouter"
          ? {
              apiProvider: "openrouter",
              openRouterEntries: serializeOpenRouterConnections(openRouterConnections),
            }
          : {
              apiProvider: "gemini",
              customApiKey: splitApiKeys(draftGeminiApiKey)[0] || "",
            };
      const response = await apiFetch("/api/test-connection", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const { data, raw } = await readJson(response);
      if (!data) throw new Error(describeBadResponse(response, raw));
      const keyResults = Array.isArray(data.keys) ? data.keys : undefined;
      if (!response.ok) {
        setTestResult({ ok: false, message: data.error || "Connection test failed.", keys: keyResults });
        return;
      }
      setTestResult({ ok: true, message: data.message || "Connection successful.", keys: keyResults });
    } catch (err: any) {
      setTestResult({ ok: false, message: err.message || "Connection test failed." });
    } finally {
      setTestLoading(false);
    }
  };

  const t = (key: string) =>
    TRANSLATIONS[key] ? TRANSLATIONS[key][language] || TRANSLATIONS[key].en : key;

  // Phone screenshots are often 3000px+ wide and several MB. Sending them raw
  // costs upload time and Gemini tiles them into thousands of image tokens.
  // Odds sheets are dense: the narrow "G ↓" column and the tiny team names get
  // unreadable below ~3000px, so keep more resolution than a plain photo needs.
  const MAX_SCAN_IMAGE_SIDE = 3072;
  // A tall portrait sheet must not be shrunk until its width falls apart: the
  // far-left G ↑ and far-right G ↓ numbers are the first thing to go. Keep at
  // least this much width even if that makes the image taller than the cap.
  const MIN_SCAN_IMAGE_WIDTH = 1600;
  // Vercel's serverless request body limit is 4.5 MB, and the image travels as
  // base64 inside JSON (+33%). Keep the encoded payload comfortably below it.
  const MAX_SCAN_IMAGE_BYTES = 2_200_000;
  // Cap canvas dimensions so extremely tall scrolling screenshots cannot stay
  // 1290x7000+ and trigger Vercel 413 payload errors or vision timeouts.
  const MAX_SCAN_CANVAS_SIDE = 4096;

  const optimizeScanImage = (file: File, mode: "fast" | "balanced" | "accurate" = scanMode): Promise<string> =>
    new Promise((resolve) => {
      const maxSide = mode === "fast" ? 2200 : MAX_SCAN_IMAGE_SIDE;
      const minWidth = mode === "fast" ? 1280 : MIN_SCAN_IMAGE_WIDTH;
      const initialQuality = mode === "fast" ? 0.78 : 0.85;
      const fallbackToOriginal = () => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(reader.result as string);
        reader.readAsDataURL(file);
      };

      if (!file.type.startsWith("image/")) {
        fallbackToOriginal();
        return;
      }

      const objectUrl = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const w = img.naturalWidth;
        const h = img.naturalHeight;
        const longestSide = Math.max(w, h);
        const needsResize = longestSide > maxSide;
        const needsReencode = needsResize || file.size > (mode === "fast" ? 900_000 : 1_500_000);
        if (!needsReencode) {
          URL.revokeObjectURL(objectUrl);
          fallbackToOriginal();
          return;
        }
        let scale = needsResize ? maxSide / longestSide : 1;
        // Never let a tall sheet narrow below the readable width, while keeping
        // the longest side capped at MAX_SCAN_CANVAS_SIDE for mobile uploads.
        if (w * scale < minWidth) {
          scale = Math.min(1, minWidth / w);
        }
        if (longestSide * scale > MAX_SCAN_CANVAS_SIDE) {
          scale = MAX_SCAN_CANVAS_SIDE / longestSide;
        }
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(w * scale);
        canvas.height = Math.round(h * scale);
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          URL.revokeObjectURL(objectUrl);
          fallbackToOriginal();
          return;
        }
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        URL.revokeObjectURL(objectUrl);
        // toDataURL encodes synchronously on the main thread (100–200ms of
        // frozen UI for a 3072px sheet). toBlob encodes off-thread, and the
        // FileReader turns the blob into the data URL the API expects.
        void (async () => {
          try {
            const encode = (quality: number) =>
              new Promise<string>((res, rej) => {
                canvas.toBlob(
                  (blob) => {
                    if (!blob) {
                      rej(new Error("Image encoding failed"));
                      return;
                    }
                    const reader = new FileReader();
                    reader.onloadend = () => res(String(reader.result || ""));
                    reader.onerror = () => rej(reader.error || new Error("Image read failed"));
                    reader.readAsDataURL(blob);
                  },
                  "image/jpeg",
                  quality
                );
              });

            let dataUrl = await encode(initialQuality);
            for (const q of [0.72, 0.62]) {
              if (dataUrl.length <= MAX_SCAN_IMAGE_BYTES) break;
              dataUrl = await encode(q);
            }
            if (!dataUrl) throw new Error("Empty image");
            resolve(dataUrl);
          } catch {
            fallbackToOriginal();
          }
        })();
      };
      img.onerror = () => {
        URL.revokeObjectURL(objectUrl);
        fallbackToOriginal();
      };
      img.src = objectUrl;
    });

  const applyScanImages = async (files: File[], type: "local" | "online") => {
    const imageFiles = files.filter((f) => f.type.startsWith("image/"));
    if (imageFiles.length === 0) return;
    const dataUrls = (await Promise.all(imageFiles.slice(0, MAX_BATCH_IMAGES).map((f) => optimizeScanImage(f)))).filter(Boolean);
    if (dataUrls.length === 0) return;
    let clipped = imageFiles.length > MAX_BATCH_IMAGES;
    if (type === "local") {
      setLocalImages((prev) => {
        const next = [...prev, ...dataUrls];
        if (next.length > MAX_BATCH_IMAGES) clipped = true;
        return next.slice(0, MAX_BATCH_IMAGES);
      });
    } else {
      setOnlineImages((prev) => {
        const next = [...prev, ...dataUrls];
        if (next.length > MAX_BATCH_IMAGES) clipped = true;
        return next.slice(0, MAX_BATCH_IMAGES);
      });
    }
    if (clipped) {
      setToastMsg(
        language === "mm"
          ? `တစ်ကြိမ်လျှင် အများဆုံး ${MAX_BATCH_IMAGES} ပုံအထိသာ တင်နိုင်ပါသည်။`
          : `Maximum ${MAX_BATCH_IMAGES} images per sheet.`
      );
      window.setTimeout(() => setToastMsg(null), 2600);
    }
  };

  const handleImageUpload = (e: React.ChangeEvent<HTMLInputElement>, type: "local" | "online") => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;
    void applyScanImages(files, type);
    e.target.value = "";
  };

  const handleImagePaste = (e: React.ClipboardEvent, type: "local" | "online") => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const pastedFiles: File[] = [];
    for (let i = 0; i < items.length; i++) {
      if (items[i].type.startsWith("image/")) {
        const file = items[i].getAsFile();
        if (file) pastedFiles.push(file);
      }
    }
    if (pastedFiles.length > 0) {
      e.preventDefault();
      void applyScanImages(pastedFiles, type);
    }
  };

  const downscaleDataUrlForMode = (
    dataUrl: string | null,
    mode: "fast" | "balanced" | "accurate",
    sheetType: "local" | "online" = "local"
  ): Promise<string | null> => {
    if (!dataUrl || !/^data:image\/[a-z0-9.+-]+;base64,/i.test(dataUrl)) {
      return Promise.resolve(dataUrl);
    }
    const maxSide = mode === "fast" ? 2000 : mode === "balanced" ? 2560 : 3072;
    const minWidth = mode === "fast" ? 1280 : mode === "balanced" ? 1500 : 1600;
    const quality = mode === "fast" ? 0.76 : mode === "balanced" ? 0.8 : 0.84;
    const targetBytes = mode === "fast" ? 750_000 : mode === "balanced" ? 1_400_000 : 2_000_000;
    // Small sheets / phone screenshots (e.g. 872×1440) are too small for the
    // vision model to read tiny Burmese club names. Upscaling before OCR gives
    // every name cell more image tokens; Fast mode skips it to stay quick.
    const minSide = mode === "fast" ? 0 : mode === "balanced" ? 2000 : 2400;

    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const w = img.naturalWidth;
        const h = img.naturalHeight;
        const longestSide = Math.max(w, h);
        const needsResize = longestSide > maxSide;
        const needsUpscale = minSide > 0 && longestSide < minSide;
        const shouldEnhance = sheetType === "local" && mode === "fast";
        if (!needsResize && !needsUpscale && !shouldEnhance && dataUrl.length <= targetBytes) {
          resolve(dataUrl);
          return;
        }
        let scale = needsResize
          ? maxSide / longestSide
          : needsUpscale
          ? Math.min(2.2, minSide / longestSide)
          : 1;
        if (w * scale < minWidth) {
          scale = Math.max(scale, minWidth / w);
        }
        if (longestSide * scale > MAX_SCAN_CANVAS_SIDE) {
          scale = MAX_SCAN_CANVAS_SIDE / longestSide;
        }
        const renderAndEncode = (drawScale: number, q: number) =>
          new Promise<string>((res, rej) => {
            const canvas = document.createElement("canvas");
            canvas.width = Math.max(1, Math.round(w * drawScale));
            canvas.height = Math.max(1, Math.round(h * drawScale));
            const ctx = canvas.getContext("2d");
            if (!ctx) {
              rej(new Error("Canvas unavailable"));
              return;
            }
            ctx.imageSmoothingQuality = "high";
            if ("filter" in ctx) {
              // Mild contrast boost makes faint Burmese glyphs, arrows, and minus signs
              // crisper for Step 1 OCR while preserving original colors on betting screens.
              ctx.filter = sheetType === "local" ? "contrast(1.16) saturate(1.04)" : "contrast(1.06)";
            }
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            canvas.toBlob(
              (blob) => {
                if (!blob) {
                  rej(new Error("Image encoding failed"));
                  return;
                }
                const reader = new FileReader();
                reader.onloadend = () => res(String(reader.result || ""));
                reader.onerror = () => rej(reader.error || new Error("Image read failed"));
                reader.readAsDataURL(blob);
              },
              "image/jpeg",
              q
            );
          });

        void (async () => {
          try {
            let best = await renderAndEncode(scale, quality);
            for (const q of [0.7, 0.6, 0.5]) {
              if (best.length <= MAX_SCAN_IMAGE_BYTES) break;
              const next = await renderAndEncode(scale, q);
              if (next && next.length < best.length) best = next;
            }
            // If a dense tall screenshot is still over the safe upload cap,
            // shrink dimensions once more rather than sending an oversized raw file.
            if (best.length > MAX_SCAN_IMAGE_BYTES) {
              const shrunk = await renderAndEncode(scale * 0.82, 0.6);
              if (shrunk && shrunk.length < best.length) best = shrunk;
            }
            const fitsCap = best && best.length <= MAX_SCAN_IMAGE_BYTES;
            resolve(
              best && (fitsCap ? shouldEnhance || needsUpscale || best.length < dataUrl.length : best.length < dataUrl.length)
                ? best
                : dataUrl
            );
          } catch {
            resolve(dataUrl);
          }
        })();
      };
      img.onerror = () => resolve(dataUrl);
      img.src = dataUrl;
    });
  };

  const executeScan = async (image: string | null, text: string, type: "local" | "online") => {
    const sendScanRequest = async (preparedImage: string | null, effectiveMode: "fast" | "balanced" | "accurate") => {
      const controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), 58_000);
      try {
        return await apiFetch("/api/scan-sheet", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            image: preparedImage,
            text,
            type,
            customApiKey: apiProvider === "openrouter" ? "" : geminiApiKey,
            apiProvider,
            ...(apiProvider === "openrouter"
              ? { openRouterEntries: serializeOpenRouterConnections(openRouterConnections) }
              : {}),
            scanMode: effectiveMode,
          }),
          signal: controller.signal,
        });
      } finally {
        window.clearTimeout(timeout);
      }
    };

    const isFetchDrop = (err: any) =>
      err?.name !== "AbortError" &&
      /failed to fetch|networkerror|load failed|network request failed/i.test(String(err?.message || err));

    const preparedImage = await downscaleDataUrlForMode(image, scanMode, type);
    let response: Response;
    try {
      response = await sendScanRequest(preparedImage, scanMode);
    } catch (err: any) {
      if (isFetchDrop(err) && image) {
        // One automatic retry with a smaller image & faster mode recovers from
        // proxy payload drops or idle mobile connection resets without user friction.
        try {
          const compactImage = await downscaleDataUrlForMode(image, "fast", type);
          response = await sendScanRequest(compactImage, scanMode === "accurate" ? "balanced" : scanMode);
        } catch (retryErr: any) {
          if (retryErr?.name === "AbortError") {
            throw new Error(
              language === "mm"
                ? "Scan ဖတ်ချိန် ကျော်သွားပါသည် — Fast သို့မဟုတ် Balanced mode ဖြင့် ထပ်စမ်းကြည့်ပါ။"
                : "Scan timed out — try Fast or Balanced mode."
            );
          }
          if (isFetchDrop(retryErr)) {
            throw new Error(
              language === "mm"
                ? "Server သို့ ချိတ်ဆက်မှု ပြတ်တောက်သွားပါသည် (ပုံဆိုဒ်ကြီးခြင်း သို့မဟုတ် လိုင်း/Server အချိန်ကြာခြင်းကြောင့်) — Fast သို့မဟုတ် Balanced mode ဖြင့် ထပ်စမ်းပါ။"
                : "Connection to server dropped (payload too large or slow response) — try Fast or Balanced mode."
            );
          }
          throw retryErr;
        }
      } else if (err?.name === "AbortError") {
        throw new Error(
          language === "mm"
            ? "Scan ဖတ်ချိန် ကျော်သွားပါသည် — Fast သို့မဟုတ် Balanced mode ဖြင့် ထပ်စမ်းကြည့်ပါ။"
            : "Scan timed out — try Fast or Balanced mode."
        );
      } else if (isFetchDrop(err)) {
        throw new Error(
          language === "mm"
            ? "Server သို့ ချိတ်ဆက်မှု ပြတ်တောက်သွားပါသည် — အင်တာနက်လိုင်းကို စစ်ပြီး ထပ်စမ်းကြည့်ပါ။"
            : "Connection to server dropped — check your connection and retry."
        );
      } else {
        throw err;
      }
    }
    const { data, raw } = await readJson(response);
    if (!data) throw new Error(describeBadResponse(response, raw));
    if (!response.ok) throw new Error(data.error || `Failed to scan ${type} sheet`);
    if (data.scanDebug) {
      console.info(`[scan ${type}] rows=${data.scanDebug.rows} G↑=${data.scanDebug.goalUpFilled} G↓=${data.scanDebug.goalDownFilled}`);
      try {
        localStorage.setItem(
          `odds_scan_debug_${type}`,
          JSON.stringify({ ...data.scanDebug, at: new Date().toISOString() })
        );
      } catch {}
      setScanDebugByType((prev) => ({ ...prev, [type]: data.scanDebug }));
      if (data.scanDebug.nameCheckRan) {
        console.info(
          `[scan ${type}] name check: ${data.scanDebug.nameCheckAgree} agree, ${data.scanDebug.nameCheckDiffer} differ`
        );
      }
      if (type === "local" && data.scanDebug.rows > 0 && data.scanDebug.goalDownFilled === 0) {
        console.warn(`[scan ${type}] the model returned no G ↓ values at all — check the sheet or retry the scan.`);
      }
      if (
        Number(data.scanDebug.expectedRows || 0) > Number(data.scanDebug.rows || 0) &&
        Number(data.scanDebug.rows || 0) > 0
      ) {
        console.warn(
          `[scan ${type}] ${data.scanDebug.rows}/${data.scanDebug.expectedRows} matches returned — rows are missing.`
        );
        setToastMsg(
          language === "mm"
            ? `${data.scanDebug.rows}/${data.scanDebug.expectedRows} ပွဲသာ ဖတ်ရပါသည် — ကျန်ပွဲများကို Edit Mode မှာ စစ်ပြီး ဖြည့်ပါ။`
            : `Read ${data.scanDebug.rows}/${data.scanDebug.expectedRows} matches — check the missing rows in Edit Mode.`
        );
        window.setTimeout(() => setToastMsg(null), 5200);
      }
    }
    // Every scan runs through the saved team names, so a spelling the user has
    // already corrected is never re-introduced by the model.
    return applySavedTeamNames(normalizeRows(data.scannedMatches));
  };

  const executeBatchScan = async (
    images: string[],
    text: string,
    type: "local" | "online",
    onProgress?: (current: number, total: number) => void
  ): Promise<ScannedMatch[]> => {
    if (images.length <= 1) {
      if (images.length === 1) onProgress?.(1, 1);
      return executeScan(images[0] ?? null, text, type);
    }
    const batches: ScannedMatch[][] = [];
    for (let i = 0; i < images.length; i++) {
      onProgress?.(i + 1, images.length);
      const batchRows = await executeScan(images[i], i === 0 ? text : "", type);
      batches.push(batchRows);
    }
    return applySavedTeamNames(mergeScannedBatches(batches));
  };

  const handleScanLocal = async () => {
    if (localImages.length === 0 && !localText.trim()) {
      setError(
        language === "mm"
          ? "ကျေးဇူးပြု၍ Local ကြေးစာရွက် (ပုံ သို့မဟုတ် စာသား) ထည့်သွင်းပါ။"
          : "Please provide Local odds sheet."
      );
      return;
    }
    setLoadingLocal(true);
    setLocalBatchStatus(localImages.length > 1 ? { current: 1, total: localImages.length } : null);
    setError(null);
    try {
      const matches = await executeBatchScan(localImages, localText, "local", (current, total) => {
        if (total > 1) setLocalBatchStatus({ current, total });
      });
      setLocalScanned(matches);
      safeSetLocalStorage("odds_local_scanned", JSON.stringify(matches));
      if (localText) safeSetLocalStorage("odds_local_text", localText);
      setScanSubTab("local");
      setRefImageIdx(0);
      setActiveTab("scan");
    } catch (err: any) {
      setError(err.message || "Local Scan error");
    } finally {
      setLoadingLocal(false);
      setLocalBatchStatus(null);
    }
  };

  const handleScanOnline = async () => {
    if (onlineImages.length === 0 && !onlineText.trim()) {
      setError(
        language === "mm"
          ? "ကျေးဇူးပြု၍ Online ကြေးစာရွက် (ပုံ သို့မဟုတ် စာသား) ထည့်သွင်းပါ။"
          : "Please provide Online odds sheet."
      );
      return;
    }
    setLoadingOnline(true);
    setOnlineBatchStatus(onlineImages.length > 1 ? { current: 1, total: onlineImages.length } : null);
    setError(null);
    try {
      const matches = await executeBatchScan(onlineImages, onlineText, "online", (current, total) => {
        if (total > 1) setOnlineBatchStatus({ current, total });
      });
      setOnlineScanned(matches);
      safeSetLocalStorage("odds_online_scanned", JSON.stringify(matches));
      if (onlineText) safeSetLocalStorage("odds_online_text", onlineText);
      setScanSubTab("online");
      setRefImageIdx(0);
      setActiveTab("scan");
    } catch (err: any) {
      setError(err.message || "Online Scan error");
    } finally {
      setLoadingOnline(false);
      setOnlineBatchStatus(null);
    }
  };

  const handleScanBoth = async () => {
    if ((localImages.length === 0 && !localText.trim()) || (onlineImages.length === 0 && !onlineText.trim())) {
      setError(
        language === "mm"
          ? "Scan Both အတွက် Local နှင့် Online စာရွက်နှစ်ခုလုံး ပူးတွဲတင်ပေးရန် လိုအပ်ပါသည်။"
          : "Scan Both requires both Local and Online sheets."
      );
      return;
    }
    setLoadingBoth(true);
    setLocalBatchStatus(localImages.length > 1 ? { current: 1, total: localImages.length } : null);
    setOnlineBatchStatus(onlineImages.length > 1 ? { current: 1, total: onlineImages.length } : null);
    setError(null);
    try {
      let localMatches: ScannedMatch[];
      let onlineMatches: ScannedMatch[];
      if (scanMode === "accurate") {
        // In Accurate mode, scan sequentially so both heavy vision requests
        // do not hit the same API key simultaneously and trigger 429/timeouts.
        localMatches = await executeBatchScan(localImages, localText, "local", (current, total) => {
          if (total > 1) setLocalBatchStatus({ current, total });
        });
        onlineMatches = await executeBatchScan(onlineImages, onlineText, "online", (current, total) => {
          if (total > 1) setOnlineBatchStatus({ current, total });
        });
      } else {
        [localMatches, onlineMatches] = await Promise.all([
          executeBatchScan(localImages, localText, "local", (current, total) => {
            if (total > 1) setLocalBatchStatus({ current, total });
          }),
          executeBatchScan(onlineImages, onlineText, "online", (current, total) => {
            if (total > 1) setOnlineBatchStatus({ current, total });
          }),
        ]);
      }

      setLocalScanned(localMatches);
      setOnlineScanned(onlineMatches);
      safeSetLocalStorage("odds_local_scanned", JSON.stringify(localMatches));
      safeSetLocalStorage("odds_online_scanned", JSON.stringify(onlineMatches));
      if (localText) safeSetLocalStorage("odds_local_text", localText);
      if (onlineText) safeSetLocalStorage("odds_online_text", onlineText);

      setScanSubTab("local");
      setRefImageIdx(0);
      setActiveTab("scan");
    } catch (err: any) {
      setError(err.message || "Scan Both error");
    } finally {
      setLoadingBoth(false);
      setLocalBatchStatus(null);
      setOnlineBatchStatus(null);
    }
  };

  const handleCompareScanned = async () => {
    if (localScanned.length === 0) {
      setError(
        language === "mm"
          ? "Local Scan ဒေတာ မရှိသေးပါ။ Local ကို အရင် Scan ဖတ်ပါ။"
          : "Please scan Local baseline first."
      );
      return;
    }
    if (onlineScanned.length === 0) {
      setError(
        language === "mm"
          ? "Online Scan ဒေတာ မရှိသေးပါ။ Online ကိုပါ Scan ဖတ်ပြီးမှ တိုက်စစ်ပါ။"
          : "Please scan Online website odds before comparing."
      );
      return;
    }
    setCompareLoading(true);
    setError(null);

    try {
      const response = await apiFetch("/api/compare-scanned", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          localScanned,
          onlineScanned,
          customApiKey: apiProvider === "openrouter" ? "" : geminiApiKey,
          apiProvider,
          ...(apiProvider === "openrouter"
            ? { openRouterEntries: serializeOpenRouterConnections(openRouterConnections) }
            : {}),
          language,
        }),
      });

      const { data, raw } = await readJson(response);
      if (!data) throw new Error(describeBadResponse(response, raw));
      if (!response.ok) throw new Error(data.error || "Failed to compare");

      setResult(data);
      setActiveTab("compare");

      const newHistoryItem: SavedHistoryItem = {
        id: Date.now().toString(),
        date: new Date().toLocaleString(),
        summary: data.summary || "တိုက်စစ်ပြီးစီးပါပြီ",
        count: data.matches?.length || 0,
        result: data,
        localScanned: [...localScanned],
        onlineScanned: [...onlineScanned],
      };
      const updatedHistory = [newHistoryItem, ...history.slice(0, 19)];
      setHistory(updatedHistory);
      safeSetLocalStorage("odds_saved_history_tables_v3", JSON.stringify(updatedHistory));
    } catch (err: any) {
      setError(err.message || "Comparison error");
    } finally {
      setCompareLoading(false);
    }
  };

  const handleMatchFieldChange = (
    subTab: "local" | "online",
    index: number,
    field: keyof ScannedMatch,
    value: string
  ) => {
    if (subTab === "local") {
      const updated = [...localScanned];
      updated[index] = { ...updated[index], [field]: value };
      // A manual name edit settles the "read twice, differs" flag.
      if (field === "homeTeam" || field === "awayTeam") {
        updated[index].nameCheck = "ok";
        updated[index].nameAltHome = "";
        updated[index].nameAltAway = "";
      }
      setLocalScanned(updated);
      scheduleLocalStorageWrite("odds_local_scanned", JSON.stringify(updated));
    } else {
      const updated = [...onlineScanned];
      updated[index] = { ...updated[index], [field]: value };
      setOnlineScanned(updated);
      scheduleLocalStorageWrite("odds_online_scanned", JSON.stringify(updated));
    }
  };

  /**
   * Toggles which team carries the "↑". Clicking the already-active side turns
   * the arrow off so the user has full manual control over Home / Away / None.
   */
  const handlePickArrow = (index: number, onAway: boolean) => {
    const apply = (list: ScannedMatch[]) =>
      list.map((row, i) => {
        if (i !== index) return row;
        const alreadyActive = isSet(row.arrowPicked) && Boolean(row.awayHasArrow) === onAway;
        if (alreadyActive) {
          return { ...row, homeHasArrow: false, awayHasArrow: false, arrowPicked: false };
        }
        return { ...row, homeHasArrow: !onAway, awayHasArrow: onAway, arrowPicked: true };
      });
    if (scanSubTab === "local") {
      const updated = apply(localScanned);
      setLocalScanned(updated);
      safeSetLocalStorage("odds_local_scanned", JSON.stringify(updated));
    } else {
      const updated = apply(onlineScanned);
      setOnlineScanned(updated);
      safeSetLocalStorage("odds_online_scanned", JSON.stringify(updated));
    }
  };

  /* ---------------------------------------------------------------- *
   * Team names, per league
   * ---------------------------------------------------------------- */

  const activeTeams = (groups: LeagueTeamNames[] = leagueTeams): TeamName[] => {
    const group = groups.find((g) => leagueKey(g.league) === leagueKey(activeTeamLeague));
    return group ? group.teams : [];
  };

  /**
   * Case-insensitive search across team names AND their aliases, plus the
   * league name. Myanmar has no case, so a plain lowercase compare is enough.
   * `searchHits` is how many entries matched — the caller uses it to tell
   * "no leagues at all" apart from "nothing matched this search".
   */
  const teamSearchText = teamSearch.trim().toLowerCase();
  const filteredLeagueGroups = (() => {
    const open = leagueTeams.filter((g) => leagueKey(g.league) === leagueKey(activeTeamLeague));
    const pool = activeTeamLeague ? open : leagueTeams;
    if (!teamSearchText) return pool.map((g) => ({ league: g.league, teams: g.teams }));
    return pool
      .map((g) => {
        const leagueMatched =
          g.league.toLowerCase().includes(teamSearchText) ||
          Boolean(g.leagueAliases?.some((alias) => alias.toLowerCase().includes(teamSearchText)));
        return {
          league: g.league,
          teams: leagueMatched
            ? g.teams
            : g.teams.filter(
                (team) =>
                  team.name.toLowerCase().includes(teamSearchText) ||
                  team.aliases.some((alias) => alias.toLowerCase().includes(teamSearchText))
              ),
        };
      })
      .filter((g) => g.teams.length > 0);
  })();
  const searchHitCount = filteredLeagueGroups.reduce((sum, g) => sum + g.teams.length, 0);

  /**
   * Rewrites scanned team names to the registry's spelling, inside each row's
   * own league. Names the registry does not know are left exactly as scanned —
   * the Missing Teams report lists them so they can be added to the text list.
   */
  const applySavedTeamNames = (list: ScannedMatch[]): ScannedMatch[] => {
    if (!leagueTeams.length) return list;
    return list.map((row) => {
      const league = row.league || "";
      if (!normalizeTeamKey(league) || !normalizeTeamKey(row.homeTeam || row.awayTeam)) return row;
      const homeTeam = resolveTeamNameInLeague(row.homeTeam, league, leagueTeams);
      const awayTeam = resolveTeamNameInLeague(row.awayTeam, league, leagueTeams);
      if (homeTeam === row.homeTeam && awayTeam === row.awayTeam) return row;
      return { ...row, homeTeam, awayTeam };
    });
  };

  /* ── Registry sync ───────────────────────────────────────────────────
   * data/team-names.txt is compiled into a validated JSON file before deploy.
   * This browser never writes a team name; it only pulls `GET /api/team-names`
   * and keeps the result as a cache for the next page load. */

  const syncTeamNames = async (manual = true) => {
    setRegistryLoading(true);
    setRegistryError(null);
    try {
      const res = await apiFetch("/api/team-names", {
        headers: { Accept: "application/json" },
        cache: "no-store",
      });
      const { data: parsedData, raw } = await readJson(res);
      const data: any = parsedData;
      if (!res.ok || !data || data.ok !== true) {
        // A 503 carries the validator's list, which is far more useful than
        // "HTTP 503". Anything else falls back to the generic description.
        const details =
          data && Array.isArray(data.errors) && data.errors.length
            ? data.errors.map((line: any) => String(line)).join("\n")
            : describeBadResponse(res, raw);
        throw new Error(details);
      }

      const groups = normalizeRegistryGroups(data.leagues);
      const nextMeta: RegistryMeta = {
        sha: typeof data.sha === "string" ? data.sha : "",
        updatedAt: typeof data.updatedAt === "string" ? data.updatedAt : "",
        source: data.source === "bundled" ? "bundled" : "file",
        stale: Boolean(data.stale),
        warnings: Array.isArray(data.warnings) ? data.warnings.map(String) : [],
        errors: Array.isArray(data.errors) ? data.errors.map(String) : [],
        syncedAt: new Date().toISOString(),
      };

      leagueTeamsRef.current = groups;
      setLeagueTeams(groups);
      setRegistryMeta(nextMeta);
      safeSetLocalStorage(TEAM_NAMES_CACHE_KEY, JSON.stringify({ meta: nextMeta, leagues: groups }));

      if (manual) {
        const teamCount = groups.reduce((sum, group) => sum + group.teams.length, 0);
        setToastMsg(
          nextMeta.stale
            ? language === "mm"
              ? "Registry ဖိုင် မှားနေသည် — နောက်ဆုံး မိတ္တူဟောင်းကို သုံးနေသည်"
              : "The registry file is broken — using the last good copy"
            : language === "mm"
            ? `Sync ပြီးပါပြီ — လိဂ် ${groups.length}၊ အသင်း ${teamCount}`
            : `Synced ${groups.length} league(s), ${teamCount} team(s)`
        );
        setTimeout(() => setToastMsg(null), nextMeta.stale ? 4200 : 2600);
      }
    } catch (err) {
      const message = err instanceof Error && err.message ? err.message : String(err);
      setRegistryError(message);
      if (manual) {
        setToastMsg(language === "mm" ? "Registry sync မအောင်မြင်ပါ" : "Registry sync failed");
        setTimeout(() => setToastMsg(null), 3000);
      }
    } finally {
      setRegistryLoading(false);
    }
  };

  // Refresh on start. The cached copy is already on screen, so a failure here
  // only changes the status line — it never empties the team list.
  useEffect(() => {
    void syncTeamNames(false);
    // Intentionally once: a language switch must not re-fetch the registry.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ── Missing teams ───────────────────────────────────────────────────
   * Every scanned spelling the registry cannot resolve is listed per league,
   * so the text file can be updated with a concrete to-do list. */

  type MissingTeamEntry = {
    league: string;
    /** false = the league itself is not in the registry yet. */
    leagueKnown: boolean;
    name: string;
    /** How many rows printed this spelling. */
    count: number;
  };

  const missingTeams = useMemo<MissingTeamEntry[]>(() => {
    const found = new Map<string, MissingTeamEntry>();
    [...localScanned, ...onlineScanned].forEach((row) => {
      const league = normalizeTeamKey(row.league);
      if (!league) return;
      // A scan often prints an alias ("Serie A"). Group under the registry's
      // canonical league so copied rows paste into the right Teams block
      // instead of creating a second, colliding league.
      const matchedLeague = leagueTeams.find((group) => leagueMatchesGroup(league, group));
      const canonicalLeague = matchedLeague ? matchedLeague.league : league;
      [row.homeTeam, row.awayTeam].forEach((raw) => {
        const name = normalizeTeamKey(raw);
        if (!name) return;
        if (findRegistryTeam(name, league, leagueTeams)) return;
        const key = `${teamKey(canonicalLeague)}|${teamKey(name)}`;
        const existing = found.get(key);
        if (existing) {
          existing.count += 1;
          return;
        }
        found.set(key, {
          league: canonicalLeague,
          leagueKnown: Boolean(matchedLeague),
          name,
          count: 1,
        });
      });
    });
    // Unknown leagues first: those are the biggest gap in the registry.
    return [...found.values()].sort(
      (a, b) =>
        Number(a.leagueKnown) - Number(b.leagueKnown) ||
        a.league.localeCompare(b.league) ||
        b.count - a.count ||
        a.name.localeCompare(b.name)
    );
  }, [localScanned, onlineScanned, leagueTeams]);

  const missingByLeague = useMemo(() => {
    const groups = new Map<string, { league: string; leagueKnown: boolean; teams: MissingTeamEntry[] }>();
    missingTeams.forEach((entry) => {
      const key = teamKey(entry.league);
      const existing = groups.get(key);
      if (existing) existing.teams.push(entry);
      else groups.set(key, { league: entry.league, leagueKnown: entry.leagueKnown, teams: [entry] });
    });
    return [...groups.values()];
  }, [missingTeams]);

  useEffect(() => {
    let active = true;
    apiFetch("/api/team-name-providers")
      .then((response) => (response.ok ? readJson(response) : null))
      .then((result: any) => {
        const data = result?.data;
        if (!active || !data?.ok) return;
        setTeamProviderInfo({
          defaultProvider: data.defaultProvider === "openrouter" ? "openrouter" : "gemini",
          serverOpenRouterConfigured: Boolean(data.serverOpenRouterConfigured),
        });
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const runGenerateTeamSuggestions = async (providerOverride?: "gemini" | "openrouter") => {
    const league = teamListLeague.trim();
    if (!league) {
      setTeamGenerationError(language === "mm" ? "လိဂ်အမည်ကို အရင်ဖြည့်ပါ။" : "Enter a league name first.");
      return;
    }
    // Honor the user's explicit OpenRouter selection (and custom OpenRouter key)
    // in Settings; only auto-switch to server OpenRouter when the user has not
    // provided their own Gemini key.
    const providerToUse =
      providerOverride ||
      (apiProvider === "openrouter"
        ? "openrouter"
        : teamProviderInfo?.serverOpenRouterConfigured && !geminiApiKey.trim()
          ? "openrouter"
          : apiProvider);
    const keyForProvider = providerToUse === "openrouter" ? "" : geminiApiKey.trim();
    setTeamGenerationLoading(true);
    setTeamGenerationError(null);
    setTeamSaveError(null);
    setTeamSaveMessage(null);
    try {
      // Stop before the browser or a proxy reports an opaque network error.
      // The server already answers inside this budget, so an empty timeout
      // here always becomes a readable message in the Team Names panel.
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 55_000);
      let response: Response;
      try {
        response = await apiFetch("/api/generate-team-names", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            league,
            season: teamListSeason.trim(),
            apiProvider: providerToUse,
            customApiKey: keyForProvider,
            ...(providerToUse === "openrouter"
              ? { openRouterEntries: serializeOpenRouterConnections(openRouterConnections) }
              : {}),
          }),
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timeout);
      }
      const { data, raw } = await readJson(response);
      if (!response.ok || !data) throw new Error(data?.error || describeBadResponse(response, raw));
      if (!Array.isArray(data.teams) || !data.teams.length) throw new Error(language === "mm" ? "AI မှ အသင်းစာရင်း မရရှိပါ။" : "The AI returned no teams.");
      const generatedLeague = String(data.league || league);
      setTeamListLeague(generatedLeague);
      setTeamSuggestionsLeague(generatedLeague);
      setTeamSuggestionsSeason(String(data.season || ""));
      setTeamSuggestions(data.teams.map((team: any) => ({
        name: String(team.name || ""),
        burmese: String(team.burmese || ""),
        aliases: Array.isArray(team.aliases)
          ? team.aliases.map(String).map(normalizeTeamKey).filter(Boolean)
          : String(team.aliases || "").split(/[;,]/).map(normalizeTeamKey).filter(Boolean),
      })));
    } catch (err: any) {
      if (err?.name === "AbortError") {
        setTeamGenerationError(
          language === "mm"
            ? "AI မှ ၄၂ စက္ကန့်အတွင်း အသင်းစာရင်း မရလာပါ။ ထပ်မံကြိုးစားပါ သို့မဟုတ် ဆက်တင်မှာ အခြား AI ဝန်ဆောင်မှုကို ရွေးပါ။"
            : "The AI did not return a team list within 42 seconds. Try again or switch the AI provider in Settings."
        );
      } else {
        setTeamGenerationError(err?.message || (language === "mm" ? "စာရင်းထုတ်ရာတွင် အမှားဖြစ်သည်။" : "Could not generate the team list."));
      }
    } finally {
      setTeamGenerationLoading(false);
    }
  };

  const generateTeamSuggestions = async (providerOverride?: "gemini" | "openrouter") => {
    const league = teamListLeague.trim();
    if (!league) {
      setTeamGenerationError(language === "mm" ? "လိဂ်အမည်ကို အရင်ဖြည့်ပါ။" : "Enter a league name first.");
      return;
    }
    if (teamSuggestions.length > 0) {
      setConfirmRequest({
        title: language === "mm" ? "အသင်းစာရင်း အစားထိုးမည်လား?" : "Replace the team list?",
        description:
          language === "mm"
            ? `လက်ရှိ ရေးထားသော အသင်း ${teamSuggestions.length} သင်း၏ စာရင်းကို AI အကြံပြုစာရင်းအသစ်ဖြင့် အစားထိုးမည်ဖြစ်သည်။`
            : `The current draft of ${teamSuggestions.length} team${teamSuggestions.length === 1 ? "" : "s"} will be replaced with a new AI-generated list.`,
        confirmLabel: language === "mm" ? "အစားထိုးမည်" : "Replace list",
        cancelLabel: language === "mm" ? "မလုပ်တော့ပါ" : "Cancel",
        tone: "primary",
        icon: <Sparkles className="h-5 w-5" />,
        onConfirm: () => {
          void runGenerateTeamSuggestions(providerOverride);
        },
      });
      return;
    }
    await runGenerateTeamSuggestions(providerOverride);
  };

  const changeTeamSaveMode = (mode: "auto" | "key" | "open") => {
    setTeamSaveMode(mode);
    setTeamSaveError(null);
    try {
      localStorage.setItem(TEAM_SAVE_MODE_KEY, mode);
    } catch {}
  };

  const handleGoogleSheetsSignIn = async () => {
    if (googleAuthLoading) return;
    setGoogleAuthLoading(true);
    setTeamSaveError(null);
    setAuthNotice(null);
    let redirecting = false;
    try {
      const result = await signInWithGoogleSheets();
      if (result.status === "redirecting") {
        // The page is navigating to Google and back; keep the button in its
        // loading state until the redirect takes over.
        redirecting = true;
        return;
      }
      setGoogleAuthUser(result.user);
      setGoogleAccessToken(result.accessToken);
      setNeedsAuth(false);
      setIsCheckingAuth(false);
    } catch (err) {
      const msg = googleSignInErrorMessage(err, language);
      setTeamSaveError(msg);
      setAuthNotice(msg);
    } finally {
      if (!redirecting) setGoogleAuthLoading(false);
    }
  };

  const handleContinueAsGuest = async () => {
    if (googleAuthLoading) return;
    setGoogleAuthLoading(true);
    setTeamSaveError(null);
    setAuthNotice(null);
    try {
      const result = await continueAsGuest();
      setGoogleAuthUser(result.user);
      setGoogleAccessToken(null);
      setNeedsAuth(false);
      setIsCheckingAuth(false);
    } catch (err) {
      setAuthNotice(googleSignInErrorMessage(err, language));
    } finally {
      setGoogleAuthLoading(false);
    }
  };

  const handleGoogleSheetsSignOut = async () => {
    setTeamSaveError(null);
    setAuthNotice(null);
    try {
      await signOutGoogleSheets();
    } catch {}
    setGoogleAuthUser(null);
    setGoogleAccessToken(null);
    setNeedsAuth(true);
  };

  /** Sign-out always asks first: on a phone the sidebar profile and the header
   *  avatar sit next to normal taps, and an accidental sign-out costs a full
   *  Google re-login. */
  const requestGoogleSignOut = () => {
    setConfirmRequest({
      title: language === "mm" ? "Google အကောင့်မှ ထွက်မည်လား?" : "Sign out of Google?",
      description:
        language === "mm"
          ? "ထွက်လိုက်လျှင် ဒီစက်ပေါ်ရှိ Google Sheet ချိတ်ဆက်မှု ပြတ်သွားပြီး၊ ပြန်အသုံးပြုရန် Google ဖြင့် ထပ်ဝင်ရပါမည်။ သိမ်းထားသော ကြေးစာရွက်၊ မှတ်တမ်းနှင့် အသင်းစာရင်းများ မပျက်သွားပါ။"
          : "The Google Sheet connection on this device will be disconnected and you will need to sign in again to keep scanning. Your saved scans, history and team lists are not deleted.",
      confirmLabel: language === "mm" ? "ထွက်မည်" : "Sign out",
      cancelLabel: language === "mm" ? "မထွက်တော့ပါ" : "Stay signed in",
      tone: "danger",
      icon: <LogOut className="h-5 w-5" />,
      onConfirm: () => void handleGoogleSheetsSignOut(),
    });
  };

  const handleCreateGoogleSheet = async () => {
    const token = getGoogleSheetsAccessToken();
    if (!token) {
      setGoogleAccessToken(null);
      setNeedsAuth(true);
      setAuthNotice(language === "mm" ? "အရင်ဆုံး Google ဖြင့် Sign in ဝင်ပါ။" : "Please sign in with Google first.");
      return;
    }
    if (creatingGoogleSheet) return;
    setCreatingGoogleSheet(true);
    setTeamSaveError(null);
    try {
      const created = await createTeamRegistrySpreadsheet(token, "Football Team Names Registry");
      setGoogleSpreadsheetRef(created.spreadsheetUrl);
      try {
        localStorage.setItem(GOOGLE_SPREADSHEET_REF_KEY, created.spreadsheetUrl);
      } catch {}
    } catch (err: any) {
      if (err instanceof GoogleAuthExpiredError) {
        clearGoogleSheetsAccessToken();
        setGoogleAccessToken(null);
        setNeedsAuth(true);
        setAuthNotice(err.message);
      }
      setTeamSaveError(String(err?.message || (language === "mm" ? "Google Sheet အသစ် ဖန်တီး၍ မရပါ။" : "Could not create a new Google Sheet.")));
    } finally {
      setCreatingGoogleSheet(false);
    }
  };

  const handleCopyTeamSuggestionsCsv = async () => {
    const league = teamSuggestionsLeague.trim();
    if (!league || !teamSuggestions.length) return;
    const csvEscape = (val: string) => (/[",\n\r]/.test(val) ? `"${val.replace(/"/g, '""')}"` : val);
    const lines = ["league,team,alias"];
    for (const team of teamSuggestions) {
      const canonical = team.burmese.trim() || team.name.trim();
      if (!canonical) continue;
      const allAliases = [team.name.trim(), ...team.aliases.map((a) => a.trim())]
        .filter((a, idx, arr) => a && a.toLocaleLowerCase() !== canonical.toLocaleLowerCase() && arr.findIndex((x) => x.toLocaleLowerCase() === a.toLocaleLowerCase()) === idx);
      for (const alias of allAliases) {
        lines.push(`${csvEscape(league)},${csvEscape(canonical)},${csvEscape(alias)}`);
      }
    }
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      setCopiedSheetCsv(true);
      setTimeout(() => setCopiedSheetCsv(false), 2200);
    } catch {
      setTeamSaveError(language === "mm" ? "CSV ကို Copy ကူးမရပါ။" : "Could not copy CSV.");
    }
  };

  const saveApprovedTeamSuggestions = async () => {
    const league = teamSuggestionsLeague.trim();
    const cleanTeams = teamSuggestions.map((team) => ({
      name: team.name.trim(),
      burmese: team.burmese.trim(),
      aliases: team.aliases.map((alias) => alias.trim()).filter(Boolean),
    }));
    const seen = new Set<string>();
    const invalid = cleanTeams.some((team) => {
      const key = team.name.toLocaleLowerCase();
      if (!team.name || !team.burmese || seen.has(key)) return true;
      seen.add(key);
      return false;
    });

    if (teamSheetSaveChannel === "google") {
      const token = getGoogleSheetsAccessToken();
      if (!token) {
        setGoogleAccessToken(null);
        setNeedsAuth(true);
        setAuthNotice(
          language === "mm"
            ? "Google Sheet ထဲ တိုက်ရိုက်သိမ်းရန် Google Account ဖြင့် Sign in ဝင်ပါ။"
            : "Sign in with your Google Account to save directly to Google Sheets."
        );
        return;
      }
      const sheetId = extractSpreadsheetId(googleSpreadsheetRef);
      if (!sheetId) {
        setTeamSaveError(
          language === "mm"
            ? "သိမ်းမည့် Google Sheet လိပ်စာ (docs.google.com/spreadsheets/d/...) ကို ထည့်ပါ — သို့မဟုတ် “Sheet အသစ် ဖန်တီးမည်” ကို နှိပ်ပါ။"
            : "Paste a Google Sheet URL (docs.google.com/spreadsheets/d/...) or click “Create new Sheet”."
        );
        return;
      }
      if (!league || invalid || !teamSuggestions.length) {
        setTeamSaveError(
          language === "mm"
            ? "လိဂ်နှင့် အသင်းတိုင်း၏ အင်္ဂလိပ်/မြန်မာအမည် နှစ်မျိုးလုံး ဖြည့်ထားရမည်။"
            : "Every team needs both an English and a Burmese name, plus the league."
        );
        return;
      }
      if (teamSaveFocusedRef.current) return;
      teamSaveFocusedRef.current = true;
      setTeamSaveFocused(true);
      setTeamSaveLoading(true);
      setTeamSaveError(null);
      try {
        localStorage.setItem(GOOGLE_SPREADSHEET_REF_KEY, googleSpreadsheetRef.trim());
      } catch {}
      try {
        const result = await saveTeamNamesViaGoogleSheetsApi(token, googleSpreadsheetRef, league, cleanTeams);
        setLastSavedSheetUrl(result.spreadsheetUrl);
        setTeamSaveMessage(
          language === "mm"
            ? `"${result.spreadsheetTitle}" Google Sheet ထဲသိမ်းပြီးပါပြီ — အသင်း ${result.addedTeams} သင်း၊ အခြားအမည် ${result.addedAliases} ခု အသစ်ထည့်ခဲ့သည်။`
            : `Saved to "${result.spreadsheetTitle}" — added ${result.addedTeams} teams and ${result.addedAliases} alternate names.`
        );
        setTeamSaveDialogOpen(false);
      } catch (err: any) {
        if (err instanceof GoogleAuthExpiredError) {
          clearGoogleSheetsAccessToken();
          setGoogleAccessToken(null);
          setNeedsAuth(true);
          setAuthNotice(err.message);
        }
        setTeamSaveError(String(err?.message || (language === "mm" ? "Google Sheet ထဲသိမ်းမရပါ။" : "Could not save to Google Sheet.")));
      } finally {
        setTeamSaveLoading(false);
        teamSaveFocusedRef.current = false;
        setTeamSaveFocused(false);
      }
      return;
    }

    const customWebAppUrl = teamWebAppUrl.trim();
    if (!sheetWebAppConfigured && !customWebAppUrl) {
      setTeamSaveError(
        language === "mm"
          ? "Apps Script Web App လိပ်စာ (https://script.google.com/macros/s/.../exec) ကို ထည့်ပါ — သို့မဟုတ် Google Sign-In ဖြင့် တိုက်ရိုက်သိမ်းပါ။"
          : "Enter your Apps Script Web App URL (https://script.google.com/macros/s/.../exec), or switch to Google Sign-In."
      );
      return;
    }
    // "key" here means the user chose to type one; the server's own token is
    // sent by the route and never asked for.
    const keyRequired = effectiveTeamSaveMode === "key" && !teamUnlockToken;
    if (!league || invalid || (keyRequired && !teamSaveToken.trim()) || !teamSuggestions.length) {
      // The dialog names its own missing piece: a blank key looks like a dead
      // button otherwise.
      setTeamSaveError(
        keyRequired && !teamSaveToken.trim()
          ? language === "mm" ? "အတည်ပြုသော့ ထည့်ပါ — သို့မဟုတ် “သော့မပါဘဲ သိမ်းမည်” ကို ရွေးပါ။" : "Enter the approval key — or pick “Save without a key”."
          : language === "mm" ? "လိဂ်နှင့် အသင်းတိုင်း၏ အင်္ဂလိပ်/မြန်မာအမည် နှစ်မျိုးလုံး ဖြည့်ထားရမည်။" : "Every team needs both an English and a Burmese name, plus the league."
      );
      return;
    }
    if (teamSaveFocusedRef.current) return;
    teamSaveFocusedRef.current = true;
    setTeamSaveFocused(true);
    setTeamSaveLoading(true);
    setTeamSaveError(null);
    // The key field and the "no key" mode share one input, so route by what
    // was actually typed: a signed u1.* unlock redeems itself, an empty value
    // lets the route use the token it already holds, and anything else is a
    // key the user rotated by hand.
    const typed = teamSaveToken.trim();
    const approveWithUnlock = /^u1\./.test(typed);
    if (customWebAppUrl) {
      try {
        localStorage.setItem(TEAM_WEB_APP_URL_KEY, customWebAppUrl);
      } catch {}
    }
    try {
      const response = await apiFetch("/api/save-team-names", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(approveWithUnlock
          ? { league, teams: cleanTeams, saveMode: effectiveTeamSaveMode, unlockToken: typed || teamUnlockToken, ...(customWebAppUrl ? { webAppUrl: customWebAppUrl } : {}) }
          : { league, teams: cleanTeams, saveMode: effectiveTeamSaveMode, approvalToken: typed, unlockToken: !typed ? teamUnlockToken : "", ...(customWebAppUrl ? { webAppUrl: customWebAppUrl } : {}) }),
      });
      const { data, raw } = await readJson(response);
      if (!response.ok || !data?.ok) throw new Error(data?.error || describeBadResponse(response, raw));
      if (data.mode === "open") changeTeamSaveMode("open");
      if (typeof data.unlockToken === "string" && data.unlockToken) {
        setTeamUnlockToken(data.unlockToken);
        try {
          localStorage.setItem(TEAM_UNLOCK_KEY, data.unlockToken);
        } catch {}
      }
      setLastSavedSheetUrl(null);
      setTeamSaveMessage(language === "mm"
        ? `Sheet ထဲသိမ်းပြီးပါပြီ — အသင်း ${Number(data.addedTeams) || 0} သင်း၊ အခြားအမည် ${Number(data.addedAliases) || 0} ခု အသစ်ထည့်ခဲ့သည်။${data.mode === "open" ? " (သော့မပါဘဲ သိမ်းထားသည် — ဒီစက်တွင် အလုပ်ဖြစ်နေသည်။)" : ""}`
        : `Saved to the sheet — added ${Number(data.addedTeams) || 0} teams and ${Number(data.addedAliases) || 0} other names.${data.mode === "open" ? " (Saved without a key — this browser now remembers the unlock.)" : ""}`);
      setTeamSaveToken("");
      setTeamSaveDialogOpen(false);
    } catch (err: any) {
      const message = String(err?.message || "");
      // A key typed by hand (or a stale remember-unlock) is worth switching to
      // the key field for; a failure the server's own token caused is not.
      if (typed || ((approveWithUnlock || teamUnlockToken) && /unlock|Unauthorized|authorize/i.test(message)) || /needsKey|သော့ ထည့်မည်/.test(message)) {
        changeTeamSaveMode("key");
        setTeamUnlockToken("");
        try {
          localStorage.removeItem(TEAM_UNLOCK_KEY);
        } catch {}
      }
      setTeamSaveError(message || (language === "mm" ? "Sheet ထဲသိမ်းမရပါ။" : "Could not save to the sheet."));
    } finally {
      setTeamSaveLoading(false);
      teamSaveFocusedRef.current = false;
      setTeamSaveFocused(false);
    }
  };

  const handleCopyMissingTeams = async () => {
    if (!missingTeams.length) return;
    // Paste these league sections directly into data/team-names.txt.
    const text = missingByLeague
      .map((group) => `[${group.league}]\n${group.teams.map((team) => team.name).join(", ")}`)
      .join("\n\n");
    try {
      await navigator.clipboard.writeText(text);
      setCopiedMissing(true);
      setTimeout(() => setCopiedMissing(false), 2000);
    } catch {
      setToastMsg(language === "mm" ? "Copy မလုပ်နိုင်ပါ" : "Could not copy");
      setTimeout(() => setToastMsg(null), 2400);
    }
  };

  const handleAddMatchRow = (subTab: "local" | "online") => {
    const blankRow: ScannedMatch = {
      league: language === "mm" ? "အထွေထွေလိဂ် (General League)" : "General League",
      time: "",
      homeTeam: "",
      awayTeam: "",
      handicap: "",
      homeOdds: "",
      awayOdds: "",
      goalLine: "",
      overOdds: "",
      underOdds: "",
    };
    if (subTab === "local") {
      const updated = [...localScanned, blankRow];
      setLocalScanned(updated);
      safeSetLocalStorage("odds_local_scanned", JSON.stringify(updated));
    } else {
      const updated = [...onlineScanned, blankRow];
      setOnlineScanned(updated);
      safeSetLocalStorage("odds_online_scanned", JSON.stringify(updated));
    }
    setIsEditMode(true);
  };

  const handleDeleteMatchRow = (subTab: "local" | "online", index: number) => {
    if (subTab === "local") {
      const updated = localScanned.filter((_, i) => i !== index);
      setLocalScanned(updated);
      safeSetLocalStorage("odds_local_scanned", JSON.stringify(updated));
    } else {
      const updated = onlineScanned.filter((_, i) => i !== index);
      setOnlineScanned(updated);
      safeSetLocalStorage("odds_online_scanned", JSON.stringify(updated));
    }
  };

  const clearScannedData = () => {
    setConfirmRequest({
      title: language === "mm" ? "Scan ရလဒ်များ ဖျက်မည်လား?" : "Delete scan results?",
      description:
        language === "mm"
          ? "Scan ရလဒ်နှင့် တင်ထားသော ပုံများ အားလုံးကို ဖျက်မည်ဖြစ်ပြီး ပြန်လည်ရယူနိုင်မည် မဟုတ်ပါ။"
          : "All scanned rows and uploaded images will be deleted. This cannot be undone.",
      confirmLabel: language === "mm" ? "အားလုံးဖျက်မည်" : "Delete all",
      cancelLabel: language === "mm" ? "မဖျက်တော့ပါ" : "Cancel",
      tone: "danger",
      onConfirm: () => {
        setLocalScanned([]);
        setOnlineScanned([]);
        setLocalImages([]);
        setOnlineImages([]);
        setRefImageIdx(0);
        setLocalText("");
        setOnlineText("");
        safeRemoveLocalStorage("odds_local_scanned");
        safeRemoveLocalStorage("odds_online_scanned");
        safeRemoveLocalStorage("odds_local_text");
        safeRemoveLocalStorage("odds_online_text");
      },
    });
  };

  const handleExportScanCsv = () => {
    if (currentScannedList.length === 0) return;
    const dateSlug = new Date().toISOString().slice(0, 10);
    const headers =
      scanSubTab === "local"
        ? ["League", "Time", "Home Team", "Body 1", "Away Team", "Body 2", "G Up", "G Down"]
        : ["League", "Time", "Home Team", "Home Body", "Away Team", "Away Body", "Goal Line", "Over", "Under"];
    const lines = [
      headers.map(escapeCsvCell).join(","),
      ...currentScannedList.map((r) => {
        const homeArrow = r.homeHasArrow ? " ↑" : "";
        const awayArrow = r.awayHasArrow ? " ↑" : "";
        const cells =
          scanSubTab === "local"
            ? [
                r.league || "",
                r.time || "",
                `${r.homeTeam || ""}${homeArrow}`,
                r.handicap || r.homeOdds || "",
                `${r.awayTeam || ""}${awayArrow}`,
                r.awayOdds || "",
                r.goalLine || r.overOdds || "",
                r.goalDown || r.underOdds || "",
              ]
            : [
                r.league || "",
                r.time || "",
                `${r.homeTeam || ""}${homeArrow}`,
                r.handicap || r.homeOdds || "",
                `${r.awayTeam || ""}${awayArrow}`,
                r.awayOdds || "",
                r.goalLine || "",
                r.overOdds || "",
                r.underOdds || "",
              ];
        return cells.map(escapeCsvCell).join(",");
      }),
    ];
    downloadBlobFile(
      `${scanSubTab}-odds-${dateSlug}.csv`,
      `\uFEFF${lines.join("\n")}`,
      "text/csv;charset=utf-8;"
    );
    setToastMsg(language === "mm" ? "CSV ဖိုင် ထုတ်ပြီးပါပြီ" : "Exported CSV");
    window.setTimeout(() => setToastMsg(null), 2200);
  };

  const handleExportCompareCsv = () => {
    if (!result || !Array.isArray(result.matches) || result.matches.length === 0) return;
    const dateSlug = new Date().toISOString().slice(0, 10);
    const headers = [
      "Time",
      "Home Team",
      "Away Team",
      "Local Body",
      "Local Home",
      "Local Away",
      "Local G Up",
      "Local G Down",
      "Online Body",
      "Online Home",
      "Online Away",
      "Online Goal",
      "Online Over",
      "Online Under",
      "Status",
      "Body Edge",
      "Goal Edge",
      "Analysis",
    ];
    const lines = [
      headers.map(escapeCsvCell).join(","),
      ...result.matches.map((m) => {
        const badges = resolveWaterBadges(m, language);
        const bodyBadge = badges.find((b) => b.label.startsWith("Body"));
        const goalBadge = badges.find((b) => b.label.startsWith("Goal"));
        const statusText =
          m.status === "UNMATCHED_ONLINE"
            ? "Unmatched"
            : m.hasDiscrepancy
              ? "Discrepant"
              : "Matched";
        return [
          m.time || "",
          m.homeTeam || "",
          m.awayTeam || "",
          m.local?.handicap || "",
          m.local?.homeOdds || "",
          m.local?.awayOdds || "",
          m.local?.goalLine || "",
          m.local?.goalDown || "",
          m.online?.handicap || "",
          m.online?.homeOdds || "",
          m.online?.awayOdds || "",
          m.online?.goalLine || "",
          m.online?.overOdds || "",
          m.online?.underOdds || "",
          statusText,
          bodyBadge ? `${bodyBadge.label} ${bodyBadge.value}` : "",
          goalBadge ? `${goalBadge.label} ${goalBadge.value}` : "",
          m.discrepancyNote || "",
        ]
          .map(escapeCsvCell)
          .join(",");
      }),
    ];
    downloadBlobFile(
      `odds-comparison-${dateSlug}.csv`,
      `\uFEFF${lines.join("\n")}`,
      "text/csv;charset=utf-8;"
    );
    setToastMsg(language === "mm" ? "Comparison CSV ထုတ်ပြီးပါပြီ" : "Exported comparison CSV");
    window.setTimeout(() => setToastMsg(null), 2200);
  };

  const handleExportHistoryBackup = () => {
    const dateSlug = new Date().toISOString().slice(0, 10);
    const payload = {
      version: 1,
      exportedAt: new Date().toISOString(),
      history,
      localScanned,
      onlineScanned,
      result,
    };
    downloadBlobFile(
      `odds-history-backup-${dateSlug}.json`,
      JSON.stringify(payload, null, 2),
      "application/json;charset=utf-8;"
    );
    setToastMsg(
      language === "mm"
        ? `Backup ဖိုင် ထုတ်ပြီးပါပြီ (မှတ်တမ်း ${history.length} ခု)`
        : `Backup exported (${history.length} records)`
    );
    window.setTimeout(() => setToastMsg(null), 2400);
  };

  const handleImportHistoryBackup = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const rawList = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.history)
          ? parsed.history
          : null;
      if (!rawList) {
        throw new Error(language === "mm" ? "Backup JSON ပုံစံ မမှန်ပါ။" : "Invalid backup JSON format.");
      }
      const validItems: SavedHistoryItem[] = rawList
        .filter((item: any) => item && typeof item === "object" && item.result && Array.isArray(item.result.matches))
        .map((item: any, idx: number) => ({
          id: String(item.id || `imported-${Date.now()}-${idx}`),
          date: String(item.date || new Date().toLocaleString()),
          summary: String(item.summary || item.result?.summary || ""),
          count: Number.isFinite(Number(item.count)) ? Number(item.count) : item.result.matches.length,
          result: item.result,
          localScanned: Array.isArray(item.localScanned) ? normalizeRows(item.localScanned) : [],
          onlineScanned: Array.isArray(item.onlineScanned) ? normalizeRows(item.onlineScanned) : [],
        }));

      const mergedMap = new Map<string, SavedHistoryItem>();
      [...validItems, ...history].forEach((item) => {
        if (!mergedMap.has(item.id)) mergedMap.set(item.id, item);
      });
      const mergedHistory = Array.from(mergedMap.values()).slice(0, 25);
      setHistory(mergedHistory);
      safeSetLocalStorage("odds_saved_history_tables_v3", JSON.stringify(mergedHistory));

      if (localScanned.length === 0 && Array.isArray(parsed?.localScanned) && parsed.localScanned.length > 0) {
        const normalizedLocal = normalizeRows(parsed.localScanned);
        setLocalScanned(normalizedLocal);
        safeSetLocalStorage("odds_local_scanned", JSON.stringify(normalizedLocal));
      }
      if (onlineScanned.length === 0 && Array.isArray(parsed?.onlineScanned) && parsed.onlineScanned.length > 0) {
        const normalizedOnline = normalizeRows(parsed.onlineScanned);
        setOnlineScanned(normalizedOnline);
        safeSetLocalStorage("odds_online_scanned", JSON.stringify(normalizedOnline));
      }
      if (!result && parsed?.result && Array.isArray(parsed.result.matches)) {
        setResult(parsed.result);
      }

      setToastMsg(
        language === "mm"
          ? `Backup ပြန်တင်ပြီးပါပြီ (မှတ်တမ်း ${validItems.length} ခု)`
          : `Imported ${validItems.length} history record(s)`
      );
      window.setTimeout(() => setToastMsg(null), 2600);
    } catch (err: any) {
      setError(err?.message || (language === "mm" ? "Backup ဖိုင် ဖတ်မရပါ။" : "Failed to read backup JSON."));
    }
  };

  const clearHistory = () => {
    setConfirmRequest({
      title: language === "mm" ? "မှတ်တမ်းအားလုံး ဖျက်မည်လား?" : "Delete all history?",
      description:
        language === "mm"
          ? "သိမ်းထားသော မှတ်တမ်းအားလုံးကို ဖျက်မည်ဖြစ်ပြီး ပြန်လည်ရယူနိုင်မည် မဟုတ်ပါ။"
          : "Every saved history record will be deleted. This cannot be undone.",
      confirmLabel: language === "mm" ? "မှတ်တမ်းအားလုံးဖျက်မည်" : "Delete all",
      cancelLabel: language === "mm" ? "မဖျက်တော့ပါ" : "Cancel",
      tone: "danger",
      onConfirm: () => {
        setHistory([]);
        safeRemoveLocalStorage("odds_saved_history_tables_v3");
      },
    });
  };

  const handleCopyComparisonSummary = async () => {
    if (!result) return;
    const discrepantMatches = result.matches?.filter((m) => m.hasDiscrepancy) || [];
    const lines = [
      `📊 Football Odds Comparison (${new Date().toLocaleString()})`,
      `Summary: ${result.summary}`,
      "",
      ...(discrepantMatches.length > 0
        ? [
            `⚠️ Discrepant Matches (${discrepantMatches.length}):`,
            ...discrepantMatches.map(
              (m, idx) =>
                `${idx + 1}. [${m.time}] ${m.homeTeam} vs ${m.awayTeam}\n   Local: Body ${m.local?.handicap || "-"} (${m.local?.homeOdds || "-"}/${m.local?.awayOdds || "-"}) | G ${m.local?.goalLine || "-"}\n   Online: Body ${m.online?.handicap || "-"} (${m.online?.homeOdds || "-"}/${m.online?.awayOdds || "-"}) | G ${m.online?.goalLine || "-"}\n   Note: ${m.discrepancyNote}`
            ),
          ]
        : ["✅ No major discrepancies found."]),
    ];
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      setCopiedSummary(true);
      setTimeout(() => setCopiedSummary(false), 2000);
    } catch (err) {
      console.error("Failed to copy:", err);
    }
  };

  const isLight = theme === "light";

  /**
   * Paint the browser chrome to match the app.
   *
   * iOS colours the status bar from the page background and the `theme-color`
   * meta tag, and until now both were left at their defaults: a white strip
   * above a near-black app. Setting `--app-bg` also covers the brief window
   * before React mounts and any overscroll/rubber-band area.
   */
  useEffect(() => {
    const shell = isLight ? "#fbfbf9" : "#0b1320";
    document.documentElement.style.setProperty("--app-bg", shell);
    document.documentElement.style.colorScheme = isLight ? "light" : "dark";
    // Drives the status-tone palette in index.css. Kept on <html> rather than
    // the React root so it also reaches dialogs, tooltips and anything
    // portalled out of the tree.
    document.documentElement.dataset.theme = isLight ? "light" : "dark";
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", shell);
  }, [isLight]);

  /**
   * Everything the top-bar search can find: pages, teams, scanned rows and
   * saved history, flattened into one list so the search component only has to
   * filter it. `t` is deliberately not a dependency (it is rebuilt every
   * render); `language` changes are what actually require a rebuild.
   */
  const searchHits = useMemo<SearchHit[]>(() => {
    const hits: SearchHit[] = [];

    const pages: Array<[AppTab, string]> = [
      ["dashboard", t("dash")],
      ["scan", t("scan")],
      ["compare", t("compare")],
      ["history", t("history")],
      ["teamNames", language === "mm" ? "အသင်းနာမည်များ" : "Team Names"],
      ["settings", t("settings")],
    ];
    pages.forEach(([tab, label]) => hits.push({ id: `page-${tab}`, kind: "page", tab, label }));

    leagueTeams.forEach((group) =>
      group.teams.forEach((team) =>
        hits.push({
          id: `team-${leagueKey(group.league)}-${team.name}`,
          kind: "team",
          tab: "teamNames",
          label: team.name,
          sub: group.league,
          terms: `${team.name} ${team.aliases.join(" ")} ${group.league}`,
          query: team.name,
        })
      )
    );

    const addScanRows = (rows: ScannedMatch[], source: "local" | "online") =>
      rows.forEach((row, index) =>
        hits.push({
          id: `scan-${source}-${index}`,
          kind: "scan",
          tab: "scan",
          label: `${row.homeTeam} vs ${row.awayTeam}`,
          sub: [row.league, row.time, source === "local" ? "Local Baseline" : "Online Website"]
            .filter(Boolean)
            .join(" · "),
          terms: `${row.homeTeam} ${row.awayTeam} ${row.league || ""} ${row.time || ""} ${
            source === "local" ? "local baseline" : "online website"
          }`,
          scanSource: source,
        })
      );
    addScanRows(localScanned, "local");
    addScanRows(onlineScanned, "online");

    history.forEach((item) =>
      hits.push({
        id: `history-${item.id}`,
        kind: "history",
        tab: "history",
        label: item.summary || item.date,
        sub: `${item.date} · ${item.count} ${language === "mm" ? "ပွဲစဉ်" : "matches"}`,
        terms: `${item.summary} ${item.date} ${(item.result?.matches || [])
          .map((match) => `${match.homeTeam} ${match.awayTeam} ${match.time}`)
          .join(" ")}`,
        query: item.date,
      })
    );

    return hits;
  }, [leagueTeams, localScanned, onlineScanned, history, language]);

  /** Jump to a result's page and pre-fill that page's filter when it has one.
   *  Scan rows deliberately do not filter the table: editing and deleting use
   *  the row index, so a filtered list would point at the wrong record. */
  const handleSearchSelect = (hit: SearchHit) => {
    setActiveTab(hit.tab);
    setMobileMenuOpen(false);
    setSearchOpen(false);
    if (hit.kind === "team" && hit.query) setTeamSearch(hit.query);
    if (hit.kind === "scan" && hit.scanSource) setScanSubTab(hit.scanSource);
    if (hit.kind === "history" && hit.query) setHistoryQuery(hit.query);
  };

  const historySearchText = historyQuery.trim().toLowerCase();
  const visibleHistory = historySearchText
    ? history.filter((item) =>
        `${item.summary} ${item.date} ${(item.result?.matches || [])
          .map((match) => `${match.homeTeam} ${match.awayTeam} ${match.time}`)
          .join(" ")}`
          .toLowerCase()
          .includes(historySearchText)
      )
    : history;

  /** Rows are displayed grouped under their league header, in the order the
   *  sheet prints them. */
  const groupByDefaultLeague = (matches: ScannedMatch[]) => {
    const groups: { [league: string]: Array<{ match: ScannedMatch; globalIndex: number }> } = {};
    matches.forEach((match, globalIndex) => {
      const league = match.league?.trim() || (language === "mm" ? "အထွေထွေလိဂ်" : "General League");
      if (!groups[league]) groups[league] = [];
      groups[league].push({ match, globalIndex });
    });
    return groups;
  };

  const currentScannedList = scanSubTab === "local" ? localScanned : onlineScanned;
  const currentReferenceImages = scanSubTab === "local" ? localImages : onlineImages;
  const safeRefImageIdx = Math.min(refImageIdx, Math.max(0, currentReferenceImages.length - 1));
  const currentReferenceImage = currentReferenceImages[safeRefImageIdx] ?? null;

  /**
   * The sheet prints an "↑" immediately to the RIGHT of the team name that owns
   * Body 2. We render that arrow inline after the team name, so no extra column
   * is needed — the arrow alone tells you which side carries the price.
   */

  /** Body 1 and Body 2 are printed in the same unit (e.g. "1 -70"), so a
   *  price change is simply "did the text change?". */
  const hasChange = (current?: string, previous?: string) => {
    const a = (current || "").trim();
    const b = (previous || "").trim();
    return !!b && a !== b;
  };

  const TRACKED_FIELDS = ["handicap", "awayOdds", "goalLine", "goalDown"] as const;

  const changedFields = (m: ScannedMatch) =>
    TRACKED_FIELDS.filter((f) => hasChange(m[f], m[`prev${f[0].toUpperCase()}${f.slice(1)}` as keyof ScannedMatch] as string));

  const changedCount = (list: ScannedMatch[]) => list.filter((m) => changedFields(m).length > 0).length;

  const currentChangedCount = changedCount(currentScannedList);

  /**
   * Freezes the current prices as "before 5:30pm" and clears any old baseline,
   * so the next scan can be compared against it. Call this before re-scanning.
   */
  const snapshotBaseline = (subTab: "local" | "online") => {
    const list = subTab === "local" ? localScanned : onlineScanned;
    const stamped = list.map((m) => ({
      ...m,
      prevHandicap: m.handicap,
      prevAwayOdds: m.awayOdds,
      prevGoalLine: m.goalLine,
      prevGoalDown: m.goalDown,
    }));
    if (subTab === "local") {
      setLocalScanned(stamped);
      safeSetLocalStorage("odds_local_scanned", JSON.stringify(stamped));
    } else {
      setOnlineScanned(stamped);
      safeSetLocalStorage("odds_online_scanned", JSON.stringify(stamped));
    }
    setToastMsg(t("baselineSaved"));
    setTimeout(() => setToastMsg(null), 2600);
  };

  const clearChanges = (subTab: "local" | "online") => {
    const list = subTab === "local" ? localScanned : onlineScanned;
    const cleared = list.map(({ prevHandicap, prevHomeOdds, prevAwayOdds, prevGoalLine, prevGoalDown, prevOverOdds, prevUnderOdds, ...rest }) => rest);
    if (subTab === "local") {
      setLocalScanned(cleared);
      safeSetLocalStorage("odds_local_scanned", JSON.stringify(cleared));
    } else {
      setOnlineScanned(cleared);
      safeSetLocalStorage("odds_online_scanned", JSON.stringify(cleared));
    }
  };

  /**
   * The menu shows whether the selected provider actually has a key. Only a
   * masked tail is ever rendered, so nothing usable leaks on screen.
   */
  const activeKeys =
    apiProvider === "openrouter"
      ? openRouterConnections.map((connection) => connection.apiKey)
      : splitApiKeys(geminiApiKey);
  const keyActive = activeKeys.length > 0;
  const maskedKey = keyActive
    ? activeKeys.length === 1
      ? maskApiKey(activeKeys[0])
      : `${activeKeys.length} keys · ${maskApiKey(activeKeys[0])}`
    : "";

  /**
   * Light mode has a white page, so the 400/500 emerald and amber the dark
   * theme uses fall to ~2:1 contrast and read as washed-out. These pair helpers
   * keep the same hue but drop to the 600/700 shade on light backgrounds.
   */
  const accent = (dark: string, light: string) => (isLight ? light : dark);
  const GOOD = "text-good";
  const WARN = "text-warn";
  const goodText = accent("text-good", GOOD);
  const goodSoftText = accent("text-good", GOOD);
  const warnText = accent("text-warn", WARN);
  const goodChip = isLight
    ? "bg-emerald-50 text-good-ink border-emerald-300"
    : "bg-fill/15 text-good border-emerald-500/30";
  const warnChip = isLight
    ? "bg-amber-50 text-warn border-amber-300"
    : "bg-amber-500/15 text-warn border-amber-500/30";

  const pageTitle =
    activeTab === "dashboard"
      ? t("dash")
      : activeTab === "scan"
      ? t("scan")
      : activeTab === "compare"
      ? t("compare")
      : activeTab === "history"
      ? t("history")
      : activeTab === "teamNames"
      ? language === "mm"
        ? "အသင်းနာမည်များ"
        : "Team Names"
      : activeTab === "liveScores"
      ? language === "mm"
        ? "Live ရလဒ်"
        : "Live Scores"
      : t("settings");

  /** Shared look for the square 40px icon buttons in the top bar. The display
   *  utility is set per button: mixing `hidden` with a base `inline-flex` here
   *  would let the base class win and leak the desktop toggle onto mobile. */
  const headerIconButton = `items-center justify-center h-11 w-11 md:h-btn md:w-btn rounded-btn border transition shrink-0 ${
    isLight
      ? "border-slate-200 bg-white text-slate-600 hover:bg-slate-100"
      : "border-slate-800 bg-slate-900 text-slate-300 hover:bg-slate-800"
  }`;

  /** Facebook-style bar: hide on scroll down, return on scroll up. Disabled
   *  while an overlay is open so a scroll can never hide the thing in use. */
  const headerHidden = useHideOnScroll(scrollRef, !mobileMenuOpen && !searchOpen);

  /** The phone drawer is a full-height overlay, so close it on Escape and stop
   *  the page behind it from scrolling while it is open. */
  useEffect(() => {
    if (!mobileMenuOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMobileMenuOpen(false);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [mobileMenuOpen]);

  if (isCheckingAuth) {
    return (
      <div
        className={`min-h-dvh flex items-center justify-center p-6 ${
          isLight ? "bg-slate-50 text-slate-900" : "bg-slate-950 text-slate-100"
        }`}
      >
        <div className="flex flex-col items-center gap-3.5 text-center">
          <div className="relative flex items-center justify-center">
            <BrandLogo size={52} className="drop-shadow-lg" />
          </div>
          <div className="flex items-center gap-2">
            <RefreshCw className="w-4 h-4 text-good animate-spin" />
            <p className={`text-sm font-medium ${isLight ? "text-slate-600" : "text-slate-300"}`}>
              {language === "mm" ? "Google အကောင့် အခြေအနေ စစ်ဆေးနေသည်…" : "Checking Google account session…"}
            </p>
          </div>
        </div>
      </div>
    );
  }

  // Only unauthenticated visitors see the full sign-in screen. A signed-in
  // user whose Google Sheets token expired keeps using the app; the Sheets
  // save panel asks them to reconnect the scope there.
  if (needsAuth && !googleAuthUser) {
    return (
      <div
        className={`relative min-h-dvh flex flex-col overflow-x-hidden transition-colors duration-200 ${
          isLight ? "bg-slate-50 text-slate-900" : "bg-slate-950 text-slate-100"
        }`}
      >
        {/* Subtle atmospheric emerald field + architectural pitch lines */}
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute inset-0 ${
            isLight
              ? "bg-[radial-gradient(ellipse_at_top_left,_rgba(30,41,59,0.05),_transparent_55%),radial-gradient(ellipse_at_bottom_right,_rgba(20,24,28,0.04),_transparent_50%)]"
              : "bg-[radial-gradient(ellipse_at_top_left,_rgba(16,185,129,0.14),_transparent_55%),radial-gradient(ellipse_at_bottom_right,_rgba(20,184,166,0.10),_transparent_50%)]"
          }`}
        />
        <svg
          aria-hidden="true"
          viewBox="0 0 1440 900"
          preserveAspectRatio="xMinYMid slice"
          fill="none"
          className={`pointer-events-none absolute inset-0 h-full w-full ${
            isLight ? "text-slate-900/[0.04]" : "text-good/[0.06]"
          }`}
        >
          <circle cx="320" cy="450" r="240" stroke="currentColor" strokeWidth="1.2" />
          <circle cx="320" cy="450" r="6" fill="currentColor" />
          <line x1="320" y1="60" x2="320" y2="840" stroke="currentColor" strokeWidth="1.2" />
          <rect x="60" y="180" width="520" height="540" rx="28" stroke="currentColor" strokeWidth="1.2" />
        </svg>

        {/* Minimal single-row utility bar. The title hides on the narrowest
            phones so the logo and the two controls never fight for space. */}
        <header className="relative z-10 w-full max-w-6xl mx-auto px-4 sm:px-10 pt-[max(1.25rem,env(safe-area-inset-top))] pb-2 flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <BrandLogo size={38} className="shrink-0 drop-shadow-sm" />
            <span className={`hidden truncate text-sm font-bold tracking-tight min-[380px]:block sm:text-sm ${isLight ? "text-slate-900" : "text-white"}`}>
              {t("appName")}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => saveSettings({ theme: isLight ? "dark" : "light" })}
              aria-label={isLight ? "Switch to dark mode" : "Switch to light mode"}
              className={`inline-flex h-10 w-10 items-center justify-center rounded-xl border transition ${
                isLight
                  ? "border-slate-200 bg-white/80 text-slate-600 hover:bg-white"
                  : "border-slate-800 bg-slate-900/80 text-slate-300 hover:bg-slate-800"
              }`}
            >
              {isLight ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={() => saveSettings({ language: language === "mm" ? "en" : "mm" })}
              className={`inline-flex h-10 items-center justify-center rounded-xl border px-3 text-xs font-bold transition ${
                isLight
                  ? "border-slate-200 bg-white/80 text-slate-700 hover:bg-white"
                  : "border-slate-800 bg-slate-900/80 text-slate-200 hover:bg-slate-800"
              }`}
            >
              {language === "mm" ? "EN" : "MM"}
            </button>
          </div>
        </header>

        {/* Centered editorial stage.
            Phone portrait: stacked, centred. Generous vertical rhythm so the
            headline, the tagline and the card breathe instead of reading as one
            squeezed block. From `md` up it becomes two columns. */}
        <main className="relative z-10 flex-1 flex items-center justify-center px-5 pb-[max(1.75rem,env(safe-area-inset-bottom))] pt-8 sm:px-8 sm:py-12 lg:px-12 lg:py-16">
          <div className="w-full max-w-5xl grid grid-cols-1 md:grid-cols-12 items-center gap-10 sm:gap-14 md:gap-10 lg:gap-20">
            <div className="md:col-span-7 space-y-6 text-center sm:space-y-7 md:text-left">
              <div className="hidden sm:flex justify-center md:justify-start">
                <BrandLogo size={56} className="drop-shadow-[0_16px_20px_rgba(2,6,23,0.35)] lg:hidden" />
                <BrandLogo size={64} className="hidden drop-shadow-[0_16px_20px_rgba(2,6,23,0.35)] lg:block" />
              </div>
              <div className="space-y-4 sm:space-y-5">
                <h1
                  className={`text-[26px] leading-[1.28] font-bold tracking-tight [text-wrap:balance] min-[400px]:text-[28px] sm:text-4xl lg:text-5xl ${
                    isLight ? "text-slate-900" : "text-white"
                  }`}
                >
                  {t("appName")}
                </h1>
                <p
                  className={`mx-auto max-w-lg text-[15px] leading-[1.75] sm:text-lg lg:text-xl ${
                    isLight ? "text-slate-600" : "text-slate-400"
                  }`}
                >
                  {t("appSub")}
                </p>
              </div>

              <div
                className={`flex flex-wrap items-center justify-center gap-x-3 gap-y-1.5 pt-1 text-xs font-medium sm:text-sm md:justify-start ${
                  isLight ? "text-slate-500" : "text-slate-400"
                }`}
              >
                <span>{language === "mm" ? "ကြေးစာရွက် Scan" : "Odds Sheet Scan"}</span>
                <span aria-hidden="true">·</span>
                <span>{language === "mm" ? "ပွဲစဉ် နှိုင်းယှဉ်ချက်" : "Match Comparison"}</span>
                <span aria-hidden="true">·</span>
                <span>Google Sheets</span>
              </div>
            </div>

            <div className="md:col-span-5">
              <div
                className={`w-full max-w-md mx-auto rounded-2xl sm:rounded-3xl border p-5 sm:p-7 lg:p-9 shadow-2xl space-y-5 sm:space-y-6 backdrop-blur-sm ${
                  isLight
                    ? "bg-white/95 border-slate-200 shadow-slate-200/70"
                    : "bg-slate-900/90 border-slate-800 shadow-black/50"
                }`}
              >
                <div className="space-y-1.5">
                  <h2 className={`text-xl sm:text-2xl font-bold tracking-tight ${isLight ? "text-slate-900" : "text-white"}`}>
                    {language === "mm" ? "အကောင့်ဝင်ရောက်ရန်" : "Sign in"}
                  </h2>
                  <p className={`text-sm ${isLight ? "text-slate-500" : "text-slate-400"}`}>
                    {language === "mm"
                      ? "Google Account ဖြင့် ဆက်လုပ်ပါ"
                      : "Continue with your Google Account"}
                  </p>
                </div>

                {authNotice && (
                  <p
                    className={`rounded-xl px-3.5 py-2.5 text-xs border ${
                      isLight
                        ? "bg-red-50 border-red-200 text-bad"
                        : "bg-red-500/10 border-red-500/30 text-bad"
                    }`}
                  >
                    {authNotice}
                  </p>
                )}

                <GoogleSignInButton
                  onClick={() => void handleGoogleSheetsSignIn()}
                  disabled={googleAuthLoading}
                  label={
                    googleAuthLoading
                      ? language === "mm"
                        ? "ဝင်ရောက်နေသည်…"
                        : "Signing in…"
                      : language === "mm"
                      ? "Google ဖြင့် ဝင်ရောက်ရန်"
                      : "Sign in with Google"
                  }
                  className="w-full h-12 text-sm font-semibold shadow-sm hover:shadow-md"
                />

                <div className="space-y-2 pt-1">
                  <button
                    type="button"
                    onClick={() => void handleContinueAsGuest()}
                    disabled={googleAuthLoading}
                    className={`w-full h-11 rounded-xl border text-sm font-semibold transition disabled:opacity-60 ${
                      isLight
                        ? "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                        : "border-slate-700 bg-slate-900/70 text-slate-200 hover:bg-slate-800"
                    }`}
                  >
                    {language === "mm"
                      ? "Google မပါဘဲ ဧည့်သည်အဖြစ် ဆက်သွားရန်"
                      : "Continue as guest"}
                  </button>
                  <p className={`text-[11px] leading-relaxed ${isLight ? "text-slate-500" : "text-slate-400"}`}>
                    {language === "mm"
                      ? "Guest အနေဖြင့် Scan နှင့် Compare အလုပ်လုပ်ပါမည်။ Google Sheet သိမ်းရန် Google sign-in လိုပါမည်။"
                      : "Scanning and comparison work as a guest. Saving to Google Sheets needs Google sign-in."}
                  </p>
                </div>
              </div>
            </div>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div
      className={`h-screen overflow-hidden flex flex-col md:flex-row font-sans text-base transition-colors duration-200 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] md:pt-0 md:pb-0 ${
        isLight
          ? "bg-slate-50 text-slate-900"
          : "bg-slate-950 text-slate-100 selection:bg-fill selection:text-slate-950"
      }`}
    >
      {/* LEFT SIDEBAR MENU — pinned: it never scrolls with the page. */}
      <Sidebar
        language={language}
        isLight={isLight}
        activeTab={activeTab}
        mobileMenuOpen={mobileMenuOpen}
        onToggleMobile={() => setMobileMenuOpen((open) => !open)}
        onToggleCollapse={toggleSidebar}
        collapsed={sidebarCollapsed}
        onSelect={(tab) => {
          setActiveTab(tab);
          setMobileMenuOpen(false);
        }}
        t={t}
        scanCount={localScanned.length + onlineScanned.length}
        compareCount={result?.matches?.filter((m) => m.hasDiscrepancy).length || 0}
        historyCount={history.length}
        teamCount={leagueTeams.reduce((sum, g) => sum + g.teams.length, 0)}
        apiProvider={apiProvider}
        keyActive={keyActive}
        maskedKey={maskedKey}
        googleUser={googleAuthUser}
        onGoogleSignOut={requestGoogleSignOut}
      />

      {/* Main Content Area — the only column that scrolls. */}
      <div ref={scrollRef} className="flex-1 flex flex-col min-w-0 overflow-y-auto overflow-x-hidden">
        {/* Top bar — same h-header height and same px-shell gutter as the
            page below it. Left: page title. Right: site-wide search.
            Phones hide it on downward scroll and bring it back on any upward
            swipe, so content gets the full small screen while reading. */}
        <header
          className={`h-header px-shell md:px-shell-lg flex items-center justify-between gap-3 sticky top-0 z-20 shrink-0 backdrop-blur border-b transition-transform duration-200 ease-out md:translate-y-0 ${
            headerHidden ? "-translate-y-full" : "translate-y-0"
          } ${
            isLight ? "bg-white/90 border-slate-200" : "bg-slate-900/90 border-slate-800"
          }`}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            {/* Phone: opens the slide-over drawer. The drawer carries the brand
                and nav, so the top bar only needs this one 44px control. */}
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label={language === "mm" ? "ဘေးဘက်ဘား ဖွင့်ရန်" : "Open menu"}
              aria-controls="app-drawer"
              aria-expanded={mobileMenuOpen}
              className={`-ml-2 inline-flex md:hidden ${headerIconButton}`}
            >
              <Menu className="h-5 w-5" strokeWidth={2.2} />
            </button>
            <span
              className={`text-sm font-bold uppercase tracking-wide truncate ${
                isLight ? "text-slate-700" : "text-slate-300"
              }`}
            >
              {pageTitle}
            </span>
          </div>

          {/* The phone header keeps only search: the Google account already has
              a card in the drawer footer, so an avatar here duplicated it and
              crowded the 64px bar. Sign-out lives in that drawer card. */}
          <div className="flex flex-1 items-center justify-end gap-2 min-w-0">
            <GlobalSearch
              hits={searchHits}
              language={language}
              isLight={isLight}
              onSelect={handleSearchSelect}
              className="hidden w-64 md:block xl:w-80"
            />
            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              aria-label={language === "mm" ? "ရှာရန်" : "Search"}
              className={`inline-flex md:hidden ${headerIconButton}`}
            >
              <Search className="h-5 w-5" strokeWidth={2.2} />
            </button>
          </div>

          {/* Below md there is no room for a 256px field, so the icon opens a
              search bar that covers the header until it is dismissed. */}
          {searchOpen && (
            <div
              className={`absolute inset-0 z-30 flex items-center gap-2 px-shell md:hidden ${
                isLight ? "bg-white" : "bg-slate-900"
              }`}
            >
              <GlobalSearch
                autoFocus
                hits={searchHits}
                language={language}
                isLight={isLight}
                onSelect={handleSearchSelect}
                className="flex-1"
              />
              <button
                type="button"
                onClick={() => setSearchOpen(false)}
                aria-label={language === "mm" ? "ရှာကွက် ပိတ်မည်" : "Close search"}
                className={`inline-flex ${headerIconButton}`}
              >
                <X className="h-5 w-5" strokeWidth={2.2} />
              </button>
            </div>
          )}
        </header>

        {/* Content Body: the scan tab spans the full width on desktop so the
            odds table fits; below md the sheet renders as stacked cards. */}
        <main
          className={`flex-1 min-w-0 p-shell md:p-shell-lg w-full mx-auto space-y-8 ${
            activeTab === "scan" ? "max-w-none" : "max-w-7xl"
          }`}
        >
          {toastMsg && (
            <div className={`fixed bottom-6 right-6 z-50 rounded-xl px-4 py-3 text-sm font-medium shadow-lg border animate-fadeIn ${isLight ? "bg-white text-good border-emerald-300" : "bg-fill/15 border-emerald-500/40 text-good"}`}>
              ✓ {toastMsg}
            </div>
          )}
          <ConfirmDialog
            open={confirmRequest !== null}
            isLight={isLight}
            title={confirmRequest?.title ?? ""}
            description={confirmRequest?.description ?? ""}
            confirmLabel={confirmRequest?.confirmLabel ?? ""}
            cancelLabel={confirmRequest?.cancelLabel ?? ""}
            tone={confirmRequest?.tone}
            icon={confirmRequest?.icon}
            onConfirm={() => {
              const request = confirmRequest;
              setConfirmRequest(null);
              request?.onConfirm();
            }}
            onCancel={() => setConfirmRequest(null)}
          />
          {error && (
            <div
              className={`rounded-2xl p-4 text-sm flex items-center justify-between gap-3 border ${
                isLight
                  ? "bg-red-50 border-red-200 text-bad"
                  : "bg-red-950/40 border-red-500/30 text-bad"
              }`}
            >
              <div className="flex items-center gap-3 min-w-0">
                <ShieldAlert className="w-5 h-5 text-bad shrink-0" />
                <div className="min-w-0 space-y-1">
                  <p className="break-words">{friendlyErrorText(error)}</p>
                  {/* Which provider/model was asked, so a timeout is actionable:
                      "switch model" needs to show what is currently selected.
                      Hidden for network errors: the provider is not the fault
                      and the label only adds noise. */}
                  {(() => {
                    const label = providerLabelForError(
                      error,
                      apiProvider,
                      openRouterConnections[0]?.model || DEFAULT_OPENROUTER_MODEL
                    );
                    return label ? (
                      <p className={`text-[11px] ${isLight ? "text-bad/80" : "text-bad/70"}`}>
                        {label}
                      </p>
                    ) : null;
                  })()}
                </div>
              </div>
              <button
                onClick={() => setError(null)}
                className="inline-flex h-11 w-11 items-center justify-center rounded-lg hover:bg-red-500/10 md:h-auto md:w-auto md:p-1"
                aria-label="Dismiss error"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* TAB 1: DASHBOARD */}
          {activeTab === "dashboard" && (
            <div className="space-y-8 animate-fadeIn">
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-2 gap-6 items-stretch">
                {/* Local Upload */}
                <div
                  onPaste={(e) => handleImagePaste(e, "local")}
                  className={`border rounded-3xl p-4 sm:p-7 shadow-xl relative overflow-hidden transition-all duration-300 hover:shadow-2xl hover:border-emerald-500/60 flex flex-col ${
                    isLight
                      ? "bg-white border-emerald-500/30"
                      : "bg-gradient-to-b from-slate-900/90 to-slate-950/90 border-emerald-500/40"
                  }`}
                >
                  {/* The badge is pinned to the corner again. `pr-40` keeps the
                      title clear of it instead of letting it sit on top of
                      the text, and `self-start` stops the header row from
                      stretching when the badge is the taller of the two. */}
                  <div className="flex items-start gap-3.5 mb-5 pr-24">
                    <div className={`shrink-0 p-3 rounded-xl ${isLight ? "bg-emerald-50 text-good" : "bg-fill/10 text-good"}`}>
                      <FileText className="w-6 h-6" />
                    </div>
                    <div className="min-w-0">
                      <h3 className={`font-bold text-lg md:text-base ${isLight ? "text-slate-900" : "text-slate-100"}`}>
                        {t("localTitle")}
                      </h3>
                      <p className={`text-sm ${isLight ? "text-slate-500" : "text-slate-400"}`}>
                        {t("localSub")}
                      </p>
                    </div>
                  </div>
                  <div
                    className={`absolute top-0 right-0 bg-gradient-to-l from-emerald-500/20 to-teal-500/10 ${isLight ? "text-good-ink" : "text-good"} text-xs font-bold leading-none px-4 py-2 rounded-bl-2xl uppercase border-l border-b border-emerald-500/30 backdrop-blur-sm whitespace-nowrap`}
                  >
                    {t("localBadge")}
                  </div>

                  <div
                    className={`border-2 border-dashed rounded-xl p-4 sm:p-6 text-center transition cursor-pointer relative ${
                      isLight
                        ? "border-slate-300 hover:border-emerald-500 bg-slate-50"
                        : "border-slate-700 hover:border-emerald-500/50 bg-slate-950/40"
                    }`}
                  >
                    <input
                      ref={localMoreInputRef}
                      type="file"
                      accept="image/*"
                      multiple
                      onChange={(e) => handleImageUpload(e, "local")}
                      className="absolute inset-0 opacity-0 cursor-pointer"
                    />
                    {localImages.length > 0 ? (
                      <div className="space-y-3 relative z-10 pointer-events-none">
                        {localImages.length === 1 ? (
                          <img
                            src={localImages[0]}
                            alt="Local"
                            className="max-h-40 mx-auto rounded object-contain border border-slate-700"
                          />
                        ) : (
                          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 pointer-events-auto">
                            {localImages.map((src, idx) => (
                              <div key={idx} className="relative group rounded-lg overflow-hidden border border-slate-700 bg-slate-950">
                                <img src={src} alt={`Local ${idx + 1}`} className="h-24 w-full object-cover" />
                                <span className="absolute top-1 left-1 px-1.5 py-0.5 rounded bg-slate-950/80 text-[10px] font-mono text-good">
                                  #{idx + 1}
                                </span>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setLocalImages((prev) => prev.filter((_, i) => i !== idx));
                                  }}
                                  className="absolute top-1 right-1 inline-flex h-9 w-9 items-center justify-center rounded bg-red-600/90 text-white hover:bg-red-500 md:h-auto md:w-auto md:p-1"
                                  title={language === "mm" ? "ဖယ်ရှားရန်" : "Remove"}
                                >
                                  <X className="w-3 h-3" />
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                        <div className="flex flex-wrap items-center justify-center gap-2 pointer-events-auto">
                          <p className={`text-xs font-medium ${goodText}`}>
                            {language === "mm"
                              ? `${localImages.length} ပုံ တင်ပြီး (${MAX_BATCH_IMAGES} ပုံအထိ)`
                              : `${localImages.length} image(s) queued`}
                          </p>
                          {localImages.length < MAX_BATCH_IMAGES && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                localMoreInputRef.current?.click();
                              }}
                              className={`inline-flex min-h-11 min-w-11 md:min-h-0 md:min-w-0 items-center justify-center px-3 py-1.5 md:px-2.5 md:py-1 rounded-lg text-xs font-semibold ${
                                isLight
                                  ? "bg-emerald-100 text-emerald-800 hover:bg-emerald-200"
                                  : "bg-fill/20 text-good hover:bg-fill/30"
                              }`}
                            >
                              + {language === "mm" ? "ပုံထပ်ထည့်" : "Add more"}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setLocalImages([]);
                            }}
                            className="inline-flex min-h-11 min-w-11 md:min-h-0 md:min-w-0 items-center justify-center px-3 py-1.5 md:px-2.5 md:py-1 rounded-lg text-xs bg-red-500/15 text-bad hover:bg-red-500/25"
                          >
                            {localImages.length > 1
                              ? language === "mm" ? "အားလုံးဖယ်" : "Clear all"
                              : language === "mm" ? "ပုံဖယ်ရန်" : "Remove"}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-2 py-4">
                        <ImageIcon className="w-8 h-8 mx-auto text-slate-400" />
                        <p className={`text-sm font-medium ${isLight ? "text-slate-700" : "text-slate-300"}`}>
                          {t("localUploadPrompt")}
                        </p>
                        <p className={`text-xs ${isLight ? "text-slate-500" : "text-slate-400"}`}>
                          {language === "mm" ? "ပုံ ၂–၅ ပုံအထိ တစ်ပြိုင်နက် ရွေးချယ်တင်နိုင်သည်" : "Select up to 5 images at once"}
                        </p>
                      </div>
                    )}
                  </div>

                  <div className="mt-4">
                    <textarea
                      value={localText}
                      onChange={(e) => {
                        setLocalText(e.target.value);
                        safeSetLocalStorage("odds_local_text", e.target.value);
                      }}
                      placeholder={t("localTextPlaceholder")}
                      rows={3}
                      className={`w-full rounded-xl p-3.5 text-sm border transition resize-none ${
                        isLight
                          ? "bg-slate-50 border-slate-200 text-slate-900"
                          : "bg-slate-950 border-slate-800 text-slate-100 focus:border-emerald-500"
                      }`}
                    />
                  </div>

                  {/* mt-auto pins the action to the bottom of the card, so the
                      two buttons share one baseline even when one body is
                      taller. Same height, radius and leading as Scan Both. */}
                  <div className="mt-auto pt-5">
                    <button
                      onClick={handleScanLocal}
                      disabled={loadingLocal || loadingBoth}
                      className={`w-full h-11 md:h-10 px-4 rounded-xl font-bold text-sm leading-none transition-all duration-300 flex items-center justify-center gap-2 cursor-pointer shadow-md relative overflow-hidden ${
                        loadingLocal
                          ? "bg-emerald-950/80 border-2 border-emerald-500 text-good shadow-emerald-500/20 cursor-wait"
                          : "bg-fill text-on-fill hover:opacity-90 shadow-emerald-500/30"
                      }`}
                    >
                      {loadingLocal ? (
                        <>
                          <div className="flex items-center gap-2">
                            <Sparkles className={`w-4 h-4 animate-spin ${goodSoftText}`} />
                            <span>
                              {language === "mm" ? "Local စကန်ဖတ်နေသည်..." : "Scanning Local..."}
                              {localBatchStatus ? ` (${localBatchStatus.current}/${localBatchStatus.total})` : ""}
                            </span>
                            <span className="font-mono bg-fill/20 px-2 py-0.5 rounded text-xs text-good">
                              {localProgress}%
                            </span>
                            <span className={`font-mono text-xs ${goodSoftText}`}>{scanElapsed}s</span>
                          </div>
                          <div className="absolute bottom-0 left-0 right-0 h-1 bg-slate-900 overflow-hidden">
                            <div
                              className="h-full bg-gradient-to-r from-emerald-400 to-teal-300 transition-all duration-300"
                              style={{ width: `${localProgress}%` }}
                            />
                          </div>
                        </>
                      ) : (
                        <div className="flex items-center gap-2">
                          <ScanText className="w-4 h-4" />
                          <span>{t("scanLocalBtn")}</span>
                        </div>
                      )}
                    </button>
                  </div>
                </div>

                {/* Online Upload */}
                <div
                  onPaste={(e) => handleImagePaste(e, "online")}
                  className={`border rounded-3xl p-4 sm:p-7 shadow-xl relative overflow-hidden transition-all duration-300 hover:shadow-2xl hover:border-sky-500/60 flex flex-col ${
                    isLight
                      ? "bg-white border-sky-500/30"
                      : "bg-gradient-to-b from-slate-900/90 to-slate-950/90 border-sky-500/40"
                  }`}
                >
                  <div className="flex items-start gap-3.5 mb-5 pr-24">
                    <div className={`shrink-0 p-3 rounded-xl ${isLight ? "bg-slate-100 text-info-ink" : "bg-sky-500/10 text-info"}`}>
                      <ExternalLink className="w-6 h-6" />
                    </div>
                    <div className="min-w-0">
                      <h3 className={`font-bold text-lg md:text-base ${isLight ? "text-slate-900" : "text-slate-100"}`}>
                        {t("onlineTitle")}
                      </h3>
                      <p className={`text-sm ${isLight ? "text-slate-500" : "text-slate-400"}`}>
                        {t("onlineSub")}
                      </p>
                    </div>
                  </div>
                  <div
                    className={`absolute top-0 right-0 bg-gradient-to-l text-xs font-bold leading-none px-4 py-2 rounded-bl-2xl uppercase border-l border-b border-sky-500/30 backdrop-blur-sm whitespace-nowrap ${
                      isLight
                        ? "from-slate-200/70 to-slate-100/40 text-info-ink"
                        : "from-sky-500/30 to-blue-500/10 text-info"
                    }`}
                  >
                    {t("onlineBadge")}
                  </div>

                  <div
                    className={`border-2 border-dashed rounded-xl p-4 sm:p-6 text-center transition cursor-pointer relative ${
                      isLight
                        ? "border-slate-300 hover:border-sky-500 bg-slate-50"
                        : "border-slate-700 hover:border-sky-500/50 bg-slate-950/40"
                    }`}
                  >
                    <input
                      ref={onlineMoreInputRef}
                      type="file"
                      accept="image/*"
                      multiple
                      onChange={(e) => handleImageUpload(e, "online")}
                      className="absolute inset-0 opacity-0 cursor-pointer"
                    />
                    {onlineImages.length > 0 ? (
                      <div className="space-y-3 relative z-10 pointer-events-none">
                        {onlineImages.length === 1 ? (
                          <img
                            src={onlineImages[0]}
                            alt="Online"
                            className="max-h-40 mx-auto rounded object-contain border border-slate-700"
                          />
                        ) : (
                          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 pointer-events-auto">
                            {onlineImages.map((src, idx) => (
                              <div key={idx} className="relative group rounded-lg overflow-hidden border border-slate-700 bg-slate-950">
                                <img src={src} alt={`Online ${idx + 1}`} className="h-24 w-full object-cover" />
                                <span className="absolute top-1 left-1 px-1.5 py-0.5 rounded bg-slate-950/80 text-[10px] font-mono text-info">
                                  #{idx + 1}
                                </span>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setOnlineImages((prev) => prev.filter((_, i) => i !== idx));
                                  }}
                                  className="absolute top-1 right-1 inline-flex h-9 w-9 items-center justify-center rounded bg-red-600/90 text-white hover:bg-red-500 md:h-auto md:w-auto md:p-1"
                                  title={language === "mm" ? "ဖယ်ရှားရန်" : "Remove"}
                                >
                                  <X className="w-3 h-3" />
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                        <div className="flex flex-wrap items-center justify-center gap-2 pointer-events-auto">
                          <p className="text-xs text-info font-medium">
                            {language === "mm"
                              ? `${onlineImages.length} ပုံ တင်ပြီး (${MAX_BATCH_IMAGES} ပုံအထိ)`
                              : `${onlineImages.length} image(s) queued`}
                          </p>
                          {onlineImages.length < MAX_BATCH_IMAGES && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onlineMoreInputRef.current?.click();
                              }}
                              className={`inline-flex min-h-11 min-w-11 md:min-h-0 md:min-w-0 items-center justify-center px-3 py-1.5 md:px-2.5 md:py-1 rounded-lg text-xs font-semibold ${
                                isLight
                                  ? "bg-sky-100 text-sky-800 hover:bg-sky-200"
                                  : "bg-sky-500/20 text-info hover:bg-sky-500/30"
                              }`}
                            >
                              + {language === "mm" ? "ပုံထပ်ထည့်" : "Add more"}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setOnlineImages([]);
                            }}
                            className="inline-flex min-h-11 min-w-11 md:min-h-0 md:min-w-0 items-center justify-center px-3 py-1.5 md:px-2.5 md:py-1 rounded-lg text-xs bg-red-500/15 text-bad hover:bg-red-500/25"
                          >
                            {onlineImages.length > 1
                              ? language === "mm" ? "အားလုံးဖယ်" : "Clear all"
                              : language === "mm" ? "ပုံဖယ်ရန်" : "Remove"}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-2 py-4">
                        <ImageIcon className="w-8 h-8 mx-auto text-slate-400" />
                        <p className={`text-sm font-medium ${isLight ? "text-slate-700" : "text-slate-300"}`}>
                          {t("onlineUploadPrompt")}
                        </p>
                        <p className={`text-xs ${isLight ? "text-slate-500" : "text-slate-400"}`}>
                          {language === "mm" ? "ပုံ ၂–၅ ပုံအထိ တစ်ပြိုင်နက် ရွေးချယ်တင်နိုင်သည်" : "Select up to 5 images at once"}
                        </p>
                      </div>
                    )}
                  </div>

                  <div className="mt-4">
                    <textarea
                      value={onlineText}
                      onChange={(e) => {
                        setOnlineText(e.target.value);
                        safeSetLocalStorage("odds_online_text", e.target.value);
                      }}
                      placeholder={t("onlineTextPlaceholder")}
                      rows={3}
                      className={`w-full rounded-xl p-3.5 text-sm border transition resize-none ${
                        isLight
                          ? "bg-slate-50 border-slate-200 text-slate-900"
                          : "bg-slate-950 border-slate-800 text-slate-100 focus:border-sky-500"
                      }`}
                    />
                  </div>

                  <div className="mt-auto pt-5">
                    <button
                      onClick={handleScanOnline}
                      disabled={loadingOnline || loadingBoth}
                      className={`w-full h-11 md:h-10 px-4 rounded-xl font-bold text-sm leading-none transition-all duration-300 flex items-center justify-center gap-2 cursor-pointer shadow-md relative overflow-hidden ${
                        loadingOnline
                          ? "bg-sky-950/80 border-2 border-sky-500 text-info shadow-sky-500/20 cursor-wait"
                          : "bg-info-fill text-on-info-fill shadow-sky-500/30 hover:opacity-90"
                      }`}
                    >
                      {loadingOnline ? (
                        <>
                          <div className="flex items-center gap-2">
                            <Sparkles className="w-4 h-4 animate-spin text-info" />
                            <span>
                              {language === "mm" ? "Online စကန်ဖတ်နေသည်..." : "Scanning Online..."}
                              {onlineBatchStatus ? ` (${onlineBatchStatus.current}/${onlineBatchStatus.total})` : ""}
                            </span>
                            <span className="font-mono bg-sky-500/20 px-2 py-0.5 rounded text-xs text-info">
                              {onlineProgress}%
                            </span>
                            <span className="font-mono text-xs text-info/80">{scanElapsed}s</span>
                          </div>
                          <div className="absolute bottom-0 left-0 right-0 h-1 bg-slate-900 overflow-hidden">
                            <div
                              className="h-full bg-gradient-to-r from-sky-400 to-blue-300 transition-all duration-300"
                              style={{ width: `${onlineProgress}%` }}
                            />
                          </div>
                        </>
                      ) : (
                        <div className="flex items-center gap-2">
                          <ScanText className="w-4 h-4" />
                          <span>{t("scanOnlineBtn")}</span>
                        </div>
                      )}
                    </button>
                  </div>
                </div>
              </div>

              {/* Full width, same height, radius and leading as the two sheet
                  buttons (h-10 / rounded-xl / leading-none), so all three
                  read as one control group and line up with the cards. */}
              <div>
                <button
                  onClick={handleScanBoth}
                  disabled={loadingBoth || loadingLocal || loadingOnline}
                  className={`w-full h-11 md:h-10 px-4 rounded-xl font-bold text-sm leading-none transition-all duration-300 flex items-center justify-center gap-2 cursor-pointer shadow-md relative overflow-hidden ${
                    loadingBoth
                      ? "bg-gradient-to-r from-emerald-500/20 to-teal-500/20 border-2 border-emerald-500/40 text-good cursor-wait shadow-emerald-500/10"
                      : "bg-fill text-on-fill hover:opacity-90 shadow-emerald-500/20"
                  }`}
                >
                  {loadingBoth ? (
                    <>
                      <div className="flex items-center gap-2.5">
                        <Sparkles className={`w-4 h-4 animate-spin ${goodSoftText}`} />
                        <span>
                          {language === "mm" ? "စာရွက်နှစ်ခုလုံး စကန်ဖတ်နေသည်..." : "Scanning Both Sheets..."}
                        </span>
                        <span className="font-mono bg-fill/20 px-2 py-0.5 rounded text-xs text-good">
                          {bothProgress}%
                        </span>
                        <span className={`font-mono text-xs ${goodSoftText}`}>{scanElapsed}s</span>
                      </div>
                      <div className="absolute bottom-0 left-0 right-0 h-1 bg-slate-900/20 overflow-hidden">
                        <div
                          className="h-full bg-gradient-to-r from-emerald-400 to-teal-300 transition-all duration-300"
                          style={{ width: `${bothProgress}%` }}
                        />
                      </div>
                    </>
                  ) : (
                    <>
                      <ScanText className="w-4 h-4" />
                      <span>{t("scanBothBtn")}</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          )}

          {/* TAB 2: SCAN RESULT & SEAMLESS EDIT MODE */}
          {activeTab === "scan" && (
            <div className="space-y-6 animate-fadeIn">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h2 className={`font-bold text-lg md:text-base ${isLight ? "text-slate-900" : "text-white"}`}>
                    {language === "mm" ? "စကန်ဖတ်ထားသော ဇယား (Scan Result Table)" : "Scan Result Table"}
                  </h2>
                  <p className={`text-sm ${isLight ? "text-slate-500" : "text-slate-400"}`}>
                    {language === "mm"
                      ? "စာရွက်မှားဖတ်မိပါက အတန်းကို နှစ်ချက် (သို့) ဖုန်းပေါ်တွင် Edit ကိုနှိပ်၍ တိုက်ရိုက်ပြင်ဆင်/ထပ်ထည့်နိုင်သည်"
                      : "Double-click a row — or tap Edit on a phone — to edit it in place"}
                  </p>
                  {(() => {
                    const dbg = scanSubTab === "online" ? scanDebugByType.online : scanDebugByType.local;
                    if (!dbg) return null;
                    const engine =
                      dbg.pipeline === "cloud-vision"
                        ? "Cloud Vision OCR"
                        : dbg.pipeline === "two-step-fast" || dbg.pipeline === "two-step"
                        ? language === "mm"
                          ? "AI OCR (၂ အဆင့်)"
                          : "AI OCR (2-step)"
                        : dbg.pipeline === "single-pass"
                        ? language === "mm"
                          ? "AI OCR (၁ ကြိမ်)"
                          : "AI OCR (1-pass)"
                        : String(dbg.pipeline || "");
                    return (
                      <p className={`mt-1 text-[11px] ${isLight ? "text-slate-500" : "text-slate-400"}`}>
                        {language === "mm" ? "ဖတ်သည့်စနစ်" : "Read by"}: {engine}
                        {Number(dbg.expectedRows || 0) > 0 ? ` · ${dbg.rows}/${dbg.expectedRows}` : ""}
                        {dbg.cloudVision && dbg.cloudVision !== "used" && dbg.cloudVision !== "not-configured"
                          ? ` · Cloud Vision: ${String(dbg.cloudVisionError || dbg.cloudVision).slice(0, 120)}`
                          : ""}
                      </p>
                    );
                  })()}
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  {currentReferenceImage && (
                    <button
                      onClick={() => setShowReferenceImage(!showReferenceImage)}
                      className={`min-h-11 md:min-h-0 px-3.5 py-2.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition ${
                        showReferenceImage
                          ? "bg-info-fill text-on-info-fill"
                          : isLight
                          ? "bg-slate-200 text-slate-700 hover:bg-slate-300"
                          : "bg-slate-800 text-slate-200 hover:bg-slate-700"
                      }`}
                    >
                      <ZoomIn className="w-4 h-4" />
                      <span>{language === "mm" ? "မူရင်းပုံကြည့်ရန်" : "Reference Image"}</span>
                    </button>
                  )}

                  <button
                    onClick={() => handleAddMatchRow(scanSubTab)}
                    className={`min-h-11 md:min-h-0 px-3.5 py-2.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition ${
                      isLight
                        ? "bg-emerald-100 text-good hover:bg-emerald-200"
                        : "bg-fill/15 text-good hover:bg-fill/25 border border-emerald-500/30"
                    }`}
                  >
                    <Plus className="w-4 h-4" />
                    <span>{language === "mm" ? "ပွဲထည့်မည်" : "Add Match"}</span>
                  </button>

                  {/* Edit mode is entered by double-clicking a row in the table
                      (and left the same way); below md an explicit Edit button
                      toggles the same state because double-tap is unreliable. */}

                  <button
                    onClick={handleExportScanCsv}
                    disabled={currentScannedList.length === 0}
                    className={`min-h-11 md:min-h-0 px-3.5 py-2.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition disabled:opacity-40 disabled:cursor-not-allowed ${
                      isLight
                        ? "bg-slate-200 text-slate-800 hover:bg-slate-300"
                        : "bg-slate-800 text-slate-200 hover:bg-slate-700 border border-slate-700"
                    }`}
                  >
                    <Download className="w-4 h-4" />
                    <span>{language === "mm" ? "CSV ထုတ်ရန်" : "Export CSV"}</span>
                  </button>

                  <button
                    onClick={clearScannedData}
                    title={language === "mm" ? "စကန်ဒေတာများ ဖျက်မည်" : "Clear Scanned Data"}
                    className={`min-h-11 md:min-h-0 px-3.5 py-2.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition ${
                      isLight
                        ? "bg-red-100 text-bad hover:bg-red-200"
                        : "bg-red-950/60 text-bad hover:bg-red-900/60 border border-red-500/30"
                    }`}
                  >
                    <Trash2 className="w-4 h-4" />
                    <span>{language === "mm" ? "ဖျက်မည်" : "Clear"}</span>
                  </button>

                  <div
                    className={`p-1.5 rounded-2xl border flex flex-wrap items-center gap-1.5 ${
                      isLight ? "bg-white border-slate-200" : "bg-slate-900 border-slate-800"
                    }`}
                  >
                    <button
                      onClick={() => {
                        setScanSubTab("local");
                        setRefImageIdx(0);
                      }}
                      className={`inline-flex min-h-11 md:min-h-0 items-center justify-center px-4 py-2 rounded-xl text-xs font-bold transition ${
                        scanSubTab === "local"
                          ? "bg-fill text-on-fill shadow-sm"
                          : isLight
                          ? "text-slate-700 hover:bg-slate-100"
                          : "text-slate-300 hover:bg-slate-800"
                      }`}
                    >
                      Local Baseline ({localScanned.length})
                    </button>
                    <button
                      onClick={() => {
                        setScanSubTab("online");
                        setRefImageIdx(0);
                      }}
                      className={`inline-flex min-h-11 md:min-h-0 items-center justify-center px-4 py-2 rounded-xl text-xs font-bold transition ${
                        scanSubTab === "online"
                          ? "bg-info-fill text-on-info-fill shadow-sm"
                          : isLight
                          ? "text-slate-700 hover:bg-slate-100"
                          : "text-slate-300 hover:bg-slate-800"
                      }`}
                    >
                      Online Website ({onlineScanned.length})
                    </button>
                  </div>
                </div>
              </div>

              {showReferenceImage && currentReferenceImage && (
                <div
                  className={`border rounded-2xl p-4 ${
                    isLight ? "bg-white border-slate-200" : "bg-slate-900 border-slate-800"
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold text-info">
                        {scanSubTab === "local" ? "Local Baseline Image" : "Online Website Image"}
                      </span>
                      {currentReferenceImages.length > 1 && (
                        <div className="flex items-center gap-1">
                          {currentReferenceImages.map((_, idx) => (
                            <button
                              key={idx}
                              type="button"
                              onClick={() => setRefImageIdx(idx)}
                              className={`inline-flex min-h-11 min-w-11 md:min-h-0 md:min-w-0 items-center justify-center px-2 py-0.5 rounded text-xs font-mono font-bold transition ${
                                safeRefImageIdx === idx
                                  ? "bg-info-fill text-on-info-fill"
                                  : isLight
                                    ? "bg-slate-200 text-slate-700 hover:bg-slate-300"
                                    : "bg-slate-800 text-slate-300 hover:bg-slate-700"
                              }`}
                            >
                              #{idx + 1}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                    <button
                      onClick={() => setShowReferenceImage(false)}
                      className="inline-flex min-h-11 md:min-h-0 items-center px-2 text-xs text-slate-400 hover:text-slate-200"
                    >
                      {language === "mm" ? "ပိတ်ရန်" : "Close"}
                    </button>
                  </div>
                  <img
                    src={currentReferenceImage}
                    alt="Reference"
                    className="max-h-96 mx-auto rounded-lg object-contain border border-slate-700"
                  />
                </div>
              )}

              {currentScannedList.length === 0 ? (
                <div
                  className={`text-center py-12 sm:py-20 rounded-2xl border ${
                    isLight ? "bg-white border-slate-200" : "bg-slate-900/40 border-slate-800"
                  }`}
                >
                  <ScanText className="w-12 h-12 text-slate-500 mx-auto mb-3" />
                  <p className={`text-base font-medium ${isLight ? "text-slate-700" : "text-slate-300"}`}>
                    {language === "mm"
                      ? "ဒေတာ မရှိသေးပါ။ Dashboard တွင် Scan ဖတ်ပါ (သို့) 'ပွဲထည့်မည်' ဖြင့် ကိုယ်တိုင်ထည့်ပါ။"
                      : "No matches yet. Scan from Dashboard or click 'Add Match'."}
                  </p>
                </div>
              ) : (
                <div className="space-y-6">
                  <div
                    className={`border rounded-2xl p-4 sm:p-6 shadow-md overflow-hidden ${
                      isLight ? "bg-white border-slate-200" : "bg-slate-900/90 border-slate-800"
                    }`}
                  >
                    <div
                      className={`flex flex-wrap items-center justify-between gap-2 mb-4 pb-3 border-b ${
                        isLight ? "border-slate-200" : "border-slate-800"
                      }`}
                    >
                      <h3
                        className={`font-bold text-base md:text-sm flex items-center gap-2.5 ${
                          scanSubTab === "local" ? goodText : "text-info"
                        }`}
                      >
                        <FileText className="w-4 h-4" />
                        {scanSubTab === "local" ? "Local Baseline Odds Sheet" : "Online Website Odds Sheet"}
                      </h3>
                      <span className={`hidden md:inline text-xs font-mono ${warnText}`}>
                        {isEditMode
                          ? language === "mm"
                            ? "ပြင်ဆင်ရန် အတန်းကို နှစ်ချက်နှိပ်ပါ"
                            : "Seamless Editing Active"
                          : language === "mm"
                          ? "Clean View Mode"
                          : "View Mode"}
                      </span>
                      {/* Touch devices cannot double-click reliably, so phones get
                          an explicit edit-mode switch that mirrors row double-click. */}
                      <button
                        type="button"
                        onClick={() => setIsEditMode((on) => !on)}
                        aria-pressed={isEditMode}
                        className={`md:hidden inline-flex min-h-11 items-center gap-1.5 rounded-lg border px-3.5 text-xs font-bold transition ${
                          isEditMode
                            ? "bg-amber-500 border-amber-400 text-slate-950"
                            : isLight
                            ? "bg-slate-100 border-slate-300 text-slate-700 hover:bg-slate-200"
                            : "bg-slate-800 border-slate-700 text-slate-200 hover:bg-slate-700"
                        }`}
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        {isEditMode
                          ? language === "mm"
                            ? "ပြင်ဆင်မှု ပြီးပါပြီ"
                            : "Done"
                          : language === "mm"
                          ? "ပြင်ဆင်ရန်"
                          : "Edit"}
                      </button>
                    </div>

                    {/* Price-change toolbar: freeze today's prices, re-scan, then
                        the changed rows are struck through and shown in red. */}
                    <div
                      className={`flex flex-wrap items-center gap-2 mb-3 p-2 rounded-xl border ${
                        isLight ? "bg-slate-50 border-slate-200" : "bg-slate-950/60 border-slate-800"
                      }`}
                    >
                      <button
                        onClick={() => snapshotBaseline(scanSubTab)}
                        className="inline-flex min-h-11 md:min-h-0 items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500/15 border border-amber-500/40 text-warn text-xs font-semibold hover:bg-amber-500/25 transition-colors"
                        title={t("baselineHelp")}
                      >
                        <History className="w-3.5 h-3.5" />
                        {t("baselineSave")}
                      </button>
                      <span
                        className={`text-xs px-2.5 py-1.5 rounded-lg font-mono ${
                          currentChangedCount > 0
                            ? "bg-red-500/15 text-bad border border-red-500/40"
                            : isLight
                            ? "text-slate-500"
                            : "text-slate-500"
                        }`}
                      >
                        {currentChangedCount > 0
                          ? `${currentChangedCount} ${t("changedRows")}`
                          : t("noChange")}
                      </span>
                      {currentChangedCount > 0 && (
                        <button
                          onClick={() => clearChanges(scanSubTab)}
                          className={`inline-flex min-h-11 md:min-h-0 items-center text-xs px-2.5 py-1.5 rounded-lg border transition-colors ${
                            isLight
                              ? "border-slate-300 text-slate-600 hover:bg-slate-100"
                              : "border-slate-700 text-slate-400 hover:bg-slate-800"
                          }`}
                        >
                          {t("clearChanges")}
                        </button>
                      )}
                    </div>

                    {/* Desktop (md and up): the original fixed grid. */}
                    <div className="hidden md:block">
                    <div className="w-full overflow-x-auto">
                      <table className="w-full min-w-[840px] text-left text-sm border-collapse table-fixed">
                        {/* One grid for both modes: entering or leaving edit
                            mode must not shift a single column, so the widths
                            never depend on isEditMode. */}
                        <colgroup>
                          {/* 9 + 19 + 19 + 13 + 13 + 13 + 14 = 100 */}
                          <col className="w-[9%]" />
                          <col className="w-[19%]" />
                          <col className="w-[19%]" />
                          <col className="w-[13%]" />
                          <col className="w-[13%]" />
                          <col className="w-[13%]" />
                          <col className="w-[14%]" />
                        </colgroup>
                        <thead>
                          <tr
                            className={`border-b ${
                              isLight
                                ? "bg-slate-100 text-slate-800 border-slate-300"
                                : "bg-slate-950 text-slate-200 border-slate-700"
                            }`}
                          >
                            <th className="py-3 px-2 border border-slate-700/30 text-center">အချိန်</th>
                            <th className="py-3 px-3 border border-slate-700/30">အိမ်ရှင် (Home)</th>
                            <th className="py-3 px-3 border border-slate-700/30">ဧည့်သည် (Away)</th>
                            <th className="py-3 px-2 border border-slate-700/30 text-center">Body 1</th>
                            <th className="py-3 px-2 border border-slate-700/30 text-center">Body 2</th>
                            <th className="py-3 px-2 border border-slate-700/30 text-center">G ↑</th>
                            <th className="py-3 px-2 border border-slate-700/30 text-center">G ↓</th>
                          </tr>
                        </thead>
                        <tbody>
                          {Object.entries(groupByDefaultLeague(currentScannedList)).map(([leagueName, entries]) => (
                            <React.Fragment key={leagueName}>
                              {/* League header spans the whole grid. The column
                                  tracks are identical in both modes, so
                                  toggling edit mode never shifts a column. */}
                              <tr
                                className={`font-bold text-center ${
                                  isLight ? "bg-slate-200 text-slate-900" : "bg-slate-800 text-good"
                                }`}
                              >
                                <td
                                  colSpan={7}
                                  className="py-2.5 px-4 border border-slate-700/30 text-sm tracking-wide select-none"
                                >
                                  {leagueName}
                                </td>
                              </tr>
                              {entries.map(({ match: m, globalIndex }) => {
                                const inputClass = `w-full bg-transparent text-sm focus:outline-none focus:ring-1 focus:ring-emerald-400 rounded px-1 ${
                                  isLight ? "text-slate-900" : "text-slate-100"
                                }`;
                                const bodyChanged = hasChange(m.handicap, m.prevHandicap);
                                const priceChanged = hasChange(m.awayOdds, m.prevAwayOdds);
                                const goalUpChanged = hasChange(m.goalLine, m.prevGoalLine);
                                const goalDownChanged = hasChange(m.goalDown, m.prevGoalDown);
                                // Local sheets print both Body cells and both goal lines on
                                // most rows. A blank cell is legal (some rows truly have no
                                // G ↑ / G ↓), but a blank Body or a missing ↑ is usually a
                                // scan miss — flag it so the user can check the row.
                                const rowWarnings: string[] = [];
                                if (scanSubTab === "local") {
                                  if (!m.handicap) rowWarnings.push(language === "mm" ? "Body 1 ဗလာ" : "Body 1 blank");
                                  if (!m.awayOdds) rowWarnings.push(language === "mm" ? "Body 2 ဗလာ" : "Body 2 blank");
                                  if (!m.homeHasArrow && !m.awayHasArrow)
                                    rowWarnings.push(language === "mm" ? "↑ မပါ" : "no ↑");
                                  if (!m.goalLine && !m.goalDown)
                                    rowWarnings.push(language === "mm" ? "G ↑/↓ ဗလာ" : "G ↑/↓ blank");
                                  if (m.nameCheck === "diff")
                                    rowWarnings.push(
                                      language === "mm"
                                        ? `အသင်းနာမည် နှစ်ကြိမ်ဖတ်တာ မတူ (${m.nameAltHome || "-"} / ${
                                            m.nameAltAway || "-"
                                          })`
                                        : `team name read twice, differs (${m.nameAltHome || "-"} / ${
                                            m.nameAltAway || "-"
                                          })`
                                    );
                                }
                                return (
                                  <tr
                                    key={globalIndex}
                                    onDoubleClick={(e) => {
                                      // A double-click inside a field selects a
                                      // word — it must not also toggle the mode.
                                      if ((e.target as HTMLElement).closest("input, textarea, select, button")) {
                                        return;
                                      }
                                      setIsEditMode((on) => !on);
                                    }}
                                    title={
                                      isEditMode
                                        ? language === "mm"
                                          ? "ထပ်နှိပ်၍ ပြပုံစံ ပြန်ကြည့်ရန်"
                                          : "Double-click to view"
                                        : language === "mm"
                                        ? "ထပ်နှိပ်၍ ပြင်ရန်"
                                        : "Double-click to edit"
                                    }
                                    className={`border-b border-slate-700/20 select-none ${
                                      isEditMode
                                        ? isLight
                                          ? "hover:bg-amber-50"
                                          : "hover:bg-slate-800/60"
                                        : isLight
                                        ? "hover:bg-slate-50"
                                        : "hover:bg-slate-800/40"
                                    }`}
                                  >
                                    <td
                                      className={`py-2.5 px-2 border border-slate-700/20 text-center font-mono whitespace-nowrap ${
                                        isLight ? "text-slate-600" : "text-slate-400"
                                      }`}
                                    >
                                      {isEditMode ? (
                                        <input
                                          type="text"
                                          value={m.time}
                                          onChange={(e) =>
                                            handleMatchFieldChange(scanSubTab, globalIndex, "time", e.target.value)
                                          }
                                          className={`${inputClass} text-center font-mono`}
                                        />
                                      ) : (
                                        <span className="truncate">{localTimeOnly(m.time)}</span>
                                      )}
                                      {rowWarnings.length > 0 && (
                                        <span
                                          title={rowWarnings.join(" · ")}
                                          className="block mt-1 text-[10px] leading-tight font-sans font-semibold text-warn"
                                        >
                                          ⚠ {rowWarnings.length}
                                        </span>
                                      )}
                                    </td>
                                    <td className="py-2.5 px-2 border border-slate-700/20 font-medium">
                                      {isEditMode ? (
                                        <div className="flex items-center gap-1">
                                          {/* Nothing is marked until the user
                                              picks a side. Clicking here hands
                                              the marker to the home team. */}
                                          <button
                                            type="button"
                                            onClick={() => handlePickArrow(globalIndex, false)}
                                            title="နှိပ်ရင် ↑ ဤအသင်း (ပေါ်အသင်း) ဘက်သို့ ရောက်မည်"
                                            className={`shrink-0 w-6 h-6 rounded text-xs font-bold border ${
                                              isSet(m.homeHasArrow)
                                                ? "bg-sky-500/25 border-sky-400 text-info"
                                                : "border-dashed border-slate-600 text-slate-600 hover:text-slate-400"
                                            }`}
                                          >
                                            ↑
                                          </button>
                                          <input
                                            type="text"
                                            value={m.homeTeam}
                                            placeholder="Home team"
                                            onChange={(e) =>
                                              handleMatchFieldChange(scanSubTab, globalIndex, "homeTeam", e.target.value)
                                            }
                                            className={inputClass}
                                          />
                                        </div>
                                      ) : (
                                        <span className="inline-flex items-center gap-1 min-w-0">
                                          {isSet(m.homeHasArrow) && (
                                            <span
                                              className="text-info font-bold leading-none shrink-0"
                                              title="ကြေးရှိသော အပေါ်အသင်း"
                                            >
                                              ↑
                                            </span>
                                          )}
                                          <span className="truncate">{m.homeTeam || "-"}</span>
                                        </span>
                                      )}
                                      {m.nameCheck === "diff" && m.nameAltHome && (
                                        <span
                                          className="block mt-0.5 text-[10px] leading-tight text-warn/90"
                                          title={
                                            language === "mm"
                                              ? "ဒုတိယအကြိမ်ဖတ်တာ — ဒီစာလုံးနဲ့ မတူပါ"
                                              : "Second read disagreed — it saw this instead"
                                          }
                                        >
                                          2nd: {m.nameAltHome}
                                        </span>
                                      )}
                                    </td>
                                    <td className="py-2.5 px-2 border border-slate-700/20 font-medium">
                                      {isEditMode ? (
                                        <div className="flex items-center gap-1">
                                          {/* Same picker as the home cell —
                                              nothing is marked automatically. */}
                                          <button
                                            type="button"
                                            onClick={() => handlePickArrow(globalIndex, true)}
                                            title="နှိပ်ရင် ↑ ဤအသင်း (ပေါ်အသင်း) ဘက်သို့ ရောက်မည်"
                                            className={`shrink-0 w-6 h-6 rounded text-xs font-bold border ${
                                              isSet(m.awayHasArrow)
                                                ? "bg-sky-500/25 border-sky-400 text-info"
                                                : "border-dashed border-slate-600 text-slate-600 hover:text-slate-400"
                                            }`}
                                          >
                                            ↑
                                          </button>
                                          <input
                                            type="text"
                                            value={m.awayTeam}
                                            placeholder="Away team"
                                            onChange={(e) =>
                                              handleMatchFieldChange(scanSubTab, globalIndex, "awayTeam", e.target.value)
                                            }
                                            className={inputClass}
                                          />
                                        </div>
                                      ) : (
                                        <span className="inline-flex items-center gap-1 min-w-0">
                                          {isSet(m.awayHasArrow) && (
                                            <span
                                              className="text-info font-bold leading-none shrink-0"
                                              title="ကြေးရှိသော အပေါ်အသင်း"
                                            >
                                              ↑
                                            </span>
                                          )}
                                          <span className="truncate">{m.awayTeam || "-"}</span>
                                        </span>
                                      )}
                                      {m.nameCheck === "diff" && m.nameAltAway && (
                                        <span
                                          className="block mt-0.5 text-[10px] leading-tight text-warn/90"
                                          title={
                                            language === "mm"
                                              ? "ဒုတိယအကြိမ်ဖတ်တာ — ဒီစာလုံးနဲ့ မတူပါ"
                                              : "Second read disagreed — it saw this instead"
                                          }
                                        >
                                          2nd: {m.nameAltAway}
                                        </span>
                                      )}
                                    </td>
                                    {/* Body 1 — မူလဂိုးလိုင်းကြေး; old price struck through, new one red */}
                                    <td
                                      className={`py-2.5 px-2 border border-slate-700/20 text-center font-mono whitespace-nowrap ${
                                        bodyChanged
                                          ? "text-bad"
                                          : isLight
                                          ? "text-slate-900"
                                          : "text-slate-100"
                                      }`}
                                    >
                                      {isEditMode ? (
                                        <div className="flex flex-col gap-0.5 w-full min-w-0">
                                          <input
                                            type="text"
                                            value={m.handicap}
                                            onChange={(e) =>
                                              handleMatchFieldChange(scanSubTab, globalIndex, "handicap", e.target.value)
                                            }
                                            className="w-full bg-transparent text-center font-mono text-sm focus:outline-none focus:ring-1 focus:ring-emerald-400 rounded px-1"
                                          />
                                          <input
                                            type="text"
                                            value={m.prevHandicap || ""}
                                            placeholder="အရင်"
                                            title="5:30pm မတိုင်မီ မူလကြေး (ခြစ်ပြရန်)"
                                            onChange={(e) =>
                                              handleMatchFieldChange(
                                                scanSubTab,
                                                globalIndex,
                                                "prevHandicap",
                                                e.target.value
                                              )
                                            }
                                            className={`w-full bg-transparent text-center font-mono text-[11px] line-through opacity-70 focus:outline-none focus:ring-1 focus:ring-red-400 rounded px-1 ${
                                              isLight ? "text-slate-500" : "text-slate-400"
                                            }`}
                                          />
                                        </div>
                                      ) : bodyChanged ? (
                                        // Mirrors the printed sheet: old price struck
                                        // through on the LEFT, new red price on the
                                        // RIGHT, on the same line.
                                        <span className="inline-flex items-baseline gap-1.5 whitespace-nowrap">
                                          <span className="line-through opacity-50 text-xs">{m.prevHandicap}</span>
                                          <span>{m.handicap}</span>
                                        </span>
                                      ) : (
                                        <span>{m.handicap || "-"}</span>
                                      )}
                                    </td>
                                    {/* Body 2 — that team's price */}
                                    <td
                                      className={`py-2.5 px-2 border border-slate-700/20 text-center font-mono whitespace-nowrap ${
                                        priceChanged
                                          ? "text-bad font-bold"
                                          : isLight
                                          ? "text-slate-900"
                                          : "text-slate-100"
                                      }`}
                                    >
                                      {isEditMode ? (
                                        <div className="flex flex-col gap-0.5 w-full min-w-0">
                                          <input
                                            type="text"
                                            value={m.awayOdds}
                                            onChange={(e) =>
                                              handleMatchFieldChange(scanSubTab, globalIndex, "awayOdds", e.target.value)
                                            }
                                            className={`${inputClass} text-center font-mono`}
                                          />
                                          <input
                                            type="text"
                                            value={m.prevAwayOdds || ""}
                                            placeholder="အရင်"
                                            title="5:30pm မတိုင်မီ မူလကြေး (ခြစ်ပြရန်)"
                                            onChange={(e) =>
                                              handleMatchFieldChange(
                                                scanSubTab,
                                                globalIndex,
                                                "prevAwayOdds",
                                                e.target.value
                                              )
                                            }
                                            className={`w-full bg-transparent text-center font-mono text-[11px] line-through opacity-70 focus:outline-none focus:ring-1 focus:ring-red-400 rounded px-1 ${
                                              isLight ? "text-slate-500" : "text-slate-400"
                                            }`}
                                          />
                                        </div>
                                      ) : priceChanged ? (
                                        // Mirrors the printed sheet: old price struck
                                        // through on the LEFT, new red price on the
                                        // RIGHT, on the same line.
                                        <span className="inline-flex items-baseline gap-1.5 whitespace-nowrap">
                                          <span className="line-through opacity-50 text-xs">{m.prevAwayOdds}</span>
                                          <span>{m.awayOdds}</span>
                                        </span>
                                      ) : (
                                        <span>{m.awayOdds || "-"}</span>
                                      )}
                                    </td>
                                    {/* G ↑ — left-hand progress column, owned by the ↑ side */}
                                    <td
                                      className={`py-2.5 px-2 border border-slate-700/20 text-center font-mono whitespace-nowrap ${
                                        goalUpChanged ? "text-bad font-bold" : isLight ? "text-slate-900" : "text-slate-100"
                                      }`}
                                    >
                                      {isEditMode ? (
                                        <div className="flex flex-col gap-0.5 w-full min-w-0">
                                          <input
                                            type="text"
                                            value={m.goalLine || ""}
                                            onChange={(e) =>
                                              handleMatchFieldChange(scanSubTab, globalIndex, "goalLine", e.target.value)
                                            }
                                            className={`w-full bg-transparent text-center font-mono text-sm focus:outline-none focus:ring-1 focus:ring-emerald-400 rounded px-1 ${
                                              isLight ? "text-slate-900" : "text-slate-100"
                                            }`}
                                          />
                                          <input
                                            type="text"
                                            value={m.prevGoalLine || ""}
                                            placeholder="အရင်"
                                            title="5:30pm မတိုင်မီ မူလကြေး (ခြစ်ပြရန်)"
                                            onChange={(e) =>
                                              handleMatchFieldChange(
                                                scanSubTab,
                                                globalIndex,
                                                "prevGoalLine",
                                                e.target.value
                                              )
                                            }
                                            className={`w-full bg-transparent text-center font-mono text-[11px] line-through opacity-70 focus:outline-none focus:ring-1 focus:ring-red-400 rounded px-1 ${
                                              isLight ? "text-slate-500" : "text-slate-400"
                                            }`}
                                          />
                                        </div>
                                      ) : goalUpChanged ? (
                                        // Mirrors the printed sheet: old price struck
                                        // through on the LEFT, new red price on the
                                        // RIGHT, on the same line.
                                        <span className="inline-flex items-baseline gap-1.5 whitespace-nowrap">
                                          <span className="line-through opacity-50 text-xs">{m.prevGoalLine}</span>
                                          <span>{m.goalLine}</span>
                                        </span>
                                      ) : (
                                        <span>{m.goalLine || "-"}</span>
                                      )}
                                    </td>
                                    {/* G ↓ — far-right column: the Goal Under line (ဂိုးအောက်) */}
                                    <td
                                      className={`py-2.5 px-2 border border-slate-700/20 text-center font-mono whitespace-nowrap ${
                                        goalDownChanged ? "text-bad font-bold" : isLight ? "text-slate-900" : "text-slate-100"
                                      }`}
                                    >
                                      {isEditMode ? (
                                        <div className="flex flex-col gap-0.5 w-full min-w-0">
                                          <input
                                            type="text"
                                            value={m.goalDown || ""}
                                            onChange={(e) =>
                                              handleMatchFieldChange(scanSubTab, globalIndex, "goalDown", e.target.value)
                                            }
                                            className={`w-full bg-transparent text-center font-mono text-sm focus:outline-none focus:ring-1 focus:ring-emerald-400 rounded px-1 ${
                                              isLight ? "text-slate-900" : "text-slate-100"
                                            }`}
                                          />
                                          <input
                                            type="text"
                                            value={m.prevGoalDown || ""}
                                            placeholder="အရင်"
                                            title="5:30pm မတိုင်မီ မူလကြေး (ခြစ်ပြရန်)"
                                            onChange={(e) =>
                                              handleMatchFieldChange(
                                                scanSubTab,
                                                globalIndex,
                                                "prevGoalDown",
                                                e.target.value
                                              )
                                            }
                                            className={`w-full bg-transparent text-center font-mono text-[11px] line-through opacity-70 focus:outline-none focus:ring-1 focus:ring-red-400 rounded px-1 ${
                                              isLight ? "text-slate-500" : "text-slate-400"
                                            }`}
                                          />
                                        </div>
                                      ) : goalDownChanged ? (
                                        // Mirrors the printed sheet: old price struck
                                        // through on the LEFT, new red price on the
                                        // RIGHT, on the same line.
                                        <span className="inline-flex items-baseline gap-1.5 whitespace-nowrap">
                                          <span className="line-through opacity-50 text-xs">{m.prevGoalDown}</span>
                                          <span>{m.goalDown}</span>
                                        </span>
                                      ) : (
                                        m.goalDown || <span className="opacity-40">-</span>
                                      )}
                                    </td>
                                    {/* The delete action floats over the last
                                        cell instead of owning a column of its
                                        own, so the grid stays fixed. The cell
                                        must be positioned itself — `absolute`
                                        would otherwise resolve against the
                                        table and stack every button. */}
                                    {isEditMode && (
                                      <td className="relative w-0 p-0 border-0">
                                        <button
                                          onClick={() => handleDeleteMatchRow(scanSubTab, globalIndex)}
                                          className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1.5 rounded-lg text-bad hover:bg-red-500/15"
                                          title="Delete row"
                                        >
                                          <Trash2 className="w-4 h-4" />
                                        </button>
                                      </td>
                                    )}
                                  </tr>
                                );
                              })}
                            </React.Fragment>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    </div>

                    {/* Mobile (below md): the same sheet as stacked cards so
                        nothing scrolls sideways. League grouping, edit mode,
                        warnings and price-change markers mirror the table. */}
                    <div className="md:hidden space-y-5">
                      {Object.entries(groupByDefaultLeague(currentScannedList)).map(([leagueName, entries]) => (
                        <div key={leagueName} className="space-y-2.5">
                          <div
                            className={`rounded-lg border px-3 py-2 text-center text-sm font-bold tracking-wide select-none ${
                              isLight
                                ? "bg-slate-200 border-slate-300 text-slate-900"
                                : "bg-slate-800 border-slate-700 text-good"
                            }`}
                          >
                            {leagueName}
                          </div>
                          {entries.map(({ match: m, globalIndex }) => {
                            const cardInputBase = `min-w-0 rounded-lg border bg-transparent px-2.5 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-emerald-400 ${
                              isLight
                                ? "border-slate-300 text-slate-900 placeholder:text-slate-400"
                                : "border-slate-700 text-slate-100 placeholder:text-slate-500"
                            }`;
                            const cardPrevInputClass = `w-full min-w-0 rounded-lg border bg-transparent px-2.5 py-2 text-center font-mono text-[11px] line-through opacity-70 focus:outline-none focus:ring-1 focus:ring-red-400 ${
                              isLight
                                ? "border-slate-200 text-slate-500 placeholder:text-slate-400"
                                : "border-slate-800 text-slate-400 placeholder:text-slate-600"
                            }`;
                            const bodyChanged = hasChange(m.handicap, m.prevHandicap);
                            const priceChanged = hasChange(m.awayOdds, m.prevAwayOdds);
                            const goalUpChanged = hasChange(m.goalLine, m.prevGoalLine);
                            const goalDownChanged = hasChange(m.goalDown, m.prevGoalDown);
                            // Same checks as the desktop grid above, so a cell
                            // never warns in one layout and stays silent in the other.
                            const rowWarnings: string[] = [];
                            if (scanSubTab === "local") {
                              if (!m.handicap) rowWarnings.push(language === "mm" ? "Body 1 ဗလာ" : "Body 1 blank");
                              if (!m.awayOdds) rowWarnings.push(language === "mm" ? "Body 2 ဗလာ" : "Body 2 blank");
                              if (!m.homeHasArrow && !m.awayHasArrow)
                                rowWarnings.push(language === "mm" ? "↑ မပါ" : "no ↑");
                              if (!m.goalLine && !m.goalDown)
                                rowWarnings.push(language === "mm" ? "G ↑/↓ ဗလာ" : "G ↑/↓ blank");
                              if (m.nameCheck === "diff")
                                rowWarnings.push(
                                  language === "mm"
                                    ? `အသင်းနာမည် နှစ်ကြိမ်ဖတ်တာ မတူ (${m.nameAltHome || "-"} / ${m.nameAltAway || "-"})`
                                    : `team name read twice, differs (${m.nameAltHome || "-"} / ${m.nameAltAway || "-"})`
                                );
                            }
                            const arrowButtonClass = (on: boolean) =>
                              `inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-sm font-bold border ${
                                on
                                  ? "bg-sky-500/25 border-sky-400 text-info"
                                  : "border-dashed border-slate-600 text-slate-600 hover:text-slate-400"
                              }`;
                            const warningBadge = rowWarnings.length > 0 && (
                              <span
                                title={rowWarnings.join(" · ")}
                                className="inline-flex shrink-0 items-center rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] leading-tight font-sans font-semibold text-warn"
                              >
                                ⚠ {rowWarnings.length}
                              </span>
                            );
                            const priceBoxClass = `rounded-lg border p-2.5 ${
                              isLight ? "bg-slate-50 border-slate-200" : "bg-slate-900/60 border-slate-800"
                            }`;
                            const priceLabelClass = `text-[11px] font-semibold ${
                              isLight ? "text-slate-500" : "text-slate-400"
                            }`;
                            return (
                              <div
                                key={globalIndex}
                                onDoubleClick={(e) => {
                                  if ((e.target as HTMLElement).closest("input, textarea, select, button")) return;
                                  setIsEditMode((on) => !on);
                                }}
                                className={`rounded-xl border p-3.5 space-y-3 ${
                                  isLight ? "bg-white border-slate-200" : "bg-slate-950/40 border-slate-800"
                                }`}
                              >
                                {/* Time + warning badge + delete (edit mode only) */}
                                <div className="flex items-center justify-between gap-2">
                                  <div className="flex min-w-0 flex-1 items-center gap-2">
                                    {isEditMode ? (
                                      <input
                                        type="text"
                                        value={m.time}
                                        onChange={(e) =>
                                          handleMatchFieldChange(scanSubTab, globalIndex, "time", e.target.value)
                                        }
                                        className={`${cardInputBase} w-24 shrink-0 text-center font-mono`}
                                      />
                                    ) : (
                                      <span className={`text-sm font-mono ${isLight ? "text-slate-600" : "text-slate-400"}`}>
                                        {localTimeOnly(m.time)}
                                      </span>
                                    )}
                                    {warningBadge}
                                  </div>
                                  {isEditMode && (
                                    <button
                                      type="button"
                                      onClick={() => handleDeleteMatchRow(scanSubTab, globalIndex)}
                                      title="Delete row"
                                      aria-label="Delete row"
                                      className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-bad hover:bg-red-500/15"
                                    >
                                      <Trash2 className="w-4 h-4" />
                                    </button>
                                  )}
                                </div>

                                {rowWarnings.length > 0 && (
                                  <p className="text-xs md:text-[11px] leading-snug text-warn">{rowWarnings.join(" · ")}</p>
                                )}

                                {/* Home / Away teams */}
                                <div className="space-y-2">
                                  {isEditMode ? (
                                    <>
                                      <div className="flex items-center gap-2">
                                        <button
                                          type="button"
                                          onClick={() => handlePickArrow(globalIndex, false)}
                                          title="နှိပ်ရင် ↑ ဤအသင်း (ပေါ်အသင်း) ဘက်သို့ ရောက်မည်"
                                          className={arrowButtonClass(isSet(m.homeHasArrow))}
                                        >
                                          ↑
                                        </button>
                                        <input
                                          type="text"
                                          value={m.homeTeam}
                                          placeholder="Home team"
                                          onChange={(e) =>
                                            handleMatchFieldChange(scanSubTab, globalIndex, "homeTeam", e.target.value)
                                          }
                                          className={`${cardInputBase} w-full font-medium`}
                                        />
                                      </div>
                                      {m.nameCheck === "diff" && m.nameAltHome && (
                                        <p className="pl-[52px] text-[11px] leading-tight text-warn/90">
                                          2nd: {m.nameAltHome}
                                        </p>
                                      )}
                                      <div className="flex items-center gap-2">
                                        <button
                                          type="button"
                                          onClick={() => handlePickArrow(globalIndex, true)}
                                          title="နှိပ်ရင် ↑ ဤအသင်း (ပေါ်အသင်း) ဘက်သို့ ရောက်မည်"
                                          className={arrowButtonClass(isSet(m.awayHasArrow))}
                                        >
                                          ↑
                                        </button>
                                        <input
                                          type="text"
                                          value={m.awayTeam}
                                          placeholder="Away team"
                                          onChange={(e) =>
                                            handleMatchFieldChange(scanSubTab, globalIndex, "awayTeam", e.target.value)
                                          }
                                          className={`${cardInputBase} w-full font-medium`}
                                        />
                                      </div>
                                      {m.nameCheck === "diff" && m.nameAltAway && (
                                        <p className="pl-[52px] text-[11px] leading-tight text-warn/90">
                                          2nd: {m.nameAltAway}
                                        </p>
                                      )}
                                    </>
                                  ) : (
                                    <div className="space-y-1.5">
                                      <div className="flex items-center gap-2">
                                        <span
                                          title={isSet(m.homeHasArrow) ? "ကြေးရှိသော အပေါ်အသင်း" : undefined}
                                          className={`w-4 shrink-0 text-center text-sm font-bold leading-none ${
                                            isSet(m.homeHasArrow) ? "text-info" : "opacity-0"
                                          }`}
                                        >
                                          ↑
                                        </span>
                                        <span
                                          className={`min-w-0 flex-1 break-words text-sm font-medium ${
                                            isLight ? "text-slate-900" : "text-slate-100"
                                          }`}
                                        >
                                          {m.homeTeam || "-"}
                                        </span>
                                      </div>
                                      {m.nameCheck === "diff" && m.nameAltHome && (
                                        <span
                                          className="block pl-6 text-[11px] leading-tight text-warn/90"
                                          title={
                                            language === "mm"
                                              ? "ဒုတိယအကြိမ်ဖတ်တာ — ဒီစာလုံးနဲ့ မတူပါ"
                                              : "Second read disagreed — it saw this instead"
                                          }
                                        >
                                          2nd: {m.nameAltHome}
                                        </span>
                                      )}
                                      <div className="flex items-center gap-2">
                                        <span
                                          title={isSet(m.awayHasArrow) ? "ကြေးရှိသော အပေါ်အသင်း" : undefined}
                                          className={`w-4 shrink-0 text-center text-sm font-bold leading-none ${
                                            isSet(m.awayHasArrow) ? "text-info" : "opacity-0"
                                          }`}
                                        >
                                          ↑
                                        </span>
                                        <span
                                          className={`min-w-0 flex-1 break-words text-sm font-medium ${
                                            isLight ? "text-slate-900" : "text-slate-100"
                                          }`}
                                        >
                                          {m.awayTeam || "-"}
                                        </span>
                                      </div>
                                      {m.nameCheck === "diff" && m.nameAltAway && (
                                        <span
                                          className="block pl-6 text-[11px] leading-tight text-warn/90"
                                          title={
                                            language === "mm"
                                              ? "ဒုတိယအကြိမ်ဖတ်တာ — ဒီစာလုံးနဲ့ မတူပါ"
                                              : "Second read disagreed — it saw this instead"
                                          }
                                        >
                                          2nd: {m.nameAltAway}
                                        </span>
                                      )}
                                    </div>
                                  )}
                                </div>

                                {/* Prices: Body 1, Body 2, G ↑, G ↓ */}
                                <div className="grid grid-cols-2 gap-2">
                                  {/* Body 1 */}
                                  <div className={priceBoxClass}>
                                    <div className={priceLabelClass}>Body 1</div>
                                    {isEditMode ? (
                                      <div className="mt-1.5 space-y-1.5">
                                        <input
                                          type="text"
                                          value={m.handicap}
                                          onChange={(e) =>
                                            handleMatchFieldChange(scanSubTab, globalIndex, "handicap", e.target.value)
                                          }
                                          className={`${cardInputBase} w-full text-center font-mono`}
                                        />
                                        <input
                                          type="text"
                                          value={m.prevHandicap || ""}
                                          placeholder="အရင်"
                                          title="5:30pm မတိုင်မီ မူလကြေး (ခြစ်ပြရန်)"
                                          onChange={(e) =>
                                            handleMatchFieldChange(scanSubTab, globalIndex, "prevHandicap", e.target.value)
                                          }
                                          className={cardPrevInputClass}
                                        />
                                      </div>
                                    ) : bodyChanged ? (
                                      <div className="mt-1 flex items-baseline justify-center gap-1.5 font-mono text-bad">
                                        <span className="text-xs line-through opacity-50">{m.prevHandicap}</span>
                                        <span className="text-sm">{m.handicap}</span>
                                      </div>
                                    ) : (
                                      <div className={`mt-1 text-center font-mono text-sm ${isLight ? "text-slate-900" : "text-slate-100"}`}>
                                        {m.handicap || "-"}
                                      </div>
                                    )}
                                  </div>

                                  {/* Body 2 */}
                                  <div className={priceBoxClass}>
                                    <div className={priceLabelClass}>Body 2</div>
                                    {isEditMode ? (
                                      <div className="mt-1.5 space-y-1.5">
                                        <input
                                          type="text"
                                          value={m.awayOdds}
                                          onChange={(e) =>
                                            handleMatchFieldChange(scanSubTab, globalIndex, "awayOdds", e.target.value)
                                          }
                                          className={`${cardInputBase} w-full text-center font-mono`}
                                        />
                                        <input
                                          type="text"
                                          value={m.prevAwayOdds || ""}
                                          placeholder="အရင်"
                                          title="5:30pm မတိုင်မီ မူလကြေး (ခြစ်ပြရန်)"
                                          onChange={(e) =>
                                            handleMatchFieldChange(scanSubTab, globalIndex, "prevAwayOdds", e.target.value)
                                          }
                                          className={cardPrevInputClass}
                                        />
                                      </div>
                                    ) : priceChanged ? (
                                      <div className="mt-1 flex items-baseline justify-center gap-1.5 font-mono text-bad font-bold">
                                        <span className="text-xs line-through opacity-50 font-normal">{m.prevAwayOdds}</span>
                                        <span className="text-sm">{m.awayOdds}</span>
                                      </div>
                                    ) : (
                                      <div className={`mt-1 text-center font-mono text-sm ${isLight ? "text-slate-900" : "text-slate-100"}`}>
                                        {m.awayOdds || "-"}
                                      </div>
                                    )}
                                  </div>

                                  {/* G ↑ */}
                                  <div className={priceBoxClass}>
                                    <div className={priceLabelClass}>G ↑</div>
                                    {isEditMode ? (
                                      <div className="mt-1.5 space-y-1.5">
                                        <input
                                          type="text"
                                          value={m.goalLine || ""}
                                          onChange={(e) =>
                                            handleMatchFieldChange(scanSubTab, globalIndex, "goalLine", e.target.value)
                                          }
                                          className={`${cardInputBase} w-full text-center font-mono`}
                                        />
                                        <input
                                          type="text"
                                          value={m.prevGoalLine || ""}
                                          placeholder="အရင်"
                                          title="5:30pm မတိုင်မီ မူလကြေး (ခြစ်ပြရန်)"
                                          onChange={(e) =>
                                            handleMatchFieldChange(scanSubTab, globalIndex, "prevGoalLine", e.target.value)
                                          }
                                          className={cardPrevInputClass}
                                        />
                                      </div>
                                    ) : goalUpChanged ? (
                                      <div className="mt-1 flex items-baseline justify-center gap-1.5 font-mono text-bad font-bold">
                                        <span className="text-xs line-through opacity-50 font-normal">{m.prevGoalLine}</span>
                                        <span className="text-sm">{m.goalLine}</span>
                                      </div>
                                    ) : (
                                      <div className={`mt-1 text-center font-mono text-sm ${isLight ? "text-slate-900" : "text-slate-100"}`}>
                                        {m.goalLine || "-"}
                                      </div>
                                    )}
                                  </div>

                                  {/* G ↓ */}
                                  <div className={priceBoxClass}>
                                    <div className={priceLabelClass}>G ↓</div>
                                    {isEditMode ? (
                                      <div className="mt-1.5 space-y-1.5">
                                        <input
                                          type="text"
                                          value={m.goalDown || ""}
                                          onChange={(e) =>
                                            handleMatchFieldChange(scanSubTab, globalIndex, "goalDown", e.target.value)
                                          }
                                          className={`${cardInputBase} w-full text-center font-mono`}
                                        />
                                        <input
                                          type="text"
                                          value={m.prevGoalDown || ""}
                                          placeholder="အရင်"
                                          title="5:30pm မတိုင်မီ မူလကြေး (ခြစ်ပြရန်)"
                                          onChange={(e) =>
                                            handleMatchFieldChange(scanSubTab, globalIndex, "prevGoalDown", e.target.value)
                                          }
                                          className={cardPrevInputClass}
                                        />
                                      </div>
                                    ) : goalDownChanged ? (
                                      <div className="mt-1 flex items-baseline justify-center gap-1.5 font-mono text-bad font-bold">
                                        <span className="text-xs line-through opacity-50 font-normal">{m.prevGoalDown}</span>
                                        <span className="text-sm">{m.goalDown}</span>
                                      </div>
                                    ) : (
                                      <div className={`mt-1 text-center font-mono text-sm ${isLight ? "text-slate-900" : "text-slate-100"}`}>
                                        {m.goalDown || <span className="opacity-40">-</span>}
                                      </div>
                                    )}
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Proceed to Compare Button */}
                  <div className="flex justify-center pt-4">
                    <button
                      onClick={handleCompareScanned}
                      disabled={compareLoading}
                      className="px-10 py-4 rounded-2xl bg-fill text-on-fill font-bold text-sm shadow-xl shadow-emerald-500/20 hover:opacity-90 transition disabled:opacity-50 flex items-center gap-3 cursor-pointer"
                    >
                      {compareLoading ? (
                        <>
                          <RefreshCw className="w-5 h-5 animate-spin" />
                          {language === "mm" ? "ဒေတာများကို တိုက်စစ်နေပါပြီ..." : "Comparing verified data..."}
                        </>
                      ) : (
                        <>
                          <CheckCheck className="w-5 h-5" />
                          {t("compareVerifiedBtn")}
                        </>
                      )}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 3: ODDS COMPARISON TABLE */}
          {activeTab === "compare" && (
            <div className="space-y-6 animate-fadeIn">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className={`font-bold text-lg md:text-base ${isLight ? "text-slate-900" : "text-white"}`}>
                    {t("compare")}
                  </h2>
                  <p className={`text-sm ${isLight ? "text-slate-500" : "text-slate-400"}`}>
                    {language === "mm"
                      ? "Local Baseline နှင့် Online ကြေး နှိုင်းယှဉ်ချက်"
                      : "Side-by-side comparison table"}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2.5">
                  {result && (
                    <>
                      <button
                        onClick={handleExportCompareCsv}
                        className={`min-h-11 md:min-h-0 px-4 py-2 rounded-xl text-sm font-medium flex items-center gap-2 transition ${
                          isLight
                            ? "bg-slate-200 text-slate-800 hover:bg-slate-300"
                            : "bg-slate-800 text-slate-200 hover:bg-slate-700 border border-slate-700"
                        }`}
                      >
                        <Download className="w-4 h-4" />
                        {language === "mm" ? "CSV ထုတ်ရန်" : "Export CSV"}
                      </button>
                      <button
                        onClick={handleCopyComparisonSummary}
                        className={`min-h-11 md:min-h-0 px-4 py-2 rounded-xl text-sm font-medium flex items-center gap-2 transition ${
                          isLight
                            ? "bg-emerald-100 text-good hover:bg-emerald-200"
                            : "bg-fill/15 text-good hover:bg-fill/25 border border-emerald-500/30"
                        }`}
                      >
                        {copiedSummary ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                        {copiedSummary
                          ? language === "mm"
                            ? "Copy ကူးပြီးပါပြီ"
                            : "Copied"
                          : language === "mm"
                          ? "Summary Copy ကူးရန်"
                          : "Copy Summary"}
                      </button>
                    </>
                  )}
                  <button
                    onClick={() => setActiveTab("scan")}
                    className={`inline-flex min-h-11 md:min-h-0 items-center justify-center px-4 py-2 rounded-xl text-sm transition ${
                      isLight
                        ? "bg-slate-200 text-slate-700 hover:bg-slate-300"
                        : "bg-slate-800 text-slate-200 hover:bg-slate-700"
                    }`}
                  >
                    {t("backToScan")}
                  </button>
                </div>
              </div>

              {!result ? (
                <div
                  className={`text-center py-12 sm:py-20 rounded-2xl border ${
                    isLight ? "bg-white border-slate-200" : "bg-slate-900/40 border-slate-800"
                  }`}
                >
                  <Scale className="w-12 h-12 text-slate-500 mx-auto mb-3" />
                  <p className={`text-base font-medium ${isLight ? "text-slate-700" : "text-slate-300"}`}>
                    {language === "mm" ? "ရလဒ် မရှိသေးပါ။" : "No results yet."}
                  </p>
                </div>
              ) : (
                <div className="space-y-6">
                  <div
                    className={`border rounded-2xl p-4 sm:p-6 shadow-md ${
                      isLight ? "bg-white border-slate-200" : "bg-slate-900/80 border-slate-800"
                    }`}
                  >
                    <h3 className={`text-base md:text-sm font-semibold flex items-center gap-2.5 mb-3 ${goodText}`}>
                      <TrendingUp className="w-5 h-5" />
                      {language === "mm" ? "AI ခြုံငုံသုံးသပ်ချက်" : "AI Summary"}
                    </h3>
                    <p
                      className={`text-sm leading-relaxed p-4 rounded-xl border ${
                        isLight
                          ? "bg-slate-50 border-slate-200 text-slate-900"
                          : "bg-slate-950/60 border-slate-800 text-slate-100"
                      }`}
                    >
                      {result.summary}
                    </p>
                  </div>

                  <div
                    className={`p-3 sm:p-3.5 rounded-2xl border flex items-center justify-between gap-4 ${
                      isLight ? "bg-white border-slate-200" : "bg-slate-900/40 border-slate-800"
                    }`}
                  >
                    <div className="flex flex-wrap items-center gap-2.5 sm:gap-3 text-sm">
                      <span className={isLight ? "text-slate-600 font-medium" : "text-slate-400 font-medium"}>
                        {language === "mm" ? "စစ်ထုတ်ရန်:" : "Filter:"}
                      </span>
                      <button
                        onClick={() => setComparisonFilter("all")}
                        className={`inline-flex min-h-11 md:min-h-0 items-center justify-center px-3.5 py-2 rounded-xl font-medium transition ${
                          comparisonFilter === "all"
                            ? "bg-fill text-on-fill font-bold"
                            : isLight
                            ? "bg-slate-100 text-slate-700 hover:bg-slate-200"
                            : "bg-slate-800 text-slate-200 hover:bg-slate-700"
                        }`}
                      >
                        {language === "mm" ? "အားလုံး" : "All"} ({result.matches?.length || 0})
                      </button>
                      <button
                        onClick={() => setComparisonFilter("discrepancy")}
                        className={`inline-flex min-h-11 md:min-h-0 items-center justify-center px-3.5 py-2 rounded-xl font-medium transition ${
                          comparisonFilter === "discrepancy"
                            ? "bg-amber-500 text-slate-950 font-bold"
                            : isLight
                            ? "bg-slate-100 text-slate-700 hover:bg-slate-200"
                            : "bg-slate-800 text-slate-200 hover:bg-slate-700"
                        }`}
                      >
                        {language === "mm" ? "ကြေးဟ" : "Discrepant"} (
                        {result.matches?.filter((m) => m.hasDiscrepancy).length || 0})
                      </button>
                      <button
                        onClick={() => setComparisonFilter("matched")}
                        className={`inline-flex min-h-11 md:min-h-0 items-center justify-center px-3.5 py-2 rounded-xl font-medium transition ${
                          comparisonFilter === "matched"
                            ? "bg-fill text-on-fill font-bold"
                            : isLight
                            ? "bg-slate-100 text-slate-700 hover:bg-slate-200"
                            : "bg-slate-800 text-slate-200 hover:bg-slate-700"
                        }`}
                      >
                        {language === "mm" ? "ကြေးတူ" : "Matched"} (
                        {result.matches?.filter((m) => !m.hasDiscrepancy).length || 0})
                      </button>
                    </div>
                  </div>

{/* Desktop: Table layout (md and up) */}
                  <div className="hidden md:block">
                    <div
                      className={`border rounded-2xl overflow-hidden shadow-md ${isLight ? "bg-white border-slate-200" : "bg-slate-900/80 border-slate-800"}`}
                    >
                      <div className="overflow-x-auto">
                        <table className="w-full text-left text-sm">
                          <thead>
                            <tr
                              className={`border-b ${isLight ? "bg-slate-100 text-slate-800 border-slate-200" : "bg-slate-950/80 text-slate-200 border-slate-800"}`}
                            >
                              <th className="py-4 px-4">{language === "mm" ? "အချိန်" : "Time"}</th>
                              <th className="py-4 px-4">{language === "mm" ? "ပွဲစဉ် (Teams)" : "Match (Teams)"}</th>
                              <th className={`py-4 px-4 bg-fill/10 ${goodText}`}>Local Baseline</th>
                              <th className="py-4 px-4 bg-sky-500/10 text-info">Online Website</th>
                              <th className="py-4 px-4">{language === "mm" ? "အခြေအနေ" : "Status"}</th>
                              <th className="py-4 px-4">{language === "mm" ? "သုံးသပ်ချက်" : "Analysis"}</th>
                            </tr>
                          </thead>
                          <tbody className={`divide-y ${isLight ? "divide-slate-200" : "divide-slate-800/50"}`}>
                            {result.matches
                              ?.filter((m) => {
                                if (comparisonFilter === "discrepancy") return m.hasDiscrepancy;
                                if (comparisonFilter === "matched") return !m.hasDiscrepancy;
                                return true;
                              })
                              .map((m, idx) => (
                                <tr
                                  key={m.id || idx}
                                  className={`${m.hasDiscrepancy ? (isLight ? "bg-amber-50/60" : "bg-amber-950/10") : ""} ${isLight ? "hover:bg-slate-50" : "hover:bg-slate-800/40"}`}
                                >
                                  <td className={`py-4 px-4 font-mono ${isLight ? "text-slate-600" : "text-slate-400"}`}>
                                    {m.time}
                                  </td>
                                  <td className={`py-4 px-4 font-bold ${isLight ? "text-slate-900" : "text-slate-100"}`}>
                                    {m.homeTeam} vs {m.awayTeam}
                                  </td>
                                  <td className="py-4 px-4 bg-fill/5 font-mono">
                                    <span className={`font-bold ${goodText}`}>Body: {m.local?.handicap || "-"}</span>
                                    <span className={`block text-xs ${isLight ? "text-slate-600" : "text-slate-400"}`}>
                                      အိမ် {m.local?.homeOdds || m.local?.handicap || "-"} / ဧည့် {m.local?.awayOdds || "-"}
                                    </span>
                                    {(m.local?.goalLine || m.local?.goalDown) && (
                                      <span className={`block text-xs mt-1 ${warnText}`}>
                                        G ↑: {m.local?.goalLine || "-"} / G ↓: {m.local?.goalDown || "-"}
                                      </span>
                                    )}
                                  </td>
                                  <td className="py-4 px-4 bg-sky-500/5 font-mono">
                                    <span className="font-bold text-info">Body: {m.online?.handicap || "-"}</span>
                                    <span className={`block text-xs ${isLight ? "text-slate-600" : "text-slate-400"}`}>
                                      အိမ် {m.online?.homeOdds || "-"} / ဧည့် {m.online?.awayOdds || "-"}
                                    </span>
                                    {(m.online?.goalLine || m.online?.goalDown || m.online?.overOdds || m.online?.underOdds) && (
                                      <span className={`block text-xs mt-1 ${warnText}`}>
                                        G: {m.online?.goalLine || "-"}
                                        {(m.online?.overOdds || m.online?.underOdds) && ` (↑${m.online?.overOdds || "-"} / ↓${m.online?.underOdds || "-"})`}
                                      </span>
                                    )}
                                  </td>
                                  <td className="py-4 px-4">
                                    {m.status === "UNMATCHED_ONLINE" ? (
                                      <span className={`px-3 py-1 rounded-full text-xs font-semibold border ${isLight ? "bg-slate-100 text-slate-600 border-slate-300" : "bg-slate-800 text-slate-300 border-slate-700"}`}>
                                        {language === "mm" ? "မတွေ့ပါ" : "Unmatched"}
                                      </span>
                                    ) : m.hasDiscrepancy ? (
                                      <span className={`px-3 py-1 rounded-full text-xs font-semibold border ${warnChip}`}>
                                        {language === "mm" ? "ကြေးဟ" : "Discrepant"}
                                      </span>
                                    ) : (
                                      <span className={`px-3 py-1 rounded-full text-xs font-semibold border ${goodChip}`}>
                                        {language === "mm" ? "တူညီ" : "Matched"}
                                      </span>
                                    )}
                                  </td>
                                  <td className={`py-4 px-4 text-sm max-w-sm ${isLight ? "text-slate-700" : "text-slate-200"}`}>
                                    {(() => {
                                      const badges = resolveWaterBadges(m, language);
                                      if (badges.length === 0) return null;
                                      return (
                                        <div className="flex flex-wrap items-center gap-1.5 mb-1.5">
                                          {badges.map((badge, bIdx) => (
                                            <span key={bIdx} title={badge.sub || undefined} className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-xs font-mono font-bold border ${badge.tone === "online" ? (isLight ? "bg-sky-50 text-info-ink border-sky-200" : "bg-sky-500/15 text-info border-sky-500/30") : badge.tone === "local" ? (isLight ? "bg-emerald-50 text-good-ink border-emerald-200" : "bg-fill/15 text-good border-emerald-500/30") : badge.tone === "flip" ? (isLight ? "bg-red-50 text-bad border-red-200" : "bg-red-500/15 text-bad border-red-500/30") : (isLight ? "bg-slate-100 text-slate-600 border-slate-200" : "bg-slate-800 text-slate-300 border-slate-700")}`}>
                                              <span className="font-sans font-semibold">{badge.label}</span>
                                              <span>{badge.value}</span>
                                              {badge.sub && <span className="opacity-70 font-normal text-[11px]">({badge.sub})</span>}
                                            </span>
                                          ))}
                                        </div>
                                      );
                                    })()}
                                    <div>{m.discrepancyNote || "-"}</div>
                                  </td>
                                </tr>
                              ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </div>

                  {/* Mobile: Card-based layout (below md) */}
                  <div className="md:hidden space-y-3">
                    {result.matches
                      ?.filter((m) => {
                        if (comparisonFilter === "discrepancy") return m.hasDiscrepancy;
                        if (comparisonFilter === "matched") return !m.hasDiscrepancy;
                        return true;
                      })
                      .map((m, idx) => (
                        <div key={m.id || idx} className={`rounded-xl border p-4 ${isLight ? "bg-white border-slate-200" : "bg-slate-900/60 border-slate-800"} ${m.hasDiscrepancy ? (isLight ? "border-amber-300 bg-amber-50/30" : "border-amber-500/30 bg-amber-950/20") : ""}`}>
                          <div className="flex flex-wrap items-start justify-between gap-2 mb-3">
                            <div className="flex items-center gap-2 min-w-0">
                              <span className={`text-sm font-mono ${isLight ? "text-slate-600" : "text-slate-400"}`}>{m.time}</span>
                              <span className={`text-sm font-bold ${isLight ? "text-slate-900" : "text-slate-100"}`}>{m.homeTeam} vs {m.awayTeam}</span>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              {m.status === "UNMATCHED_ONLINE" ? (
                                <span className={`px-2.5 py-1 rounded-full text-xs font-semibold border ${isLight ? "bg-slate-100 text-slate-600 border-slate-300" : "bg-slate-800 text-slate-300 border-slate-700"}`}>
                                  {language === "mm" ? "မတွေ့ပါ" : "Unmatched"}
                                </span>
                              ) : m.hasDiscrepancy ? (
                                <span className={`px-2.5 py-1 rounded-full text-xs font-semibold border ${warnChip}`}>
                                  {language === "mm" ? "ကြေးဟ" : "Discrepant"}
                                </span>
                              ) : (
                                <span className={`px-2.5 py-1 rounded-full text-xs font-semibold border ${goodChip}`}>
                                  {language === "mm" ? "တူညီ" : "Matched"}
                                </span>
                              )}
                            </div>
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-3">
                            <div className={`rounded-lg p-3 ${isLight ? "bg-emerald-50 border border-emerald-200" : "bg-fill/10 border border-emerald-500/30"}`}>
                              <div className={`text-xs font-semibold uppercase tracking-wide mb-2 ${"text-good"}`}>Local Baseline</div>
                              <div className="space-y-1 text-sm">
                                <div className="flex items-center justify-between"><span className={`font-bold ${goodText}`}>Body:</span><span className={`font-mono ${isLight ? "text-slate-900" : "text-slate-100"}`}>{m.local?.handicap || "-"}</span></div>
                                <div className={`text-xs ${isLight ? "text-slate-600" : "text-slate-400"}`}>အိမ် {m.local?.homeOdds || m.local?.handicap || "-"} / ဧည့် {m.local?.awayOdds || "-"}</div>
                                {(m.local?.goalLine || m.local?.goalDown) && <div className={`text-xs mt-1 ${warnText}`}>G ↑: {m.local?.goalLine || "-"} / G ↓: {m.local?.goalDown || "-"}</div>}
                              </div>
                            </div>
                            <div className={`rounded-lg p-3 ${isLight ? "bg-slate-100 border border-slate-200" : "bg-sky-500/10 border border-sky-500/30"}`}>
                              <div className={`text-xs font-semibold uppercase tracking-wide mb-2 ${"text-info"}`}>Online Website</div>
                              <div className="space-y-1 text-sm">
                                <div className="flex items-center justify-between"><span className="font-bold text-info">Body:</span><span className={`font-mono ${isLight ? "text-slate-900" : "text-slate-100"}`}>{m.online?.handicap || "-"}</span></div>
                                <div className={`text-xs ${isLight ? "text-slate-600" : "text-slate-400"}`}>အိမ် {m.online?.homeOdds || "-"} / ဧည့် {m.online?.awayOdds || "-"}</div>
                                {(m.online?.goalLine || m.online?.goalDown || m.online?.overOdds || m.online?.underOdds) && <div className={`text-xs mt-1 ${warnText}`}>G: {m.online?.goalLine || "-"}{(m.online?.overOdds || m.online?.underOdds) && ` (↑${m.online?.overOdds || "-"} / ↓${m.online?.underOdds || "-"})`}</div>}
                              </div>
                            </div>
                          </div>
                          <div>
                            <div className={`text-xs font-semibold uppercase tracking-wide mb-2 ${isLight ? "text-slate-600" : "text-slate-400"}`}>{language === "mm" ? "သုံးသပ်ချက်" : "Analysis"}</div>
                            {(() => {
                              const badges = resolveWaterBadges(m, language);
                              if (badges.length === 0) return null;
                              return (
                                <div className="flex flex-wrap items-center gap-1.5 mb-1.5">
                                  {badges.map((badge, bIdx) => (
                                    <span key={bIdx} title={badge.sub || undefined} className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-xs font-mono font-bold border ${badge.tone === "online" ? (isLight ? "bg-sky-50 text-info-ink border-sky-200" : "bg-sky-500/15 text-info border-sky-500/30") : badge.tone === "local" ? (isLight ? "bg-emerald-50 text-good-ink border-emerald-200" : "bg-fill/15 text-good border-emerald-500/30") : badge.tone === "flip" ? (isLight ? "bg-red-50 text-bad border-red-200" : "bg-red-500/15 text-bad border-red-500/30") : (isLight ? "bg-slate-100 text-slate-600 border-slate-200" : "bg-slate-800 text-slate-300 border-slate-700")}`}>
                                      <span className="font-sans font-semibold">{badge.label}</span>
                                      <span>{badge.value}</span>
                                      {badge.sub && <span className="opacity-70 font-normal text-[11px]">({badge.sub})</span>}
                                    </span>
                                  ))}
                                </div>
                              );
                            })()}
                            <div className={`text-sm ${isLight ? "text-slate-700" : "text-slate-200"}`}>{m.discrepancyNote || "-"}</div>
                          </div>
                        </div>
                      ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 4: SAVED HISTORY */}
          {activeTab === "history" && (
            <div className="space-y-6 animate-fadeIn">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className={`font-bold text-lg md:text-base ${isLight ? "text-slate-900" : "text-white"}`}>
                    {t("history")}
                  </h2>
                  <p className={`text-sm ${isLight ? "text-slate-500" : "text-slate-400"}`}>
                    {language === "mm"
                      ? "ယခင်က သိမ်းဆည်းခဲ့သော မှတ်တမ်းဇယားများ"
                      : "Previously saved comparison records"}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    ref={historyImportRef}
                    type="file"
                    accept="application/json,.json"
                    onChange={handleImportHistoryBackup}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={handleExportHistoryBackup}
                    className={`h-btn px-btn-x rounded-btn text-sm transition flex items-center gap-2 font-semibold ${
                      isLight
                        ? "bg-slate-200 text-slate-800 hover:bg-slate-300"
                        : "bg-slate-800 text-slate-200 hover:bg-slate-700"
                    }`}
                  >
                    <Download className="w-4 h-4" />
                    {language === "mm" ? "Backup ထုတ်ရန်" : "Export Backup"}
                  </button>
                  <button
                    type="button"
                    onClick={() => historyImportRef.current?.click()}
                    className={`h-btn px-btn-x rounded-btn text-sm transition flex items-center gap-2 font-semibold ${
                      isLight
                        ? "bg-emerald-100 text-emerald-800 hover:bg-emerald-200"
                        : "bg-fill/15 text-good hover:bg-fill/25 border border-emerald-500/30"
                    }`}
                  >
                    <Upload className="w-4 h-4" />
                    {language === "mm" ? "Backup ပြန်တင်ရန်" : "Import Backup"}
                  </button>
                  {history.length > 0 && (
                    <button
                      onClick={clearHistory}
                      className="h-btn px-btn-x rounded-btn bg-red-500/10 text-bad text-sm hover:bg-red-500/20 transition flex items-center gap-2 font-bold"
                    >
                      <Trash2 className="w-4 h-4" />
                      {t("clearHistory")}
                    </button>
                  )}
                </div>
              </div>

              {historySearchText && (
                <div
                  className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-2 text-sm ${
                    isLight
                      ? "bg-white border-slate-200 text-slate-700"
                      : "bg-slate-900/60 border-slate-800 text-slate-300"
                  }`}
                >
                  <span className="min-w-0 truncate">
                    {language === "mm"
                      ? `"${historyQuery}" နှင့် ကိုက်ညီသော မှတ်တမ်းများ`
                      : `Records matching "${historyQuery}"`}
                    <span className="ml-2 font-mono text-xs opacity-70">{visibleHistory.length}</span>
                  </span>
                  <button
                    onClick={() => setHistoryQuery("")}
                    className={`inline-flex min-h-11 md:min-h-0 shrink-0 items-center justify-center rounded-md px-2.5 py-1 text-xs font-bold transition ${
                      isLight
                        ? "text-good hover:bg-emerald-50"
                        : "text-good hover:bg-fill/10"
                    }`}
                  >
                    {language === "mm" ? "ရှင်းမည်" : "Clear"}
                  </button>
                </div>
              )}

              {visibleHistory.length === 0 ? (
                <div
                  className={`text-center py-12 sm:py-20 rounded-2xl border ${
                    isLight ? "bg-white border-slate-200" : "bg-slate-900/40 border-slate-800"
                  }`}
                >
                  <History className="w-12 h-12 text-slate-500 mx-auto mb-3" />
                  <p className={`text-base font-medium ${isLight ? "text-slate-700" : "text-slate-300"}`}>
                    {history.length === 0
                      ? t("noHistory")
                      : language === "mm"
                      ? `"${historyQuery}" နှင့် ကိုက်ညီသော မှတ်တမ်း မတွေ့ပါ`
                      : `No saved records match "${historyQuery}".`}
                  </p>
                </div>
              ) : (
                <div className="space-y-4">
                  {visibleHistory.map((h) => (
                    <div
                      key={h.id}
                      className={`border rounded-2xl p-4 sm:p-6 shadow-md space-y-3 ${
                        isLight ? "bg-white border-slate-200" : "bg-slate-900/70 border-slate-800"
                      }`}
                    >
                      <div
                        className={`flex flex-wrap items-center justify-between gap-2 pb-3 border-b ${
                          isLight ? "border-slate-200" : "border-slate-800"
                        }`}
                      >
                        <div className="flex items-center gap-3.5">
                          <span className={`font-mono text-sm ${goodText}`}>{h.date}</span>
                          <span
                            className={`px-3 py-1 rounded text-xs ${
                              isLight ? "bg-slate-100 text-slate-700" : "bg-slate-800 text-slate-200"
                            }`}
                          >
                            {h.count} {language === "mm" ? "ပွဲစဉ်" : "matches"}
                          </span>
                        </div>
                        <button
                          onClick={() => {
                            setResult(h.result);
                            setLocalScanned(h.localScanned || []);
                            setOnlineScanned(h.onlineScanned || []);
                            setActiveTab("compare");
                          }}
                          className={`inline-flex min-h-11 md:min-h-0 items-center justify-center px-4 py-2 rounded-xl ${isLight ? "bg-emerald-50 text-good hover:bg-emerald-100" : "bg-fill/10 text-good hover:bg-fill/20"} text-sm font-medium`}
                        >
                          {t("viewTable")}
                        </button>
                      </div>
                      <p className={`text-sm ${isLight ? "text-slate-700" : "text-slate-200"}`}>{h.summary}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* TAB 5: TEAM NAMES */}
          {activeTab === "teamNames" && (
            <div className="space-y-5 animate-fadeIn max-w-5xl mx-auto">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className={`font-bold text-lg md:text-base ${isLight ? "text-slate-900" : "text-white"}`}>
                    {language === "mm" ? "အသင်းနာမည်များ" : "Team Names"}
                  </h2>
                  <p className={`text-sm ${isLight ? "text-slate-500" : "text-slate-400"}`}>
                    {language === "mm"
                      ? "data/team-names.txt ကို Notepad မှာ ရိုးရိုးစာရင်းအဖြစ် ပြင်ပါ။ App က အတည်ပြုပြီးသား JSON မိတ္တူကိုသာ ဖတ်သည်။"
                      : "Edit data/team-names.txt as a plain list in Notepad. The app reads only its validated JSON copy."}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {googleAccessToken && googleAuthUser && (
                    <div
                      className={`hidden md:inline-flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs ${
                        isLight
                          ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                          : "border-emerald-500/30 bg-fill/10 text-good"
                      }`}
                    >
                      <span className="max-w-[160px] truncate font-medium">
                        {googleAuthUser.email || googleAuthUser.displayName || "Google"}
                      </span>
                      <button
                        type="button"
                        onClick={requestGoogleSignOut}
                        title={language === "mm" ? "Google Sign Out လုပ်ရန်" : "Sign out of Google"}
                        className="opacity-70 hover:opacity-100 transition"
                      >
                        <LogOut className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => void syncTeamNames(true)}
                    disabled={registryLoading}
                    className="flex min-h-11 md:min-h-0 items-center gap-1.5 px-3.5 py-2 rounded-lg text-sm font-bold bg-fill text-on-fill hover:opacity-90 transition disabled:opacity-60 disabled:cursor-wait"
                  >
                    <RefreshCw className={`w-4 h-4 ${registryLoading ? "animate-spin" : ""}`} />
                    {registryLoading
                      ? language === "mm"
                        ? "Sync လုပ်နေသည်…"
                        : "Syncing…"
                      : language === "mm"
                      ? "ယခု Sync လုပ်"
                      : "Sync now"}
                  </button>
                </div>
              </div>

              <section
                className={`border rounded-2xl p-4 shadow-md space-y-4 ${
                  isLight ? "bg-white border-slate-200" : "bg-slate-900/60 border-slate-800"
                }`}
              >
                <div>
                  <h3 className={`text-base md:text-sm font-bold flex items-center gap-2 ${isLight ? "text-slate-900" : "text-white"}`}>
                    <Sparkles className="w-4 h-4 text-good" />
                    {language === "mm" ? "AI ဖြင့် အသင်းစာရင်း ပြုစုရန်" : "Build a team list with AI"}
                  </h3>
                  <p className={`mt-1 text-xs ${isLight ? "text-slate-500" : "text-slate-400"}`}>
                    {language === "mm"
                      ? "AI က မြန်မာအမည်၊ အင်္ဂလိပ်အမည်နှင့် အခြားအမည်များကို အကြံပြုမည်။ သင်စစ်ဆေးပြင်ဆင်ပြီး အတည်ပြုမှသာ Google Sheet ထဲ သိမ်းမည်။"
                      : "AI suggests Burmese, English, and alternate names. Nothing is saved until you review, edit, and approve the list."}
                  </p>
                  <p className={`mt-1 text-[11px] ${"text-warn"}`}>
                    {language === "mm"
                      ? "Sheet ထဲ သိမ်းထားသောအမည်များကို ပွဲဖတ်စနစ်တွင် သုံးရန် team-names.json ထဲသို့ သီးခြားထည့်သွင်းပြီး ထုတ်ဝေရမည်။"
                      : "Saving to the sheet does not update the matcher until the validated JSON registry is updated and deployed."}
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-[1fr_180px_auto] gap-2 items-end">
                  <label className="space-y-1">
                    <span className={`block text-xs font-semibold ${isLight ? "text-slate-700" : "text-slate-300"}`}>
                      {language === "mm" ? "လိဂ်အမည်" : "League"}
                    </span>
                    <input
                      value={teamListLeague}
                      onChange={(event) => { setTeamListLeague(event.target.value); setTeamSaveMessage(null); }}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" && teamListLeague.trim() && !teamGenerationLoading) {
                          event.preventDefault();
                          setTeamGenerationError(null);
                          void generateTeamSuggestions();
                        }
                      }}
                      placeholder={language === "mm" ? "ဥပမာ — အင်္ဂလန် ပရီမီယာလိဂ်" : "e.g. English Premier League"}
                      maxLength={120}
                      className={`w-full rounded-xl px-3 py-2.5 text-sm border focus:outline-none focus:ring-1 focus:ring-emerald-400 ${
                        isLight ? "bg-white border-slate-300 text-slate-900" : "bg-slate-950 border-slate-700 text-slate-100"
                      }`}
                    />
                  </label>
                  <div className="space-y-1">
                    <span className={`block text-xs font-semibold ${isLight ? "text-slate-700" : "text-slate-300"}`}>
                      {language === "mm" ? "ရာသီ" : "Season"}
                    </span>
                    {/* The OS <select> arrow is not ours to size, so the list is
                        drawn by hand: same 42px field, one 14px chevron centred
                        in a 36px hit area. */}
                    <div className="relative">
                      <button
                        type="button"
                        aria-label={language === "mm" ? "ရာသီ ရွေးချယ်ရန်" : "Select season"}
                        aria-expanded={teamSeasonMenuOpen}
                        onClick={() => setTeamSeasonMenuOpen((open) => !open)}
                        className={`flex min-h-11 md:min-h-0 w-full items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-sm text-left focus:outline-none focus:ring-1 focus:ring-emerald-400 ${
                          isLight ? "bg-white border-slate-300 text-slate-900" : "bg-slate-950 border-slate-700 text-slate-100"
                        }`}
                      >
                        <span className="tabular-nums">{teamListSeason}</span>
                        <ChevronDown className={`w-3.5 h-3.5 shrink-0 text-slate-400 transition ${teamSeasonMenuOpen ? "rotate-180" : ""}`} />
                      </button>
                      {teamSeasonMenuOpen && (
                        <>
                          <div className="fixed inset-0 z-30" onClick={() => setTeamSeasonMenuOpen(false)} />
                          <ul
                            role="listbox"
                            aria-label={language === "mm" ? "ရာသီများ" : "Seasons"}
                            className={`team-season-menu absolute left-0 right-0 z-40 mt-1 max-h-56 overflow-y-auto rounded-xl border p-1 shadow-xl ${
                              isLight ? "bg-white border-slate-200" : "bg-slate-900 border-slate-700"
                            }`}
                          >
                            {TEAM_SEASON_OPTIONS.map((season) => {
                              const active = season === teamListSeason;
                              return (
                                <li key={season}>
                                  <button
                                    type="button"
                                    role="option"
                                    aria-selected={active}
                                    onClick={() => { setTeamListSeason(season); setTeamSeasonMenuOpen(false); setTeamSaveMessage(null); }}
                                    className={`flex min-h-11 md:min-h-0 w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-sm tabular-nums ${
                                      active
                                        ? isLight ? "bg-emerald-50 text-good font-semibold" : "bg-fill/15 text-good font-semibold"
                                        : isLight ? "text-slate-700 hover:bg-slate-100" : "text-slate-200 hover:bg-slate-800"
                                    }`}
                                  >
                                    {season}
                                    {season === DEFAULT_TEAM_SEASON && (
                                      <span className={`text-[10px] uppercase tracking-wide ${isLight ? "text-slate-400" : "text-slate-500"}`}>
                                        {language === "mm" ? "လက်ရှိ" : "current"}
                                      </span>
                                    )}
                                  </button>
                                </li>
                              );
                            })}
                          </ul>
                        </>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => { setTeamGenerationError(null); void generateTeamSuggestions(); }}
                    disabled={teamGenerationLoading || !teamListLeague.trim()}
                    className="flex min-h-11 md:min-h-0 items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-sm font-bold bg-fill text-on-fill hover:opacity-90 transition disabled:opacity-50 disabled:cursor-wait"
                  >
                    <Sparkles className={`w-4 h-4 ${teamGenerationLoading ? "animate-pulse" : ""}`} />
                    {teamGenerationLoading
                      ? language === "mm" ? "စာရင်းပြုစုနေသည်…" : "Generating…"
                      : language === "mm" ? "အမည်များ ထုတ်ရန်" : "Generate names"}
                  </button>
                </div>

                {teamGenerationError && (
                  <div className={`rounded-xl px-3 py-2 text-xs border ${isLight ? "bg-red-50 border-red-200 text-bad" : "bg-red-500/10 border-red-500/30 text-bad"}`}>
                    <p>{teamGenerationError}</p>
                    {teamProviderInfo?.serverOpenRouterConfigured && (
                      <button
                        type="button"
                        onClick={() => { setTeamGenerationError(null); window.setTimeout(() => void generateTeamSuggestions("openrouter"), 0); }}
                        className="mt-1.5 inline-flex min-h-11 md:min-h-0 items-center text-xs font-bold underline underline-offset-2"
                      >
                        {language === "mm" ? "OpenRouter နဲ့ ထပ်စမ်းရန်" : "Try with OpenRouter"}
                      </button>
                    )}
                  </div>
                )}
                {teamSaveError && !teamSaveDialogOpen && (
                  <p className={`rounded-xl px-3 py-2 text-xs border ${isLight ? "bg-red-50 border-red-200 text-bad" : "bg-red-500/10 border-red-500/30 text-bad"}`}>
                    {teamSaveError}
                  </p>
                )}
                {teamSaveMessage && (
                  <div
                    className={`flex flex-wrap items-center justify-between gap-2 rounded-xl px-3 py-2 text-xs border ${
                      isLight
                        ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                        : "bg-fill/10 border-emerald-500/30 text-good"
                    }`}
                  >
                    <span>{teamSaveMessage}</span>
                    {lastSavedSheetUrl && (
                      <a
                        href={lastSavedSheetUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-bold underline underline-offset-2 hover:opacity-80"
                      >
                        {language === "mm" ? "Google Sheet ဖွင့်ကြည့်ရန်" : "Open Google Sheet"}
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    )}
                  </div>
                )}

                {teamSuggestions.length > 0 && (
                  <div className={`space-y-3 border-t pt-4 ${isLight ? "border-slate-200" : "border-slate-800"}`}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className={`text-sm font-bold ${isLight ? "text-slate-900" : "text-white"}`}>
                          {teamSuggestionsLeague} {teamSuggestionsSeason ? `· ${teamSuggestionsSeason}` : ""}
                        </p>
                        <p className={`text-xs ${isLight ? "text-slate-500" : "text-slate-400"}`}>
                          {language === "mm"
                            ? `${teamSuggestions.length} သင်း — အမည်တိုင်းကို စစ်ဆေးပါ။ ကွက်လပ်ကို နှိပ်ပြီး တိုက်ရိုက် ပြင်နိုင်သည်။`
                            : `${teamSuggestions.length} teams — review every name. Click any line to edit it in place.`}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => { setTeamSaveMessage(null); setTeamSuggestions((current) => [...current, { name: "", burmese: "", aliases: [] }]); }}
                        className={`inline-flex min-h-11 md:min-h-0 items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold ${isLight ? "border-slate-300 text-slate-700 hover:bg-slate-100" : "border-slate-700 text-slate-200 hover:bg-slate-800"}`}
                      >
                        <Plus className="w-3.5 h-3.5" />
                        {language === "mm" ? "အသင်းထည့်ရန်" : "Add team"}
                      </button>
                    </div>

                    {/* A team block follows the sheet order: number + Burmese primary
                        name on top, standard English name below, then "အခြားအမည်"
                        with each alias stacked cleanly underneath. */}
                    <div
                      className={`team-draft-scroll max-h-[520px] overflow-y-auto rounded-2xl border ${
                        isLight ? "border-slate-200 bg-white" : "border-slate-800 bg-slate-950/40"
                      }`}
                    >
                      <ul className={isLight ? "divide-y divide-slate-100" : "divide-y divide-slate-800/80"}>
                        {teamSuggestions.map((team, index) => (
                          <li
                            key={`suggestion-${index}`}
                            className="group px-3 py-3 sm:px-4 transition-colors hover:bg-slate-500/[0.04]"
                          >
                            <div className="flex items-start gap-2">
                              <span
                                className={`mt-2 w-6 shrink-0 text-right text-[11px] font-mono tabular-nums ${
                                  isLight ? "text-slate-400" : "text-slate-500"
                                }`}
                              >
                                {index + 1}
                              </span>
                              <div className="min-w-0 flex-1 space-y-0.5">
                                <input
                                  aria-label={language === "mm" ? `အသင်း ${index + 1} မြန်မာအမည်` : `Team ${index + 1} Burmese name`}
                                  value={team.burmese}
                                  onChange={(event) => { setTeamSaveMessage(null); setTeamSuggestions((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, burmese: event.target.value } : item)); }}
                                  maxLength={120}
                                  placeholder={language === "mm" ? "မြန်မာအမည်" : "Burmese name"}
                                  className={`w-full min-w-0 rounded-md border border-transparent bg-transparent px-1.5 py-1 text-sm font-medium outline-none transition hover:border-slate-500/30 focus:border-emerald-400 focus:bg-transparent focus:ring-1 focus:ring-emerald-400/40 ${
                                    isLight ? "text-slate-900 placeholder:text-slate-400" : "text-slate-100 placeholder:text-slate-600"
                                  }`}
                                />
                                <input
                                  aria-label={language === "mm" ? `အသင်း ${index + 1} အင်္ဂလိပ်အမည်` : `Team ${index + 1} English name`}
                                  value={team.name}
                                  onChange={(event) => { setTeamSaveMessage(null); setTeamSuggestions((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, name: event.target.value } : item)); }}
                                  maxLength={120}
                                  placeholder={language === "mm" ? "အင်္ဂလိပ်အမည်" : "English name"}
                                  className={`w-full min-w-0 rounded-md border border-transparent bg-transparent px-1.5 py-1 text-[13px] outline-none transition hover:border-slate-500/30 focus:border-emerald-400 focus:ring-1 focus:ring-emerald-400/40 ${
                                    isLight ? "text-slate-600 placeholder:text-slate-400" : "text-slate-300 placeholder:text-slate-600"
                                  }`}
                                />
                              </div>
                              <button
                                type="button"
                                onClick={() => { setTeamSaveMessage(null); setTeamSuggestions((current) => current.filter((_, itemIndex) => itemIndex !== index)); }}
                                aria-label={language === "mm" ? "အသင်းကို ဖယ်ရှားရန်" : "Remove team"}
                                className={`mt-1 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md p-1.5 opacity-50 transition md:h-auto md:w-auto hover:opacity-100 group-hover:opacity-100 ${
                                  isLight ? "text-slate-400 hover:bg-red-50 hover:text-bad" : "text-slate-500 hover:bg-red-500/10 hover:text-bad"
                                }`}
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>

                            <div className="mt-1 flex flex-wrap items-center gap-1.5 pl-8">
                              <span className={`text-[10px] uppercase tracking-wide ${isLight ? "text-slate-400" : "text-slate-500"}`}>
                                {language === "mm" ? "အခြားအမည်" : "Also"}
                              </span>
                              {team.aliases.map((alias) => (
                                <span
                                  key={alias}
                                  className={`inline-flex items-center gap-1 rounded-full px-2 max-md:py-1 text-xs ${
                                    isLight ? "bg-amber-50 text-amber-800" : "bg-amber-500/10 text-warn"
                                  }`}
                                >
                                  {alias}
                                  <button
                                    type="button"
                                    onClick={() => { setTeamSaveMessage(null); setTeamSuggestions((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, aliases: item.aliases.filter((value) => value !== alias) } : item)); }}
                                    aria-label={language === "mm" ? `${alias} ကို ဖယ်ရှားရန်` : `Remove ${alias}`}
                                    className="inline-flex h-11 w-11 -my-2.5 items-center justify-center opacity-60 transition hover:opacity-100 md:my-0 md:h-auto md:w-auto"
                                  >
                                    <X className="w-3 h-3" />
                                  </button>
                                </span>
                              ))}
                              <DraftAliasAdder
                                isLight={isLight}
                                language={language}
                                taken={[team.name, team.burmese, ...team.aliases]}
                                onAdd={(alias) => { setTeamSaveMessage(null); setTeamSuggestions((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, aliases: [...item.aliases, alias] } : item)); }}
                              />
                            </div>
                          </li>
                        ))}
                      </ul>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className={`text-[11px] max-w-xl ${"text-warn"}`}>
                        {language === "mm"
                          ? "AI အမည်များ မှားနိုင်သည်။ မန်ယူ၊ မန်စီးတီးကဲ့သို့ ခေါ်ဝေါ်မှုကို အသင်းတစ်ခုစီ၏ “အခြားအမည်” နေရာတွင် + နှိပ်ပြီး ထည့်ပါ — စကန်ဖတ်ရာတွင် အဲဒီအမည်များပါ ကိုက်ညီစေမည်။"
                          : "AI can be wrong. Add nicknames such as Man Utd or Man City under each team's “Also” line with + — scans will then match those spellings too."}
                      </p>
                      <button
                        type="button"
                        onClick={() => { setTeamSaveError(null); setTeamSaveDialogOpen(true); }}
                        disabled={!teamSuggestionsLeague.trim() || !teamSuggestions.length || teamSaveLoading || teamSaveFocused}
                        className="flex min-h-11 md:min-h-0 items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-bold bg-blue-600 hover:bg-blue-500 text-white transition disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <CheckCheck className="w-4 h-4" />
                        {language === "mm" ? "စစ်ဆေးပြီး Sheet သိမ်းရန်" : "Review & save to Sheet"}
                      </button>
                    </div>
                  </div>
                )}
              </section>

              {teamSaveDialogOpen && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="presentation">
                  <div
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="team-save-title"
                    className={`w-full max-w-lg rounded-2xl border p-4 sm:p-5 shadow-2xl space-y-4 ${isLight ? "bg-white border-slate-200" : "bg-slate-900 border-slate-700"}`}
                  >
                    <div>
                      <h3 id="team-save-title" className={`text-lg md:text-base font-bold ${isLight ? "text-slate-900" : "text-white"}`}>
                        {language === "mm" ? "Google Sheet ထဲ သိမ်းရန် အတည်ပြုပါ" : "Confirm saving to Google Sheet"}
                      </h3>
                      <p className={`mt-1 text-sm ${isLight ? "text-slate-600" : "text-slate-300"}`}>
                        {language === "mm"
                          ? `${teamSuggestionsLeague} အတွက် အသင်း ${teamSuggestions.length} သင်းကို Leagues, Teams, Aliases tab များထဲသို့ သိမ်းပါမည်။`
                          : `Save ${teamSuggestions.length} teams for ${teamSuggestionsLeague} into your Google Sheet's Leagues, Teams, and Aliases tabs.`}
                      </p>
                    </div>

                    <div className="grid grid-cols-2 gap-1.5 rounded-xl p-1 border border-slate-500/20 bg-slate-500/5">
                      <button
                        type="button"
                        onClick={() => { setTeamSheetSaveChannel("google"); setTeamSaveError(null); }}
                        className={`rounded-lg px-3 py-2 text-xs font-bold transition ${
                          teamSheetSaveChannel === "google"
                            ? "bg-blue-600 text-white shadow-sm"
                            : isLight ? "text-slate-600 hover:bg-slate-100" : "text-slate-300 hover:bg-slate-800"
                        }`}
                      >
                        {language === "mm" ? "Google Sign-In (တိုက်ရိုက်သိမ်းမည်)" : "Google Sign-In (Direct)"}
                      </button>
                      <button
                        type="button"
                        onClick={() => { setTeamSheetSaveChannel("apps_script"); setTeamSaveError(null); }}
                        className={`rounded-lg px-3 py-2 text-xs font-bold transition ${
                          teamSheetSaveChannel === "apps_script"
                            ? "bg-blue-600 text-white shadow-sm"
                            : isLight ? "text-slate-600 hover:bg-slate-100" : "text-slate-300 hover:bg-slate-800"
                        }`}
                      >
                        {language === "mm" ? "Apps Script (/exec)" : "Apps Script (/exec)"}
                      </button>
                    </div>

                    {teamSheetSaveChannel === "google" ? (
                      <div className="space-y-3">
                        {!googleAccessToken ? (
                          <div
                            className={`rounded-xl border p-3.5 space-y-3 ${
                              isLight ? "border-slate-200 bg-slate-50" : "border-slate-700/80 bg-slate-950/60"
                            }`}
                          >
                            <p className={`text-xs leading-relaxed ${isLight ? "text-slate-600" : "text-slate-300"}`}>
                              {googleAuthUser
                                ? language === "mm"
                                  ? `${googleAuthUser.email || "Google Account"} အတွက် Google Sheets ခွင့်ပြုချက် ပြန်လည်အတည်ပြုရန် “Sign in with Google” ကို နှိပ်ပါ။`
                                  : `Re-authorize Google Sheets access for ${googleAuthUser.email || "your account"} by clicking Sign in with Google.`
                                : language === "mm"
                                ? "Apps Script / သော့များ ထည့်စရာမလိုဘဲ သင့် Google Account ဖြင့် ဝင်ရောက်ပြီး Google Sheet ထဲ တိုက်ရိုက်သိမ်းနိုင်ပါသည်။"
                                : "Sign in with your Google account to save directly to Google Sheets without Apps Script URLs or approval keys."}
                            </p>
                            <GoogleSignInButton
                              onClick={() => void handleGoogleSheetsSignIn()}
                              disabled={googleAuthLoading}
                              label={
                                googleAuthLoading
                                  ? language === "mm" ? "Google ချိတ်ဆက်နေသည်…" : "Signing in…"
                                  : language === "mm" ? "Google ဖြင့် Sign in ဝင်ရန်" : "Sign in with Google"
                              }
                              className="w-full"
                            />
                          </div>
                        ) : (
                          <>
                            <div
                              className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs ${
                                isLight
                                  ? "border-emerald-200 bg-emerald-50/70 text-emerald-900"
                                  : "border-emerald-500/30 bg-fill/10 text-good"
                              }`}
                            >
                              <div className="min-w-0">
                                <span className="block text-[10px] uppercase tracking-wide opacity-75">
                                  {language === "mm" ? "ချိတ်ဆက်ထားသော Google Account" : "Signed in as"}
                                </span>
                                <span className="block truncate font-semibold">
                                  {googleAuthUser?.email || googleAuthUser?.displayName || "Google Account"}
                                </span>
                              </div>
                              <button
                                type="button"
                                onClick={requestGoogleSignOut}
                                className="inline-flex items-center gap-1 rounded-lg border border-current/20 px-2.5 py-1 text-[11px] font-semibold hover:bg-black/5 transition"
                              >
                                <LogOut className="w-3 h-3" />
                                {language === "mm" ? "ပြောင်းမည် / ထွက်မည်" : "Sign out"}
                              </button>
                            </div>

                            <div className="space-y-1.5">
                              <div className="flex items-center justify-between gap-2">
                                <label
                                  htmlFor="google-sheet-ref-input"
                                  className={`text-xs font-semibold ${isLight ? "text-slate-700" : "text-slate-300"}`}
                                >
                                  {language === "mm" ? "Google Sheet လိပ်စာ (သို့) ID" : "Google Sheet URL or ID"}
                                </label>
                                <button
                                  type="button"
                                  onClick={() => void handleCreateGoogleSheet()}
                                  disabled={creatingGoogleSheet || teamSaveLoading}
                                  className={`inline-flex items-center gap-1 text-[11px] font-bold underline underline-offset-2 disabled:opacity-50 ${
                                    isLight ? "text-blue-600 hover:text-blue-700" : "text-blue-400 hover:text-blue-300"
                                  }`}
                                >
                                  <FileSpreadsheet className="w-3.5 h-3.5" />
                                  {creatingGoogleSheet
                                    ? language === "mm" ? "Sheet ဖန်တီးနေသည်…" : "Creating Sheet…"
                                    : language === "mm" ? "Sheet အသစ် ဖန်တီးမည်" : "Create new Sheet"}
                                </button>
                              </div>
                              <div className="flex items-center gap-2">
                                <input
                                  id="google-sheet-ref-input"
                                  type="text"
                                  value={googleSpreadsheetRef}
                                  onChange={(event) => {
                                    const val = event.target.value;
                                    setGoogleSpreadsheetRef(val);
                                    try {
                                      localStorage.setItem(GOOGLE_SPREADSHEET_REF_KEY, val);
                                    } catch {}
                                  }}
                                  placeholder="https://docs.google.com/spreadsheets/d/.../edit"
                                  className={`w-full rounded-xl px-3 py-2 text-xs border focus:outline-none focus:ring-1 focus:ring-blue-400 ${
                                    isLight ? "bg-white border-slate-300 text-slate-900" : "bg-slate-950 border-slate-700 text-slate-100"
                                  }`}
                                />
                                {extractSpreadsheetId(googleSpreadsheetRef) && (
                                  <a
                                    href={`https://docs.google.com/spreadsheets/d/${extractSpreadsheetId(googleSpreadsheetRef)}/edit`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    title={language === "mm" ? "Google Sheet ဖွင့်ရန်" : "Open Google Sheet"}
                                    className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border ${
                                      isLight ? "border-slate-300 text-slate-600 hover:bg-slate-100" : "border-slate-700 text-slate-300 hover:bg-slate-800"
                                    }`}
                                  >
                                    <ExternalLink className="w-4 h-4" />
                                  </a>
                                )}
                              </div>
                              <p className={`text-[11px] ${isLight ? "text-slate-500" : "text-slate-400"}`}>
                                {language === "mm"
                                  ? "သင့် Google Sheet လိပ်စာကို ကူးထည့်ပါ — သို့မဟုတ် “Sheet အသစ် ဖန်တီးမည်” ကိုနှိပ်ပြီး ဇယားအသစ်တစ်ခု တန်းဖန်တီးနိုင်ပါသည်။"
                                  : "Paste your existing Google Sheet link, or click “Create new Sheet” to create one automatically."}
                              </p>
                            </div>
                          </>
                        )}
                      </div>
                    ) : (
                      <>
                        {effectiveTeamSaveMode === "auto" ? (
                          <p className={`text-xs ${isLight ? "text-slate-500" : "text-slate-400"}`}>
                            {language === "mm"
                              ? "သင့်ဆာဗာက သိမ်းပေးပါမည် — သော့ ရိုက်ထည့်ရန် မလိုပါ။"
                              : "Your server writes it for you — no key to type."}
                          </p>
                        ) : (
                          <p className={`text-xs ${"text-warn"}`}>
                            {language === "mm"
                              ? "ဒီသော့က AI key မဟုတ်ပါ။ ဆာဗာ၏ TEAM_SHEETS_WRITE_TOKEN နှင့် Apps Script Script Properties ထဲက တူညီသောတန်ဖိုးကို ရိုက်ထည့်ပါ။ သော့မထည့်ဘဲ သိမ်းချင်ရင် အောက်က “သော့မပါဘဲ သိမ်းမည်” ကို ရွေးပါ။"
                              : "This is not your AI key. Type the same value as the server's TEAM_SHEETS_WRITE_TOKEN and the Apps Script Script Property. To save without a key, choose “Save without a key” below."}
                          </p>
                        )}
                        {!sheetWebAppConfigured && (
                          <label className="block space-y-1.5">
                            <span className={`text-xs font-semibold ${isLight ? "text-slate-700" : "text-slate-300"}`}>
                              {language === "mm" ? "Apps Script Web App လိပ်စာ (TEAM_SHEETS_WEB_APP_URL)" : "Apps Script Web App URL"}
                            </span>
                            <input
                              type="url"
                              value={teamWebAppUrl}
                              onChange={(event) => {
                                const val = event.target.value;
                                setTeamWebAppUrl(val);
                                try {
                                  localStorage.setItem(TEAM_WEB_APP_URL_KEY, val);
                                } catch {}
                              }}
                              placeholder="https://script.google.com/macros/s/.../exec"
                              className={`w-full rounded-xl px-3 py-2 text-xs border focus:outline-none focus:ring-1 focus:ring-blue-400 ${isLight ? "bg-white border-slate-300 text-slate-900" : "bg-slate-950 border-slate-700 text-slate-100"}`}
                            />
                            <span className={`block text-[11px] ${isLight ? "text-slate-500" : "text-slate-400"}`}>
                              {language === "mm"
                                ? "Apps Script မှ Deploy လုပ်ထားသော /exec လိပ်စာကို ထည့်ပါ (သို့) အပေါ်က Google Sign-In ကို ပြောင်းသုံးပါ။"
                                : "Paste the deployed Apps Script /exec URL, or switch to Google Sign-In above."}
                            </span>
                          </label>
                        )}
                        {effectiveTeamSaveMode !== "auto" && (
                          <>
                            <div className="flex flex-wrap items-center gap-1.5 -mt-1">
                              <span className={`text-xs ${isLight ? "text-slate-500" : "text-slate-400"}`}>
                                {language === "mm" ? "အတည်ပြုနည်း" : "Approval mode"}
                              </span>
                              {(["key", "open"] as const).map((mode) => (
                                <button
                                  key={mode}
                                  type="button"
                                  onClick={() => changeTeamSaveMode(mode)}
                                  className={`inline-flex min-h-11 md:min-h-0 items-center rounded-full border px-2.5 py-1 text-[11px] font-semibold transition ${
                                    effectiveTeamSaveMode === mode
                                      ? isLight
                                        ? "border-blue-500 bg-blue-50 text-blue-700"
                                        : "border-blue-400/60 bg-blue-500/15 text-blue-300"
                                      : isLight
                                      ? "border-slate-300 text-slate-600 hover:bg-slate-100"
                                      : "border-slate-700 text-slate-300 hover:bg-slate-800"
                                  }`}
                                >
                                  {mode === "key"
                                    ? language === "mm" ? "သော့နှင့်" : "With key"
                                    : language === "mm" ? "သော့မပါဘဲ သိမ်းမည်" : "Save without a key"}
                                </button>
                              ))}
                            </div>
                            {effectiveTeamSaveMode === "open" ? (
                              <p className={`rounded-xl px-3 py-2 text-xs border ${isLight ? "border-amber-300 bg-amber-50 text-amber-800" : "border-amber-500/30 bg-amber-500/10 text-warn"}`}>
                                {language === "mm"
                                  ? "သော့မပါဘဲ သိမ်းလျှင် သင့် Web App လိပ်စာကို သိသူတိုင်း ဒီ Sheet ထဲ အသင်းစာရင်း ရေးနိုင်ပါမည်။ ကိုယ်ပိုင်စက်/ကိုယ်ပိုင် Sheet အတွက်သာ သုံးပါ။"
                                  : "Without a key, anyone who knows your Web App URL can write team names into this sheet. Use this only on your own machine and your own sheet."}
                              </p>
                            ) : (
                              <label className="block space-y-1.5">
                                <span className={`text-xs font-semibold ${isLight ? "text-slate-700" : "text-slate-300"}`}>
                                  {language === "mm" ? "လျှို့ဝှက်အတည်ပြုသော့" : "Private approval key"}
                                </span>
                                <input
                                  type="password"
                                  autoComplete="off"
                                  value={teamSaveToken}
                                  onChange={(event) => setTeamSaveToken(event.target.value)}
                                  onKeyDown={(event) => { if (event.key === "Enter" && !teamSaveLoading) void saveApprovedTeamSuggestions(); }}
                                  className={`w-full rounded-xl px-3 py-2.5 text-sm border focus:outline-none focus:ring-1 focus:ring-blue-400 ${isLight ? "bg-white border-slate-300 text-slate-900" : "bg-slate-950 border-slate-700 text-slate-100"}`}
                                />
                              </label>
                            )}
                          </>
                        )}
                      </>
                    )}

                    {teamSaveError && <p className={`rounded-xl px-3 py-2 text-xs border ${isLight ? "bg-red-50 border-red-200 text-bad" : "bg-red-500/10 border-red-500/30 text-bad"}`}>{teamSaveError}</p>}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => void handleCopyTeamSuggestionsCsv()}
                        className={`inline-flex min-h-11 md:min-h-0 items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold border ${isLight ? "border-slate-300 text-slate-700 hover:bg-slate-100" : "border-slate-700 text-slate-200 hover:bg-slate-800"}`}
                      >
                        {copiedSheetCsv ? <Check className="w-3.5 h-3.5 text-good" /> : <Copy className="w-3.5 h-3.5" />}
                        {copiedSheetCsv
                          ? language === "mm" ? "CSV ကူးပြီး" : "CSV copied"
                          : language === "mm" ? "CSV ကူးယူရန်" : "Copy CSV"}
                      </button>
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => { setTeamSaveDialogOpen(false); setTeamSaveToken(""); setTeamSaveError(null); }}
                          disabled={teamSaveLoading}
                          className={`inline-flex min-h-11 md:min-h-0 items-center justify-center rounded-xl px-3.5 py-2 text-sm font-semibold border ${isLight ? "border-slate-300 text-slate-700 hover:bg-slate-100" : "border-slate-700 text-slate-200 hover:bg-slate-800"}`}
                        >
                          {language === "mm" ? "မသိမ်းတော့ပါ" : "Cancel"}
                        </button>
                        <button
                          type="button"
                          onClick={() => void saveApprovedTeamSuggestions()}
                          disabled={teamSaveLoading || teamSaveFocused || (teamSheetSaveChannel === "google" && !googleAccessToken)}
                          className="inline-flex min-h-11 md:min-h-0 items-center justify-center rounded-xl px-3.5 py-2 text-sm font-bold bg-blue-600 hover:bg-blue-500 text-white disabled:opacity-50"
                        >
                          {teamSaveLoading
                            ? language === "mm" ? "သိမ်းနေသည်…" : "Saving…"
                            : language === "mm" ? "အတည်ပြုပြီး သိမ်းမည်" : "Approve & save"}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* ── Registry status ─────────────────────────────────────
                  One card answers "which copy am I using, and is it healthy?".
                  Errors from the API are shown verbatim: the validator's line
                  numbers point straight at the broken JSON. */}
              <div
                className={`border rounded-2xl p-4 shadow-md space-y-3 ${
                  isLight ? "bg-white border-slate-200" : "bg-slate-900/60 border-slate-800"
                }`}
              >
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                  <span
                    className={`inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-full border font-medium ${
                      registryMeta.stale || registryError
                        ? warnChip
                        : registryMeta.sha
                        ? goodChip
                        : isLight
                        ? "bg-slate-100 text-slate-600 border-slate-300"
                        : "bg-slate-800 text-slate-400 border-slate-700"
                    }`}
                  >
                    {registryMeta.stale || registryError ? (
                      <ShieldAlert className="w-3.5 h-3.5" />
                    ) : (
                      <CheckCheck className="w-3.5 h-3.5" />
                    )}
                    {registryMeta.stale
                      ? language === "mm"
                        ? "မိတ္တူဟောင်း"
                        : "Stale copy"
                      : registryError && registryMeta.sha
                      ? language === "mm"
                        ? "Sync မရ"
                        : "Sync failed"
                      : registryError
                      ? language === "mm"
                        ? "မရသေးပါ"
                        : "Not synced"
                      : registryMeta.sha
                      ? language === "mm"
                        ? "စစ်ပြီး"
                        : "Validated"
                      : language === "mm"
                      ? "မရသေးပါ"
                      : "Not synced"}
                  </span>
                  <span className={`text-xs ${isLight ? "text-slate-500" : "text-slate-400"}`}>
                    {language === "mm" ? "စာရင်းနောက်ဆုံးပြင်ရက်" : "Registry date"}: {registryMeta.updatedAt || "—"}
                  </span>
                  <span className={`text-xs ${isLight ? "text-slate-500" : "text-slate-400"}`}>
                    {language === "mm" ? "နောက်ဆုံး sync" : "Last sync"}: {formatSyncTime(registryMeta.syncedAt)}
                  </span>
                  <span className={`text-xs font-mono ${isLight ? "text-slate-500" : "text-slate-400"}`}>
                    {leagueTeams.length}L · {leagueTeams.reduce((sum, group) => sum + group.teams.length, 0)}T
                  </span>
                  {registryMeta.sha && (
                    <span
                      title={registryMeta.sha}
                      className={`text-[11px] font-mono ${isLight ? "text-slate-500" : "text-slate-400"}`}
                    >
                      {registryMeta.sha.slice(0, 7)}
                    </span>
                  )}
                  {registryMeta.source === "bundled" && (
                    <span className={`text-[11px] ${"text-warn"}`}>
                      {language === "mm" ? "bundled snapshot" : "bundled snapshot"}
                    </span>
                  )}
                </div>

                {registryMeta.warnings.length > 0 && (
                  <div className={`text-xs space-y-1 ${isLight ? "text-amber-800" : "text-warn"}`}>
                    {registryMeta.warnings.map((warning) => (
                      <p key={warning}>{warning}</p>
                    ))}
                  </div>
                )}

                {(registryError || registryMeta.errors.length > 0) && (
                  <div
                    className={`rounded-xl border p-3 text-xs space-y-1 ${
                      isLight
                        ? "border-red-200 bg-red-50 text-bad"
                        : "border-red-500/30 bg-red-500/10 text-bad"
                    }`}
                  >
                    <p className="font-bold">
                      {language === "mm"
                        ? "Registry ကို မဖတ်နိုင်ပါ — အောက်က error ကို ပြင်ပါ"
                        : "Registry could not be read — fix the errors below"}
                    </p>
                    {(registryError ? [registryError] : registryMeta.errors).map((line, index) => (
                      <p key={`${index}-${line.slice(0, 24)}`} className="font-mono whitespace-pre-wrap break-words">
                        {line}
                      </p>
                    ))}
                  </div>
                )}

                {leagueTeams.length === 0 && !registryError && (
                  <p className={`text-xs ${isLight ? "text-slate-500" : "text-slate-400"}`}>
                    {language === "mm"
                      ? "data/team-names.txt ထဲ အသင်းနာမည်ထည့် → npm run teams:compile → စစ်ပြီး deploy လုပ်ပါ။"
                      : "Add names to data/team-names.txt → run npm run teams:compile → validate and deploy."}
                  </p>
                )}
              </div>

              {/* ── Missing teams report ───────────────────────────────
                  This replaces the old "Import from scans" button. Scans no
                  longer write names; they only reveal which spellings are
                  still absent from the registry. */}
              <div
                className={`border rounded-2xl shadow-md ${
                  isLight ? "bg-white border-slate-200" : "bg-slate-900/60 border-slate-800"
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                  <div>
                    <h3 className={`text-base md:text-sm font-bold flex items-center gap-2 ${isLight ? "text-slate-900" : "text-white"}`}>
                      <ShieldAlert className={`w-4 h-4 ${missingTeams.length ? warnText : goodText}`} />
                      {language === "mm" ? "Registry ထဲ မပါသေးသော အသင်းများ" : "Missing teams"}
                      <span
                        className={`text-xs px-2 py-0.5 rounded-full font-mono ${
                          isLight ? "bg-slate-200 text-slate-600" : "bg-slate-800 text-slate-400"
                        }`}
                      >
                        {missingTeams.length}
                      </span>
                    </h3>
                    <p className={`text-xs ${isLight ? "text-slate-500" : "text-slate-400"}`}>
                      {language === "mm"
                        ? "Scan မှာ registry ထဲမပါသေးတဲ့ နာမည်တွေပါ။ အောက်က TXT စာရင်းကို ကူးပြီး data/team-names.txt ထဲ ထည့်ပါ။"
                        : "Names missing from the registry. Copy the TXT list below into data/team-names.txt."}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleCopyMissingTeams()}
                    disabled={!missingTeams.length}
                    className={`flex min-h-11 md:min-h-0 items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border transition disabled:opacity-40 disabled:cursor-not-allowed ${
                      isLight
                        ? "border-slate-300 text-slate-700 hover:bg-slate-100"
                        : "border-slate-700 text-slate-200 hover:bg-slate-800"
                    }`}
                  >
                    {copiedMissing ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedMissing
                      ? language === "mm"
                        ? "Copy ကူးပြီး"
                        : "Copied"
                      : language === "mm"
                      ? "TXT စာရင်းကူးရန်"
                      : "Copy TXT list"}
                  </button>
                </div>
                {missingTeams.length > 0 && (
                  <div
                    className={`border-t divide-y max-h-72 overflow-auto ${
                      isLight ? "border-slate-200 divide-slate-100" : "border-slate-800 divide-slate-800/70"
                    }`}
                  >
                    {missingByLeague.map((group) => (
                      <div key={group.league} className="px-4 py-2.5 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className={`text-xs font-bold ${isLight ? "text-slate-800" : "text-slate-200"}`}>
                            {group.league}
                          </span>
                          {!group.leagueKnown && (
                            <span className={`text-[10px] px-1.5 py-0.5 rounded-full border ${warnChip}`}>
                              {language === "mm" ? "လိဂ်အသစ်" : "new league"}
                            </span>
                          )}
                          <span className={`text-[11px] font-mono ${isLight ? "text-slate-400" : "text-slate-500"}`}>
                            {group.teams.length}
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {group.teams.map((team) => (
                            <span
                              key={team.name}
                              className={`text-xs px-2 py-0.5 rounded-full ${
                                isLight ? "bg-slate-100 text-slate-700" : "bg-slate-800 text-slate-300"
                              }`}
                            >
                              {team.name}
                              {team.count > 1 && (
                                <span className={isLight ? "text-slate-400" : "text-slate-500"}> ×{team.count}</span>
                              )}
                            </span>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* ── Search + view switch ────────────────────────────────
                  Searching reaches every league at once, so a name can be
                  found without opening each league in turn. The view switch
                  trades row density (list) for scannable tiles (grid). */}
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative flex-1 min-w-[220px]">
                  <Search
                    className={`absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 pointer-events-none ${
                      isLight ? "text-slate-400" : "text-slate-500"
                    }`}
                  />
                  <input
                    type="text"
                    value={teamSearch}
                    onChange={(e) => setTeamSearch(e.target.value)}
                    placeholder={
                      language === "mm" ? "အသင်းနာမည် / alias ရှာရန်" : "Search team or alias"
                    }
                    className={`w-full min-h-11 md:min-h-0 text-sm rounded-xl pl-9 pr-12 md:pr-9 py-2 border focus:outline-none focus:ring-1 focus:ring-emerald-400 ${
                      isLight
                        ? "bg-white border-slate-300 text-slate-900"
                        : "bg-slate-950 border-slate-700 text-slate-100"
                    }`}
                  />
                  {teamSearch && (
                    <button
                      type="button"
                      onClick={() => setTeamSearch("")}
                      title={language === "mm" ? "ရှာဖွေမှု ရှင်းရန်" : "Clear search"}
                      className={`absolute right-1 top-1/2 inline-flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-lg transition md:right-2 md:h-auto md:w-auto md:p-1 ${
                        isLight ? "text-slate-400 hover:bg-slate-100" : "text-slate-500 hover:bg-slate-800"
                      }`}
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                {teamSearch && (
                  <span className={`text-xs font-mono ${isLight ? "text-slate-500" : "text-slate-400"}`}>
                    {searchHitCount} {language === "mm" ? "ခု တွေ့သည်" : "found"}
                  </span>
                )}

                <div
                  className={`flex items-center rounded-xl border p-1 ${
                    isLight ? "border-slate-300 bg-white" : "border-slate-700 bg-slate-950"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => changeTeamView("list")}
                    title={language === "mm" ? "စာရင်းပုံစံ" : "List view"}
                    className={`flex min-h-11 md:min-h-0 items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition ${
                      teamViewMode === "list"
                        ? "bg-fill text-on-fill"
                        : isLight
                        ? "text-slate-600 hover:bg-slate-100"
                        : "text-slate-300 hover:bg-slate-800"
                    }`}
                  >
                    <List className="w-3.5 h-3.5" />
                    {language === "mm" ? "စာရင်း" : "List"}
                  </button>
                  <button
                    type="button"
                    onClick={() => changeTeamView("grid")}
                    title={language === "mm" ? "ဇယားကွက်ပုံစံ" : "Grid view"}
                    className={`flex min-h-11 md:min-h-0 items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition ${
                      teamViewMode === "grid"
                        ? "bg-fill text-on-fill"
                        : isLight
                        ? "text-slate-600 hover:bg-slate-100"
                        : "text-slate-300 hover:bg-slate-800"
                    }`}
                  >
                    <LayoutGrid className="w-3.5 h-3.5" />
                    {language === "mm" ? "ဇယားကွက်" : "Grid"}
                  </button>
                </div>
              </div>

              {/* ── League picker / breadcrumb ─────────────────────────── */}
              {!activeTeamLeague && teamSearchText && filteredLeagueGroups.length > 0 ? (
                /* A search is running and no league is open: show the hits
                   themselves, grouped per league, so the answer is one screen
                   away instead of "pick a league, possibly the wrong one". */
                <div className="space-y-4">
                  {filteredLeagueGroups.map((group) => (
                    <div
                      key={group.league}
                      className={`border rounded-2xl p-4 space-y-2 shadow-md ${
                        isLight ? "bg-white border-slate-200" : "bg-slate-900/60 border-slate-800"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className={`flex items-center gap-2 text-sm font-bold ${isLight ? "text-slate-900" : "text-white"}`}>
                          <Trophy className={`w-4 h-4 ${warnText}`} />
                          {group.league}
                        </span>
                        <button
                          type="button"
                          onClick={() => setActiveTeamLeague(group.league)}
                          className={`inline-flex min-h-11 md:min-h-0 items-center gap-1 px-1 text-xs font-medium transition ${
                            isLight ? "text-good hover:text-emerald-900" : "text-good hover:text-good"
                          }`}
                        >
                          {language === "mm" ? "အားလုံး ဖွင့်" : "Open all"}
                          <ChevronRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <div
                        key={teamViewMode}
                        className={`fade-swap ${
                          teamViewMode === "grid"
                            ? "grid grid-cols-1 sm:grid-cols-2 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-3 gap-2"
                            : "space-y-2"
                        }`}
                      >
                        {group.teams.map((team, index) => (
                          <TeamDisplay
                            key={`${team.name}-${index}`}
                            team={team}
                            index={index}
                            league={group.league}
                            isLight={isLight}
                            language={language}
                            view={teamViewMode}
                            showLeague={false}
                          />
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              ) : !activeTeamLeague ? (
                <div
                  className={`border rounded-2xl p-4 shadow-md ${
                    teamViewMode === "list" ? "space-y-2" : ""
                  } ${isLight ? "bg-white border-slate-200" : "bg-slate-900/60 border-slate-800"}`}
                >
                  {/* The league list on its own step follows the same List /
                      Grid switch as the teams inside a league, so one control
                      governs the whole page instead of half of it. */}
                  <div
                    key={teamViewMode}
                    className={`fade-swap ${
                      teamViewMode === "grid"
                        ? "grid grid-cols-2 sm:grid-cols-3 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-4 gap-2"
                        : "space-y-2"
                    }`}
                  >
                  {leagueTeams.length === 0 ? (
                    <p className={`text-sm py-8 text-center ${isLight ? "text-slate-500" : "text-slate-400"}`}>
                      {language === "mm" ? "အသင်းနာမည် မရှိသေးပါ။" : "No team names yet."}
                    </p>
                  ) : filteredLeagueGroups.length === 0 ? (
                    <p className={`text-sm py-8 text-center ${isLight ? "text-slate-500" : "text-slate-400"}`}>
                      {language === "mm"
                        ? `"${teamSearch}" နှင့် ကိုက်ညီသော အသင်းနာမည် မတွေ့ပါ။`
                        : `No team matches "${teamSearch}".`}
                    </p>
                  ) : (
                    filteredLeagueGroups.map((group) => (
                      <button
                        key={group.league}
                        type="button"
                        onClick={() => setActiveTeamLeague(group.league)}
                        className={`flex items-center justify-between text-sm font-medium transition ${
                          teamViewMode === "grid"
                            ? // Tiles: league name over its team count, centred,
                              // so the card is readable on its own.
                              "flex-col items-center justify-center gap-1.5 px-3 py-4 rounded-xl border text-center h-full"
                            : "w-full px-4 py-3 rounded-xl"
                        } ${
                          isLight
                            ? `hover:bg-slate-100 text-slate-800 ${teamViewMode === "grid" ? "border-slate-200" : ""}`
                            : `hover:bg-slate-800/80 text-slate-100 ${teamViewMode === "grid" ? "border-slate-800" : ""}`
                        }`}
                      >
                        <span className={`flex items-center gap-3 ${teamViewMode === "grid" ? "flex-col gap-1.5" : "min-w-0"}`}>
                          <Trophy className={`w-4 h-4 shrink-0 ${warnText}`} />
                          <span className={teamViewMode === "grid" ? "break-words" : "truncate"}>{group.league}</span>
                        </span>
                        <span className="flex items-center gap-2 shrink-0">
                          {/* while searching, the badge shows how many of this
                              league's teams matched, not its full roster */}
                          <span
                            className={`px-2.5 py-0.5 rounded-full text-xs font-mono ${
                              isLight ? "bg-slate-200 text-slate-600" : "bg-slate-800 text-slate-400"
                            }`}
                          >
                            {teamSearch
                              ? `${group.teams.length}/${
                                  leagueTeams.find((g) => g.league === group.league)?.teams.length ?? 0
                                }`
                              : group.teams.length}
                          </span>
                          {teamViewMode === "list" && <ChevronRight className="w-4 h-4 opacity-50" />}
                        </span>
                      </button>
                    ))
                  )}
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  {/* open league header */}
                  <div
                    className={`flex flex-wrap items-center justify-between gap-2 border rounded-2xl px-4 py-3 shadow-md ${
                      isLight ? "bg-white border-slate-200" : "bg-slate-900/60 border-slate-800"
                    }`}
                  >
                    <div className="flex items-center gap-8.5 flex-wrap">
                      <button
                        type="button"
                        onClick={() => setActiveTeamLeague("")}
                        className={`inline-flex min-h-11 md:min-h-0 items-center gap-1.5 text-sm font-medium transition ${
                          isLight ? "text-slate-500 hover:text-slate-800" : "text-slate-400 hover:text-slate-100"
                        }`}
                      >
                        <ChevronLeft className="w-4 h-4" />
                        {language === "mm" ? "League များ" : "Leagues"}
                      </button>
                      <span className={`flex items-center gap-2 text-sm font-bold ${isLight ? "text-slate-900" : "text-white"}`}>
                        <Trophy className={`w-4 h-4 ${warnText}`} />
                        {activeTeamLeague}
                      </span>
                      <span className={`text-xs ${isLight ? "text-slate-400" : "text-slate-500"}`}>
                        {activeTeams().length} {language === "mm" ? "သင်း" : "teams"}
                      </span>
                    </div>
                  </div>

                  <div
                    className={`border rounded-2xl p-4 sm:p-5 space-y-4 shadow-md ${
                      isLight ? "bg-white border-slate-200" : "bg-slate-900/60 border-slate-800"
                    }`}
                  >
                    <p className={`text-xs ${isLight ? "text-slate-500" : "text-slate-400"}`}>
                      {language === "mm"
                        ? "ဒီစာရင်းကို data/team-names.txt မှ ထုတ်ပေးသည်။ Notepad မှာ ပြင်ပြီး teams:compile လုပ်ပါ။"
                        : "This list is generated from data/team-names.txt. Edit it in Notepad, then run teams:compile."}
                    </p>

                    {activeTeams().length === 0 ? (
                      <p className={`text-sm py-6 text-center ${isLight ? "text-slate-500" : "text-slate-400"}`}>
                        {language === "mm"
                          ? "ဤ League အတွက် အသင်းနာမည် မရှိသေးပါ။"
                          : "No team names in this league yet."}
                      </p>
                    ) : filteredLeagueGroups[0]?.teams.length === 0 ? (
                      <p className={`text-sm py-6 text-center ${isLight ? "text-slate-500" : "text-slate-400"}`}>
                        {language === "mm"
                          ? `"${teamSearch}" နှင့် ကိုက်ညီသော အသင်းနာမည် မတွေ့ပါ။`
                          : `No team matches "${teamSearch}".`}
                      </p>
                    ) : (
                      // List = one full-width row per team; Grid = tiles, two or
                      // three to a row, so a long roster is scanned by eye
                      // instead of read line by line.
                      <div
                        key={teamViewMode}
                        className={`fade-swap ${
                          teamViewMode === "grid" ? "grid grid-cols-1 sm:grid-cols-2 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-3 gap-2" : "space-y-2"
                        }`}
                      >
                        {filteredLeagueGroups[0].teams.map((team, index) => (
                          <TeamDisplay
                            key={`${team.name}-${index}`}
                            team={team}
                            index={index}
                            league={activeTeamLeague}
                            isLight={isLight}
                            language={language}
                            view={teamViewMode}
                            showLeague={false}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}


          {activeTab === "liveScores" && (
            <div className="mx-auto max-w-3xl">
              <LiveScores isLight={isLight} language={language} />
            </div>
          )}

          {activeTab === "settings" && (
            <div className="space-y-6 animate-fadeIn max-w-4xl mx-auto">
              <div>
                <h2 className={`font-bold text-lg md:text-base ${isLight ? "text-slate-900" : "text-white"}`}>
                  {t("settings")}
                </h2>
                <p className={`text-sm ${isLight ? "text-slate-500" : "text-slate-400"}`}>
                  {language === "mm"
                    ? "API Key၊ ဘာသာစကားနှင့် Theme ပြင်ဆင်ရန်"
                    : "Configure API keys, language, and theme"}
                </p>
              </div>

              <div
                className={`border rounded-2xl p-4 sm:p-6 space-y-4 sm:space-y-6 shadow-md ${
                  isLight ? "bg-white border-slate-200" : "bg-slate-900/60 border-slate-800"
                }`}
              >
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <h3 className={`text-base md:text-sm font-bold flex items-center gap-2 ${goodText}`}>
                      <Key className="w-4 h-4" />
                      AI API Provider & Key
                    </h3>
                    {hasUnsavedApiChanges && (
                      <span className={`text-xs px-2.5 py-0.5 rounded-full font-medium border ${warnChip}`}>
                        {language === "mm" ? "မသိမ်းရသေးပါ" : "Unsaved changes"}
                      </span>
                    )}
                  </div>

                  <div>
                    <label
                      className={`block text-sm font-medium mb-2 ${
                        isLight ? "text-slate-700" : "text-slate-300"
                      }`}
                    >
                      {t("apiProviderLabel")}
                    </label>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 sm:gap-3">
                      <button
                        type="button"
                        onClick={() => {
                          setDraftApiProvider("gemini");
                          setTestResult(null);
                        }}
                        className={`p-3.5 rounded-xl border text-sm font-semibold flex items-center justify-center gap-2.5 transition ${
                          draftApiProvider === "gemini"
                            ? isLight ? "bg-emerald-50 border-emerald-400 text-good" : "bg-fill/15 border-emerald-500 text-good"
                            : isLight
                            ? "bg-slate-100 border-slate-200 text-slate-700"
                            : "bg-slate-800 border-slate-700 text-slate-300"
                        }`}
                      >
                        <Sparkles className="w-4 h-4" />
                        Google Gemini
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setDraftApiProvider("openrouter");
                          setTestResult(null);
                        }}
                        className={`p-3.5 rounded-xl border text-sm font-semibold flex items-center justify-center gap-2.5 transition ${
                          draftApiProvider === "openrouter"
                            ? isLight ? "bg-emerald-50 border-emerald-400 text-good" : "bg-fill/15 border-emerald-500 text-good"
                            : isLight
                            ? "bg-slate-100 border-slate-200 text-slate-700"
                            : "bg-slate-800 border-slate-700 text-slate-300"
                        }`}
                      >
                        <Globe className="w-4 h-4" />
                        OpenRouter / Custom
                      </button>
                    </div>
                  </div>

                  {draftApiProvider === "gemini" ? (
                    <div>
                      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                        <label
                          className={`block text-sm font-medium ${
                            isLight ? "text-slate-700" : "text-slate-300"
                          }`}
                        >
                          {t("customApiKeyLabel")} (Gemini / Custom Key)
                        </label>
                      </div>
                      <div className="relative">
                        <input
                          type={showApiKey ? "text" : "password"}
                          value={draftGeminiApiKey}
                          onChange={(e) => {
                            setDraftGeminiApiKey(e.target.value);
                            setTestResult(null);
                          }}
                          placeholder="AIza... (blank = server .env, if enabled)"
                          className={`w-full rounded-xl p-3.5 pr-20 text-sm border transition ${
                            isLight
                              ? "bg-slate-50 border-slate-200 text-slate-900"
                              : "bg-slate-950 border-slate-800 text-slate-100 focus:border-emerald-500"
                          }`}
                        />
                        <button
                          type="button"
                          onClick={() => setShowApiKey(!showApiKey)}
                          className={`absolute right-2 top-1/2 inline-flex min-h-11 min-w-11 justify-center -translate-y-1/2 items-center rounded-lg px-2.5 py-1 text-xs font-medium md:right-2.5 md:min-h-0 md:min-w-0 ${
                            isLight
                              ? "bg-slate-200 text-slate-700 hover:bg-slate-300"
                              : "bg-slate-800 text-slate-300 hover:bg-slate-700"
                          }`}
                        >
                          {showApiKey ? (language === "mm" ? "ဖျောက်" : "Hide") : language === "mm" ? "ပြ" : "Show"}
                        </button>
                      </div>
                      <p className={`mt-1.5 text-xs ${isLight ? "text-slate-500" : "text-slate-400"}`}>
                        {language === "mm"
                          ? "ကွက်လပ်ထားလျှင် ဆာဗာ .env ထဲက Key ကို သုံးမည် (ဖွင့်ထားလျှင်)။"
                          : "Blank uses the server .env key when enabled."}
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-4">
                      <div>
                        <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                          <label
                            className={`block text-sm font-medium ${
                              isLight ? "text-slate-700" : "text-slate-300"
                            }`}
                          >
                            {language === "mm"
                              ? "Custom API Key များ (OpenRouter / Custom)"
                              : "Custom API Keys (OpenRouter / Custom)"}
                          </label>
                          <span
                            className={`text-[11px] font-mono px-2 py-0.5 rounded-full border ${
                              openRouterConnections.length > 0
                                ? isLight
                                  ? "bg-emerald-50 text-good-ink border-emerald-300"
                                  : "bg-fill/15 text-good border-emerald-500/30"
                                : isLight
                                ? "bg-slate-100 text-slate-500 border-slate-200"
                                : "bg-slate-900 text-slate-400 border-slate-700"
                            }`}
                          >
                            {openRouterConnections.length}{" "}
                            {openRouterConnections.length === 1 ? "connection" : "connections"}
                          </span>
                        </div>

                        {openRouterConnections.length === 0 && !connectionForm && (
                          <div
                            className={`rounded-xl border border-dashed p-3.5 text-xs leading-relaxed ${
                              isLight
                                ? "border-slate-300 bg-slate-50 text-slate-500"
                                : "border-slate-700 bg-slate-950/40 text-slate-400"
                            }`}
                          >
                            {language === "mm"
                              ? 'API Key မရှိသေးပါ။ "Connection ထည့်ရန်" ကို နှိပ်ပြီး Custom API Key နှင့် URL ထည့်၍ Model စာရင်းဖတ်ကာ model ရွေးပြီး သိမ်းပါ။ ထပ်ထည့်ချင်သလောက် တစ်ခုချင်းစီ ထပ်ထည့်နိုင်သည်။'
                              : 'No connections yet. Click "Add connection", enter the Custom API Key + URL, load the model list, pick a model and save it. Repeat for each key you want to add.'}
                          </div>
                        )}

                        {openRouterConnections.length > 0 && (
                          <div className="space-y-2">
                            {openRouterConnections.map((connection, index) => (
                              <div
                                key={connection.id}
                                className={`rounded-xl border p-3 transition ${
                                  connectionForm?.id === connection.id
                                    ? isLight
                                      ? "border-emerald-400 bg-emerald-50/60"
                                      : "border-emerald-500/60 bg-fill/5"
                                    : isLight
                                    ? "border-slate-200 bg-slate-50"
                                    : "border-slate-800 bg-slate-950/40"
                                }`}
                              >
                                <div className="flex items-start justify-between gap-2">
                                  <div className="min-w-0 flex-1">
                                    <div className="flex flex-wrap items-center gap-2">
                                      <span
                                        className={`text-[11px] font-mono px-1.5 py-0.5 rounded border ${
                                          isLight
                                            ? "bg-white border-slate-200 text-slate-600"
                                            : "bg-slate-900 border-slate-700 text-slate-300"
                                        }`}
                                      >
                                        #{index + 1}
                                      </span>
                                      <span
                                        className={`truncate text-xs font-mono font-semibold ${
                                          isLight ? "text-slate-800" : "text-slate-100"
                                        }`}
                                        title={connection.model}
                                      >
                                        {connection.model}
                                      </span>
                                    </div>
                                    <div
                                      className={`mt-1 truncate text-[11px] font-mono ${
                                        isLight ? "text-slate-500" : "text-slate-400"
                                      }`}
                                    >
                                      {maskApiKey(connection.apiKey)}
                                    </div>
                                    <div
                                      className={`truncate text-[11px] font-mono ${
                                        isLight ? "text-slate-500" : "text-slate-400"
                                      }`}
                                      title={connection.endpoint}
                                    >
                                      {connection.endpoint}
                                    </div>
                                  </div>
                                  <div className="flex shrink-0 items-center gap-1">
                                    <button
                                      type="button"
                                      onClick={() => openEditConnectionForm(connection)}
                                      title={language === "mm" ? "ပြင်ဆင်ရန်" : "Edit connection"}
                                      aria-label={language === "mm" ? "ပြင်ဆင်ရန်" : "Edit connection"}
                                      className={`inline-flex h-10 w-10 items-center justify-center rounded-lg p-1.5 transition md:h-auto md:w-auto ${
                                        isLight
                                          ? "text-slate-600 hover:bg-slate-200"
                                          : "text-slate-300 hover:bg-slate-800"
                                      }`}
                                    >
                                      <Pencil className="w-3.5 h-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => handleRemoveConnection(connection.id)}
                                      title={language === "mm" ? "ဖျက်ရန်" : "Remove connection"}
                                      aria-label={language === "mm" ? "ဖျက်ရန်" : "Remove connection"}
                                      className={`inline-flex h-10 w-10 items-center justify-center rounded-lg p-1.5 transition md:h-auto md:w-auto ${
                                        isLight
                                          ? "text-bad hover:bg-red-50"
                                          : "text-bad hover:bg-red-500/10"
                                      }`}
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}

                        {!connectionForm && openRouterConnections.length < MAX_OPENROUTER_CONNECTIONS && (
                          <button
                            type="button"
                            onClick={openNewConnectionForm}
                            className={`mt-2.5 h-btn px-btn-x rounded-btn text-sm font-semibold flex items-center gap-2 transition ${
                              isLight
                                ? "bg-emerald-50 text-good border border-emerald-300 hover:bg-emerald-100"
                                : "bg-fill/10 text-good border border-emerald-500/40 hover:bg-fill/20"
                            }`}
                          >
                            <Plus className="w-4 h-4" />
                            {openRouterConnections.length === 0
                              ? language === "mm"
                                ? "Connection ထည့်ရန်"
                                : "Add connection"
                              : language === "mm"
                              ? "နောက်တစ်ခု ထပ်ထည့်ရန်"
                              : "Add another connection"}
                          </button>
                        )}

                        <div
                          className={`mt-2 space-y-1 text-xs leading-relaxed ${
                            isLight ? "text-slate-500" : "text-slate-400"
                          }`}
                        >
                          <p>
                            {language === "mm"
                              ? "တစ်ခုချင်းစီ Custom API Key + URL ထည့်ပြီး Model စာရင်းဖတ်ကာ model ရွေး၍ သိမ်းပါ။"
                              : "Add each connection one at a time: Custom API Key + URL, load the model list, pick a model and save."}
                          </p>
                          <p>
                            {language === "mm"
                              ? "Request တစ်ခုစီ Connection အလှည့်ကျ စတင်မည်။ Key တစ်ခု quota ကုန် / rate-limit / invalid ဖြစ်ရင် နောက်တစ်ခုကို အလိုအလျောက် ကူးသုံးမည်။"
                              : "Each request starts on the next connection. If one key is out of credit, rate limited or invalid, the next connection is used automatically."}
                          </p>
                        </div>
                      </div>

                      {connectionForm && (
                        <div
                          className={`space-y-3 rounded-xl border p-3.5 ${
                            isLight
                              ? "border-emerald-300 bg-emerald-50/40"
                              : "border-emerald-500/40 bg-fill/5"
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <span
                                className={`block text-sm font-semibold ${
                                  isLight ? "text-slate-800" : "text-slate-100"
                                }`}
                              >
                                {connectionForm.id
                                  ? language === "mm"
                                    ? "Connection ပြင်ဆင်ရန်"
                                    : "Edit connection"
                                  : language === "mm"
                                  ? `Connection #${openRouterConnections.length + 1} အသစ်`
                                  : `New connection #${openRouterConnections.length + 1}`}
                              </span>
                              <span
                                className={`block text-[11px] ${
                                  isLight ? "text-slate-500" : "text-slate-400"
                                }`}
                              >
                                {language === "mm"
                                  ? "Custom API Key → URL → Model စာရင်းဖတ် → Model ရွေး → သိမ်းမည်"
                                  : "Custom API Key → URL → load models → pick a model → Save"}
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={closeConnectionForm}
                              aria-label={language === "mm" ? "မသိမ်းတော့ပါ" : "Close"}
                              className={`inline-flex h-11 w-11 items-center justify-center rounded-lg p-1 md:h-auto md:w-auto ${
                                isLight
                                  ? "text-slate-500 hover:bg-slate-200"
                                  : "text-slate-400 hover:bg-slate-800"
                              }`}
                            >
                              <X className="w-4 h-4" />
                            </button>
                          </div>

                          <div>
                            <label
                              className={`block text-xs font-semibold mb-1 ${
                                isLight ? "text-slate-700" : "text-slate-300"
                              }`}
                            >
                              Custom API Key
                            </label>
                            <div className="relative">
                              <input
                                type={showApiKey ? "text" : "password"}
                                value={connectionForm.apiKey}
                                onChange={(e) => updateConnectionForm({ apiKey: e.target.value })}
                                placeholder="sk-or-v1-..."
                                spellCheck={false}
                                autoComplete="off"
                                className={`w-full rounded-xl p-3 pr-16 text-sm border font-mono transition ${
                                  isLight
                                    ? "bg-white border-slate-200 text-slate-900"
                                    : "bg-slate-950 border-slate-800 text-slate-100 focus:border-emerald-500"
                                }`}
                              />
                              <button
                                type="button"
                                onClick={() => setShowApiKey(!showApiKey)}
                                className={`absolute right-2 top-1/2 inline-flex min-h-11 min-w-11 justify-center -translate-y-1/2 items-center rounded-lg px-2.5 py-1 text-xs font-medium md:min-h-0 md:min-w-0 ${
                                  isLight
                                    ? "bg-slate-200 text-slate-700 hover:bg-slate-300"
                                    : "bg-slate-800 text-slate-300 hover:bg-slate-700"
                                }`}
                              >
                                {showApiKey
                                  ? language === "mm"
                                    ? "ဖျောက်"
                                    : "Hide"
                                  : language === "mm"
                                  ? "ပြ"
                                  : "Show"}
                              </button>
                            </div>
                          </div>

                          <div>
                            <label
                              className={`block text-xs font-semibold mb-1 ${
                                isLight ? "text-slate-700" : "text-slate-300"
                              }`}
                            >
                              OpenRouter / Custom Endpoint URL
                            </label>
                            <input
                              type="url"
                              value={connectionForm.endpoint}
                              onChange={(e) => updateConnectionForm({ endpoint: e.target.value })}
                              placeholder={DEFAULT_OPENROUTER_ENDPOINT}
                              spellCheck={false}
                              className={`w-full rounded-xl p-3 text-sm border font-mono transition ${
                                isLight
                                  ? "bg-white border-slate-200 text-slate-900"
                                  : "bg-slate-950 border-slate-800 text-slate-100 focus:border-emerald-500"
                              }`}
                            />
                            <p
                              className={`mt-1 text-[11px] ${
                                isLight ? "text-slate-500" : "text-slate-400"
                              }`}
                            >
                              {language === "mm"
                                ? "Default: https://openrouter.ai/api/v1/chat/completions (တခြား OpenAI-compatible URL လည်း ထည့်နိုင်သည်)"
                                : "Default: https://openrouter.ai/api/v1/chat/completions (supports OpenAI-compatible endpoints)"}
                            </p>
                          </div>

                          <div>
                            <label
                              className={`block text-xs font-semibold mb-1 ${
                                isLight ? "text-slate-700" : "text-slate-300"
                              }`}
                            >
                              Model ID
                            </label>
                            <input
                              type="text"
                              value={connectionForm.model}
                              onChange={(e) => updateConnectionForm({ model: e.target.value })}
                              placeholder={DEFAULT_OPENROUTER_MODEL}
                              spellCheck={false}
                              className={`w-full rounded-xl p-3 text-sm border font-mono transition ${
                                isLight
                                  ? "bg-white border-slate-200 text-slate-900"
                                  : "bg-slate-950 border-slate-800 text-slate-100 focus:border-emerald-500"
                              }`}
                            />
                            <div className="mt-2 flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                onClick={handleLoadOpenRouterModels}
                                disabled={modelsLoading || !connectionForm.apiKey.trim()}
                                className={`h-btn px-btn-x rounded-btn text-sm font-semibold transition disabled:opacity-50 disabled:cursor-not-allowed ${
                                  isLight
                                    ? "bg-slate-200 text-slate-700 hover:bg-slate-300"
                                    : "bg-slate-800 text-slate-300 hover:bg-slate-700"
                                }`}
                              >
                                {modelsLoading
                                  ? language === "mm"
                                    ? "ဖတ်နေသည်..."
                                    : "Loading..."
                                  : language === "mm"
                                  ? "Model စာရင်း ဖတ်မည်"
                                  : "Load available models"}
                              </button>
                              {openRouterModels.length > 0 && !modelPickerOpen && (
                                <button
                                  type="button"
                                  onClick={() => setModelPickerOpen(true)}
                                  className={`h-btn px-btn-x rounded-btn text-sm font-semibold transition ${
                                    isLight
                                      ? "bg-slate-200 text-slate-700 hover:bg-slate-300"
                                      : "bg-slate-800 text-slate-300 hover:bg-slate-700"
                                  }`}
                                >
                                  {language === "mm" ? "Model စာရင်း ပြန်ဖွင့်" : "Show models"}
                                </button>
                              )}
                            </div>
                            <p
                              className={`mt-1.5 text-[11px] leading-relaxed ${
                                isLight ? "text-slate-500" : "text-slate-400"
                              }`}
                            >
                              {language === "mm"
                                ? "ဥပမာ: google/gemini-3.8-flash, openai/gpt-4o-mini, anthropic/claude-sonnet-4.6 — ပုံ Scan အတွက် (image) အမှတ်အသားပါသော model ရွေးပါ"
                                : "e.g. google/gemini-3.8-flash, openai/gpt-4o-mini, anthropic/claude-sonnet-4.6 — pick an (image) model for image scans"}
                            </p>
                            {openRouterModels.length > 0 && modelPickerOpen && (
                              <div
                                className={`mt-2 rounded-xl border overflow-hidden ${
                                  isLight
                                    ? "bg-white border-slate-200"
                                    : "bg-slate-950 border-slate-800"
                                }`}
                              >
                                <div
                                  className={`flex flex-wrap items-center gap-2 p-2 border-b ${
                                    isLight ? "border-slate-200" : "border-slate-800"
                                  }`}
                                >
                                  <div className="relative flex-1 min-w-[180px]">
                                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400 pointer-events-none" />
                                    <input
                                      type="text"
                                      value={modelSearch}
                                      onChange={(e) => setModelSearch(e.target.value)}
                                      onKeyDown={(e) => {
                                        if (e.key === "Enter") {
                                          e.preventDefault();
                                          const query = e.currentTarget.value.trim().toLowerCase();
                                          const firstMatch = query
                                            ? openRouterModels.find(
                                                (m) =>
                                                  (!modelVisionOnly || m.vision) &&
                                                  (m.id.toLowerCase().includes(query) ||
                                                    m.name.toLowerCase().includes(query))
                                              )
                                            : filteredOpenRouterModels[0];
                                          if (firstMatch) {
                                            updateConnectionForm({ model: firstMatch.id });
                                            setModelPickerOpen(false);
                                          }
                                        }
                                      }}
                                      placeholder={
                                        language === "mm" ? "Model ရှာရန်..." : "Search models..."
                                      }
                                      className={`w-full rounded-lg pl-9 pr-3 py-2 text-sm border font-mono outline-none ${
                                        isLight
                                          ? "bg-slate-50 border-slate-200 text-slate-900"
                                          : "bg-slate-900 border-slate-800 text-slate-100"
                                      }`}
                                    />
                                  </div>
                                  <div
                                    className={`inline-flex rounded-lg p-0.5 border text-xs font-semibold ${
                                      isLight
                                        ? "bg-slate-100 border-slate-200"
                                        : "bg-slate-900 border-slate-800"
                                    }`}
                                  >
                                    <button
                                      type="button"
                                      onClick={() => setModelVisionOnly(false)}
                                      className={`inline-flex min-h-11 md:min-h-0 items-center px-2.5 py-1 rounded-md transition ${
                                        !modelVisionOnly
                                          ? "bg-fill text-on-fill"
                                          : isLight
                                          ? "text-slate-600 hover:text-slate-900"
                                          : "text-slate-400 hover:text-slate-200"
                                      }`}
                                    >
                                      {language === "mm" ? "အားလုံး" : "All"}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setModelVisionOnly(true)}
                                      className={`inline-flex min-h-11 md:min-h-0 items-center px-2.5 py-1 rounded-md transition ${
                                        modelVisionOnly
                                          ? "bg-info-fill text-on-info-fill"
                                          : isLight
                                          ? "text-slate-600 hover:text-slate-900"
                                          : "text-slate-400 hover:text-slate-200"
                                      }`}
                                    >
                                      image only
                                    </button>
                                  </div>
                                </div>
                                <div className="model-picker-list max-h-60 overflow-y-auto p-1">
                                  {filteredOpenRouterModels.length === 0 ? (
                                    <p className="px-3 py-2 text-sm text-slate-400">
                                      {language === "mm" ? "ရှာတွေ့သော Model မရှိပါ" : "No models found"}
                                    </p>
                                  ) : (
                                    filteredOpenRouterModels.map((m) => {
                                      const selected = m.id === connectionForm.model;
                                      return (
                                        <button
                                          key={m.id}
                                          type="button"
                                          title={m.name}
                                          onClick={() => {
                                            updateConnectionForm({ model: m.id });
                                            setModelPickerOpen(false);
                                          }}
                                          onKeyDown={(e) => {
                                            if (e.key === "Enter") {
                                              e.preventDefault();
                                              updateConnectionForm({ model: m.id });
                                              setModelPickerOpen(false);
                                            }
                                          }}
                                          className={`flex min-h-11 md:min-h-0 w-full items-center justify-between gap-2 text-left px-3 py-2 rounded-lg text-sm font-mono transition ${
                                            selected
                                              ? isLight
                                                ? "bg-emerald-100 text-emerald-800"
                                                : "bg-fill/15 text-good"
                                              : isLight
                                              ? "text-slate-700 hover:bg-slate-200"
                                              : "text-slate-300 hover:bg-slate-800"
                                          }`}
                                        >
                                          <span className="truncate">{m.id}</span>
                                          {m.vision && (
                                            <span className="shrink-0 text-xs font-sans px-1.5 py-0.5 rounded bg-sky-500/15 text-info">
                                              image
                                            </span>
                                          )}
                                        </button>
                                      );
                                    })
                                  )}
                                </div>
                                <div
                                  className={`px-3 py-1.5 border-t text-xs text-slate-400 font-mono ${
                                    isLight ? "border-slate-200" : "border-slate-800"
                                  }`}
                                >
                                  {filteredOpenRouterModels.length} / {openRouterModels.length}
                                </div>
                              </div>
                            )}
                          </div>

                          <div className="flex items-center justify-end gap-2 pt-1">
                            <button
                              type="button"
                              onClick={closeConnectionForm}
                              className={`h-btn px-btn-x rounded-btn text-sm font-semibold transition ${
                                isLight
                                  ? "bg-slate-200 text-slate-700 hover:bg-slate-300"
                                  : "bg-slate-800 text-slate-200 hover:bg-slate-700"
                              }`}
                            >
                              {language === "mm" ? "မသိမ်းတော့ပါ" : "Cancel"}
                            </button>
                            <button
                              type="button"
                              onClick={handleSaveConnection}
                              disabled={!connectionForm.apiKey.trim() || !connectionForm.model.trim()}
                              className="h-btn px-btn-x rounded-btn text-sm font-bold bg-fill text-on-fill hover:opacity-90 shadow-md shadow-emerald-500/20 transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                              {language === "mm" ? "သိမ်းမည်" : "Save connection"}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  <label
                    className={`flex items-start gap-2.5 cursor-pointer select-none rounded-xl border p-3 ${
                      isLight ? "border-slate-200 bg-slate-50" : "border-slate-800 bg-slate-950/40"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={draftRememberApiKey}
                      onChange={(e) => setDraftRememberApiKey(e.target.checked)}
                      className="mt-0.5 h-4 w-4 accent-emerald-500"
                    />
                    <span>
                      <span
                        className={`block text-xs font-semibold ${
                          isLight ? "text-slate-800" : "text-slate-100"
                        }`}
                      >
                        {language === "mm"
                          ? "ဤစက်ပစ္စည်းတွင် API Key ကို မှတ်ထားမည်"
                          : "Remember the API key on this device"}
                      </span>
                      <span
                        className={`block mt-0.5 text-[11px] leading-relaxed ${
                          isLight ? "text-slate-500" : "text-slate-400"
                        }`}
                      >
                        {language === "mm"
                          ? "မရွေးထားလျှင် Key ကို ဤ Tab ပိတ်သည်အထိသာ သိမ်းထားမည်။ ရွေးထားလျှင် localStorage ထဲ ရေးသိမ်းမည်။"
                          : "Off = the key lives only until this tab closes (sessionStorage). On = it is written to localStorage."}
                      </span>
                    </span>
                  </label>

                  {testResult && (
                    <div
                      className={`text-xs px-3 py-2 rounded-xl border font-medium ${
                        testResult.ok
                          ? goodChip
                          : "bg-red-500/15 text-bad border-red-500/30"
                      }`}
                    >
                      <div>
                        {testResult.ok ? "✓ " : "✕ "}
                        {testResult.ok ? testResult.message : friendlyErrorText(testResult.message)}
                      </div>
                      {testResult.keys && testResult.keys.length > 0 && (
                        <div className="mt-1.5 space-y-0.5 font-mono text-[11px] font-normal opacity-90">
                          {testResult.keys.map((key) => (
                            <div key={key.index} className="flex items-start gap-1.5">
                              <span className={key.ok ? "text-good" : "text-bad"}>
                                {key.ok ? "✓" : "✕"}
                              </span>
                              <span className="shrink-0">
                                #{key.index}
                                {key.model ? ` · ${key.model}` : ""}
                              </span>
                              <span className="min-w-0 break-words">{key.message}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {settingsSavedMsg && (
                    <div className={`text-xs px-3 py-2 rounded-xl border font-medium ${goodChip}`}>
                      {settingsSavedMsg}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 sm:gap-3 pt-2">
                    <button
                      type="button"
                      onClick={handleTestConnection}
                      disabled={testLoading}
                      className={`h-btn px-btn-x rounded-btn text-sm font-semibold flex items-center gap-2 transition disabled:opacity-50 disabled:cursor-not-allowed ${
                        isLight
                          ? "bg-emerald-50 text-good border border-emerald-300 hover:bg-emerald-100"
                          : isLight ? "bg-emerald-50 text-good border border-emerald-300 hover:bg-emerald-100" : "bg-fill/10 text-good border border-emerald-500/40 hover:bg-fill/20"
                      }`}
                    >
                      <RefreshCw className={`w-4 h-4 ${testLoading ? "animate-spin" : ""}`} />
                      {testLoading
                        ? language === "mm"
                          ? "စမ်းသပ်နေသည်..."
                          : "Testing..."
                        : language === "mm"
                        ? "ချိတ်ဆက်မှု စမ်းသပ်ရန်"
                        : "Test Connection"}
                    </button>
                    <div className="flex flex-wrap items-center gap-2 sm:gap-3">
                      <button
                        type="button"
                        onClick={handleCancelApiSettings}
                        disabled={!hasUnsavedApiChanges}
                        className={`h-btn px-btn-x rounded-btn text-sm font-semibold transition disabled:opacity-40 disabled:cursor-not-allowed ${
                          isLight
                            ? "bg-slate-200 text-slate-700 hover:bg-slate-300"
                            : "bg-slate-800 text-slate-200 hover:bg-slate-700"
                        }`}
                      >
                        {language === "mm" ? "Cancel (ပယ်ဖျက်)" : "Cancel"}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleSaveApiSettings()}
                        className="h-btn px-btn-x-lg rounded-btn text-sm font-bold bg-fill text-on-fill hover:opacity-90 shadow-md shadow-emerald-500/20 transition cursor-pointer"
                      >
                        {language === "mm" ? "OK (သိမ်းမည်)" : "OK (Save)"}
                      </button>
                    </div>
                  </div>
                </div>

                <hr className={isLight ? "border-slate-200" : "border-slate-800"} />

                <div className="space-y-3">
                  <h3 className={`text-base md:text-sm font-bold flex items-center gap-2 ${goodText}`}>
                    <Globe className="w-4 h-4" />
                    {t("languageLabel")}
                  </h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 sm:gap-3">
                    <button
                      onClick={() => saveSettings({ language: "mm" })}
                      className={`p-3.5 rounded-xl border text-sm font-semibold transition ${
                        language === "mm"
                          ? isLight ? "bg-emerald-50 border-emerald-400 text-good" : "bg-fill/15 border-emerald-500 text-good"
                          : isLight
                          ? "bg-slate-100 border-slate-200 text-slate-700"
                          : "bg-slate-800 border-slate-700 text-slate-300"
                      }`}
                    >
                      မြန်မာ (Myanmar)
                    </button>
                    <button
                      onClick={() => saveSettings({ language: "en" })}
                      className={`p-3.5 rounded-xl border text-sm font-semibold transition ${
                        language === "en"
                          ? isLight ? "bg-emerald-50 border-emerald-400 text-good" : "bg-fill/15 border-emerald-500 text-good"
                          : isLight
                          ? "bg-slate-100 border-slate-200 text-slate-700"
                          : "bg-slate-800 border-slate-700 text-slate-300"
                      }`}
                    >
                      English
                    </button>
                  </div>
                </div>

                <hr className={isLight ? "border-slate-200" : "border-slate-800"} />

                <div className="space-y-3">
                  <h3 className={`text-base md:text-sm font-bold flex items-center gap-2 ${goodText}`}>
                    <Zap className="w-4 h-4" />
                    {t("scanModeLabel")}
                  </h3>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    {(
                      [
                        { key: "fast", label: t("scanModeFast") },
                        { key: "balanced", label: t("scanModeBalanced") },
                        { key: "accurate", label: t("scanModeAccurate") },
                      ] as const
                    ).map((option) => (
                      <button
                        key={option.key}
                        onClick={() => saveSettings({ scanMode: option.key })}
                        className={`p-3 rounded-xl border text-sm font-semibold transition ${
                          scanMode === option.key
                            ? isLight ? "bg-emerald-50 border-emerald-400 text-good" : "bg-fill/15 border-emerald-500 text-good"
                            : isLight
                            ? "bg-slate-100 border-slate-200 text-slate-700"
                            : "bg-slate-800 border-slate-700 text-slate-300"
                        }`}
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>
                  <p className={`text-xs leading-relaxed ${isLight ? "text-slate-500" : "text-slate-400"}`}>
                    {t("scanModeHelp")}
                  </p>
                </div>

                <hr className={isLight ? "border-slate-200" : "border-slate-800"} />

                <div className="space-y-3">
                  <h3 className={`text-base md:text-sm font-bold flex items-center gap-2 ${goodText}`}>
                    {theme === "dark" ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
                    {t("themeLabel")}
                  </h3>
                  <div className="grid grid-cols-2 gap-3">
                    <button
                      onClick={() => saveSettings({ theme: "dark" })}
                      className={`p-3.5 rounded-xl border text-sm font-semibold flex items-center justify-center gap-2.5 transition ${
                        theme === "dark"
                          ? isLight ? "bg-emerald-50 border-emerald-400 text-good" : "bg-fill/15 border-emerald-500 text-good"
                          : isLight
                          ? "bg-slate-100 border-slate-200 text-slate-700"
                          : "bg-slate-800 border-slate-700 text-slate-300"
                      }`}
                    >
                      <Moon className="w-4 h-4" />
                      Dark Mode
                    </button>
                    <button
                      onClick={() => saveSettings({ theme: "light" })}
                      className={`p-3.5 rounded-xl border text-sm font-semibold flex items-center justify-center gap-2 transition ${
                        theme === "light"
                          ? isLight ? "bg-emerald-50 border-emerald-400 text-good" : "bg-fill/15 border-emerald-500 text-good"
                          : isLight
                          ? "bg-slate-100 border-slate-200 text-slate-700"
                          : "bg-slate-800 border-slate-700 text-slate-300"
                      }`}
                    >
                      <Sun className="w-4 h-4" />
                      Light Mode
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
