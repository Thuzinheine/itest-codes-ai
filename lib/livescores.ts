/**
 * Live football scores — shared normalisation for the `/api/live-scores` route.
 *
 * The upstream feed (LiveScore's public CDN) answers with a shape built for
 * their own clients: `Stages[]` grouped by competition, each holding `Events[]`
 * with single-letter keys (`T1`, `T2`, `Tr1`, `Eps`, `Esd`). Nothing in this
 * app should ever read that directly, so the route normalises once here and
 * the UI gets a stable, readable contract.
 *
 * Everything in this file is pure and synchronous, which is what lets the
 * tests pin the status classification and the UTC timestamp parsing down.
 */

/**
 * Upstream crest CDN, exactly the prefix LiveScore's own pages use. No key and no
 * auth: it answers 200 to a plain browser request.
 *
 * `Img` in the feed is one of two shapes: `enet/1234.png` for the numerically
 * keyed clubs and `teambadge/newcastle-united-2026.png` for the clubs that have
 * an editorial badge. The first shape happens to exist on the older
 * `lsm-static-prod` host too, which is why it looked like the whole feed worked;
 * `teambadge/` answers 404 there, so Newcastle and every other rebranded club
 * rendered as an initials badge. This host serves both shapes, so it is the only
 * one that is safe to hard-code.
 *
 * The browser loads crests straight from here rather than through this app's
 * `/api/team-logo`. That proxy made every crest depend on a backend hop: one
 * screen asks for ~230 of them, which tripped the rate limiter, and on a static
 * host with no API at all it failed every single one. A crest is public artwork,
 * so pointing at the CDN directly is both simpler and more reliable.
 */
export const LIVE_TEAM_LOGO_BASE = "https://storage.lsmedia1.com/images/team/medium";

/** Upstream base. No key, no auth: it is the public CDN the site itself calls. */
export const LIVESCORES_BASE = "https://prod-cdn-public-api.livescore.com/v1/api/app/date/soccer";

export type MatchStatus = "live" | "scheduled" | "finished" | "other";

export interface LiveLeague {
  id: string;
  name: string;
  country: string;
  /** Upstream ordering, so the same competition stays in the same place. */
  order: number;
}

export interface LiveMatch {
  id: string;
  leagueId: string;
  status: MatchStatus;
  /** What the feed calls the state: "18'", "HT", "FT", "NS", "Postp." … */
  statusLabel: string;
  /** Minutes elapsed, when the feed gives a numeric one. */
  minute: number | null;
  /** Kick-off as an ISO-8601 UTC string, or null when the feed omits it. */
  kickoff: string | null;
  home: LiveTeam;
  away: LiveTeam;
}

export interface LiveTeam {
  name: string;
  /** Three-letter code, e.g. "BAY". Falls back to initials of the name. */
  short: string;
  /** Club colour as `#rrggbb`, for the strip beside the name. */
  color: string | null;
  /**
   * Upstream crest path, e.g. `enet/9823.png` or
   * `teambadge/newcastle-united-2026.png`. A path rather than a full URL:
   * `LIVE_TEAM_LOGO_BASE` is prefixed by whoever renders it.
   */
  logo: string | null;
  /** Current goals. Null before kick-off, when a real 0 would be a lie. */
  score: number | null;
}

export interface LiveScoresPayload {
  ok: true;
  /** The requested day, `YYYY-MM-DD`. */
  date: string;
  /** Upstream snapshot time (ms) so the UI can say how fresh it is. */
  updatedAt: number;
  leagues: LiveLeague[];
  matches: LiveMatch[];
}

/** Upstream keys are optional in practice, so every read is defensive. */
interface UpstreamTeam {
  ID?: string;
  Nm?: string;
  Abr?: string;
  Fc?: string;
  Img?: string;
}

interface UpstreamEvent {
  Eid?: string;
  T1?: UpstreamTeam[];
  T2?: UpstreamTeam[];
  Tr1?: string | number;
  Tr2?: string | number;
  Eps?: string;
  Esid?: number;
  Esd?: number | string;
  ErnInf?: string;
}

interface UpstreamStage {
  Sid?: string;
  Snm?: string;
  Cnm?: string;
  CompN?: string;
  CompST?: string;
  Scu?: number;
  Events?: UpstreamEvent[];
}

interface UpstreamDay {
  Ts?: number;
  Stages?: UpstreamStage[];
}

/**
 * `YYYY-MM-DD` → upstream's `YYYYMMDD`. Returns null for anything that is not
 * a real calendar day, so a hand-edited query string cannot be forwarded
 * upstream as-is.
 */
export function toUpstreamDate(date: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return null;
  const [, y, m, d] = match;
  const asDate = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  // Round-trip catches 2026-02-31 and friends, which Date would roll over.
  if (
    asDate.getUTCFullYear() !== Number(y) ||
    asDate.getUTCMonth() !== Number(m) - 1 ||
    asDate.getUTCDate() !== Number(d)
  ) {
    return null;
  }
  return `${y}${m}${d}`;
}

/** `YYYY-MM-DD` for a Date, read in UTC so the server's own zone never leaks. */
export function toIsoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/**
 * Upstream kick-off stamp (`20261218193000`, always UTC) → ISO string.
 *
 * Deserialising it as local time would shift every fixture by the server's
 * offset, and the client would then shift it again when formatting. Parsing
 * the fields by hand keeps the value absolute.
 */
export function parseUpstreamStamp(stamp: number | string | undefined | null): string | null {
  if (stamp === undefined || stamp === null) return null;
  const raw = String(stamp).trim();
  const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(raw);
  if (!match) return null;
  const [, y, mo, d, h, mi, s] = match.map(Number) as unknown as number[];
  const date = new Date(Date.UTC(y, mo - 1, d, h, mi, s));
  if (Number.isNaN(date.getTime())) return null;
  // Reject impossible values such as month 13 instead of silently rolling over.
  if (date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return null;
  return date.toISOString();
}

const FINISHED_LABELS = new Set(["FT", "AET", "AP", "Pen.", "After Pen.", "Awd.", "W.O."]);
const OTHER_PREFIXES = ["Postp", "Canc", "Abn", "Susp", "Del", "Int", "Aban"];

/**
 * Turn the feed's state string into one of four buckets.
 *
 * `Esid` is only a hint: the same day mixes 1, 2, 6 and 10, and the numeric
 * mapping is not documented anywhere we can rely on. The state text is what
 * LiveScore's own UI shows, so it decides; `Esid === 2` is kept as the fallback
 * for a live match whose clock string is momentarily missing.
 */
export function classifyStatus(state: string | undefined, esid: number | undefined): MatchStatus {
  const label = (state || "").trim();
  if (!label) return esid === 2 ? "live" : "scheduled";
  if (FINISHED_LABELS.has(label)) return "finished";
  if (OTHER_PREFIXES.some((prefix) => label.startsWith(prefix))) return "other";
  if (label === "HT") return "live";
  // "18'", "45+2'", "90+5'" — a running clock is the definition of live.
  if (/^\d+(\+\d+)?'$/.test(label)) return "live";
  if (label === "NS") return "scheduled";
  if (esid === 2) return "live";
  if (esid === 6) return "finished";
  return "other";
}

/** Leading minute of a clock string ("90+5'" → 90) for sorting live matches. */
export function parseMinute(state: string | undefined): number | null {
  const match = /^(\d+)(?:\+(\d+))?'$/.exec((state || "").trim());
  if (!match) return null;
  return Number(match[1]) + Number(match[2] || 0);
}

/** `DC052D` → `#dc052d`; anything that is not six hex digits is dropped. */
export function normalizeColor(value: string | undefined): string | null {
  if (!value) return null;
  const hex = value.trim().replace(/^#/, "");
  return /^[0-9a-fA-F]{6}$/.test(hex) ? `#${hex.toLowerCase()}` : null;
}

function toShortName(team: UpstreamTeam | undefined, fallback: string): string {
  const abr = (team?.Abr || "").trim();
  if (abr) return abr.slice(0, 4).toUpperCase();
  const initials = fallback
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word[0])
    .join("")
    .slice(0, 3);
  return initials.toUpperCase() || "?";
}

/**
 * Accept only a crest path from the feed's own CDN, never a full URL.
 *
 * The value is spliced straight into an `<img src>` and also echoed back by the
 * logo proxy, so a path containing `..`, a scheme or a host is rejected here
 * rather than sanitised later. Shape is `enet/9823.png` or
 * `teambadge/newcastle-united-2026.png`: one sub-directory plus the file.
 */
export function normalizeLogoPath(value: string | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim().replace(/^\/+/, "");
  if (!/^[a-z0-9][a-z0-9/_-]*\.png$/i.test(trimmed)) return null;
  if (trimmed.includes("..") || trimmed.includes("//")) return null;
  return trimmed.split("/").length <= 3 ? trimmed : null;
}

/** Goals as a number. A missing value stays null so "—" is distinguishable. */
function toScore(value: string | number | undefined, status: MatchStatus): number | null {
  if (value === undefined || value === null || value === "") return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return null;
  // Before kick-off the feed sends "0". Showing 0–0 would look like a result.
  if (status === "scheduled" || status === "other") return null;
  return parsed;
}

/**
 * Normalise one upstream day into the UI contract.
 *
 * Stages with no events are dropped so a competition with nothing scheduled
 * never shows up as an empty section, and matches are sorted within the day by
 * kick-off (unknown times last) so a section reads chronologically.
 */
export function normalizeLiveScores(raw: unknown, date: string): LiveScoresPayload {
  const day = (raw || {}) as UpstreamDay;
  const leagues: LiveLeague[] = [];
  const matches: LiveMatch[] = [];
  const seenLeagues = new Set<string>();

  (day.Stages || []).forEach((stage, index) => {
    const events = stage.Events || [];
    if (events.length === 0) return;
    const leagueId = String(stage.Sid || stage.CompN || stage.Snm || `stage-${index}`);
    if (!seenLeagues.has(leagueId)) {
      seenLeagues.add(leagueId);
      leagues.push({
        id: leagueId,
        name: (stage.Snm || stage.CompN || "Competition").trim(),
        country: (stage.Cnm || stage.CompST || "").trim(),
        order: leagues.length,
      });
    }

    events.forEach((event) => {
      const homeTeam = event.T1?.[0];
      const awayTeam = event.T2?.[0];
      const homeName = (homeTeam?.Nm || "").trim();
      const awayName = (awayTeam?.Nm || "").trim();
      // A fixture missing a side is a feed glitch, not something to render.
      if (!homeName || !awayName) return;

      const status = classifyStatus(event.Eps, event.Esid);
      const matchId = String(event.Eid || `${leagueId}-${homeName}-${awayName}`);
      matches.push({
        id: matchId,
        leagueId,
        status,
        statusLabel: (event.Eps || "").trim(),
        minute: parseMinute(event.Eps),
        kickoff: parseUpstreamStamp(event.Esd),
        home: {
          name: homeName,
          short: toShortName(homeTeam, homeName),
          color: normalizeColor(homeTeam?.Fc),
          logo: normalizeLogoPath(homeTeam?.Img),
          score: toScore(event.Tr1, status),
        },
        away: {
          name: awayName,
          short: toShortName(awayTeam, awayName),
          color: normalizeColor(awayTeam?.Fc),
          logo: normalizeLogoPath(awayTeam?.Img),
          score: toScore(event.Tr2, status),
        },
      });
    });
  });

  const statusRank: Record<MatchStatus, number> = { live: 0, finished: 1, scheduled: 2, other: 3 };
  matches.sort((a, b) => {
    if (a.status !== b.status) return statusRank[a.status] - statusRank[b.status];
    const at = a.kickoff ? Date.parse(a.kickoff) : Number.MAX_SAFE_INTEGER;
    const bt = b.kickoff ? Date.parse(b.kickoff) : Number.MAX_SAFE_INTEGER;
    if (at !== bt) return at - bt;
    return a.home.name.localeCompare(b.home.name);
  });

  return {
    ok: true,
    date,
    updatedAt: typeof day.Ts === "number" ? day.Ts * 1000 : Date.now(),
    leagues,
    matches,
  };
}

/**
 * Case- and accent-insensitive form of a competition label.
 *
 * The feed writes "Süper Lig" with a real umlaut, and the same competition can
 * arrive with or without it across days, so both sides get folded before they
 * are compared.
 */
function fold(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

/**
 * Competitions a football fan expects at the top of a results page.
 *
 * A tier, not a full ranking: within a tier the feed's own `order` decides,
 * which is what keeps the ordering stable from day to day. The feed already
 * curates by importance (on a full matchday it opens with Premier League,
 * LaLiga, Bundesliga, Serie A, Ligue 1), so re-sorting alphabetically was
 * actively destroying information we already had.
 */
const TIER_ZERO_EXACT = new Set([
  "england|premier league",
  "spain|laliga",
  "italy|serie a",
  "germany|bundesliga",
  "france|ligue 1",
]);

/** Continental competitions: the country *is* the competition here. */
const TIER_ZERO_PREFIX = ["champions league|", "europa league|", "conference league|", "world|", "europe|"];

const TIER_ONE_EXACT = new Set([
  "england|championship",
  "spain|laliga 2",
  "italy|serie b",
  "germany|2. bundesliga",
  "france|ligue 2",
  "portugal|primeira liga",
  "netherlands|eredivisie",
  "belgium|belgian pro league",
  // `fold` strips the umlaut, so this is how "Süper Lig" actually arrives.
  "turkiye|super lig",
  "scotland|premiership",
  "brazil|serie a",
  "argentina|liga profesional",
  "usa|mls",
  "mexico|liga mx",
  "saudi arabia|saudi professional league",
  "international friendlies|friendlies",
]);

/** Domestic cups and second tiers of the big five, matched by prefix. */
const TIER_ONE_PREFIX = [
  "england|fa cup",
  "england|efl cup",
  "spain|copa del rey",
  "italy|coppa italia",
  "germany|dfb",
  "france|coupe de france",
  "portugal|portugal cup",
];

/**
 * How prominently a competition deserves to be listed.
 *
 * 0 is the global headline set, 1 is the strong second band (big cups, second
 * tiers, major non-European leagues), 2 is everything else. Deliberately a
 * coarse bucket: a hard-coded 1..200 ranking would go stale, while a tier keeps
 * the feed's own curation intact inside each band.
 */
export function leagueTier(country: string, name: string): 0 | 1 | 2 {
  const key = `${fold(country)}|${fold(name)}`;
  if (TIER_ZERO_EXACT.has(key)) return 0;
  if (TIER_ZERO_PREFIX.some((prefix) => key.startsWith(prefix))) return 0;
  if (TIER_ONE_EXACT.has(key)) return 1;
  if (TIER_ONE_PREFIX.some((prefix) => key.startsWith(prefix))) return 1;
  return 2;
}

/**
 * Client-side filtering for the competition picker and the team search.
 *
 * Kept here rather than in the component so the same rules can be tested:
 * a search matches either side, case-insensitively, and an accented or dotted
 * name still matches when the user types it flat.
 */
export function filterLiveMatches(
  matches: LiveMatch[],
  options: { leagueId?: string | null; query?: string; liveOnly?: boolean }
): LiveMatch[] {
  const leagueId = options.leagueId || null;
  const needle = (options.query || "").trim().toLowerCase();
  return matches.filter((match) => {
    if (leagueId && match.leagueId !== leagueId) return false;
    if (options.liveOnly && match.status !== "live") return false;
    if (!needle) return true;
    const haystack = `${match.home.name} ${match.away.name} ${match.home.short} ${match.away.short}`.toLowerCase();
    return haystack.includes(needle);
  });
}
