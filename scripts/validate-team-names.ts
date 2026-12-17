/**
 * CLI gate for the team-name registry.
 *
 *   npm run validate:teams
 *   npm run validate:teams -- data/other-file.json
 *
 * Exits non-zero when any rule fails, so it can run in CI or before a commit.
 * This is the authoritative check after compiling the Notepad-friendly text list.
 */
import path from "path";
import { readRegistry } from "../lib/team-names.ts";

const target = path.resolve(process.argv[2] || "data/team-names.json");
const result = readRegistry({ file: target, fallbackToBundled: false });

if (!result.ok || !result.registry) {
  console.error(`\n✗ ${result.errors.length} problem(s) in ${target}\n`);
  result.errors.forEach((error, index) => {
    console.error(`  ${index + 1}. ${error}`);
  });
  console.error("");
  process.exit(1);
}

const registry = result.registry;
const teams = registry.leagues.reduce((total, league) => total + league.teams.length, 0);
const aliases = registry.leagues.reduce(
  (total, league) => total + league.teams.reduce((sum, team) => sum + team.aliases.length, 0),
  0
);

console.log(`\n✓ ${path.relative(process.cwd(), target) || target}`);
console.log(
  `  ${registry.leagues.length} league(s) · ${teams} team(s) · ${aliases} alias(es) · updated ${registry.updatedAt}`
);
console.log(`  sha1 ${result.sha}`);
result.warnings.forEach((warning) => console.log(`  ! ${warning}`));
console.log("");
