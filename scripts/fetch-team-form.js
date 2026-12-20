#!/usr/bin/env node
// Build data/team-form-<season>.json from ESPN team schedules.
//
//   node scripts/fetch-team-form.js
//   node scripts/fetch-team-form.js --season 2026
//   node scripts/fetch-team-form.js --season 2026 --quiet
import { buildTeamForm } from "../lib/team-form.js";
import { listSlates, loadSlate } from "../lib/data.js";

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1];
  return fallback;
}

const quiet = process.argv.includes("--quiet");
const seasonArg = arg("season", "");
let season = seasonArg ? Number(seasonArg) : 0;

if (!season) {
  const slates = listSlates();
  if (slates.length > 0) season = slates[0].season;
}
if (!season) {
  console.error("No season found. Pass --season <year>.");
  process.exit(1);
}

let slateLeaf = arg("slate", "");
if (!slateLeaf) {
  const slates = listSlates().filter((s) => s.season === season);
  if (slates.length === 0) {
    console.error(`No slate found for ${season}. Pass --slate.`);
    process.exit(1);
  }
  slateLeaf = slates[0].leaf;
}
const slate = loadSlate(slateLeaf);

let lastLine = "";
const onProgress = (msg, done, total) => {
  if (quiet) return;
  const line = `${msg} ${done}/${total}`;
  if (line !== lastLine) {
    lastLine = line;
    process.stdout.write(`\r${line}`);
  }
};

try {
  const res = await buildTeamForm({ slate, season, onProgress });
  if (!quiet && lastLine) process.stdout.write("\n");
  console.log(`  ${res.teams} team(s), ${res.games} completed game(s) -> ${res.file}`);
  console.log(`  requested ${res.requests}, failed ${res.failed}, ${res.seconds}s`);
  if (res.failed > 0) process.exitCode = 1;
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
