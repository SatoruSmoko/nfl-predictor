import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fetchLines } from "../lib/odds.js";
import { refreshGameLines } from "../lib/game-lines.js";
import { parseCsv } from "../lib/data.js";

function slateGame({ date, time, away, home, spread = -3, total = 44 }) {
  return {
    date, timeET: time, status: "scheduled", neutral: false, venueTz: -5,
    away: { team: away.name, abbr: away.abbr, w: 1, l: 0, t: 0, tz: -5 },
    home: { team: home.name, abbr: home.abbr, w: 1, l: 0, t: 0, tz: -5 },
    line: { spread, total, mlAway: -150, mlHome: 130 }
  };
}

const jsonResponse = (data) => ({
  ok: true,
  headers: { get: () => null },
  json: async () => data
});

const KC = { name: "Kansas City Chiefs", abbr: "KC" };
const CIN = { name: "Cincinnati Bengals", abbr: "CIN" };
const LAC = { name: "Los Angeles Chargers", abbr: "LAC" };
const LV = { name: "Las Vegas Raiders", abbr: "LV" };

// Sunday 2026-12-13; 13:00 ET = 18:00Z, so at 18:30Z the early game is live.
const NOW = Date.parse("2026-12-13T18:30:00Z");

test("prop refresh never queries a game that already kicked off", async () => {
  const slate = {
    games: [
      slateGame({ date: "2026-12-13", time: "13:00", away: KC, home: CIN }),
      slateGame({ date: "2026-12-13", time: "16:05", away: LAC, home: LV })
    ]
  };
  const usage = {
    teams: {
      KC: [{ name: "Patrick Mahomes", role: "QB" }],
      CIN: [{ name: "Joe Burrow", role: "QB" }],
      LAC: [{ name: "Justin Herbert", role: "QB" }],
      LV: [{ name: "Geno Smith", role: "QB" }]
    }
  };

  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    calls.push(u);
    if (u.includes("/events?")) {
      return jsonResponse([
        { id: "started", commence_time: "2026-12-13T18:00:00Z", away_team: KC.name, home_team: CIN.name },
        { id: "upcoming", commence_time: "2026-12-13T21:05:00Z", away_team: LAC.name, home_team: LV.name }
      ]);
    }
    if (u.includes("/events/")) {
      return jsonResponse({ bookmakers: [] });
    }
    throw new Error(`unexpected request: ${u}`);
  };

  try {
    // No bookmakers means no props, but the request pattern is what matters.
    await assert.rejects(
      () => fetchLines({ slate, usage, apiKey: "test", now: NOW }),
      /No prop lines returned/
    );
  } finally {
    globalThis.fetch = original;
  }

  assert.equal(calls.filter((u) => u.includes("/events/started/odds")).length, 0);
  assert.equal(calls.filter((u) => u.includes("/events/upcoming/odds")).length, 1);
});

test("prop refresh includes a Monday night game that kicks off after midnight UTC", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nfl-props-mnf-"));
  const file = path.join(dir, "props-lines-2026-week15.csv");
  const slate = {
    season: 2026, week: 15,
    games: [
      slateGame({ date: "2026-12-14", time: "20:15", away: KC, home: CIN })
    ]
  };
  const usage = {
    teams: {
      KC: [{ name: "Patrick Mahomes", role: "QB" }],
      CIN: [{ name: "Joe Burrow", role: "QB" }]
    }
  };
  const now = Date.parse("2026-12-14T12:00:00Z"); // Monday morning ET
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes("/events?")) {
      return jsonResponse([
        { id: "mnf", commence_time: "2026-12-15T01:15:00Z", away_team: KC.name, home_team: CIN.name }
      ]);
    }
    if (u.includes("/events/mnf/odds")) {
      return jsonResponse({
        bookmakers: [{
          key: "draftkings",
          markets: [{ key: "player_pass_yds", outcomes: [{ description: "Patrick Mahomes", point: 250.5 }] }]
        }]
      });
    }
    throw new Error(`unexpected request: ${u}`);
  };

  let result;
  try {
    result = await fetchLines({
      slate, usage, apiKey: "test", now, markets: ["Pass yds"], outFile: file
    });
  } finally {
    globalThis.fetch = original;
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.equal(result.events, 1);
  assert.equal(result.rows, 1);
  assert.equal(result.skippedStarted.length, 0);
});

test("prop refresh refuses a slate whose games all kicked off", async () => {
  const slate = {
    games: [slateGame({ date: "2026-12-13", time: "13:00", away: KC, home: CIN })]
  };
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => { calls.push(String(url)); throw new Error("should not fetch"); };

  try {
    await assert.rejects(
      () => fetchLines({ slate, usage: { teams: {} }, apiKey: "test", now: NOW }),
      /already kicked off/
    );
  } finally {
    globalThis.fetch = original;
  }
  assert.equal(calls.length, 0);
});

test("single-game prop refresh replaces only that game's rows", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nfl-props-game-"));
  const file = path.join(dir, "props-lines-2026-week14.csv");
  fs.writeFileSync(file, [
    "Player,Prop,Line,Books,Min,Max,Team,Market",
    "Patrick Mahomes,Pass yds,260,2,259,261,KC,player_pass_yds",
    "Old Charger,Rush yds,10,2,9.5,10.5,LAC,player_rush_yds"
  ].join("\r\n") + "\r\n", "utf8");

  const slate = {
    season: 2026, week: 14,
    games: [
      slateGame({ date: "2026-12-13", time: "13:00", away: KC, home: CIN }),
      slateGame({ date: "2026-12-13", time: "16:05", away: LAC, home: LV })
    ]
  };
  const usage = {
    teams: {
      KC: [{ name: "Patrick Mahomes", role: "QB" }],
      CIN: [{ name: "Joe Burrow", role: "QB" }],
      LAC: [{ name: "Justin Herbert", role: "QB" }],
      LV: [{ name: "Geno Smith", role: "QB" }]
    }
  };

  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    calls.push(u);
    if (u.includes("/events?")) {
      return jsonResponse([
        { id: "started", commence_time: "2026-12-13T18:00:00Z", away_team: KC.name, home_team: CIN.name },
        { id: "upcoming", commence_time: "2026-12-13T21:05:00Z", away_team: LAC.name, home_team: LV.name }
      ]);
    }
    if (u.includes("/events/upcoming/odds")) {
      return jsonResponse({
        bookmakers: [{
          key: "draftkings",
          markets: [{
            key: "player_rush_yds",
            outcomes: [{ description: "Justin Herbert", point: 24.5 }]
          }]
        }]
      });
    }
    throw new Error(`unexpected request: ${u}`);
  };

  let result;
  try {
    result = await fetchLines({
      slate, usage, apiKey: "test", now: NOW,
      onlyGame: "LAC @ LV", markets: ["Rush yds"], outFile: file
    });
  } finally {
    globalThis.fetch = original;
  }

  assert.equal(result.game, "LAC @ LV");
  assert.equal(result.rows, 1);
  assert.equal(result.events, 1);
  assert.equal(calls.filter((u) => u.includes("/events/started/odds")).length, 0);

  const rows = parseCsv(fs.readFileSync(file, "utf8"));
  const header = rows[0].map((h) => h.toLowerCase());
  const iTeam = header.indexOf("team");
  const iPlayer = header.indexOf("player");
  const names = rows.slice(1).map((r) => `${r[iTeam]}:${r[iPlayer]}`).sort();
  assert.deepEqual(names, ["KC:Patrick Mahomes", "LAC:Justin Herbert"]);

  fs.rmSync(dir, { recursive: true, force: true });
});

test("single-game prop refresh refuses a game that already kicked off", async () => {
  const slate = {
    games: [slateGame({ date: "2026-12-13", time: "13:00", away: KC, home: CIN })]
  };
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => { calls.push(String(url)); throw new Error("should not fetch"); };

  try {
    await assert.rejects(
      () => fetchLines({
        slate, usage: { teams: {} }, apiKey: "test", now: NOW, onlyGame: "KC @ CIN"
      }),
      /already kicked off/
    );
  } finally {
    globalThis.fetch = original;
  }
  assert.equal(calls.length, 0);
});

function espnEvent(away, home, spread, iso) {
  return {
    date: iso,
    competitions: [{
      competitors: [
        { homeAway: "away", team: { abbreviation: away.abbr, displayName: away.name }, records: [{ summary: "1-0" }], score: "0" },
        { homeAway: "home", team: { abbreviation: home.abbr, displayName: home.name }, records: [{ summary: "1-0" }], score: "0" }
      ],
      status: { type: { name: "STATUS_SCHEDULED" } },
      venue: { fullName: "Test Field" },
      odds: [{
        provider: { name: "ESPN BET" },
        spread,
        overUnder: 47.5,
        moneyline: { home: { close: { odds: "-120" } }, away: { close: { odds: "+100" } } }
      }]
    }]
  };
}

test("game-line refresh leaves started games untouched", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nfl-game-lines-"));
  const file = path.join(dir, "2026-week14.json");
  const started = slateGame({ date: "2026-12-13", time: "13:00", away: KC, home: CIN, spread: -3 });
  const upcoming = slateGame({ date: "2026-12-13", time: "16:05", away: LAC, home: LV, spread: -2 });

  const slate = {
    season: 2026, week: 14, source: "test",
    games: [started, upcoming],
    path: file, leaf: path.basename(file)
  };
  fs.writeFileSync(file, JSON.stringify({ season: 2026, week: 14, games: [started, upcoming] }, null, 2));

  const original = globalThis.fetch;
  globalThis.fetch = async () => jsonResponse({
    events: [
      espnEvent(KC, CIN, -7, "2026-12-13T18:00:00Z"),
      espnEvent(LAC, LV, -4.5, "2026-12-13T21:05:00Z")
    ]
  });

  let result;
  try {
    result = await refreshGameLines({ slate, now: NOW });
  } finally {
    globalThis.fetch = original;
  }

  const written = JSON.parse(fs.readFileSync(file, "utf8"));
  const startedAfter = written.games.find((g) => g.home.abbr === "CIN");
  const upcomingAfter = written.games.find((g) => g.home.abbr === "LV");

  assert.equal(result.updated, 1);
  assert.deepEqual(result.skippedStarted, ["KC @ CIN"]);
  assert.equal(startedAfter.line.spread, -3, "started game keeps its pregame line");
  assert.equal(upcomingAfter.line.spread, -4.5, "upcoming game gets the fresh line");
  assert.equal(upcomingAfter.line.total, 47.5);

  fs.rmSync(dir, { recursive: true, force: true });
});

test("game-line refresh keeps the line when ESPN has no full odds", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nfl-game-lines-"));
  const file = path.join(dir, "2026-week14.json");
  const upcoming = slateGame({ date: "2026-12-13", time: "16:05", away: LAC, home: LV, spread: -2.5 });
  upcoming.line.total = 45.5;

  const slate = {
    season: 2026, week: 14, source: "test",
    games: [upcoming],
    path: file, leaf: path.basename(file)
  };
  fs.writeFileSync(file, JSON.stringify({ season: 2026, week: 14, games: [upcoming] }, null, 2));

  const event = espnEvent(LAC, LV, -4.5, "2026-12-13T21:05:00Z");
  delete event.competitions[0].odds;

  const original = globalThis.fetch;
  globalThis.fetch = async () => jsonResponse({ events: [event] });

  let result;
  try {
    result = await refreshGameLines({ slate, now: NOW });
  } finally {
    globalThis.fetch = original;
  }

  const written = JSON.parse(fs.readFileSync(file, "utf8"));
  const after = written.games[0];
  assert.equal(result.updated, 0);
  assert.deepEqual(result.unpriced, ["LAC @ LV"]);
  assert.equal(after.line.spread, -2.5, "existing spread is kept");
  assert.equal(after.line.total, 45.5, "existing total is kept");

  fs.rmSync(dir, { recursive: true, force: true });
});
