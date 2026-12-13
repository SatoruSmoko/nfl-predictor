#!/usr/bin/env node
// Build a data/<season>-week<week>.json slate from ESPN's public scoreboard,
// including records, kickoff times in ET, venues, time zones and DraftKings
// spreads/totals/moneylines.
//
//   node scripts/build-slate.js                 # ESPN's current week
//   node scripts/build-slate.js --week 14       # a specific week
//   node scripts/build-slate.js --season 2026 --week 14 --force
//
// The output matches the schema the PowerShell scripts and the web app already
// read, so it can be used by both.
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR } from "../lib/data.js";
import { buildGame, fetchScoreboard } from "../lib/espn.js";

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--")) return process.argv[i + 1];
  return fallback;
}

const has = (name) => process.argv.includes(`--${name}`);

async function main() {
  let season = Number(arg("season", ""));
  let week = Number(arg("week", ""));
  const type = Number(arg("type", "2")); // 2 = regular season, 3 = postseason
  const force = has("force");
  const dry = has("dry");

  // If either is missing, ask ESPN for the current week/season.
  if (!season || !week) {
    const current = await fetchScoreboard();
    if (!season) season = Number(current.season && current.season.year) || new Date().getUTCFullYear();
    if (!week) week = Number(current.week && current.week.number);
  }
  if (!season || !week) throw new Error("Could not determine the season/week. Pass --season and --week.");

  const doc = await fetchScoreboard({ season, week, type });
  const events = Array.isArray(doc.events) ? doc.events : [];
  if (events.length === 0) throw new Error(`ESPN has no games for ${season} week ${week}.`);

  const built = events.map(buildGame).filter(Boolean);
  built.sort((a, b) => `${a.game.date} ${a.game.timeET}`.localeCompare(`${b.game.date} ${b.game.timeET}`));

  const providers = [...new Set(
    built.map((b) => b.provider).filter((p) => p && p !== "ESPN")
  )];
  const providerLabel = providers.length ? providers.join(", ") : "ESPN";
  const missingOdds = built.filter((b) => b.missingOdds);
  const finals = built.filter((b) => b.game.status === "final");

  const slate = {
    season,
    week,
    source: `ESPN scoreboard + ${providerLabel} lines, pulled ${new Date().toISOString().slice(0, 10)}; records entering week ${week}`,
    tzNote: "tz = UTC offset of the team's home city in standard time. venueTz = UTC offset at the venue. Offset is positive east of UTC.",
    games: built.map((b) => b.game)
  };

  const out = path.resolve(arg("out", path.join(DATA_DIR, `${season}-week${week}.json`)));
  if (!dry && fs.existsSync(out) && !force) {
    throw new Error(`${path.basename(out)} already exists. Pass --force to overwrite.`);
  }
  if (!dry) {
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify(slate, null, 2), "utf8");
  }

  console.log(`  ${dry ? "Would write" : "Wrote"} ${out}`);
  console.log(`  ${slate.season} week ${slate.week}: ${slate.games.length} game(s), ${finals.length} final, ${missingOdds.length} without full odds`);
  if (missingOdds.length > 0) {
    console.log(`  no full odds: ${missingOdds.map((b) => `${b.game.away.abbr}@${b.game.home.abbr}`).join(", ")}`);
  }
}

main().catch((err) => {
  console.error(`error: ${err.message}`);
  process.exit(1);
});
