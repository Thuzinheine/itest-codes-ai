/**
 * Validation and loading for `data/team-names.json`.
 *
 * The registry is the single source of truth for every scan correction. It is
 * compiled from `data/team-names.txt`, validated here, and then served by
 * `GET /api/team-names`. The rules live in this module so the compiler, CLI
 * (`npm run validate:teams`), optional legacy importer and server all reject
 * the same file for the same reasons.
 *
 * Loading deliberately falls back to a bundled snapshot when the file cannot
 * be read: a serverless function may not ship the `data/` directory, and a
 * registry that silently disappears would leave every scan uncorrected.
 */
import fs from "fs";
import path from "path";
import crypto from "crypto";
import bundledRegistry from "../data/team-names.json" with { type: "json" };
import {
  normalizeRegistryText,
  registryKey,
  type LeagueTeamNames,
  type TeamName,
  type TeamNamesRegistry,
} from "./team-names-types.ts";

const MAX_LEAGUES = 400;
const MAX_LEAGUE_ALIASES = 32;
const MAX_TEAMS_PER_LEAGUE = 2000;
const MAX_ALIASES_PER_TEAM = 64;
const MAX_NAME_LENGTH = 120;

export type RegistryValidation = {
  ok: boolean;
  /** Normalised registry, or null when validation found any error. */
  registry: TeamNamesRegistry | null;
  errors: string[];
  warnings: string[];
};

export type RegistrySource = "file" | "bundled";

export type RegistryLoad = RegistryValidation & {
  source: RegistrySource;
  file: string | null;
  modifiedAt: string | null;
  /** SHA-1 of the normalised registry; doubles as the HTTP ETag. */
  sha: string;
  /** True when the file is currently broken and the last good copy is served. */
  stale: boolean;
};

export const DEFAULT_REGISTRY_FILE = path.resolve(process.cwd(), "data", "team-names.json");

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Reads one user-authored name. Whitespace and zero-width characters are
 * rejected instead of silently trimmed: a name that only matches after
 * normalisation is a name the scan may not match, so the file must already be
 * clean before it ships.
 */
function readName(raw: unknown, where: string, errors: string[], maxLength = MAX_NAME_LENGTH): string {
  if (typeof raw !== "string") {
    errors.push(`${where} must be a string.`);
    return "";
  }
  const normalized = normalizeRegistryText(raw);
  if (!normalized) {
    errors.push(`${where} must not be empty.`);
    return "";
  }
  if (normalized !== raw) {
    errors.push(
      `${where} is not normalized: ${JSON.stringify(raw)} (expected ${JSON.stringify(normalized)}).`
    );
  }
  if (normalized.length > maxLength) {
    errors.push(`${where} is longer than ${maxLength} characters.`);
  }
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(raw)) {
    errors.push(`${where} contains control characters.`);
  }
  return normalized;
}

/**
 * Validates an already-parsed registry object. Never throws: every problem is
 * returned as a human-readable line so the CLI and the Settings page can show
 * the same list.
 */
export function validateRegistry(raw: unknown): RegistryValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  const fail = (): RegistryValidation => ({ ok: false, registry: null, errors, warnings });

  if (!isRecord(raw)) {
    errors.push("Registry root must be a JSON object.");
    return fail();
  }

  if (raw.schemaVersion !== 1) {
    errors.push(`schemaVersion must be 1 (found ${JSON.stringify(raw.schemaVersion)}).`);
  }

  const updatedAt = typeof raw.updatedAt === "string" ? raw.updatedAt : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(updatedAt)) {
    errors.push('updatedAt must be a "YYYY-MM-DD" date.');
  } else if (Number.isNaN(Date.parse(`${updatedAt}T00:00:00Z`))) {
    errors.push(`updatedAt is not a real date: ${JSON.stringify(updatedAt)}.`);
  }

  if (!Array.isArray(raw.leagues)) {
    errors.push("leagues must be an array.");
    return fail();
  }
  if (raw.leagues.length > MAX_LEAGUES) {
    errors.push(`leagues has more than ${MAX_LEAGUES} entries.`);
  }

  const leagues: LeagueTeamNames[] = [];
  /** League key -> where it was declared. Names and aliases share one namespace. */
  const leagueOwner = new Map<string, string>();
  let totalTeams = 0;

  raw.leagues.forEach((rawLeague, leagueIndex) => {
    const where = `leagues[${leagueIndex}]`;
    if (!isRecord(rawLeague)) {
      errors.push(`${where} must be an object.`);
      return;
    }

    const league = readName(rawLeague.league, `${where}.league`, errors);
    if (!league) return;
    const leagueId = registryKey(league);

    const declaredAt = leagueOwner.get(leagueId);
    if (declaredAt) {
      errors.push(
        `Duplicate league ${JSON.stringify(league)}: already declared at ${declaredAt}.`
      );
      return;
    }
    leagueOwner.set(leagueId, `${where}.league`);

    const leagueAliases: string[] = [];
    const rawAliases = rawLeague.leagueAliases;
    if (rawAliases !== undefined && rawAliases !== null) {
      if (!Array.isArray(rawAliases)) {
        errors.push(`${where}.leagueAliases must be an array of strings.`);
      } else {
        if (rawAliases.length > MAX_LEAGUE_ALIASES) {
          errors.push(`${where}.leagueAliases has more than ${MAX_LEAGUE_ALIASES} entries.`);
        }
        rawAliases.forEach((rawAlias, aliasIndex) => {
          const aliasWhere = `${where}.leagueAliases[${aliasIndex}]`;
          const alias = readName(rawAlias, aliasWhere, errors);
          if (!alias) return;
          const aliasKey = registryKey(alias);
          if (aliasKey === leagueId) {
            errors.push(`${aliasWhere} repeats the league name ${JSON.stringify(alias)}.`);
            return;
          }
          if (leagueAliases.some((existing) => registryKey(existing) === aliasKey)) {
            errors.push(`${aliasWhere} is duplicated: ${JSON.stringify(alias)}.`);
            return;
          }
          const owner = leagueOwner.get(aliasKey);
          if (owner) {
            errors.push(
              `${aliasWhere} ${JSON.stringify(alias)} collides with ${owner}. ` +
                "A league name and a league alias must be unique across the registry."
            );
            return;
          }
          leagueAliases.push(alias);
          leagueOwner.set(aliasKey, aliasWhere);
        });
      }
    }

    const teams: TeamName[] = [];
    /** Canonical team key -> where it was declared. */
    const teamOwner = new Map<string, string>();
    /** Alias key -> canonical team name, within this league only. */
    const aliasOwner = new Map<string, string>();

    if (!Array.isArray(rawLeague.teams)) {
      errors.push(`${where}.teams must be an array.`);
    } else {
      if (rawLeague.teams.length > MAX_TEAMS_PER_LEAGUE) {
        errors.push(`${where}.teams has more than ${MAX_TEAMS_PER_LEAGUE} entries.`);
      }
      rawLeague.teams.forEach((rawTeam, teamIndex) => {
        const teamWhere = `${where}.teams[${teamIndex}]`;
        if (!isRecord(rawTeam)) {
          errors.push(`${teamWhere} must be an object.`);
          return;
        }

        const name = readName(rawTeam.name, `${teamWhere}.name`, errors);
        if (!name) return;
        const nameKey = registryKey(name);

        const nameTakenAt = teamOwner.get(nameKey);
        if (nameTakenAt) {
          errors.push(
            `Duplicate team ${JSON.stringify(name)} in ${JSON.stringify(league)}: ` +
              `already declared at ${nameTakenAt}.`
          );
          return;
        }
        const aliasedBy = aliasOwner.get(nameKey);
        if (aliasedBy) {
          errors.push(
            `${teamWhere}.name ${JSON.stringify(name)} is already an alias of ` +
              `${JSON.stringify(aliasedBy)} in this league.`
          );
          return;
        }
        teamOwner.set(nameKey, `${teamWhere}.name`);

        const aliases: string[] = [];
        if (rawTeam.aliases !== undefined && rawTeam.aliases !== null) {
          if (!Array.isArray(rawTeam.aliases)) {
            errors.push(`${teamWhere}.aliases must be an array of strings.`);
          } else {
            if (rawTeam.aliases.length > MAX_ALIASES_PER_TEAM) {
              errors.push(`${teamWhere}.aliases has more than ${MAX_ALIASES_PER_TEAM} entries.`);
            }
            rawTeam.aliases.forEach((rawAlias, aliasIndex) => {
              const aliasWhere = `${teamWhere}.aliases[${aliasIndex}]`;
              const alias = readName(rawAlias, aliasWhere, errors);
              if (!alias) return;
              const aliasKey = registryKey(alias);

              if (aliasKey === nameKey) {
                errors.push(`${aliasWhere} repeats the team name ${JSON.stringify(alias)}.`);
                return;
              }
              if (aliases.some((existing) => registryKey(existing) === aliasKey)) {
                errors.push(`${aliasWhere} is duplicated: ${JSON.stringify(alias)}.`);
                return;
              }

              const canonicalOwner = teamOwner.get(aliasKey);
              if (canonicalOwner) {
                errors.push(
                  `${aliasWhere} ${JSON.stringify(alias)} is already a canonical team name ` +
                    `in this league (${canonicalOwner}).`
                );
                return;
              }
              const previousAliasOwner = aliasOwner.get(aliasKey);
              if (previousAliasOwner) {
                errors.push(
                  `${aliasWhere} ${JSON.stringify(alias)} is already an alias of ` +
                    `${JSON.stringify(previousAliasOwner)} in this league.`
                );
                return;
              }

              aliases.push(alias);
              aliasOwner.set(aliasKey, name);
            });
          }
        }

        teams.push({ name, aliases });
      });
    }

    totalTeams += teams.length;
    leagues.push({ league, leagueAliases, teams });
  });

  if (errors.length > 0) return fail();

  if (leagues.length === 0) {
    warnings.push("Registry has no leagues yet — scans will not be corrected.");
  } else if (totalTeams === 0) {
    warnings.push("Registry has leagues but no team names yet.");
  }

  return {
    ok: true,
    registry: { schemaVersion: 1, updatedAt, leagues },
    errors,
    warnings,
  };
}

function shaOf(registry: TeamNamesRegistry): string {
  return crypto.createHash("sha1").update(JSON.stringify(registry)).digest("hex");
}

function failedLoad(file: string | null, source: RegistrySource, errors: string[]): RegistryLoad {
  return {
    ok: false,
    registry: null,
    errors,
    warnings: [],
    source,
    file,
    modifiedAt: null,
    sha: "",
    stale: false,
  };
}

/**
 * Reads and validates the registry once. When the file is missing and
 * `fallbackToBundled` is on (the default for the server), the copy baked into
 * `server.js` is used instead so a serverless deploy still corrects scans.
 */
export function readRegistry(
  options: { file?: string; fallbackToBundled?: boolean } = {}
): RegistryLoad {
  const file = path.resolve(options.file || process.env.TEAM_NAMES_FILE || DEFAULT_REGISTRY_FILE);

  let text: string | null = null;
  let modifiedAt: string | null = null;
  let readError = "";

  try {
    const stat = fs.statSync(file);
    // A file saved by Notepad or exported by some tools starts with a UTF-8
    // BOM; JSON.parse rejects it, which would look like a broken registry.
    text = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
    modifiedAt = stat.mtime.toISOString();
  } catch (err) {
    readError = `Could not read ${file}: ${(err as Error).message}`;
  }

  if (text === null) {
    if (options.fallbackToBundled === false) {
      return failedLoad(file, "file", [readError || `Registry file not found: ${file}`]);
    }
    const validation = validateRegistry(bundledRegistry);
    return {
      ...validation,
      source: "bundled",
      file: null,
      modifiedAt: null,
      sha: validation.registry ? shaOf(validation.registry) : "",
      stale: false,
    };
  }

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    return {
      ...failedLoad(file, "file", [`${file} is not valid JSON: ${(err as Error).message}`]),
      modifiedAt,
    };
  }

  const validation = validateRegistry(raw);
  return {
    ...validation,
    source: "file",
    file,
    modifiedAt,
    sha: validation.registry ? shaOf(validation.registry) : "",
    stale: false,
  };
}

/** Last successfully validated registry, kept in memory per server instance. */
let lastGood: RegistryLoad | null = null;

/**
 * The server entry point: a broken edit must not take correction offline.
 * When the current file fails, the previous good copy is served with
 * `stale: true` and the validation errors attached, so the UI can warn.
 */
export function loadRegistry(options: { file?: string } = {}): RegistryLoad {
  const requestedFile = path.resolve(
    options.file || process.env.TEAM_NAMES_FILE || DEFAULT_REGISTRY_FILE
  );
  const result = readRegistry(options);
  if (result.ok && result.registry) {
    lastGood = result;
    return result;
  }
  // Only reuse a copy that came from the same file (or from the bundled
  // snapshot). Pointing TEAM_NAMES_FILE at another file must not serve the
  // previous file's names.
  if (lastGood && (lastGood.source === "bundled" || lastGood.file === requestedFile)) {
    return { ...lastGood, stale: true, errors: result.errors };
  }
  return result;
}

/** Test hook: forget the in-memory copy between fixtures. */
export function resetRegistryCache(): void {
  lastGood = null;
}
