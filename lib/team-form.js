// Team last-5 form ("momentum") from ESPN team schedules.
//
// data/team-form-<season>.json stores every completed game for each team. The
// model looks only at games strictly before a slate game's kickoff, so a
// refresh never leaks a result into a projection that was made before it.
import fs from "node:fs";
import path from "node:path";
import { teamFormPath } from "./data.js";
import { convertAbbr, etParts } from "./espn.js";

function cmpText(a, b) {
  const x = a == null ? "" : String(a);
  const y = b == null ? "" : String(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

const SCHEDULE = "https://site.api.espn.com/apis/site/v2/sports/football/nfl/teams";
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

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function fetchJson(url, fetchImpl = globalThis.fetch, tries = 3) {
  let lastErr;
  for (let attempt = 1; attempt <= tries; attempt++) {
    try {
      const res = await fetchImpl(url, { headers: HEADERS, signal: AbortSignal.timeout(30000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      lastErr = err;
      if (attempt < tries) await sleep(350 * attempt);
    }
  }
  throw lastErr;
}

async function mapLimit(items, limit, fn) {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      await fn(items[i], i);
    }
  });
  await Promise.all(workers);
}

function scoreOf(competitor) {
  const raw = competitor && competitor.score;
  if (raw && typeof raw === "object") return Number(raw.value);
  return Number(raw);
}

function parseSchedule(doc, abbr) {
  const out = [];
  for (const event of Array.isArray(doc.events) ? doc.events : []) {
    const comp = event.competitions && event.competitions[0];
    const status = comp && comp.status && comp.status.type && comp.status.type.name;
    if (status !== "STATUS_FINAL") continue;

    const competitors = Array.isArray(comp.competitors) ? comp.competitors : [];
    const me = competitors.find((c) => c && c.team && convertAbbr(c.team.abbreviation) === abbr);
    const opp = competitors.find((c) => c && c !== me && c.team);
    if (!me || !opp) continue;

    const teamScore = scoreOf(me);
    const oppScore = scoreOf(opp);
    if (!Number.isFinite(teamScore) || !Number.isFinite(oppScore)) continue;

    const ts = Date.parse(event.date);
    const { date } = etParts(event.date);
    const margin = teamScore - oppScore;
    out.push({
      id: String(event.id || comp.id || ""),
      date,
      ts: Number.isFinite(ts) ? ts : null,
      week: event.week && event.week.number ? Number(event.week.number) : null,
      postseason: Number(event.seasonType && event.seasonType.type) === 3,
      opp: convertAbbr(opp.team.abbreviation),
      homeAway: me.homeAway === "home" ? "vs" : "@",
      teamScore,
      oppScore,
      margin,
      result: margin > 0 ? "W" : margin < 0 ? "L" : "T"
    });
  }
  return out;
}

/**
 * Fetch each slate team's completed games and write the season cache.
 * All teams on the slate are refreshed, including teams in games that already
 * kicked off: this is historical form, and the model's kickoff cutoff keeps it
 * from leaking into a projection.
 */
export async function buildTeamForm({
  slate, season = slate && slate.season, teams, fetchImpl = globalThis.fetch,
  now = Date.now(), onProgress, outFile = ""
} = {}) {
  if (!slate || !Array.isArray(slate.games)) throw new Error("Slate has no games.");
  if (!season) throw new Error("No season for team form.");
  const log = (msg, done, total) => { if (onProgress) onProgress(msg, done, total); };
  const started = Date.now();

  // Refresh all 32 teams by default so the season cache stays complete even
  // when a slate only covers part of the league.
  const wanted = teams && teams.length
    ? [...new Set(teams.map((t) => String(t).toUpperCase()))]
    : Object.keys(TEAM_SLUG);

  const out = {};
  let requests = 0;
  let failed = 0;
  let games = 0;
  let done = 0;

  await mapLimit(wanted, 4, async (abbr) => {
    const slug = TEAM_SLUG[abbr];
    if (!slug) { failed++; return; }
    requests++;
    try {
      const doc = await fetchJson(`${SCHEDULE}/${slug}/schedule?season=${season}`, fetchImpl);
      const parsed = parseSchedule(doc, abbr);
      // Keep one row per game even if ESPN repeats an event.
      const unique = new Map(parsed.map((g) => [g.id || `${g.date}|${g.opp}|${g.teamScore}`, g]));
      out[abbr] = [...unique.values()].sort((a, b) =>
        (Number(a.ts) || 0) - (Number(b.ts) || 0) || cmpText(a.date, b.date));
      games += out[abbr].length;
    } catch {
      failed++;
    }
    done++;
    log("Fetching team form", done, wanted.length);
  });

  const file = outFile || teamFormPath(season);
  const doc = {
    season,
    generated: new Date(now).toISOString(),
    source: "ESPN team schedules",
    counts: { teams: Object.keys(out).length, games, failed },
    teams: out
  };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(doc, null, 2), "utf8");

  return {
    file,
    season,
    teams: Object.keys(out).length,
    games,
    requests,
    failed,
    seconds: Math.round((Date.now() - started) / 100) / 10
  };
}

function playedBefore(game, cutoffTs, cutoffDate) {
  if (!game) return false;
  const ts = Number(game.ts);
  if (cutoffTs != null && Number.isFinite(ts)) return ts < cutoffTs;
  if (cutoffDate && game.date) return cmpText(game.date, cutoffDate) < 0;
  return true;
}

/**
 * Last-N completed games for a team before a kickoff. Returns null when the
 * cache has no games for that team, otherwise a summary the model and UI share.
 */
export function teamFormFor(cache, abbr, cutoffTs = null, cutoffDate = "", count = 5) {
  const teams = cache && (cache.teams || cache);
  if (!teams) return null;
  const list = teams instanceof Map ? teams.get(String(abbr).toUpperCase()) : teams[String(abbr).toUpperCase()];
  if (!Array.isArray(list)) return null;

  const games = list
    .filter((g) => playedBefore(g, cutoffTs, cutoffDate))
    .sort((a, b) => (Number(b.ts) || 0) - (Number(a.ts) || 0) || cmpText(b.date, a.date))
    .slice(0, Math.max(0, count));
  if (games.length === 0) return null;

  const n = games.length;
  const w = games.filter((g) => g.result === "W").length;
  const l = games.filter((g) => g.result === "L").length;
  const t = n - w - l;
  const pf = games.reduce((sum, g) => sum + Number(g.teamScore || 0), 0);
  const pa = games.reduce((sum, g) => sum + Number(g.oppScore || 0), 0);
  const diff = pf - pa;
  const weightSum = (n * (n + 1)) / 2;
  const rating = games.reduce((sum, g, i) => sum + Number(g.margin || 0) * (n - i), 0) / weightSum;

  return {
    n, w, l, t, pf, pa, diff,
    avgDiff: diff / n,
    rating,
    seq: games.map((g) => g.result).join(" "),
    detail: games.map((g) =>
      `${g.date} ${g.homeAway} ${g.opp} ${g.result} ${g.teamScore}-${g.oppScore}`).join("; ")
  };
}
