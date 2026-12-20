// NFL Predictor web app - zero-dependency Node server.
// Serves a responsive dashboard and exposes the same model as the CLI.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DATA_DIR, listSlates, defaultSlate, loadSlate, loadUsage, loadH2H,
  loadLines, loadLogs, loadTeamForm
} from "./lib/data.js";
import { runPredictor, runProps, annotateStreaks, selectGameRows, VOL } from "./lib/model.js";
import { buildLogs } from "./lib/logs.js";
import { buildTeamForm } from "./lib/team-form.js";
import { fetchLines } from "./lib/odds.js";
import { buildH2H } from "./lib/h2h.js";
import { refreshGameLines } from "./lib/game-lines.js";
import { teamIndex } from "./lib/teams.js";
import { gameLabel, gameStarted } from "./lib/schedule.js";
import { loadWeather, weatherInfo } from "./lib/weather.js";

const ROOT = path.resolve(fileURLToPath(new URL(".", import.meta.url)));
const PUBLIC = path.join(ROOT, "public");
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "0.0.0.0";
const PASSWORD = process.env.APP_PASSWORD || "";
const USERNAME = process.env.APP_USERNAME || "";
const ODDS_KEY = process.env.ODDS_API_KEY || "";
const POSITIONS = new Set(["QB", "RB", "WR", "TE"]);
const PROPS = Object.keys(VOL);

function positionParam(query) {
  const pos = String(query.position || "").toUpperCase();
  return POSITIONS.has(pos) ? pos : "";
}

function propParam(query) {
  const raw = String(query.prop || "").trim().toLowerCase();
  if (!raw) return "";
  return PROPS.find((p) => p.toLowerCase() === raw) || "";
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2"
};

let refreshing = null;

function json(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(text)
  });
  res.end(text);
}

function bool(v) {
  return v === "1" || v === "true" || v === "yes" || v === "on";
}

function num(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function authorized(req, url) {
  if (!PASSWORD) return true;
  if (url && url.pathname === "/api/health") return true; // container healthcheck
  const header = req.headers.authorization || "";
  if (!header.startsWith("Basic ")) return false;
  try {
    const decoded = Buffer.from(header.slice(6), "base64").toString("utf8");
    const sep = decoded.indexOf(":");
    const user = sep >= 0 ? decoded.slice(0, sep) : "";
    const pass = sep >= 0 ? decoded.slice(sep + 1) : "";
    if (pass !== PASSWORD) return false;
    return USERNAME ? user === USERNAME : true;
  } catch {
    return false;
  }
}

async function readBody(req) {
  let data = "";
  for await (const chunk of req) {
    data += chunk;
    if (data.length > 1_000_000) throw new Error("Request body too large.");
  }
  if (!data) return {};
  try { return JSON.parse(data); } catch { throw new Error("Invalid JSON body."); }
}

function slateMeta(slate) {
  return {
    leaf: slate.leaf,
    season: slate.season,
    week: slate.week,
    games: Array.isArray(slate.games) ? slate.games.length : 0,
    source: slate.source || ""
  };
}

function resolveSlate(leaf) {
  return loadSlate(leaf || defaultSlate());
}

function predictFor(slate, query) {
  const h2h = loadH2H();
  const teamForm = loadTeamForm(slate.season);
  const all = query.all === undefined ? true : bool(query.all);
  const date = query.date || new Date().toISOString().slice(0, 10);
  const params = {
    allGames: all,
    date,
    includeMonday: bool(query.includeMonday),
    includeFinal: bool(query.includeFinal),
    h2hPerspective: query.h2hPerspective || "pick",
    wml: num(query.wml, 0.45),
    wspread: num(query.wspread, 0.35),
    wform: num(query.wform, 0.20),
    sigma: num(query.sigma, 13.5),
    hfa: num(query.hfa, 1.5),
    formScale: num(query.formScale, 9.0),
    momScale: num(query.momScale, 0.5),
    momCap: num(query.momCap, 6.0),
    momCount: Math.max(1, Math.min(10, num(query.momCount, 5))),
    noTz: bool(query.noTz)
  };
  return runPredictor(slate, h2h ? h2h.map : null, params, teamForm);
}

async function buildDashboard(slate, query) {
  const scopeAll = query.all === undefined ? true : bool(query.all);
  const pred = predictFor(slate, { ...query, all: scopeAll ? "1" : "0" });
  const usage = loadUsage(slate.season);
  const lines = loadLines(slate.leaf);
  const logs = loadLogs(slate.season);
  const weather = await loadWeather(slate);

  // Confidence labels use the model's default threshold (0.45), like the
  // desktop app; the UI's minZ only controls which rows are shown.
  const props = runProps(pred, usage, lines.map, lines.source, {
    minZ: 0.45,
    usageName: usage.leaf,
    sourceLeaf: `nfl-predictions-${scopeAll ? "all" : pred.params.date}.csv`,
    stamp: scopeAll ? "all" : pred.params.date,
    weather: weather.games
  });
  annotateStreaks(props, logs, 5);

  const perGame = Math.max(0, num(query.perGame, 4));
  const minZ = num(query.minZ, 0.45);
  const minHits = Math.max(0, Math.min(5, num(query.minHits, 0)));
  const streakOnly = bool(query.streakOnly);
  const showAll = bool(query.showAll) || bool(query.allRows);
  const sort = query.sort === "streak" ? "streak" : "edge";
  const position = positionParam(query);
  const prop = propParam(query);
  const startedGames = new Set(
    (slate.games || []).filter((g) => gameStarted(g)).map(gameLabel)
  );

  let scoped = position ? props.all.filter((r) => r.pos === position) : props.all;
  if (prop) scoped = scoped.filter((r) => r.prop === prop);
  const bookRows = scoped.filter((r) => r.src === "book");
  // Only require real book lines when the current scope actually has some; a
  // prop or position with no priced rows falls back to role-baseline estimates.
  const priced = lines.count > 0 && bookRows.length > 0;

  const games = props.games.map((g) => {
    const picks = selectGameRows(g.rows, {
      perGame, minZ, all: showAll, minHits, streakOnly, sort,
      bookOnly: priced, position, prop
    });
    const best = selectGameRows(g.rows, { perGame: 1, minZ: 0, all: false, sort, position, prop })[0] || null;
    return {
      date: g.date,
      time: g.time,
      matchup: g.matchup,
      status: g.status || "scheduled",
      started: startedGames.has(g.matchup),
      total: g.total,
      margin: g.margin,
      lean: g.lean,
      homeP: g.homeP,
      awayP: g.awayP,
      weather: g.weather,
      rows: g.rows,
      picks,
      best,
      noEdge: picks.length === 0
    };
  });

  const selected = games.flatMap((g) => g.picks);
  // When a real book-line file is loaded, headline L5 counts should describe
  // real lines, not the role-baseline estimates mixed into the same board.
  const pool = priced ? bookRows : scoped;
  const withStreak = pool.filter((r) => r.streak).length;
  const withFive = pool.filter((r) => r.l5N >= 5 && r.l5Hits === 5).length;
  const withFour = pool.filter((r) => r.l5N >= 5 && r.l5Hits >= 4).length;
  const propPlayers = new Set(scoped.map((r) => `${r.team}|${r.player}`)).size;
  const matchedPlayers = new Set(
    scoped.filter((r) => r.l5N > 0).map((r) => `${r.team}|${r.player}`)
  ).size;
  const loggedPlayers = logs && logs.players ? Object.keys(logs.players).length : 0;

  return {
    slate: slateMeta(slate),
    teams: teamIndex(slate.games),
    scope: { all: scopeAll, date: pred.params.date },
    params: {
      perGame, minZ, minHits, streakOnly, showAll, sort, position, prop,
      wml: pred.normalizedWml, wspread: pred.normalizedWspread, wform: pred.normalizedWform,
      sigma: pred.params.sigma, hfa: pred.params.hfa,
      momScale: pred.params.momScale, momCap: pred.params.momCap, momCount: pred.params.momCount
    },
    predictions: {
      rows: pred.rows,
      notes: pred.notes,
      finals: pred.finals
    },
    props: {
      games,
      selected,
      missing: props.missing,
      usage: usage.leaf,
      lines: { source: lines.source, count: lines.count },
      weather: weather.source || "open-meteo",
      weatherFetchedAt: weather.fetchedAt || "",
      weatherError: weather.error || "",
      logs: logs ? { available: true, generated: logs.generated, season: logs.season, players: loggedPlayers } : { available: false, players: 0 },
      summary: {
        games: props.games.length,
        targetGames: games.filter((g) => g.picks.length > 0).length,
        rows: scoped.length,
        selected: selected.length,
        position,
        prop,
        matchedPlayers,
        propPlayers,
        bookRows: bookRows.length,
        estRows: props.all.length - bookRows.length,
        priced,
        streaking: withStreak,
        fiveOfFive: withFive,
        fourOfFive: withFour
      }
    }
  };
}

async function handleApi(req, res, url) {
  const p = url.pathname;

  if (p === "/api/health") {
    return json(res, 200, { ok: true });
  }

  if (p === "/api/slates") {
    return json(res, 200, { slates: listSlates(), default: (() => {
      try { return defaultSlate(); } catch { return null; }
    })() });
  }

  if (p === "/api/status") {
    let slate = null;
    try { slate = resolveSlate(url.searchParams.get("slate")); } catch { /* ignore */ }
    const logs = slate ? loadLogs(slate.season) : null;
    const lines = slate ? loadLines(slate.leaf) : { count: 0, source: "role baseline" };
    const form = slate ? loadTeamForm(slate.season) : null;
    return json(res, 200, {
      dataDir: DATA_DIR,
      oddsKey: Boolean(ODDS_KEY),
      auth: Boolean(PASSWORD),
      authUser: PASSWORD ? USERNAME || "" : "",
      slate: slate ? slateMeta(slate) : null,
      logs: logs ? {
        available: true, generated: logs.generated, season: logs.season,
        players: logs.players ? Object.keys(logs.players).length : 0,
        counts: logs.counts || null
      } : { available: false, players: 0 },
      form: form ? {
        available: true, generated: form.generated, season: form.season,
        teams: form.teams ? Object.keys(form.teams).length : 0,
        games: form.counts ? form.counts.games : 0
      } : { available: false, teams: 0, games: 0 },
      lines: { source: lines.source, count: lines.count },
      weather: slate ? weatherInfo(slate) : { available: false, games: 0 }
    });
  }

  if (p === "/api/dashboard") {
    const slate = resolveSlate(url.searchParams.get("slate"));
    return json(res, 200, await buildDashboard(slate, Object.fromEntries(url.searchParams.entries())));
  }

  if (p === "/api/predict") {
    const slate = resolveSlate(url.searchParams.get("slate"));
    const pred = predictFor(slate, Object.fromEntries(url.searchParams.entries()));
    return json(res, 200, {
      slate: slateMeta(slate),
      rows: pred.rows,
      notes: pred.notes,
      finals: pred.finals,
      params: {
        wml: pred.normalizedWml, wspread: pred.normalizedWspread, wform: pred.normalizedWform,
        sigma: pred.params.sigma, hfa: pred.params.hfa,
        momScale: pred.params.momScale, momCap: pred.params.momCap, momCount: pred.params.momCount
      }
    });
  }

  if (p === "/api/refresh/logs" && req.method === "POST") {
    if (refreshing) return json(res, 409, { error: "Another refresh is already running." });
    const body = await readBody(req);
    const slate = resolveSlate(body.slate || url.searchParams.get("slate"));
    const season = num(body.season, slate.season);
    const usage = loadUsage(season);
    refreshing = "logs";
    try {
      const result = await buildLogs({ season, usage });
      return json(res, 200, {
        ok: true,
        file: result.file,
        season,
        counts: result.counts,
        seconds: result.seconds,
        missing: result.missing.slice(0, 30)
      });
    } finally {
      refreshing = null;
    }
  }

  if (p === "/api/refresh/team-form" && req.method === "POST") {
    if (refreshing) return json(res, 409, { error: "Another refresh is already running." });
    const body = await readBody(req);
    const slate = resolveSlate(body.slate || url.searchParams.get("slate"));
    const season = num(body.season, slate.season);
    refreshing = "team-form";
    try {
      const result = await buildTeamForm({ slate, season });
      return json(res, 200, { ok: true, ...result });
    } finally {
      refreshing = null;
    }
  }

  if (p === "/api/refresh/weather" && req.method === "POST") {
    if (refreshing) return json(res, 409, { error: "Another refresh is already running." });
    const body = await readBody(req);
    const slate = resolveSlate(body.slate || url.searchParams.get("slate"));
    refreshing = "weather";
    try {
      const result = await loadWeather(slate, { force: true });
      if (result.error) return json(res, 502, { error: result.error });
      return json(res, 200, {
        ok: true,
        source: result.source,
        fetchedAt: result.fetchedAt,
        games: Object.keys(result.games || {}).length,
        outdoor: result.outdoor || 0
      });
    } finally {
      refreshing = null;
    }
  }

  if (p === "/api/refresh/lines" && req.method === "POST") {
    if (refreshing) return json(res, 409, { error: "Another refresh is already running." });
    const body = await readBody(req);
    const slate = resolveSlate(body.slate || url.searchParams.get("slate"));
    const usage = loadUsage(slate.season);
    refreshing = "lines";
    try {
      const result = await fetchLines({
        slate,
        usage,
        apiKey: body.apiKey || ODDS_KEY,
        markets: body.markets,
        regions: body.regions || "us",
        bookmakers: body.bookmakers || "",
        minBooks: num(body.minBooks, 1),
        onlyGame: String(body.game || "").trim()
      });
      return json(res, 200, { ok: true, ...result });
    } finally {
      refreshing = null;
    }
  }

  if (p === "/api/refresh/game-lines" && req.method === "POST") {
    if (refreshing) return json(res, 409, { error: "Another refresh is already running." });
    const body = await readBody(req);
    const slate = resolveSlate(body.slate || url.searchParams.get("slate"));
    refreshing = "game-lines";
    try {
      const result = await refreshGameLines({ slate });
      return json(res, 200, { ok: true, ...result });
    } finally {
      refreshing = null;
    }
  }

  if (p === "/api/refresh/h2h" && req.method === "POST") {
    if (refreshing) return json(res, 409, { error: "Another refresh is already running." });
    const body = await readBody(req);
    const slate = resolveSlate(body.slate || url.searchParams.get("slate"));
    const seasons = Array.isArray(body.seasons) && body.seasons.length
      ? body.seasons.map(Number).filter(Number.isFinite)
      : [slate.season, slate.season - 1, slate.season - 2, slate.season - 3, slate.season - 4, slate.season - 5, slate.season - 6];
    refreshing = "h2h";
    try {
      const result = await buildH2H({ slate, seasons });
      return json(res, 200, { ok: true, ...result });
    } finally {
      refreshing = null;
    }
  }

  return json(res, 404, { error: "Unknown API route." });
}

function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === "/" || rel === "") rel = "/index.html";
  const file = path.join(PUBLIC, rel);
  if (!file.startsWith(PUBLIC)) { res.writeHead(403); return res.end("Forbidden"); }
  fs.stat(file, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      return res.end("Not found");
    }
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, {
      "Content-Type": MIME[ext] || "application/octet-stream",
      "Content-Length": stat.size,
      "Cache-Control": "no-cache"
    });
    fs.createReadStream(file).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

  if (!authorized(req, url)) {
    res.writeHead(401, { "WWW-Authenticate": 'Basic realm="NFL Predictor", charset="UTF-8"' });
    return res.end("Authentication required");
  }

  try {
    if (url.pathname.startsWith("/api/")) {
      return await handleApi(req, res, url);
    }
    return serveStatic(req, res, url);
  } catch (err) {
    const status = /not found|invalid|no slate|no usage|no .* (file|found)|already kicked off|no upcoming|not on this slate/i.test(err.message) ? 400 : 500;
    if (!res.headersSent) return json(res, status, { error: err.message });
    res.end();
  }
});

server.listen(PORT, HOST, () => {
  console.log(`NFL Predictor web app on http://${HOST}:${PORT}`);
  console.log(`  data: ${DATA_DIR}`);
  console.log(`  auth: ${PASSWORD ? `on (user ${USERNAME || "any"})` : "off"}`);
  console.log(`  odds: ${ODDS_KEY ? "key configured" : "no key (role-baseline lines)"}`);
});
