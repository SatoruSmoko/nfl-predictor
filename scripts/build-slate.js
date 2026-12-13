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

const SCOREBOARD = "https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard";
const HEADERS = { "User-Agent": "NFL-Predictor-Web/1.0", Accept: "application/json" };

// ESPN abbreviation -> the abbreviations used by the local data files.
const FIX_ABBR = {
  WSH: "WAS", JAC: "JAX", LA: "LAR", STL: "LAR",
  OAK: "LV", LVR: "LV", SD: "LAC", ARZ: "ARI"
};

// UTC offset of each team's home city in standard time (Nov-Feb).
const TEAM_TZ = {
  ARI: -7, ATL: -5, BAL: -5, BUF: -5, CAR: -5, CHI: -6, CIN: -5, CLE: -5,
  DAL: -6, DEN: -7, DET: -5, GB: -6, HOU: -6, IND: -5, JAX: -5, KC: -6,
  LAR: -8, LAC: -8, LV: -8, MIA: -5, MIN: -6, NE: -5, NO: -6, NYG: -5,
  NYJ: -5, PHI: -5, PIT: -5, SEA: -8, SF: -8, TB: -5, TEN: -6, WAS: -5
};

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--")) return process.argv[i + 1];
  return fallback;
}

const has = (name) => process.argv.includes(`--${name}`);

function convertAbbr(a) {
  const up = String(a || "").toUpperCase();
  return FIX_ABBR[up] || up;
}

function parseRecord(summary) {
  const parts = String(summary || "").split("-").map((x) => Number(x));
  return {
    w: Number.isFinite(parts[0]) ? parts[0] : 0,
    l: Number.isFinite(parts[1]) ? parts[1] : 0,
    t: Number.isFinite(parts[2]) ? parts[2] : 0
  };
}

function etParts(iso) {
  const d = new Date(iso);
  const date = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit"
  }).format(d);
  const time = new Intl.DateTimeFormat("en-GB", {
    timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hour12: false
  }).format(d);
  return { date, time };
}

function moneyline(value) {
  if (value === undefined || value === null || value === "") return null;
  const n = Number(String(value).replace(/[^0-9+-]/g, ""));
  return Number.isFinite(n) && n !== 0 ? n : null;
}

function statusOf(name) {
  if (name === "STATUS_FINAL") return "final";
  if (/IN_PROGRESS|HALFTIME|END_PERIOD|SUSPENDED/.test(name)) return "live";
  return "scheduled";
}

async function fetchJson(url) {
  const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`ESPN returned HTTP ${res.status}`);
  return res.json();
}

function buildGame(event) {
  const comp = event.competitions && event.competitions[0];
  if (!comp) return null;
  const competitors = Array.isArray(comp.competitors) ? comp.competitors : [];
  const homeC = competitors.find((c) => c.homeAway === "home");
  const awayC = competitors.find((c) => c.homeAway === "away");
  if (!homeC || !awayC || !homeC.team || !awayC.team) return null;

  const homeAbbr = convertAbbr(homeC.team.abbreviation);
  const awayAbbr = convertAbbr(awayC.team.abbreviation);
  const { date, time } = etParts(event.date);
  const status = statusOf(comp.status && comp.status.type && comp.status.type.name);
  const neutral = Boolean(comp.neutralSite || event.neutralSite);
  const venueTz = TEAM_TZ[homeAbbr] !== undefined ? TEAM_TZ[homeAbbr] : 0;

  const odds = (comp.odds && comp.odds[0]) || {};
  const mlHome = moneyline(odds.moneyline && odds.moneyline.home && odds.moneyline.home.close && odds.moneyline.home.close.odds);
  const mlAway = moneyline(odds.moneyline && odds.moneyline.away && odds.moneyline.away.close && odds.moneyline.away.close.odds);
  const spread = Number(odds.spread);
  const total = Number(odds.overUnder);

  const game = {
    date,
    timeET: time,
    venue: comp.venue && comp.venue.fullName ? comp.venue.fullName : "",
    neutral,
    venueTz,
    status,
    away: {
      team: awayC.team.displayName || awayC.team.name || awayAbbr,
      abbr: awayAbbr,
      ...parseRecord(awayC.records && awayC.records[0] && awayC.records[0].summary),
      tz: TEAM_TZ[awayAbbr] !== undefined ? TEAM_TZ[awayAbbr] : 0
    },
    home: {
      team: homeC.team.displayName || homeC.team.name || homeAbbr,
      abbr: homeAbbr,
      ...parseRecord(homeC.records && homeC.records[0] && homeC.records[0].summary),
      tz: TEAM_TZ[homeAbbr] !== undefined ? TEAM_TZ[homeAbbr] : 0
    },
    line: {
      spread: Number.isFinite(spread) ? spread : 0,
      total: Number.isFinite(total) ? total : 44,
      mlAway: mlAway == null ? -110 : mlAway,
      mlHome: mlHome == null ? -110 : mlHome
    }
  };

  if (status === "final") {
    const hs = Number(homeC.score);
    const as = Number(awayC.score);
    if (Number.isFinite(hs) && Number.isFinite(as)) game.result = `${awayAbbr} ${as} - ${homeAbbr} ${hs}`;
  }

  return {
    game,
    missingOdds: mlHome == null || mlAway == null || !Number.isFinite(spread) || !Number.isFinite(total),
    provider: odds.provider && odds.provider.name ? odds.provider.name : "ESPN"
  };
}

async function main() {
  let season = Number(arg("season", ""));
  let week = Number(arg("week", ""));
  const type = Number(arg("type", "2")); // 2 = regular season, 3 = postseason
  const force = has("force");
  const dry = has("dry");

  // If either is missing, ask ESPN for the current week/season.
  if (!season || !week) {
    const current = await fetchJson(SCOREBOARD);
    if (!season) season = Number(current.season && current.season.year) || new Date().getUTCFullYear();
    if (!week) week = Number(current.week && current.week.number);
  }
  if (!season || !week) throw new Error("Could not determine the season/week. Pass --season and --week.");

  const url = `${SCOREBOARD}?dates=${season}&seasontype=${type}&week=${week}`;
  const doc = await fetchJson(url);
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
