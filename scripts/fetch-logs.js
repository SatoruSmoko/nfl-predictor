#!/usr/bin/env node
// Build data/player-logs-<season>.json from ESPN.
//
//   node scripts/fetch-logs.js              # season from the newest slate
//   node scripts/fetch-logs.js --season 2026
//   node scripts/fetch-logs.js --season 2026 --quiet
import { buildLogs } from "../lib/logs.js";
import { listSlates, loadUsage } from "../lib/data.js";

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

const usage = loadUsage(season);
let lastLine = "";
const onProgress = (msg, done, total) => {
  if (quiet) return;
  const line = total ? `${msg} ${done}/${total}` : msg;
  if (line !== lastLine) {
    lastLine = line;
    process.stderr.write(`\r  ${line.padEnd(48)}`);
  }
};

try {
  const result = await buildLogs({ season, usage, onProgress });
  if (!quiet) process.stderr.write("\r" + " ".repeat(56) + "\r");
  console.log(`  ${result.counts.players} player log(s) for ${season} -> ${result.file}`);
  console.log(`  requested ${result.counts.requested}, failed ${result.counts.failed}, unmatched ${result.counts.missing}, ${result.seconds}s`);
  if (result.missing.length > 0) {
    const shown = result.missing.slice(0, 10).join(", ");
    console.log(`  not on an ESPN roster: ${shown}${result.missing.length > 10 ? `, +${result.missing.length - 10} more` : ""}`);
  }
} catch (err) {
  console.error(`error: ${err.message}`);
  process.exit(1);
}
