// ESPN public scoreboard helpers, shared by scripts/build-slate.js and the
// web app's game-line refresh so both parse events the same way.
export const SCOREBOARD = "https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard";
export const HEADERS = { "User-Agent": "NFL-Predictor-Web/1.0", Accept: "application/json" };

// ESPN abbreviation -> the abbreviations used by the local data files.
export const FIX_ABBR = {
  WSH: "WAS", JAC: "JAX", LA: "LAR", STL: "LAR",
  OAK: "LV", SD: "LAC", LVR: "LV", ARZ: "ARI"
};

// UTC offset of each team's home city in standard time (Nov-Feb).
export const TEAM_TZ = {
  ARI: -7, ATL: -5, BAL: -5, BUF: -5, CAR: -5, CHI: -6, CIN: -5, CLE: -5,
  DAL: -6, DEN: -7, DET: -5, GB: -6, HOU: -6, IND: -5, JAX: -5, KC: -6,
  LAR: -8, LAC: -8, LV: -8, MIA: -5, MIN: -6, NE: -5, NO: -6, NYG: -5,
  NYJ: -5, PHI: -5, PIT: -5, SEA: -8, SF: -8, TB: -5, TEN: -6, WAS: -5
};

export function convertAbbr(a) {
  const up = String(a || "").toUpperCase();
  return FIX_ABBR[up] || up;
}

export function parseRecord(summary) {
  const parts = String(summary || "").split("-").map((x) => Number(x));
  return {
    w: Number.isFinite(parts[0]) ? parts[0] : 0,
    l: Number.isFinite(parts[1]) ? parts[1] : 0,
    t: Number.isFinite(parts[2]) ? parts[2] : 0
  };
}

export function etParts(iso) {
  const d = new Date(iso);
  const date = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit"
  }).format(d);
  const time = new Intl.DateTimeFormat("en-GB", {
    timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hour12: false
  }).format(d);
  return { date, time };
}

export function moneyline(value) {
  if (value === undefined || value === null || value === "") return null;
  const n = Number(String(value).replace(/[^0-9+-]/g, ""));
  return Number.isFinite(n) && n !== 0 ? n : null;
}

export function statusOf(name) {
  if (name === "STATUS_FINAL") return "final";
  if (/IN_PROGRESS|HALFTIME|END_PERIOD|SUSPENDED/.test(name)) return "live";
  return "scheduled";
}

export function pairKey(a, b) {
  return [String(a || "").toUpperCase(), String(b || "").toUpperCase()].sort().join("|");
}

export async function fetchJson(url) {
  const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`ESPN returned HTTP ${res.status}`);
  return res.json();
}

// Current week when called with no arguments; a specific week otherwise.
export async function fetchScoreboard({ season, week, type = 2 } = {}) {
  const url = season && week
    ? `${SCOREBOARD}?dates=${season}&seasontype=${type}&week=${week}`
    : SCOREBOARD;
  return fetchJson(url);
}

export function buildGame(event) {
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
