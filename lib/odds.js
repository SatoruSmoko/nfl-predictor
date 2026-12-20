// Optional: pull player prop lines from The Odds API into
// data/props-lines-<slate>.csv, matching the CSV the CLI already uses.
import fs from "node:fs";
import path from "node:path";
import { linesPath, parseCsv } from "./data.js";
import { foldName, firstNameKey, lastNameKey } from "./model.js";
import { gameLabel, gameStarted, etToday } from "./schedule.js";

const BASE = "https://api.the-odds-api.com/v4";
const SPORT = "americanfootball_nfl";

export const MARKET_MAP = {
  "Pass yds": "player_pass_yds",
  "Pass TD": "player_pass_tds",
  "INT": "player_pass_interceptions",
  "Rush yds": "player_rush_yds",
  "Carries": "player_rush_attempts",
  "Rec": "player_receptions",
  "Rec yds": "player_reception_yds",
  "Rush TD": "player_rush_tds",
  "Rec TD": "player_reception_tds"
};

const API_TO_PROP = Object.fromEntries(Object.entries(MARKET_MAP).map(([p, a]) => [a, p]));
const LINE_HEADER = ["Player", "Prop", "Line", "Books", "Min", "Max", "Team", "Market"];
const MARKET_ORDER = Object.keys(MARKET_MAP);

function normalizeGameKey(value) {
  return String(value || "").toUpperCase().replace(/\s*@\s*/g, "@").trim();
}

function sortLineRows(rows) {
  return [...rows].sort((a, b) =>
    String(a.Team || "").localeCompare(String(b.Team || "")) ||
    String(a.Player || "").localeCompare(String(b.Player || "")) ||
    MARKET_ORDER.indexOf(a.Prop) - MARKET_ORDER.indexOf(b.Prop));
}

/**
 * Merge freshly fetched rows for one game into the existing props CSV.
 * Rows for the two teams in that game are replaced; every other game's rows
 * are kept untouched (so a single-game refresh never wipes the rest of slate).
 */
export function mergeGameRows(existingCsv, newRows, teams) {
  const wanted = new Set(
    (teams || []).map((t) => String(t || "").trim().toUpperCase()).filter(Boolean)
  );
  const keep = [];
  const text = String(existingCsv || "").replace(/^\uFEFF/, "");
  if (text.trim()) {
    const rows = parseCsv(text);
    if (rows.length > 1) {
      const header = (rows[0] || []).map((h) => h.trim());
      const index = new Map(header.map((h, i) => [h.toLowerCase(), i]));
      const teamCol = index.get("team");
      for (let i = 1; i < rows.length; i++) {
        const cells = rows[i] || [];
        const team = teamCol === undefined ? "" : String(cells[teamCol] || "").trim().toUpperCase();
        if (wanted.has(team)) continue;
        const obj = {};
        for (const h of LINE_HEADER) {
          const col = index.get(h.toLowerCase());
          obj[h] = col === undefined ? "" : (cells[col] || "");
        }
        if (obj.Player || obj.Prop || obj.Line) keep.push(obj);
      }
    }
  }
  return [...keep, ...newRows];
}

function teamKey(name) {
  if (!name) return "";
  const s = String(name).replace(/[^A-Za-z0-9 ]/g, " ").trim();
  if (!s) return "";
  const parts = s.split(/\s+/);
  return parts[parts.length - 1].toLowerCase();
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

function formatLine(v) {
  return Number(v).toFixed(2).replace(/\.?0+$/, "");
}

function csvCell(v) {
  const s = v == null ? "" : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function median(values) {
  const s = [...values].sort((a, b) => a - b);
  const half = Math.floor(s.length / 2);
  return s.length % 2 ? s[half] : (s[half - 1] + s[half]) / 2;
}

async function getJson(url, label) {
  const res = await fetch(url, {
    headers: { "User-Agent": "NFL-Predictor-Web/1.0", Accept: "application/json" },
    signal: AbortSignal.timeout(60000)
  });
  const quota = {
    remaining: res.headers.get("x-requests-remaining"),
    usedLast: res.headers.get("x-requests-last"),
    usedTotal: res.headers.get("x-requests-used")
  };
  if (!res.ok) {
    const detail = (await res.text().catch(() => "")).slice(0, 300);
    throw new Error(`${label} failed (HTTP ${res.status}): ${detail}`);
  }
  return { data: await res.json(), quota };
}

/**
 * @param {object} opts
 * @param {object} opts.slate
 * @param {object} opts.usage
 * @param {string} opts.apiKey
 * @param {string[]} [opts.markets]
 * @param {string} [opts.regions]
 * @param {string} [opts.bookmakers]
 * @param {number} [opts.minBooks]
 * @param {number} [opts.now] epoch ms used to skip games that already started
 * @param {string} [opts.onlyGame] "AWAY @ HOME" to price one game only
 * @param {string} [opts.outFile] optional CSV path (tests); defaults to data/
 * @param {(msg:string, done?:number, total?:number)=>void} [opts.onProgress]
 */
export async function fetchLines({
  slate, usage, apiKey, markets, regions = "us", bookmakers = "", minBooks = 1,
  now = Date.now(), onlyGame = "", outFile: outFileOpt = "", onProgress
}) {
  if (!apiKey) throw new Error("No Odds API key. Set ODDS_API_KEY on the server or paste a key in the Tools tab.");
  if (!slate || !Array.isArray(slate.games)) throw new Error("Slate has no games.");
  if (!usage || !usage.teams) throw new Error("Usage file has no teams block.");

  const propList = markets && markets.length ? markets : Object.keys(MARKET_MAP);
  const apiMarkets = propList.map((p) => {
    if (!MARKET_MAP[p]) throw new Error(`Unknown market '${p}'.`);
    return MARKET_MAP[p];
  });
  const marketList = apiMarkets.join(",");
  const log = (msg, done, total) => { if (onProgress) onProgress(msg, done, total); };

  const onlyKey = normalizeGameKey(onlyGame);
  const target = onlyKey
    ? slate.games.find((g) => normalizeGameKey(gameLabel(g)) === onlyKey)
    : null;
  if (onlyKey && !target) throw new Error(`Game ${onlyGame} is not on this slate.`);

  const abbrToTeamKey = {};
  const wantedPairs = new Set();
  const slateDays = new Set();
  const startedGames = [];
  const upcoming = [];

  // Map every slate abbreviation so a single-game refresh can still resolve
  // players on both teams.
  for (const g of slate.games) {
    for (const t of [g.away, g.home]) {
      if (!t) continue;
      abbrToTeamKey[t.abbr] = teamKey(t.team);
    }
  }

  // Only unplayed games are priced. A game that has kicked off keeps whatever
  // lines it already has and never consumes quota again.
  const toPrice = target ? [target] : slate.games;
  for (const g of toPrice) {
    if (gameStarted(g, now)) {
      startedGames.push(gameLabel(g));
      continue;
    }
    upcoming.push(g);
    const ak = teamKey(g.away && g.away.team);
    const hk = teamKey(g.home && g.home.team);
    if (ak && hk) {
      wantedPairs.add(`${ak}|${hk}`);
      wantedPairs.add(`${hk}|${ak}`);
    }
    if (g.date) slateDays.add(String(g.date).slice(0, 10));
  }

  if (target && upcoming.length === 0) {
    throw new Error(`${gameLabel(target)} has already kicked off; props were not refreshed.`);
  }
  if (upcoming.length === 0) {
    throw new Error(`All ${slate.games.length} game(s) on this slate have already kicked off; prop lines were not refreshed.`);
  }

  // roster (from usage) with team keys
  const roster = [];
  for (const [abbr, players] of Object.entries(usage.teams)) {
    for (const p of players || []) {
      if (!p || !p.name) continue;
      roster.push({
        name: p.name,
        role: p.role,
        abbr,
        teamKey: abbrToTeamKey[abbr] || "",
        key: foldName(p.name),
        lastKey: lastNameKey(p.name)
      });
    }
  }

  function resolveName(name, teamKeys) {
    const key = foldName(name);
    if (!key) return null;
    const exact = roster.filter((r) => r.key === key && teamKeys.includes(r.teamKey));
    if (exact.length === 1) return exact[0];
    const last = lastNameKey(name);
    const first = firstNameKey(name);
    if (!last) return null;
    const candidates = roster.filter((r) =>
      r.lastKey === last && teamKeys.includes(r.teamKey) && firstNameMatch(first, r.name));
    return candidates.length === 1 ? candidates[0] : null;
  }

  log("Listing NFL events...");
  const eventsRes = await getJson(`${BASE}/sports/${SPORT}/events?apiKey=${encodeURIComponent(apiKey)}`, "events request");
  let quota = eventsRes.quota;

  const matched = [];
  const liveEvents = [];
  for (const e of Array.isArray(eventsRes.data) ? eventsRes.data : []) {
    const ak = teamKey(e.away_team);
    const hk = teamKey(e.home_team);
    if (!wantedPairs.has(`${ak}|${hk}`)) continue;

    if (e.commence_time) {
      const when = new Date(e.commence_time);
      if (!Number.isNaN(when.getTime())) {
        // The feed can lag a kickoff; never price a game that already started.
        if (when.getTime() <= now) {
          liveEvents.push(`${ak.toUpperCase()} @ ${hk.toUpperCase()}`);
          continue;
        }
        // Compare the kickoff's Eastern calendar date with the slate dates:
        // Sunday/Monday night games kick off after midnight UTC, so a UTC-day
        // check would drop them (especially the Monday night game).
        if (!slateDays.has(etToday(when.getTime()))) continue;
      }
    }
    matched.push(e);
  }

  if (matched.length === 0) {
    if (target) {
      throw new Error(`No upcoming event found for ${gameLabel(target)} in the odds feed yet. Books usually post props a few days before kickoff.`);
    }
    if (liveEvents.length > 0) {
      throw new Error(`No unstarted games to price: ${liveEvents.join(", ")} already kicked off. Prop lines were not refreshed.`);
    }
    throw new Error("No upcoming slate games are listed by the odds feed yet. Books usually post props a few days before kickoff.");
  }

  const buckets = new Map();
  let requests = 0;
  let failed = 0;

  for (let i = 0; i < matched.length; i++) {
    const e = matched[i];
    const label = `${e.away_team} @ ${e.home_team}`;
    const query = `markets=${encodeURIComponent(marketList)}&oddsFormat=american` +
      (bookmakers ? `&bookmakers=${encodeURIComponent(bookmakers)}` : `&regions=${encodeURIComponent(regions)}`);
    try {
      const { data: doc, quota: q } = await getJson(
        `${BASE}/sports/${SPORT}/events/${e.id}/odds?${query}&apiKey=${encodeURIComponent(apiKey)}`,
        label);
      requests++;
      quota = q;
      const teamKeys = [teamKey(e.home_team), teamKey(e.away_team)];
      for (const book of doc.bookmakers || []) {
        for (const mkt of book.markets || []) {
          const prop = API_TO_PROP[mkt.key];
          if (!prop) continue;
          for (const o of mkt.outcomes || []) {
            if (!o || !o.description || o.point === undefined || o.point === null) continue;
            const pk = foldName(o.description);
            if (!pk) continue;
            const bucket = `${e.id}|${pk}|${prop}`;
            if (!buckets.has(bucket)) {
              buckets.set(bucket, { name: o.description, prop, point: [], teamKeys, eventId: e.id });
            }
            buckets.get(bucket).point.push({ value: Number(o.point), book: book.key });
          }
        }
      }
      log(`Pricing ${label}`, i + 1, matched.length);
    } catch (err) {
      failed++;
      log(`${label}: ${err.message}`);
    }
  }

  const rows = [];
  let lowBooks = 0;
  const unmatched = new Map();

  for (const b of buckets.values()) {
    if (b.point.length < minBooks) { lowBooks++; continue; }
    const values = b.point.map((x) => x.value).filter(Number.isFinite);
    if (!values.length) continue;
    const med = median(values);
    const counts = new Map();
    for (const v of values) counts.set(v, (counts.get(v) || 0) + 1);
    let chosen = null;
    let chosenCount = -1;
    for (const v of [...counts.keys()].sort((a, b2) => a - b2)) {
      const c = counts.get(v);
      if (c > chosenCount || (c === chosenCount && Math.abs(v - med) < Math.abs(chosen - med))) {
        chosen = v;
        chosenCount = c;
      }
    }
    const books = b.point.filter((x) => x.value === chosen).map((x) => x.book);
    const resolved = resolveName(b.name, b.teamKeys);
    if (!resolved) { unmatched.set(b.name, b.prop); continue; }

    rows.push({
      Player: resolved.name,
      Prop: b.prop,
      Line: formatLine(chosen),
      Books: new Set(books).size,
      Min: formatLine(Math.min(...values)),
      Max: formatLine(Math.max(...values)),
      Team: resolved.abbr,
      Market: MARKET_MAP[b.prop]
    });
  }

  // one row per player/prop, keeping the best-supported line
  const unique = new Map();
  for (const r of rows) {
    const k = `${r.Player}|${r.Prop}`;
    const cur = unique.get(k);
    if (!cur || r.Books > cur.Books) unique.set(k, r);
  }

  if (unique.size === 0) {
    throw new Error(`No prop lines returned (${buckets.size} player/market pairs seen, none matched the roster).`);
  }

  const newRows = [...unique.values()];
  const outFile = outFileOpt || linesPath(slate.leaf || "slate");
  fs.mkdirSync(path.dirname(outFile), { recursive: true });

  let allRows = newRows;
  if (target) {
    let existing = "";
    try { existing = fs.readFileSync(outFile, "utf8"); } catch { /* first fetch */ }
    allRows = mergeGameRows(existing, newRows, [target.away.abbr, target.home.abbr]);
  }
  const sorted = sortLineRows(allRows);

  const lines = [LINE_HEADER.join(",")];
  for (const r of sorted) lines.push(LINE_HEADER.map((h) => csvCell(r[h])).join(","));
  fs.writeFileSync(outFile, lines.join("\r\n") + "\r\n", "utf8");

  return {
    file: outFile,
    game: target ? gameLabel(target) : "",
    rows: newRows.length,
    totalRows: sorted.length,
    events: matched.length,
    upcoming: upcoming.length,
    skippedStarted: startedGames,
    skippedLiveEvents: liveEvents,
    at: new Date(now).toISOString(),
    requests,
    failed,
    lowBooks,
    unmatched: [...unmatched.keys()],
    quota,
    markets: propList.length
  };
}
