/**
 * Legacy importer for an existing Google Sheet or exported CSV folder.
 * The primary workflow is data/team-names.txt → npm run teams:compile.
 * Keep this utility only for migrating existing Sheet data; edits made here
 * must also be carried into the text list before future compiles.
 *
 *   npm run teams:pull -- --sheet-id=<spreadsheet-id>
 *   npm run teams:pull -- --dir=data/sheets
 *   npm run teams:pull -- --sheet-id=<id> --dry-run
 *
 * This script normalises every cell, runs the same validator as the server,
 * and refuses to write a broken or empty registry.
 */
import fs from "fs";
import path from "path";
import { validateRegistry } from "../lib/team-names.ts";
import {
  normalizeRegistryText,
  registryKey,
  type TeamNamesRegistry,
} from "../lib/team-names-types.ts";

type Table = {
  header: string[];
  rows: Array<Record<string, string>>;
};

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (inQuotes) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"') {
      inQuotes = true;
    } else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (char !== "\r") {
      field += char;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function parseTable(text: string, label: string, required: string[]): Table {
  const rows = parseCsv(text.replace(/^\uFEFF/, ""));
  if (rows.length === 0) {
    throw new Error(`${label}: the file is empty.`);
  }
  const header = rows[0].map((cell) => normalizeRegistryText(cell).toLowerCase());
  const missing = required.filter((column) => !header.includes(column));
  if (missing.length > 0) {
    throw new Error(`${label}: missing column(s) ${missing.join(", ")}. Found: ${header.join(", ")}`);
  }

  const out: Array<Record<string, string>> = [];
  for (const raw of rows.slice(1)) {
    if (!raw.some((cell) => cell.trim() !== "")) continue;
    const record: Record<string, string> = {};
    header.forEach((column, index) => {
      record[column] = raw[index] ?? "";
    });
    out.push(record);
  }
  return { header, rows: out };
}

function splitAliases(value: string): string[] {
  return String(value || "")
    .split(";")
    .map((part) => normalizeRegistryText(part))
    .filter(Boolean);
}

const MYANMAR_SCRIPT = /[\u1000-\u109F]/;

/**
 * The Sheet keeps the English club name in Teams and the Burmese spelling as
 * the first Aliases row, but the app prints the canonical name as each team's
 * big label (and scans are corrected to it). Promote the Burmese spelling to
 * canonical and move the English name to the front of the alias list, so the
 * English spelling is still matched. Teams that already use a Burmese name, or
 * have no Burmese alias, are left exactly as they are.
 */
function promoteBurmeseName(team: { name: string; aliases: string[] }): void {
  if (MYANMAR_SCRIPT.test(team.name)) return;
  const burmeseAlias = team.aliases.find((alias) => MYANMAR_SCRIPT.test(alias));
  if (!burmeseAlias) return;

  const promotedKey = registryKey(burmeseAlias);
  const seen = new Set<string>([promotedKey]);
  const aliases: string[] = [];
  for (const alias of [team.name, ...team.aliases]) {
    const key = registryKey(alias);
    if (seen.has(key)) continue;
    seen.add(key);
    aliases.push(alias);
  }
  team.name = burmeseAlias;
  team.aliases = aliases;
}

function buildRegistry(
  leaguesTable: Table,
  teamsTable: Table,
  aliasesTable: Table,
  updatedAt: string,
  warnings: string[]
): TeamNamesRegistry {
  type Draft = {
    league: string;
    leagueAliases: string[];
    teams: Map<string, { name: string; aliases: string[] }>;
  };

  const order: string[] = [];
  const byKey = new Map<string, Draft>();

  const ensureLeague = (rawLeague: string): Draft | null => {
    const league = normalizeRegistryText(rawLeague);
    if (!league) return null;
    const key = registryKey(league);
    let draft = byKey.get(key);
    if (!draft) {
      draft = { league, leagueAliases: [], teams: new Map() };
      byKey.set(key, draft);
      order.push(key);
    }
    return draft;
  };

  for (const row of leaguesTable.rows) {
    const draft = ensureLeague(row.league);
    if (!draft) {
      warnings.push(`Leagues: skipped a row with an empty league name.`);
      continue;
    }
    for (const alias of splitAliases(row.leaguealiases || "")) {
      if (registryKey(alias) === registryKey(draft.league)) continue;
      if (!draft.leagueAliases.some((existing) => registryKey(existing) === registryKey(alias))) {
        draft.leagueAliases.push(alias);
      }
    }
  }

  for (const row of teamsTable.rows) {
    const leagueName = normalizeRegistryText(row.league);
    const existed = byKey.has(registryKey(leagueName));
    const draft = ensureLeague(leagueName);
    if (!draft) {
      warnings.push(`Teams: skipped a row with an empty league name.`);
      continue;
    }
    if (!existed) {
      warnings.push(`Teams: league ${JSON.stringify(draft.league)} was not listed in Leagues and was added.`);
    }
    const name = normalizeRegistryText(row.name);
    if (!name) {
      warnings.push(`Teams: skipped a row in ${JSON.stringify(draft.league)} with an empty team name.`);
      continue;
    }
    const key = registryKey(name);
    if (!draft.teams.has(key)) {
      draft.teams.set(key, { name, aliases: [] });
    }
  }

  for (const row of aliasesTable.rows) {
    const draft = ensureLeague(row.league);
    if (!draft) {
      warnings.push(`Aliases: skipped a row with an empty league name.`);
      continue;
    }
    const teamName = normalizeRegistryText(row.team);
    const alias = normalizeRegistryText(row.alias);
    if (!teamName || !alias) continue;

    const team = draft.teams.get(registryKey(teamName));
    if (!team) {
      warnings.push(
        `Aliases: "${alias}" refers to missing team "${teamName}" in ${JSON.stringify(draft.league)}.`
      );
      continue;
    }
    if (registryKey(alias) === registryKey(team.name)) continue;
    if (!team.aliases.some((existing) => registryKey(existing) === registryKey(alias))) {
      team.aliases.push(alias);
    }
  }

  return {
    schemaVersion: 1,
    updatedAt,
    leagues: order.map((key) => {
      const draft = byKey.get(key)!;
      return {
        league: draft.league,
        leagueAliases: draft.leagueAliases,
        teams: [...draft.teams.values()].map((team) => {
          const outgoing = { name: team.name, aliases: [...team.aliases] };
          promoteBurmeseName(outgoing);
          return outgoing;
        }),
      };
    }),
  };
}

function readArgs(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const arg of argv) {
    if (!arg.startsWith("--")) continue;
    const [key, ...rest] = arg.slice(2).split("=");
    out[key] = rest.join("=") || "true";
  }
  return out;
}

function localDate(): string {
  const now = new Date();
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 10);
}

function sheetCsvUrl(sheetId: string, tab: string): string {
  return (
    `https://docs.google.com/spreadsheets/d/${encodeURIComponent(sheetId)}` +
    `/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(tab)}`
  );
}

async function readTab(tab: string, sheetId: string, dir: string): Promise<string> {
  if (dir) {
    const file = path.join(dir, `${tab}.csv`);
    return fs.readFileSync(file, "utf8");
  }
  const response = await fetch(sheetCsvUrl(sheetId, tab));
  if (!response.ok) {
    throw new Error(`${tab}: HTTP ${response.status} ${response.statusText}`);
  }
  const text = await response.text();
  if (/^\s*</.test(text)) {
    throw new Error(
      `${tab}: the sheet answered HTML instead of CSV. Share it as "Anyone with the link" ` +
        "or use --dir with exported CSV files."
    );
  }
  return text;
}

async function main(): Promise<void> {
  const args = readArgs(process.argv.slice(2));
  const sheetId = args["sheet-id"] || process.env.TEAM_NAMES_SHEET_ID || "";
  const dir = args.dir ? path.resolve(args.dir) : sheetId ? "" : path.resolve("data/sheets");
  const outFile = path.resolve(args.out || "data/team-names.json");
  const updatedAt = args.date || localDate();
  const dryRun = args["dry-run"] === "true";
  const warnings: string[] = [];

  console.log(
    `Reading ${dir ? path.relative(process.cwd(), dir) : `Google Sheet ${sheetId}`} ...`
  );

  const [leaguesCsv, teamsCsv, aliasesCsv] = await Promise.all([
    readTab("Leagues", sheetId, dir),
    readTab("Teams", sheetId, dir),
    readTab("Aliases", sheetId, dir),
  ]);

  const registry = buildRegistry(
    parseTable(leaguesCsv, "Leagues.csv", ["league"]),
    parseTable(teamsCsv, "Teams.csv", ["league", "name"]),
    parseTable(aliasesCsv, "Aliases.csv", ["league", "team", "alias"]),
    updatedAt,
    warnings
  );

  const validation = validateRegistry(registry);
  const allWarnings = [...warnings, ...validation.warnings];
  allWarnings.forEach((warning) => console.log(`  ! ${warning}`));

  if (!validation.ok) {
    console.error(`\n✗ ${validation.errors.length} problem(s); nothing was written.\n`);
    validation.errors.forEach((error, index) => console.error(`  ${index + 1}. ${error}`));
    console.error("");
    process.exit(1);
  }

  const teamCount = registry.leagues.reduce((sum, league) => sum + league.teams.length, 0);
  if (teamCount === 0 && fs.existsSync(outFile) && args["allow-empty"] !== "true") {
    const message =
      `Refusing to overwrite ${path.relative(process.cwd(), outFile)} with an empty registry. ` +
      "Pass --allow-empty if that is intentional.";
    if (dryRun) {
      console.log(`\n! ${message}\n`);
      return;
    }
    console.error(`\n✗ ${message}\n`);
    process.exit(1);
  }

  if (dryRun) {
    console.log(
      `\n✓ dry run: ${registry.leagues.length} league(s), ${teamCount} team(s). ` +
        `${path.relative(process.cwd(), outFile)} was not changed.\n`
    );
    return;
  }

  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, `${JSON.stringify(registry, null, 2)}\n`, "utf8");
  console.log(
    `\n✓ wrote ${path.relative(process.cwd(), outFile)} — ` +
      `${registry.leagues.length} league(s), ${teamCount} team(s), updated ${updatedAt}\n`
  );
}

main().catch((err) => {
  console.error(`\n✗ ${(err as Error).message}\n`);
  process.exit(1);
});
