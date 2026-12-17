/**
 * Shape of the team-name registry and the two normalisation helpers every
 * consumer must share.
 *
 * This module is deliberately free of Node imports: the browser bundle will
 * import it later to read `/api/team-names`, while the server and the CLI
 * import it for validation. Keeping the match rules in one place means a name
 * that the registry accepts is a name the scan can actually match.
 */

/** One canonical team and every spelling known for it. */
export type TeamName = {
  /** The spelling every future scan is corrected to. */
  name: string;
  /** Other spellings seen in scans (canonical one may be repeated). */
  aliases: string[];
};

/** Teams are scoped to a league, because the same name can mean two clubs. */
export type LeagueTeamNames = {
  league: string;
  leagueAliases: string[];
  teams: TeamName[];
};

export type TeamNamesRegistry = {
  schemaVersion: 1;
  /** YYYY-MM-DD of the last accepted edit. */
  updatedAt: string;
  leagues: LeagueTeamNames[];
};

/**
 * NFC, zero-width characters stripped, runs of whitespace collapsed, trimmed.
 * Myanmar text typed on different keyboards stores the same letters in a
 * different code-point order (စတမ်း vs စတမ္း, ာ vs ါ); NFC alone does not
 * merge every pair, but it removes the common ones and, together with the
 * zero-width scrub, makes copy/paste from a scan comparable.
 */
export function normalizeRegistryText(raw: unknown): string {
  return String(raw ?? "")
    .normalize("NFC")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Case-insensitive comparison key for a league or team name. */
export function registryKey(raw: unknown): string {
  return normalizeRegistryText(raw).toLocaleLowerCase();
}
