/**
 * Compile the simple Notepad-friendly team list into the validated runtime JSON.
 *
 * Format:
 *   [England Premier League | Premier League; EPL]
 *   Man U, Man City, Arsenal
 *   Man U | Manchester United; Man Utd
 *
 * Run: npm run teams:compile
 */
import fs from "fs";
import path from "path";
import { validateRegistry } from "../lib/team-names.ts";
import {
  normalizeRegistryText,
  registryKey,
  type LeagueTeamNames,
  type TeamNamesRegistry,
} from "../lib/team-names-types.ts";

type DraftTeam = { name: string; aliases: string[] };
type DraftLeague = { league: string; leagueAliases: string[]; teams: DraftTeam[] };

function localDate(): string {
  const now = new Date();
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 10);
}

function option(name: string, fallback: string): string {
  const prefix = `--${name}=`;
  const found = process.argv.slice(2).find((arg) => arg.startsWith(prefix));
  return found ? found.slice(prefix.length) : fallback;
}

function splitList(value: string, separator: string): string[] {
  return value.split(separator).map(normalizeRegistryText).filter(Boolean);
}

function parseTeamList(text: string): DraftLeague[] {
  const leagues: DraftLeague[] = [];
  const byLeague = new Map<string, DraftLeague>();
  const teamMaps = new Map<DraftLeague, Map<string, DraftTeam>>();
  let current: DraftLeague | null = null;

  for (const [index, sourceLine] of text.replace(/^\uFEFF/, "").split(/\r?\n/).entries()) {
    const line = normalizeRegistryText(sourceLine);
    if (!line || line.startsWith("#")) continue;

    const header = line.match(/^\[(.+)\]$/);
    if (header) {
      const separator = header[1].indexOf("|");
      const league = normalizeRegistryText(separator < 0 ? header[1] : header[1].slice(0, separator));
      const aliases = separator < 0 ? [] : splitList(header[1].slice(separator + 1), ";");
      if (!league) throw new Error(`Line ${index + 1}: league name in [brackets] is required.`);

      const key = registryKey(league);
      current = byLeague.get(key) ?? null;
      if (!current) {
        current = { league, leagueAliases: [], teams: [] };
        leagues.push(current);
        byLeague.set(key, current);
        teamMaps.set(current, new Map());
      }
      for (const alias of aliases) {
        if (!current.leagueAliases.some((existing) => registryKey(existing) === registryKey(alias))) {
          current.leagueAliases.push(alias);
        }
      }
      continue;
    }

    if (!current) {
      throw new Error(`Line ${index + 1}: add a league heading first, for example [England Premier League].`);
    }

    const separator = line.indexOf("|");
    if (separator >= 0) {
      const name = normalizeRegistryText(line.slice(0, separator));
      const aliases = splitList(line.slice(separator + 1), ";");
      const team = teamMaps.get(current)?.get(registryKey(name));
      if (!name || aliases.length === 0) {
        throw new Error(`Line ${index + 1}: use "team name | alias 1; alias 2" and provide at least one alias.`);
      }
      if (!team) {
        throw new Error(`Line ${index + 1}: add "${name}" to the team list before defining its aliases.`);
      }
      for (const alias of aliases) {
        if (!team.aliases.some((existing) => registryKey(existing) === registryKey(alias))) {
          team.aliases.push(alias);
        }
      }
      continue;
    }

    const names = splitList(line, ",");
    if (names.length === 0) throw new Error(`Line ${index + 1}: enter at least one team name.`);
    const teamMap = teamMaps.get(current)!;
    for (const name of names) {
      const key = registryKey(name);
      if (teamMap.has(key)) throw new Error(`Line ${index + 1}: duplicate team name ${JSON.stringify(name)}.`);
      const team = { name, aliases: [] };
      current.teams.push(team);
      teamMap.set(key, team);
    }
  }

  return leagues;
}

function main(): void {
  const inputFile = path.resolve(option("input", "data/team-names.txt"));
  const outputFile = path.resolve(option("output", "data/team-names.json"));
  const source = fs.readFileSync(inputFile, "utf8");
  const raw: TeamNamesRegistry = {
    schemaVersion: 1,
    updatedAt: localDate(),
    leagues: parseTeamList(source).map((league) => ({
      ...league,
      teams: league.teams.map((team) => ({ ...team, aliases: team.aliases })),
    })) as LeagueTeamNames[],
  };
  const validation = validateRegistry(raw);

  if (!validation.ok || !validation.registry) {
    console.error(`\n✗ ${validation.errors.length} problem(s); the JSON file was not changed.\n`);
    validation.errors.forEach((error, index) => console.error(`  ${index + 1}. ${error}`));
    console.error("");
    process.exitCode = 1;
    return;
  }

  const teamCount = validation.registry.leagues.reduce((sum, league) => sum + league.teams.length, 0);
  if (teamCount === 0) {
    console.error("\n✗ No teams found; the JSON file was not changed.\n");
    process.exitCode = 1;
    return;
  }

  fs.mkdirSync(path.dirname(outputFile), { recursive: true });
  fs.writeFileSync(outputFile, `${JSON.stringify(validation.registry, null, 2)}\n`, "utf8");
  console.log(`\n✓ Wrote ${path.relative(process.cwd(), outputFile)}`);
  console.log(`  ${validation.registry.leagues.length} league(s) · ${teamCount} team(s)`);
  console.log(`  Updated ${validation.registry.updatedAt}\n`);
}

try {
  main();
} catch (error) {
  console.error(`\n✗ ${(error as Error).message}\n`);
  process.exitCode = 1;
}
