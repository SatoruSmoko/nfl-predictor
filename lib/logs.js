// Pulls per-player game logs from ESPN's public API and caches them in
// data/player-logs-<season>.json. No key required.
//
//   node scripts/fetch-logs.js --season 2026
//
// The cache is keyed by team + folded player name so the props engine can
// answer "how many of his last 5 games cleared this line?" without any
// additional network calls.
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR, logsPath, loadLogs } from "./data.js";
import { foldName, firstNameKey, lastNameKey } from "./model.js";

const ESPN = "https://site.api.espn.com/apis/site/v2/sports/football/nfl";
const ESPN_COMMON = "https://site.api.espn.com/apis/common/v3/sports/football/nfl";
const HEADERS = { "User-Agent": "NFL-Predictor-Web/1.0", Accept: "application/json" };

// App abbreviation -> ESPN team slug.
const TEAM_SLUG = {
  WAS: "wsh", JAX: "jax", LAR: "lar", LV: "lv", LAC: "lac", ARI: "ari",
  SF: "sf", TB: "tb", NE: "ne", NO: "no", GB: "gb", KC: "kc",
  NYG: "nyg", NYJ: "nyj", PHI: "phi", DAL: "dal", CHI: "chi", DET: "det",
  MIN: "min", ATL: "atl", CAR: "car", SEA: "sea", TEN: "ten", CLE: "cle",
  CIN: "cin", BAL: "bal", PIT: "pit", HOU: "hou", IND: "ind", MIA: "mia",
  BUF: "buf", DEN: "den"
};

// App prop name -> ESPN gamelog stat name.
export const STAT_MAP = {
  "Pass yds": "passingYards",
  "Pass TD": "passingTouchdowns",
  "INT": "interceptions",
  "Rush yds": "rushingYards",
  "Carries": "rushingAttempts",
  "Rec": "receptions",
  "Rec yds": "receivingYards",
  "Rush TD": "rushingTouchdowns",
  "Rec TD": "receivingTouchdowns"
};

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function fetchJson(url, tries = 3) {
  let lastErr;
  for (let attempt = 1; attempt <= tries; attempt++) {
    try {
      const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(30000) });
      if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
      return await res.json();
    } catch (err) {
      lastErr = err;
      if (attempt < tries) await sleep(400 * attempt);
    }
  }
  throw lastErr;
}

function firstNameMatch(first, fullName) {
  const r = firstNameKey(fullName);
  if (!first || !r) return false;
  if (first === r) return true;
  if (first.length === 1) return r.startsWith(first);
  if (r.length >= 3 && r.startsWith(first)) return true;
  if (first.length >= 3 && first.startsWith(r)) return true;
  return false;
}

function positionsForRole(role) {
  const r = String(role || "").toUpperCase();
  if (r === "QB") return ["QB"];
  if (r.startsWith("RB")) return ["RB", "FB"];
  if (r.startsWith("WR")) return ["WR"];
  if (r.startsWith("TE")) return ["TE"];
  return ["QB", "RB", "FB", "WR", "TE"];
}

function matchIn(name, items) {
  const key = foldName(name);
  const exact = items.filter((x) => foldName(x.fullName) === key);
  if (exact.length === 1) return exact[0];
  const last = lastNameKey(name);
  const first = firstNameKey(name);
  if (!last) return null;
  const candidates = items.filter((x) => lastNameKey(x.fullName) === last && firstNameMatch(first, x.fullName));
  return candidates.length === 1 ? candidates[0] : null;
}

// Prefer a player on the usage team, but the ESPN roster snapshot can be a
// different team than the local depth chart (trades, stale data). The game log
// belongs to the player, so fall back to a unique match anywhere in the league.
function matchPlayer(name, teamItems, globalItems, role) {
  const positions = new Set(positionsForRole(role));
  const onTeam = teamItems.filter((x) => positions.has(String(x.position).toUpperCase()));
  const hit = matchIn(name, onTeam);
  if (hit) return hit;
  const league = globalItems.filter((x) => positions.has(String(x.position).toUpperCase()));
  return matchIn(name, league);
}

async function fetchRoster(abbr) {
  const slug = TEAM_SLUG[String(abbr).toUpperCase()] || String(abbr).toLowerCase();
  const doc = await fetchJson(`${ESPN}/teams/${slug}/roster`);
  const items = [];
  for (const group of doc.athletes || []) {
    for (const a of group.items || []) {
      if (!a || !a.id || !a.fullName) continue;
      items.push({
        id: String(a.id),
        fullName: a.fullName,
        displayName: a.displayName || a.fullName,
        position: a.position && a.position.abbreviation ? a.position.abbreviation : ""
      });
    }
  }
  return items;
}

function parseGamelog(doc) {
  const names = Array.isArray(doc.names) ? doc.names : [];
  const index = new Map();
  names.forEach((n, i) => index.set(String(n), i));
  const meta = doc.events && typeof doc.events === "object" ? doc.events : {};
  const games = new Map();

  const seasonTypes = Array.isArray(doc.seasonTypes) ? doc.seasonTypes
    : doc.seasonTypes && typeof doc.seasonTypes === "object" ? Object.values(doc.seasonTypes) : [];

  for (const st of seasonTypes) {
    const categories = Array.isArray(st.categories) ? st.categories
      : st.categories && typeof st.categories === "object" ? Object.values(st.categories) : [];
    for (const cat of categories) {
      const events = Array.isArray(cat.events) ? cat.events : [];
      for (const ev of events) {
        if (!ev || !ev.eventId || !Array.isArray(ev.stats)) continue;
        const id = String(ev.eventId);
        const info = meta[id] || {};
        const date = info.gameDate ? String(info.gameDate).slice(0, 10) : "";
        if (!date) continue;

        let game = games.get(id);
        if (!game) {
          game = {
            id,
            date,
            ts: info.gameDate ? Date.parse(info.gameDate) : null,
            week: info.week !== undefined ? info.week : null,
            opp: info.opponent && info.opponent.abbreviation ? info.opponent.abbreviation : "",
            homeAway: info.atVs || "",
            stats: {}
          };
          games.set(id, game);
        }
        for (const [prop, statName] of Object.entries(STAT_MAP)) {
          const i = index.get(statName);
          if (i === undefined) continue;
          const raw = ev.stats[i];
          if (raw === undefined || raw === null || raw === "-" || raw === "") continue;
          const value = Number(raw);
          if (Number.isFinite(value)) game.stats[prop] = value;
        }
      }
    }
  }

  return Array.from(games.values()).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}

async function mapLimit(items, limit, fn, onDone) {
  let next = 0;
  let done = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      await fn(items[i], i);
      done++;
      if (onDone) onDone(done, items.length);
    }
  });
  await Promise.all(workers);
}

/**
 * Fetch rosters + game logs for every player in the usage file.
 * @param {object} opts
 * @param {number} opts.season
 * @param {object} opts.usage  parsed usage-<season>.json
 * @param {(msg:string, done?:number, total?:number)=>void} [opts.onProgress]
 * @param {number} [opts.concurrency]
 */
export async function buildLogs({ season, usage, onProgress, concurrency = 4 } = {}) {
  if (!usage || !usage.teams) throw new Error("Usage file has no teams block.");
  const started = Date.now();
  const log = (msg, done, total) => { if (onProgress) onProgress(msg, done, total); };

  const teams = Object.keys(usage.teams);
  const rosters = new Map();
  let rosterFailed = 0;

  log(`Fetching ${teams.length} team rosters...`);
  await mapLimit(teams, 4, async (abbr) => {
    try {
      rosters.set(abbr, await fetchRoster(abbr));
    } catch {
      rosters.set(abbr, []);
      rosterFailed++;
    }
  }, (done, total) => log("Fetching team rosters", done, total));

  const tasks = [];
  const missing = [];
  const globalById = new Map();
  for (const items of rosters.values()) {
    for (const item of items) globalById.set(item.id, item);
  }
  const globalItems = Array.from(globalById.values());

  for (const abbr of teams) {
    const items = rosters.get(abbr) || [];
    for (const player of usage.teams[abbr] || []) {
      if (!player || !player.name) continue;
      const hit = matchPlayer(player.name, items, globalItems, player.role);
      if (!hit) { missing.push(`${abbr} ${player.name}`); continue; }
      tasks.push({ abbr, name: player.name, role: player.role, id: hit.id, espnName: hit.fullName, position: hit.position });
    }
  }

  const players = {};
  let failed = 0;

  log(`Fetching ${tasks.length} player game logs...`);
  await mapLimit(tasks, concurrency, async (t) => {
    try {
      const doc = await fetchJson(`${ESPN_COMMON}/athletes/${t.id}/gamelog?season=${season}`);
      const games = parseGamelog(doc);
      if (games.length === 0) { failed++; return; }
      players[`${t.abbr}|${foldName(t.name)}`] = {
        name: t.name,
        team: t.abbr,
        role: t.role,
        espnId: t.id,
        espnName: t.espnName,
        position: t.position,
        games
      };
    } catch {
      failed++;
    }
  }, (done, total) => log("Fetching player game logs", done, total));

  const doc = {
    season,
    generated: new Date().toISOString(),
    source: "ESPN public roster + athlete gamelog API (site.api.espn.com)",
    counts: {
      teams: teams.length,
      rosterFailed,
      players: Object.keys(players).length,
      requested: tasks.length,
      failed,
      missing: missing.length
    },
    missing,
    players
  };

  const file = logsPath(season);
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(doc, null, 2), "utf8");
  fs.renameSync(tmp, file);

  return {
    ...doc,
    file,
    seconds: Math.round((Date.now() - started) / 100) / 10
  };
}

export function existingLogs(season) {
  return loadLogs(season);
}
