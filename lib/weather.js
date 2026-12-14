// Free, keyless game-day weather from Open-Meteo. The model uses this to shade
// its own projections only: book lines in props-lines-*.csv are never changed.
//
// Open-Meteo is free for non-commercial use and needs no API key:
//   https://open-meteo.com/en/docs
// We request one hourly forecast for every outdoor venue in a single call and
// cache the result for a few hours so dashboard reloads do not hit the API.
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR } from "./data.js";
import { gameKickoff, gameLabel } from "./schedule.js";

const API = "https://api.open-meteo.com/v1/forecast";
const NWS_API = "https://api.weather.gov";
const NWS_HEADERS = {
  "User-Agent": "nfl-predictor (https://github.com/SatoruSmoko/nfl-predictor)",
  Accept: "application/geo+json"
};
const NWS_CONCURRENCY = 4;
const CACHE_TTL_MS = 3 * 60 * 60 * 1000;
const FORECAST_DAYS = 16;
const HOUR = 60 * 60 * 1000;

// Stadium coordinates are approximate (weather grid cells are kilometres wide).
// Retractable roofs are treated as neutral because free sources do not expose
// whether the roof is open on game day; a wrong "windy" read is worse than none.
export const VENUES = {
  ARI: { venue: "State Farm Stadium", lat: 33.5276, lon: -112.2626, roof: "retractable" },
  ATL: { venue: "Mercedes-Benz Stadium", lat: 33.7554, lon: -84.4010, roof: "retractable" },
  BAL: { venue: "M&T Bank Stadium", lat: 39.2780, lon: -76.6227, roof: "open" },
  BUF: { venue: "Highmark Stadium", lat: 42.7738, lon: -78.7870, roof: "open" },
  CAR: { venue: "Bank of America Stadium", lat: 35.2258, lon: -80.8528, roof: "open" },
  CHI: { venue: "Soldier Field", lat: 41.8623, lon: -87.6167, roof: "open" },
  CIN: { venue: "Paycor Stadium", lat: 39.0954, lon: -84.5160, roof: "open" },
  CLE: { venue: "Huntington Bank Field", lat: 41.5061, lon: -81.6995, roof: "open" },
  DAL: { venue: "AT&T Stadium", lat: 32.7473, lon: -97.0945, roof: "retractable" },
  DEN: { venue: "Empower Field at Mile High", lat: 39.7439, lon: -105.0201, roof: "open" },
  DET: { venue: "Ford Field", lat: 42.3400, lon: -83.0456, roof: "dome" },
  GB: { venue: "Lambeau Field", lat: 44.5013, lon: -88.0622, roof: "open" },
  HOU: { venue: "NRG Stadium", lat: 29.6847, lon: -95.4107, roof: "retractable" },
  IND: { venue: "Lucas Oil Stadium", lat: 39.7601, lon: -86.1639, roof: "retractable" },
  JAX: { venue: "EverBank Stadium", lat: 30.3240, lon: -81.6373, roof: "open" },
  KC: { venue: "GEHA Field at Arrowhead Stadium", lat: 39.0489, lon: -94.4839, roof: "open" },
  LAC: { venue: "SoFi Stadium", lat: 33.9535, lon: -118.3392, roof: "dome" },
  LAR: { venue: "SoFi Stadium", lat: 33.9535, lon: -118.3392, roof: "dome" },
  LV: { venue: "Allegiant Stadium", lat: 36.0908, lon: -115.1830, roof: "dome" },
  MIA: { venue: "Hard Rock Stadium", lat: 25.9580, lon: -80.2389, roof: "open" },
  MIN: { venue: "U.S. Bank Stadium", lat: 44.9738, lon: -93.2575, roof: "dome" },
  NE: { venue: "Gillette Stadium", lat: 42.0909, lon: -71.2643, roof: "open" },
  NO: { venue: "Caesars Superdome", lat: 29.9511, lon: -90.0812, roof: "dome" },
  NYG: { venue: "MetLife Stadium", lat: 40.8135, lon: -74.0745, roof: "open" },
  NYJ: { venue: "MetLife Stadium", lat: 40.8135, lon: -74.0745, roof: "open" },
  PHI: { venue: "Lincoln Financial Field", lat: 39.9008, lon: -75.1675, roof: "open" },
  PIT: { venue: "Acrisure Stadium", lat: 40.4468, lon: -80.0158, roof: "open" },
  SEA: { venue: "Lumen Field", lat: 47.5952, lon: -122.3316, roof: "open" },
  SF: { venue: "Levi's Stadium", lat: 37.4030, lon: -121.9698, roof: "open" },
  TB: { venue: "Raymond James Stadium", lat: 27.9759, lon: -82.5033, roof: "open" },
  TEN: { venue: "Nissan Stadium", lat: 36.1665, lon: -86.7713, roof: "open" },
  WAS: { venue: "Northwest Stadium", lat: 38.9077, lon: -76.8645, roof: "open" }
};

// Neutral-site games are matched by venue name instead of home team.
const NEUTRAL_VENUES = {
  "estadio azteca": { venue: "Estadio Azteca", lat: 19.3029, lon: -99.1505, roof: "open" },
  "arena corinthians": { venue: "Arena Corinthians", lat: -23.5453, lon: -46.4747, roof: "open" },
  "tottenham hotspur stadium": { venue: "Tottenham Hotspur Stadium", lat: 51.6043, lon: -0.0665, roof: "open" },
  "wembley stadium": { venue: "Wembley Stadium", lat: 51.5560, lon: -0.2796, roof: "open" },
  "santiago bernabeu": { venue: "Santiago Bernabéu", lat: 40.4531, lon: -3.6883, roof: "retractable" },
  "aviva stadium": { venue: "Aviva Stadium", lat: 53.3350, lon: -6.2283, roof: "open" },
  "melbourne cricket ground": { venue: "Melbourne Cricket Ground", lat: -37.8200, lon: 144.9833, roof: "open" }
};

const NEUTRAL_ROOFS = new Set(["dome", "retractable"]);

function round(value, digits = 0) {
  const p = 10 ** digits;
  return Math.round(value * p) / p;
}

function cachePath(slateLeaf) {
  const base = String(slateLeaf || "slate").replace(/\.json$/i, "");
  return path.join(DATA_DIR, `weather-${base}.json`);
}

function venueFor(game) {
  if (!game) return null;
  if (game.neutral) {
    const byName = NEUTRAL_VENUES[String(game.venue || "").trim().toLowerCase()];
    if (byName) return byName;
    return null;
  }
  const home = game.home && game.home.abbr;
  if (home && VENUES[home]) return VENUES[home];
  return NEUTRAL_VENUES[String(game.venue || "").trim().toLowerCase()] || null;
}

/**
 * Turn a raw weather reading into modest multipliers for the model.
 * A dome/closed roof is neutral. Bad weather lowers passing volume and gives a
 * small boost to the run game; mild weather stays at 1.0.
 */
export function weatherImpact(w) {
  if (!w) return { pass: 1, rush: 1, label: "", short: "", severity: "none", bits: [] };
  if (w.indoor) {
    return { pass: 1, rush: 1, label: "indoor", short: "dome", severity: "none", bits: [] };
  }

  const wind = Number(w.windMph) || 0;
  const gust = Number(w.gustMph) || 0;
  const effWind = Math.max(wind, gust * 0.75);
  const precipProb = Number(w.precipProb) || 0;
  const precip = Number(w.precipIn) || 0;
  const snow = Number(w.snowIn) || 0;
  const temp = Number(w.tempF);
  const bits = [];
  let pass = 1;
  let rush = 1;

  if (effWind >= 25) {
    pass *= 0.88;
    rush *= 1.05;
    bits.push(`wind ${round(wind)} mph`);
  } else if (effWind >= 18) {
    pass *= 0.93;
    rush *= 1.03;
    bits.push(`wind ${round(wind)} mph`);
  } else if (effWind >= 12) {
    pass *= 0.97;
    rush *= 1.01;
    bits.push(`wind ${round(wind)} mph`);
  }

  if (gust >= 30) {
    pass *= 0.95;
    bits.push(`gusts ${round(gust)} mph`);
  }

  if (precipProb >= 60 || precip >= 0.08) {
    pass *= 0.96;
    rush *= 1.02;
    bits.push(`${round(precipProb)}% rain`);
  }

  if (snow >= 0.1) {
    pass *= 0.94;
    rush *= 1.02;
    bits.push("snow");
  }

  if (Number.isFinite(temp) && temp <= 25) {
    pass *= 0.97;
    bits.push(`${round(temp)}°F`);
  } else if (Number.isFinite(temp) && temp >= 92) {
    pass *= 0.98;
    bits.push(`${round(temp)}°F heat`);
  }

  pass = Math.min(1, Math.max(0.78, pass));
  rush = Math.min(1.10, Math.max(1, rush));

  const severity = pass <= 0.90 ? "high" : pass <= 0.97 ? "moderate" : pass < 0.999 ? "mild" : "none";
  const short = wind >= 12 ? `${round(wind)} mph`
    : gust >= 16 ? `${round(gust)} mph gust`
      : snow >= 0.1 ? "snow"
        : precipProb >= 50 ? `${round(precipProb)}% rain`
          : Number.isFinite(temp) && temp <= 25 ? `${round(temp)}°F`
            : Number.isFinite(temp) && temp >= 92 ? "heat"
              : "";

  return {
    pass,
    rush,
    label: bits.length ? bits.slice(0, 3).join(" · ") : "calm",
    short,
    severity,
    bits
  };
}

function decorate(raw) {
  if (!raw) return null;
  const indoor = Boolean(raw.indoor) || NEUTRAL_ROOFS.has(raw.roof);
  const base = { ...raw, indoor };
  return { ...base, impact: weatherImpact(base) };
}

function readCache(file) {
  try {
    const doc = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!doc || typeof doc !== "object" || !doc.games) return null;
    return doc;
  } catch {
    return null;
  }
}

function writeCache(file, doc) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(doc, null, 2), "utf8");
  } catch {
    // A read-only data dir should not break the dashboard.
  }
}

function buildUrl(venues) {
  const params = new URLSearchParams({
    latitude: venues.map((v) => v.lat).join(","),
    longitude: venues.map((v) => v.lon).join(","),
    hourly: "temperature_2m,precipitation_probability,precipitation,snowfall,wind_speed_10m,wind_gusts_10m,weather_code",
    forecast_days: String(FORECAST_DAYS),
    timezone: "UTC",
    temperature_unit: "fahrenheit",
    wind_speed_unit: "mph",
    precipitation_unit: "inch"
  });
  return `${API}?${params.toString()}`;
}

function sampleKickoff(hourly, kickoff) {
  if (!hourly || !Array.isArray(hourly.time) || hourly.time.length === 0) return null;
  let best = -1;
  let bestDiff = Infinity;
  for (let i = 0; i < hourly.time.length; i++) {
    const t = Date.parse(`${hourly.time[i]}Z`);
    if (!Number.isFinite(t)) continue;
    const diff = Math.abs(t - kickoff);
    if (diff < bestDiff) {
      best = i;
      bestDiff = diff;
    }
  }
  if (best < 0 || bestDiff > 3 * HOUR) return null;
  const at = (key) => {
    const arr = hourly[key];
    const value = Array.isArray(arr) ? Number(arr[best]) : NaN;
    return Number.isFinite(value) ? value : null;
  };
  return {
    at: new Date(kickoff).toISOString(),
    tempF: at("temperature_2m"),
    windMph: at("wind_speed_10m"),
    gustMph: at("wind_gusts_10m"),
    precipProb: at("precipitation_probability"),
    precipIn: at("precipitation"),
    snowIn: at("snowfall"),
    code: at("weather_code")
  };
}

async function fetchJson(url, fetchImpl, headers = null) {
  const options = { signal: AbortSignal.timeout(9000) };
  if (headers) options.headers = headers;
  const res = await fetchImpl(url, options);
  if (!res.ok) throw new Error(`Weather API HTTP ${res.status}`);
  return res.json();
}

function isConus(lat, lon) {
  return lat >= 24 && lat <= 50 && lon >= -125 && lon <= -66;
}

function parseMph(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const nums = String(value || "").match(/\d+(?:\.\d+)?/g);
  return nums ? Math.max(...nums.map(Number)) : null;
}

function sampleNwsPeriods(periods, kickoff) {
  if (!Array.isArray(periods) || periods.length === 0) return null;
  let best = -1;
  let bestDiff = Infinity;
  for (let i = 0; i < periods.length; i++) {
    const start = Date.parse(periods[i].startTime || "");
    const end = Date.parse(periods[i].endTime || "");
    if (!Number.isFinite(start)) continue;
    if (Number.isFinite(end) && kickoff >= start && kickoff < end) {
      best = i;
      bestDiff = 0;
      break;
    }
    const diff = Math.abs(start - kickoff);
    if (diff < bestDiff) {
      best = i;
      bestDiff = diff;
    }
  }
  if (best < 0 || bestDiff > 3 * HOUR) return null;
  const period = periods[best];
  let tempF = Number(period.temperature);
  if (period.temperatureUnit === "C" && Number.isFinite(tempF)) tempF = tempF * 9 / 5 + 32;
  const precipProb = period.probabilityOfPrecipitation
    ? Number(period.probabilityOfPrecipitation.value)
    : 0;
  const shortForecast = String(period.shortForecast || "");
  const rain = /rain|showers|thunder/i.test(shortForecast);
  return {
    at: new Date(kickoff).toISOString(),
    tempF: Number.isFinite(tempF) ? tempF : null,
    windMph: parseMph(period.windSpeed),
    gustMph: parseMph(period.windGust) || 0,
    precipProb: Number.isFinite(precipProb) ? precipProb : 0,
    precipIn: rain && precipProb >= 40 ? 0.1 : 0,
    snowIn: /snow|blizzard|sleet/i.test(shortForecast) ? 0.2 : 0,
    code: 0
  };
}

async function fetchNwsPeriods(venue, fetchImpl) {
  const pointsUrl = `${NWS_API}/points/${round(venue.lat, 4)},${round(venue.lon, 4)}`;
  const point = await fetchJson(pointsUrl, fetchImpl, NWS_HEADERS);
  const hourlyUrl = point && point.properties && point.properties.forecastHourly;
  if (!hourlyUrl) throw new Error("NWS points response had no hourly forecast URL.");
  const hourly = await fetchJson(hourlyUrl, fetchImpl, NWS_HEADERS);
  return (hourly && hourly.properties && hourly.properties.periods) || [];
}

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

// NWS is the fallback when Open-Meteo rate-limits a shared host. It covers US
// venues for seven days and needs a User-Agent but no API key.
async function fetchNwsGames(venues, fetchImpl) {
  const us = venues.filter((v) => isConus(v.lat, v.lon));
  const results = await mapLimit(us, NWS_CONCURRENCY, async (venue) => {
    try {
      return { venue, periods: await fetchNwsPeriods(venue, fetchImpl) };
    } catch {
      return null;
    }
  });
  const out = {};
  for (const result of results) {
    if (!result) continue;
    for (const t of result.venue.games) {
      const reading = sampleNwsPeriods(result.periods, t.kickoff);
      if (!reading) continue;
      const label = gameLabel(t.game);
      out[label] = decorate({
        matchup: label,
        venue: t.game.venue || result.venue.venue,
        roof: result.venue.roof,
        indoor: false,
        ...reading
      });
    }
  }
  return out;
}

/**
 * Load (and cache) game-day weather for every upcoming outdoor game on a slate.
 * Never throws for network problems: the model simply falls back to neutral
 * weather, and the cache keeps the last good reading when available.
 */
export async function loadWeather(slate, {
  now = Date.now(), force = false, fetchImpl = globalThis.fetch, cacheFile = ""
} = {}) {
  const file = cacheFile || cachePath(slate && slate.leaf);
  const cached = readCache(file);
  const fresh = cached && !force && (now - Date.parse(cached.fetchedAt || 0)) < CACHE_TTL_MS;

  if (fresh) {
    return { ...cached, file, cached: true, games: decorateAll(cached.games) };
  }

  const targets = [];
  for (const game of (slate && slate.games) || []) {
    const info = venueFor(game);
    if (!info) continue;
    const kickoff = gameKickoff(game);
    if (kickoff == null) continue;
    if (kickoff < now - 2 * HOUR) continue; // already underway
    if (kickoff > now + FORECAST_DAYS * 24 * HOUR) continue;
    targets.push({ game, info, kickoff });
  }

  const games = { ...(cached && cached.games ? cached.games : {}) };
  const outdoor = [];
  for (const t of targets) {
    const label = gameLabel(t.game);
    const indoor = NEUTRAL_ROOFS.has(t.info.roof);
    if (indoor) {
      games[label] = decorate({
        matchup: label, venue: t.game.venue || t.info.venue,
        roof: t.info.roof, indoor: true, at: new Date(t.kickoff).toISOString()
      });
    } else {
      outdoor.push(t);
    }
  }

  if (outdoor.length === 0) {
    const out = {
      fetchedAt: new Date(now).toISOString(),
      source: "open-meteo",
      games,
      outdoor: 0,
      skipped: targets.length
    };
    writeCache(file, out);
    return { ...out, file, cached: false };
  }

  // One request covers every unique outdoor coordinate.
  const venues = new Map();
  for (const t of outdoor) {
    const key = `${t.info.lat},${t.info.lon}`;
    if (!venues.has(key)) venues.set(key, { ...t.info, key, games: [] });
    venues.get(key).games.push(t);
  }
  const list = [...venues.values()];

  let doc;
  let mainError = "";
  try {
    doc = await fetchJson(buildUrl(list), fetchImpl);
  } catch (err) {
    mainError = err.message;
    const nwsGames = await fetchNwsGames(list, fetchImpl);
    if (Object.keys(nwsGames).length === 0) {
      return {
        ...(cached || { fetchedAt: "", source: "open-meteo", games: {} }),
        file,
        cached: Boolean(cached),
        error: mainError,
        games: decorateAll(cached ? cached.games : games),
        outdoor: outdoor.length
      };
    }
    Object.assign(games, nwsGames);
    const out = {
      fetchedAt: new Date(now).toISOString(),
      source: "nws",
      fallbackReason: mainError,
      games,
      outdoor: outdoor.length,
      skipped: targets.length - outdoor.length
    };
    writeCache(file, out);
    return { ...out, file, cached: false };
  }

  const docs = Array.isArray(doc) ? doc : [doc];
  list.forEach((venue, i) => {
    const hourly = docs[i] && docs[i].hourly;
    for (const t of venue.games) {
      const reading = sampleKickoff(hourly, t.kickoff);
      if (!reading) continue;
      const label = gameLabel(t.game);
      games[label] = decorate({
        matchup: label,
        venue: t.game.venue || venue.venue,
        roof: venue.roof,
        indoor: false,
        ...reading
      });
    }
  });

  const out = {
    fetchedAt: new Date(now).toISOString(),
    source: "open-meteo",
    games,
    outdoor: outdoor.length,
    skipped: targets.length - outdoor.length
  };
  writeCache(file, out);
  return { ...out, file, cached: false };
}

function decorateAll(games) {
  const out = {};
  for (const [key, value] of Object.entries(games || {})) {
    out[key] = decorate(value);
  }
  return out;
}

/** Read-only cache info for the status panel; never calls the network. */
export function weatherInfo(slate) {
  const file = cachePath(slate && slate.leaf);
  const doc = readCache(file);
  if (!doc) return { source: "open-meteo", fetchedAt: "", games: 0, available: false };
  return {
    source: doc.source || "open-meteo",
    fetchedAt: doc.fetchedAt || "",
    games: Object.keys(doc.games || {}).length,
    available: true
  };
}

export const WEATHER_CACHE_TTL_MS = CACHE_TTL_MS;
