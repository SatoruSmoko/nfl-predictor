// Builds data/h2h.json from ESPN's public scoreboard feed, mirroring
// Get-H2H.ps1 so the web app can refresh the head-to-head cache without
// PowerShell.
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR, h2hPath } from "./data.js";
import { gameLabel, gameStarted } from "./schedule.js";

const SCOREBOARD = "https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard";
const HEADERS = { "User-Agent": "NFL-Predictor-Web/1.0", Accept: "application/json" };

const FIX_ABBR = {
  WSH: "WAS", JAC: "JAX", LA: "LAR", STL: "LAR",
  OAK: "LV", SD: "LAC", LVR: "LV", ARZ: "ARI"
};

function convertAbbr(a) {
  return FIX_ABBR[String(a).toUpperCase()] || a;
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function fetchJson(url, tries = 3) {
  let lastErr;
  for (let attempt = 1; attempt <= tries; attempt++) {
    try {
      const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(30000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      lastErr = err;
      if (attempt < tries) await sleep(300 * attempt);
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

export async function buildH2H({ slate, seasons, now = Date.now(), onProgress }) {
  if (!slate || !Array.isArray(slate.games)) throw new Error("Slate has no games.");
  const log = (msg, done, total) => { if (onProgress) onProgress(msg, done, total); };
  const started = Date.now();

  const wanted = new Map();
  const skipped = [];
  for (const g of slate.games) {
    const a = g.away && g.away.abbr;
    const h = g.home && g.home.abbr;
    if (!a || !h) continue;
    // Games that already kicked off are not looked up again. The existing cache
    // is merged below, so their history is never dropped.
    if (gameStarted(g, now)) { skipped.push(gameLabel(g)); continue; }
    wanted.set([a, h].sort().join("|"), [a, h]);
  }
  if (wanted.size === 0) {
    throw new Error(`All ${slate.games.length} games on this slate have already kicked off; head-to-head was not refreshed.`);
  }

  const jobs = [];
  for (const season of seasons) {
    for (let week = 1; week <= 18; week++) jobs.push({ season, type: 2, week });
    for (let week = 1; week <= 4; week++) jobs.push({ season, type: 3, week });
  }

  const pairs = new Map();
  const seen = new Set();
  let requests = 0;
  let failed = 0;

  await mapLimit(jobs, 4, async (job) => {
    const uri = `${SCOREBOARD}?dates=${job.season}&seasontype=${job.type}&week=${job.week}`;
    requests++;
    let doc;
    try {
      doc = await fetchJson(uri);
    } catch {
      failed++;
      return;
    }
    for (const e of Array.isArray(doc.events) ? doc.events : []) {
      const comp = e.competitions && e.competitions[0];
      if (!comp || !comp.status || !comp.status.type || comp.status.type.name !== "STATUS_FINAL") continue;
      const id = String(e.id);
      if (seen.has(id)) continue;

      const competitors = Array.isArray(comp.competitors) ? comp.competitors : [];
      const homeC = competitors.find((c) => c.homeAway === "home");
      const awayC = competitors.find((c) => c.homeAway === "away");
      if (!homeC || !awayC) continue;

      const home = convertAbbr(homeC.team.abbreviation);
      const away = convertAbbr(awayC.team.abbreviation);
      const key = [away, home].sort().join("|");
      if (!wanted.has(key)) continue;

      const hs = Number(homeC.score);
      const as = Number(awayC.score);
      if (!Number.isFinite(hs) || !Number.isFinite(as)) continue;

      if (!pairs.has(key)) pairs.set(key, []);
      pairs.get(key).push({
        id,
        season: job.season,
        week: e.week && e.week.number ? Number(e.week.number) : job.week,
        postseason: job.type === 3,
        date: String(e.date).slice(0, 10),
        home,
        away,
        homeScore: hs,
        awayScore: as,
        winner: hs > as ? home : as > hs ? away : "TIE"
      });
      seen.add(id);
    }
  });

  // Progress is reported by completed jobs; approximate with a ticker.
  log("Fetching head-to-head results", jobs.length, jobs.length);

  const outPairs = {};
  // Merge with the existing cache so refreshing one slate (or a subset of
  // seasons) does not drop matchups or games used by another slate.
  try {
    const prev = JSON.parse(fs.readFileSync(h2hPath(), "utf8"));
    for (const [key, node] of Object.entries(prev.pairs || {})) {
      if (node && Array.isArray(node.games)) outPairs[key] = node;
    }
  } catch { /* no previous cache */ }

  for (const [key, games] of pairs.entries()) {
    const byId = new Map();
    for (const g of (outPairs[key] && outPairs[key].games) || []) {
      if (g && g.id) byId.set(String(g.id), g);
    }
    for (const g of games) byId.set(String(g.id), g);

    const merged = [...byId.values()]
      .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
      .slice(0, 8);
    if (merged.length === 0) continue;
    outPairs[key] = { teams: key.split("|"), games: merged };
  }

  const doc = {
    generated: new Date().toISOString(),
    source: "ESPN public scoreboard API (site.api.espn.com), regular season + postseason",
    seasons,
    pairs: outPairs
  };

  const file = h2hPath();
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(doc, null, 2), "utf8");

  return {
    file,
    pairs: Object.keys(outPairs).length,
    games: seen.size,
    skippedStarted: skipped,
    requests,
    failed,
    seconds: Math.round((Date.now() - started) / 100) / 10
  };
}
