import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadWeather, weatherImpact } from "../lib/weather.js";
import { runProps } from "../lib/model.js";

const KC = { name: "Kansas City Chiefs", abbr: "KC" };
const CIN = { name: "Cincinnati Bengals", abbr: "CIN" };
const MIN = { name: "Minnesota Vikings", abbr: "MIN" };
const DET = { name: "Detroit Lions", abbr: "DET" };

function slateGame({ date, time, away, home, venue, neutral = false }) {
  return {
    date, timeET: time, venue, neutral, status: "scheduled", venueTz: -5,
    away: { team: away.name, abbr: away.abbr, w: 1, l: 0, t: 0, tz: -6 },
    home: { team: home.name, abbr: home.abbr, w: 1, l: 0, t: 0, tz: -5 },
    line: { spread: -3, total: 44, mlAway: -150, mlHome: 130 }
  };
}

const jsonResponse = (data) => ({
  ok: true,
  headers: { get: () => null },
  json: async () => data
});

test("weather impact is neutral indoors and shades outdoor passing", () => {
  const calm = weatherImpact({
    windMph: 5, gustMph: 8, precipProb: 0, precipIn: 0, snowIn: 0, tempF: 70
  });
  assert.equal(calm.pass, 1);
  assert.equal(calm.rush, 1);
  assert.equal(calm.severity, "none");

  const windy = weatherImpact({
    windMph: 22, gustMph: 32, precipProb: 20, precipIn: 0, snowIn: 0, tempF: 40
  });
  assert.ok(windy.pass < 0.9, `expected a real passing hit, got ${windy.pass}`);
  assert.ok(windy.rush > 1, "wind should slightly help the run game");
  assert.match(windy.label, /wind/);
  assert.equal(windy.short, "22 mph");

  const dome = weatherImpact({ indoor: true, windMph: 30, gustMph: 45, tempF: 10 });
  assert.equal(dome.pass, 1);
  assert.equal(dome.rush, 1);
  assert.equal(dome.short, "dome");
});

test("loadWeather samples kickoff, neutralizes domes and caches the result", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nfl-weather-"));
  const file = path.join(dir, "weather-test.json");
  const slate = {
    leaf: "2026-week99-test.json",
    games: [
      slateGame({ date: "2026-12-13", time: "13:00", away: KC, home: CIN, venue: "Paycor Stadium" }),
      slateGame({ date: "2026-12-13", time: "13:00", away: MIN, home: DET, venue: "Ford Field" })
    ]
  };

  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    return jsonResponse({
      hourly: {
        time: ["2026-12-13T18:00", "2026-12-13T19:00"],
        temperature_2m: [40, 39],
        wind_speed_10m: [22, 21],
        wind_gusts_10m: [32, 30],
        precipitation_probability: [20, 25],
        precipitation: [0, 0.01],
        snowfall: [0, 0],
        weather_code: [3, 61]
      }
    });
  };

  const now = Date.parse("2026-12-10T12:00:00Z");
  const result = await loadWeather(slate, { now, fetchImpl, cacheFile: file });

  assert.equal(calls.length, 1);
  assert.match(calls[0], /latitude=39\.0954/);
  assert.doesNotMatch(calls[0], /42\.34/); // Ford Field is a dome and is not fetched

  const outdoor = result.games["KC @ CIN"];
  assert.equal(outdoor.windMph, 22);
  assert.equal(outdoor.tempF, 40);
  assert.equal(outdoor.indoor, false);
  assert.ok(outdoor.impact.pass < 1);

  const dome = result.games["MIN @ DET"];
  assert.equal(dome.indoor, true);
  assert.equal(dome.impact.pass, 1);
  assert.ok(fs.existsSync(file));

  const cached = await loadWeather(slate, {
    now: now + 60_000,
    fetchImpl: async () => { throw new Error("should not fetch"); },
    cacheFile: file
  });
  assert.equal(cached.cached, true);
  assert.equal(cached.games["KC @ CIN"].windMph, 22);

  fs.rmSync(dir, { recursive: true, force: true });
});

test("weather falls back to NWS when Open-Meteo rate-limits the host", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nfl-weather-nws-"));
  const file = path.join(dir, "weather-test.json");
  const slate = {
    leaf: "2026-week99-test.json",
    games: [slateGame({ date: "2026-12-13", time: "13:00", away: KC, home: CIN, venue: "Paycor Stadium" })]
  };
  const calls = [];
  const fetchImpl = async (url) => {
    const u = String(url);
    calls.push(u);
    if (u.includes("open-meteo")) {
      return { ok: false, status: 429, json: async () => ({}) };
    }
    if (u.includes("/points/")) {
      return jsonResponse({
        properties: { forecastHourly: "https://api.weather.gov/gridpoints/ILN/1,1/forecast/hourly" }
      });
    }
    if (u.includes("/forecast/hourly")) {
      return jsonResponse({
        properties: {
          periods: [{
            startTime: "2026-12-13T13:00:00-05:00",
            endTime: "2026-12-13T14:00:00-05:00",
            temperature: 40,
            temperatureUnit: "F",
            windSpeed: "12 to 18 mph",
            windGust: "28 mph",
            probabilityOfPrecipitation: { value: 70 },
            shortForecast: "Rain"
          }]
        }
      });
    }
    throw new Error(`unexpected request: ${u}`);
  };

  const result = await loadWeather(slate, {
    now: Date.parse("2026-12-10T12:00:00Z"), fetchImpl, cacheFile: file
  });

  assert.equal(result.source, "nws");
  assert.match(result.fallbackReason, /429/);
  const game = result.games["KC @ CIN"];
  assert.equal(game.windMph, 18);
  assert.equal(game.gustMph, 28);
  assert.equal(game.precipProb, 70);
  assert.ok(game.impact.pass < 1);
  assert.ok(calls.some((u) => u.includes("open-meteo")));
  assert.ok(calls.some((u) => u.includes("api.weather.gov/points")));

  fs.rmSync(dir, { recursive: true, force: true });
});

test("weather changes the model projection, not the line", () => {
  const predictions = {
    rows: [{
      date: "2026-12-13", time: "13:00", matchup: "KC @ CIN",
      awayAbbr: "KC", homeAbbr: "CIN",
      projAway: 21, projHome: 23, expTotal: 44, status: "scheduled"
    }]
  };
  const usage = {
    teams: {
      KC: [{ name: "Patrick Mahomes", role: "QB" }],
      CIN: []
    }
  };

  const base = runProps(predictions, usage, new Map(), "test");
  const baseRow = base.all.find((r) => r.player === "Patrick Mahomes" && r.prop === "Pass yds");
  assert.ok(baseRow);

  const impact = weatherImpact({
    windMph: 25, gustMph: 35, precipProb: 10, precipIn: 0, snowIn: 0, tempF: 40
  });
  const windy = runProps(predictions, usage, new Map(), "test", {
    weather: { "KC @ CIN": { indoor: false, impact } }
  });
  const windyRow = windy.all.find((r) => r.player === "Patrick Mahomes" && r.prop === "Pass yds");
  assert.ok(windyRow);

  assert.ok(windyRow.proj < baseRow.proj, "wind should lower the passing projection");
  assert.equal(windyRow.line, baseRow.line, "the comparison line must not change");
  assert.equal(windyRow.src, "est");
  assert.match(windyRow.why, /wind/);
});
