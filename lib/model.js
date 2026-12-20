// NFL win-probability model + player-prop engine.
// Port of Predict-NFL.ps1 / Props-NFL.ps1 (and the C# app's Model.cs /
// PropsModel.cs) so the web app computes exactly the same numbers.
//
// Rounding note: .NET / Windows PowerShell use banker's rounding
// (MidpointRounding.ToEven) for Math.Round, while JavaScript's Math.round
// rounds halves up. roundHalfEven below matches the reference implementation.
import { teamFormFor } from "./team-form.js";

// ------------------------------------------------------------------ math ---

export function roundHalfEven(value, digits = 0) {
  const factor = Math.pow(10, digits);
  const scaled = value * factor;
  const floor = Math.floor(scaled);
  const frac = scaled - floor;
  let r;
  if (Math.abs(frac - 0.5) < 1e-9) {
    r = floor % 2 === 0 ? floor : floor + 1;
  } else {
    r = Math.round(scaled);
  }
  return r / factor;
}

// Break a projected point total into the scoring mix a real team would post.
// Safeties are left out on purpose: they are rare, and forcing them into a
// breakdown made ordinary totals look strange. The search instead finds the
// touchdown/field-goal pair closest to league-average scoring (about 2.4
// touchdowns and 1.7 field goals per 22 points). A few odd totals cannot be
// reached exactly with 7- and 3-point plays; those show the nearest mix with a
// leading "about"/"~" marker.
const TD_RATE = 2.4 / 22; // touchdowns per projected point
const PLAY_WEIGHT = 0.6;
const MISS_WEIGHT = 2.0;

function scoringPart(count, one, many, short, long) {
  if (!long) return `${count} ${short}`;
  return `${count} ${count === 1 ? one : many}`;
}

export function scoringBreakdown(points, options = {}) {
  const long = options.long === true;
  const n = Math.max(0, Math.round(Number(points) || 0));
  if (n === 0) return "0";
  if (n < 6) {
    if (long) return `${n} ${n === 1 ? "point" : "points"}`;
    return `${n} ${n === 1 ? "pt" : "pts"}`;
  }

  const expectedTd = TD_RATE * n;
  let best = null;
  for (let td = 0; td * 7 <= n + 7; td++) {
    for (let fg = 0; fg * 3 <= n + 3; fg++) {
      if (td + fg === 0) continue;
      const sum = td * 7 + fg * 3;
      const miss = Math.abs(sum - n);
      if (miss > 1) continue;
      const cost = Math.abs(td - expectedTd)
        + PLAY_WEIGHT * (td + fg)
        + MISS_WEIGHT * miss;
      if (!best || cost < best.cost - 1e-9) best = { cost, td, fg, sum };
    }
  }

  if (!best) return long ? `${n} points` : `${n} pts`;
  const parts = [];
  if (best.td) parts.push(scoringPart(best.td, "touchdown", "touchdowns", "TD", long));
  if (best.fg) parts.push(scoringPart(best.fg, "field goal", "field goals", "FG", long));
  const text = long ? parts.join(", ") : parts.join(" · ");
  if (best.sum === n) return text;
  return long ? `about ${text}` : `≈${text}`;
}

export function normalCdf(z) {
  // Abramowitz & Stegun 7.1.26, |error| < 7.5e-8
  const t = 1.0 / (1.0 + 0.2316419 * Math.abs(z));
  const d = 0.3989422804014327 * Math.exp(-0.5 * z * z);
  const p = d * t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 +
    t * (-1.821255978 + t * 1.330274429))));
  return z >= 0 ? 1.0 - p : p;
}

export function impliedProb(ml) {
  if (ml < 0) return (-ml) / ((-ml) + 100.0);
  return 100.0 / (ml + 100.0);
}

export function shrunkWinPct(w, l, t) {
  const g = w + l + t;
  if (g <= 0) return 0.5;
  return (w + 0.5 * t + 2.0) / (g + 4.0);
}

export function logit(p) {
  p = Math.min(Math.max(p, 0.01), 0.99);
  return Math.log(p / (1.0 - p));
}

export function cmpOrdinal(a, b) {
  const x = a == null ? "" : String(a);
  const y = b == null ? "" : String(b);
  if (x < y) return -1;
  if (x > y) return 1;
  return 0;
}

function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

// --------------------------------------------------------------- predictor ---

export const DEFAULT_PARAMS = {
  wml: 0.45,
  wspread: 0.35,
  wform: 0.20,
  sigma: 13.5,
  hfa: 1.5,
  formScale: 9.0,
  momScale: 0.5,
  momCap: 6.0,
  momCount: 5,
  eastPerHour: 0.75,
  westPerHour: 0.25,
  eastCap: 3.0,
  westCap: 1.0,
  tzScale: 1.0,
  noTz: false,
  h2hPerspective: "pick",
  h2hCount: 5,
  includeFinal: false,
  allGames: true,
  includeMonday: false,
  date: new Date().toISOString().slice(0, 10)
};

export function travelPenalty(teamTz, venueTz, p = DEFAULT_PARAMS) {
  const dir = venueTz - teamTz;
  if (dir > 0) {
    return { pen: Math.min(p.eastCap, p.eastPerHour * dir), hours: dir, dir: "E" };
  }
  if (dir < 0) {
    return { pen: Math.min(p.westCap, p.westPerHour * -dir), hours: -dir, dir: "W" };
  }
  return { pen: 0.0, hours: 0.0, dir: "-" };
}

export function pairKey(a, b) {
  const parts = [a, b].sort(cmpOrdinal);
  return parts[0] + "|" + parts[1];
}

function h2hRefTeam(perspective, home, away, pick) {
  if (String(perspective).toLowerCase() === "home") return home;
  if (String(perspective).toLowerCase() === "away") return away;
  return pick;
}

export function runPredictor(slate, pairs, userParams = {}, teamForm = null) {
  const p = { ...DEFAULT_PARAMS, ...userParams };
  const wsum = p.wml + p.wspread + p.wform;
  if (wsum <= 0) throw new Error("Model weights must sum to a positive number.");

  const rows = [];
  const notes = [];
  const finals = [];

  for (const g of slate.games || []) {
    if (!p.allGames) {
      if (p.includeMonday) {
        if (cmpOrdinal(g.date, p.date) < 0) continue;
      } else if (cmpOrdinal(g.date, p.date) !== 0) {
        continue;
      }
    }

    const homeT = g.home || {};
    const awayT = g.away || {};
    const line = g.line || {};

    if (String(g.status || "").toLowerCase() === "final" && !p.includeFinal) {
      finals.push(`${awayT.abbr}@${homeT.abbr}: ${g.result || "final"}`);
      continue;
    }

    // 1. market moneyline
    const pAwayRaw = impliedProb(num(line.mlAway));
    const pHomeRaw = impliedProb(num(line.mlHome));
    const overround = pAwayRaw + pHomeRaw;
    const pMlHome = overround === 0 ? 0.5 : pHomeRaw / overround;
    const vig = (overround - 1.0) * 100.0;

    // 2. spread -> normal
    const marginMarket = -num(line.spread);

    // 3. travel / body clock
    let tzAdj = 0.0;
    let travelNote = "";
    if (!p.noTz) {
      let venueTz = null;
      if (g.venueTz !== undefined && g.venueTz !== null) venueTz = num(g.venueTz);
      else if (homeT.tz !== undefined && homeT.tz !== null) venueTz = num(homeT.tz);

      if (venueTz !== null) {
        const tzHome = homeT.tz !== undefined && homeT.tz !== null ? num(homeT.tz) : venueTz;
        const tzAway = awayT.tz !== undefined && awayT.tz !== null ? num(awayT.tz) : venueTz;
        const penHome = travelPenalty(tzHome, venueTz, p);
        const penAway = travelPenalty(tzAway, venueTz, p);

        tzAdj = p.tzScale * (penAway.pen - penHome.pen);
        const bits = [];
        if (penAway.hours > 0) bits.push(`${awayT.abbr} ${penAway.hours.toFixed(0)}h ${penAway.dir}`);
        if (penHome.hours > 0) bits.push(`${homeT.abbr} ${penHome.hours.toFixed(0)}h ${penHome.dir}`);
        if (bits.length > 0) {
          travelNote = bits.join(", ");
          if (Math.abs(tzAdj) >= 0.05) {
            travelNote += ` -> ${tzAdj > 0 ? "+" : ""}${tzAdj.toFixed(2)} ${homeT.abbr}`;
          }
        }
      }
    }

    // 4. form prior + last-5 momentum
    const hfaPts = g.neutral ? 0.0 : p.hfa;
    const pH = shrunkWinPct(num(homeT.w), num(homeT.l), num(homeT.t));
    const pA = shrunkWinPct(num(awayT.w), num(awayT.l), num(awayT.t));

    // Momentum uses only completed games strictly before this kickoff. When
    // both teams have a sample, the weighted last-5 point differential gap is
    // folded into the form prior (capped, and shrunk when fewer than 5 games).
    const kickoff = kickoffMs(g.date, g.timeET || g.time);
    const homeMom = teamForm ? teamFormFor(teamForm, homeT.abbr, kickoff, g.date, p.momCount) : null;
    const awayMom = teamForm ? teamFormFor(teamForm, awayT.abbr, kickoff, g.date, p.momCount) : null;
    let momAdj = 0.0;
    if (homeMom && awayMom) {
      const sample = Math.min(1.0, Math.min(homeMom.n, awayMom.n) / Math.max(1, p.momCount));
      momAdj = p.momScale * (homeMom.rating - awayMom.rating) * sample;
      momAdj = Math.max(-p.momCap, Math.min(p.momCap, momAdj));
    }

    const formMargin = p.formScale * (logit(pH) - logit(pA)) + hfaPts + momAdj;

    const pSpreadHome = normalCdf((marginMarket + tzAdj) / p.sigma);
    const pFormHome = normalCdf((formMargin + tzAdj) / p.sigma);

    // blend
    const pHome = (p.wml * pMlHome + p.wspread * pSpreadHome + p.wform * pFormHome) / wsum;
    const pAway = 1.0 - pHome;

    const margin = (p.wml + p.wspread) / wsum * marginMarket +
      (p.wform / wsum) * formMargin + tzAdj;
    const total = num(line.total);
    const homePts = roundHalfEven(total / 2.0 + margin / 2.0, 0);
    const awayPts = roundHalfEven(total / 2.0 - margin / 2.0, 0);

    const homePick = pHome >= pAway;
    const pick = homePick ? homeT : awayT;
    const winProb = homePick ? pHome : pAway;

    // 5. head-to-head (last N meetings, from the reference team's view)
    let h2h5 = "n/a";
    let h2hSeq = "";
    let h2hDetail = "";
    const h2hRef = h2hRefTeam(p.h2hPerspective, homeT, awayT, pick);

    if (pairs) {
      const key = pairKey(awayT.abbr, homeT.abbr);
      const stored = pairs instanceof Map ? pairs.get(key) : pairs[key];
      if (Array.isArray(stored)) {
        const meets = stored
          .filter((x) => cmpOrdinal(x.date, g.date) < 0)
          .sort((a, b) => cmpOrdinal(b.date, a.date))
          .slice(0, Math.max(0, p.h2hCount));
        if (meets.length > 0) {
          const wins = meets.filter((x) => String(x.winner).toUpperCase() === String(h2hRef.abbr).toUpperCase()).length;
          const losses = meets.length - wins;
          h2h5 = `${wins}-${losses} ${h2hRef.abbr}`;
          h2hSeq = meets.map((x) => String(x.winner).toUpperCase() === String(h2hRef.abbr).toUpperCase() ? "W" : "L").join(" ");
          h2hDetail = meets.map((x) => `${x.season}${x.postseason ? "*" : ""} ${x.date} ${x.awayScore}-${x.homeScore}`).join("; ");
        }
      }
    }

    const delta = (pHome - pMlHome) * 100.0;
    let confidence;
    if (winProb >= 0.75) confidence = "HIGH";
    else if (winProb >= 0.62) confidence = "MED";
    else if (winProb >= 0.55) confidence = "LEAN";
    else confidence = "TOSS-UP";

    const expMargin = roundHalfEven(margin, 1);
    const row = {
      date: g.date,
      time: g.timeET || "",
      matchup: `${awayT.abbr} @ ${homeT.abbr}`,
      awayTeam: awayT.team || "",
      homeTeam: homeT.team || "",
      awayAbbr: awayT.abbr || "",
      homeAbbr: homeT.abbr || "",
      pick: pick.abbr,
      winPct: roundHalfEven(100.0 * winProb, 1),
      pickWinP: roundHalfEven(100.0 * winProb, 1),
      conf: confidence,
      status: g.status || "scheduled",
      venue: g.venue || "",
      note: g.note || g.Note || "",
      travel: travelNote,
      h2h5,
      h2hSeq,
      h2hDetail,
      awayL5: awayMom,
      homeL5: homeMom,
      momentumAdj: roundHalfEven(momAdj, 2),
      momentumPts: roundHalfEven((p.wform / wsum) * momAdj, 2),
      marginText: `${margin >= 0 ? "+" : ""}${expMargin.toFixed(1)}`,
      score: `${awayPts}-${homePts}`,
      awayBreakdown: scoringBreakdown(awayPts),
      homeBreakdown: scoringBreakdown(homePts),
      awayBreakdownLong: scoringBreakdown(awayPts, { long: true }),
      homeBreakdownLong: scoringBreakdown(homePts, { long: true }),
      marketP: roundHalfEven(100.0 * pMlHome, 1),
      edge: roundHalfEven(delta, 1),
      awayWinP: roundHalfEven(100.0 * pAway, 1),
      homeWinP: roundHalfEven(100.0 * pHome, 1),
      expMargin,
      expTotal: total,
      projAway: awayPts,
      projHome: homePts,
      tzAdj: roundHalfEven(tzAdj, 2),
      vigPct: roundHalfEven(vig, 1)
    };
    rows.push(row);

    if (Math.abs(tzAdj) >= 0.5) {
      const beneficiary = tzAdj > 0 ? homeT.abbr : awayT.abbr;
      notes.push(`${awayT.abbr}@${homeT.abbr}: travel adjustment ${tzAdj > 0 ? "+" : ""}${tzAdj.toFixed(1)} pts to ${beneficiary} [${travelNote}]`);
    }
    if (Math.abs(delta) >= 8.0) {
      notes.push(`${awayT.abbr}@${homeT.abbr}: model is ${Math.abs(delta).toFixed(1)} pts ${delta > 0 ? "higher" : "lower"} than the market on ${pick.abbr}`);
    }
    if (Math.abs(momAdj) >= 0.5) {
      const side = momAdj > 0 ? homeT.abbr : awayT.abbr;
      const hot = momAdj > 0 ? homeMom : awayMom;
      const cold = momAdj > 0 ? awayMom : homeMom;
      notes.push(`${awayT.abbr}@${homeT.abbr}: last-5 form ${momAdj > 0 ? "+" : ""}${momAdj.toFixed(1)} pts to ${side} (${hot.w}-${hot.l} vs ${cold.w}-${cold.l})`);
    }
    if (String(g.status).toLowerCase() === "live") {
      notes.push(`${awayT.abbr}@${homeT.abbr}: game already in progress - projection only`);
    }
    if (String(g.status).toLowerCase() === "final") {
      notes.push(`${awayT.abbr}@${homeT.abbr}: final - excluded from picks`);
    }
  }

  rows.sort((a, b) =>
    cmpOrdinal(a.date, b.date) ||
    cmpOrdinal(a.time, b.time) ||
    cmpOrdinal(a.matchup, b.matchup));

  return {
    slate,
    params: p,
    rows,
    notes,
    finals,
    wsum,
    normalizedWml: p.wml / wsum,
    normalizedWspread: p.wspread / wsum,
    normalizedWform: p.wform / wsum
  };
}

// ------------------------------------------------------------------ props ---

export const ROLE_TABLE = {
  QB: { pos: "QB", tgt: 0.00, catch: 0.00, ypt: 0.0, carry: 0.12, ypc: 5.0, recTd: 0.00, rushTd: 0.16 },
  RB1: { pos: "RB", tgt: 0.13, catch: 0.76, ypt: 6.3, carry: 0.52, ypc: 4.3, recTd: 0.10, rushTd: 0.52 },
  RB2: { pos: "RB", tgt: 0.05, catch: 0.76, ypt: 6.1, carry: 0.20, ypc: 4.2, recTd: 0.03, rushTd: 0.20 },
  WR1: { pos: "WR", tgt: 0.25, catch: 0.64, ypt: 8.8, carry: 0.02, ypc: 6.0, recTd: 0.30, rushTd: 0.02 },
  WR2: { pos: "WR", tgt: 0.17, catch: 0.63, ypt: 8.1, carry: 0.01, ypc: 6.0, recTd: 0.18, rushTd: 0.01 },
  TE1: { pos: "TE", tgt: 0.17, catch: 0.71, ypt: 7.9, carry: 0.00, ypc: 0.0, recTd: 0.22, rushTd: 0.00 }
};

export const VOL = {
  "Pass yds": { cv: 0.20, floor: 25.0 },
  "Pass TD": { cv: 0.65, floor: 0.35 },
  "INT": { cv: 0.75, floor: 0.35 },
  "Rush yds": { cv: 0.40, floor: 12.0 },
  "Carries": { cv: 0.30, floor: 2.5 },
  "Rec": { cv: 0.32, floor: 1.0 },
  "Rec yds": { cv: 0.36, floor: 10.0 },
  "Rush TD": { cv: 0.95, floor: 0.30 },
  "Rec TD": { cv: 0.85, floor: 0.30 }
};

export function newContext(pts, oppPts, total, impact = null) {
  const passEnv = impact && Number.isFinite(impact.pass) ? impact.pass : 1;
  const rushEnv = impact && Number.isFinite(impact.rush) ? impact.rush : 1;
  let plays = 62.0 + 0.30 * (total - 44.0) + 0.25 * (oppPts - pts);
  plays = Math.min(78.0, Math.max(52.0, plays));
  let pr = 0.575 + 0.006 * (oppPts - pts);
  pr = Math.min(0.72, Math.max(0.48, pr));
  const att = plays * pr * 0.94;
  const rushAtt = Math.max(10.0, plays * (1.0 - pr) - 1.5) * (1.0 + (rushEnv - 1.0) * 0.5);
  const ypa = (7.00 + 0.030 * (pts - 21.5)) * passEnv;
  const rushYpc = (4.25 + 0.015 * (pts - 21.5)) * rushEnv;
  return {
    pts,
    oppPts,
    total,
    plays,
    passRate: pr,
    att,
    targets: att * 0.96,
    rushAtt,
    passYds: att * ypa,
    rushYds: rushAtt * rushYpc,
    passTD: 0.068 * pts * passEnv,
    rushTD: 0.030 * pts * rushEnv,
    intRate: 0.0215 * Math.min(1.45, 1.0 + (1.0 - passEnv) * 1.5)
  };
}

export function getPropSet(ctx, roleName) {
  const r = ROLE_TABLE[roleName];
  if (!r) return {};
  const effPass = Math.min(1.15, Math.max(0.85, (ctx.passYds / ctx.att) / 7.0));
  const effRush = Math.min(1.15, Math.max(0.85, (ctx.rushYds / ctx.rushAtt) / 4.25));

  const tgt = ctx.targets * r.tgt;
  const rec = tgt * r.catch;
  const recYds = rec * r.ypt * effPass;
  const recTD = ctx.passTD * r.recTd;
  const car = ctx.rushAtt * r.carry;
  const rushYds = car * r.ypc * effRush;
  const rushTD = ctx.rushTD * r.rushTd;

  const h = {};
  if (r.pos === "QB") {
    h["Pass yds"] = ctx.passYds;
    h["Pass TD"] = ctx.passTD;
    h["INT"] = ctx.att * (ctx.intRate || 0.0215);
    h["Rush yds"] = rushYds;
  } else if (r.pos === "RB") {
    h["Rush yds"] = rushYds;
    h["Carries"] = car;
    h["Rec"] = rec;
    h["Rec yds"] = recYds;
    h["Rush TD"] = rushTD;
    h["Rec TD"] = recTD;
  } else {
    h["Rec"] = rec;
    h["Rec yds"] = recYds;
    h["Rec TD"] = recTD;
  }
  return h;
}

export function lean(total, margin) {
  if (Math.abs(margin) >= 10.0) return "blowout";
  if (total >= 48.0) return "shootout";
  if (total <= 42.0) return "grinder";
  return "balanced";
}

export function reason(ctx, baseCtx, key, impact = null) {
  const bits = [];
  const isPass = /Pass|Rec/.test(key);
  const isRush = /Rush|Carries/.test(key);
  if (isPass && ctx.passRate >= baseCtx.passRate + 0.02) bits.push("pass-heavy script");
  if (isRush && ctx.passRate <= baseCtx.passRate - 0.02) bits.push("run-heavy script");
  if (ctx.total >= 48.0) bits.push(`high total ${ctx.total.toFixed(1)}`);
  else if (ctx.total <= 42.0) bits.push(`low total ${ctx.total.toFixed(1)}`);
  if (ctx.pts >= 26.0) bits.push(`implied ${ctx.pts.toFixed(1)} pts`);
  else if (ctx.pts <= 17.0) bits.push(`implied ${ctx.pts.toFixed(1)} pts`);
  if (impact && impact.pass < 0.995 && Array.isArray(impact.bits)) {
    for (const bit of impact.bits.slice(0, 2)) {
      if (!bits.includes(bit)) bits.push(bit);
    }
  }
  return bits.length === 0 ? "neutral script" : bits.join("; ");
}

export function formatHalf(v) {
  const x = roundHalfEven(v * 2.0, 0) / 2.0;
  return x.toFixed(1);
}

export function runProps(predictions, usage, lineMap, lineSource, options = {}) {
  if (!predictions) throw new Error("predictions required");
  if (!usage) throw new Error("usage required");
  const lines = lineMap instanceof Map ? lineMap : new Map(Object.entries(lineMap || {}));
  const minZ = options.minZ !== undefined ? options.minZ : 0.45;

  const result = {
    games: [],
    all: [],
    missing: [],
    usageName: options.usageName || "usage",
    linesSource: lineSource || "role baseline",
    lineCount: lines.size,
    sourceLeaf: options.sourceLeaf || "",
    stamp: options.stamp || ""
  };

  const baseCtx = newContext(21.5, 21.5, 44.0);
  const baseSets = {};
  for (const role of Object.keys(ROLE_TABLE)) baseSets[role] = getPropSet(baseCtx, role);

  const weatherMap = options.weather instanceof Map
    ? options.weather
    : new Map(Object.entries(options.weather || {}));

  let seq = 0;
  const usageTeams = usage.teams || {};

  for (const p of predictions.rows) {
    let awayAb = p.awayAbbr;
    let homeAb = p.homeAbbr;
    if (!awayAb || !homeAb) {
      const m = /^\s*(\S+)\s*@\s*(\S+)\s*$/.exec(p.matchup || "");
      if (!m) continue;
      awayAb = m[1];
      homeAb = m[2];
    }

    const awayPts = num(p.projAway);
    const homePts = num(p.projHome);
    const total = num(p.expTotal);
    const margin = homePts - awayPts;

    const g = {
      date: p.date,
      time: p.time,
      matchup: `${awayAb} @ ${homeAb}`,
      total,
      margin,
      lean: lean(total, margin),
      homeP: num(p.homeWinP),
      awayP: num(p.awayWinP),
      status: p.status || "scheduled",
      weather: weatherMap.get(`${awayAb} @ ${homeAb}`) || null,
      rows: [],
      best: null
    };

    const sides = [
      { ab: awayAb, pts: awayPts, opp: homePts },
      { ab: homeAb, pts: homePts, opp: awayPts }
    ];

    for (const side of sides) {
      const roster = usageTeams[side.ab];
      if (!Array.isArray(roster)) {
        if (!result.missing.includes(side.ab)) result.missing.push(side.ab);
        continue;
      }

      const ctx = newContext(side.pts, side.opp, total, g.weather && g.weather.impact ? g.weather.impact : null);

      for (const pl of roster) {
        if (!ROLE_TABLE[pl.role]) continue;
        const modelSet = getPropSet(ctx, pl.role);
        const baseSet = baseSets[pl.role];

        for (const key of Object.keys(modelSet)) {
          const proj = modelSet[key];
          const base = baseSet[key];
          const v = VOL[key];
          if (!v) continue;
          const sd = Math.max(v.floor, Math.abs(base) * v.cv);

          const lk = `${String(pl.name).trim().toLowerCase()}|${key.trim().toLowerCase()}`;
          const hasBook = lines.has(lk);
          const lineVal = hasBook ? lines.get(lk) : base;

          const z = (proj - lineVal) / sd;
          if (z === 0) continue;

          const sidePlay = z > 0 ? "Over" : "Under";
          const line = formatHalf(lineVal);

          const row = {
            date: g.date,
            time: g.time,
            game: g.matchup,
            team: side.ab,
            player: pl.name,
            pos: ROLE_TABLE[pl.role].pos,
            prop: key,
            proj: roundHalfEven(proj, 1),
            line,
            src: hasBook ? "book" : "est",
            side: sidePlay,
            delta: roundHalfEven(proj - lineVal, 1),
            z: roundHalfEven(z, 2),
            zRaw: z,
            seq: seq++,
            lineValue: lineVal,
            conf: Math.abs(z) >= 2.2 * minZ ? "SMASH"
              : Math.abs(z) >= 1.55 * minZ ? "PLAY"
                : Math.abs(z) >= minZ ? "LEAN" : "PASS",
            why: reason(ctx, baseCtx, key, g.weather && g.weather.impact ? g.weather.impact : null),
            // filled in by annotateStreaks()
            l5: "-",
            l5N: 0,
            l5Hits: 0,
            l5Seq: "",
            l5Avg: null,
            l5Values: [],
            streak: false
          };

          g.rows.push(row);
          result.all.push(row);
        }
      }
    }

    if (g.rows.length > 0) {
      g.best = selectGameRows(g.rows, { perGame: Number.MAX_SAFE_INTEGER, minZ: 0, all: true })[0] || null;
    }
    result.games.push(g);
  }

  return result;
}

// One market per player: the strongest prop wins. Ties fall back to roster
// order (seq), which keeps the board stable between runs.
export function selectGameRows(rows, { perGame = 4, minZ = 0.45, all = false, minHits = 0, streakOnly = false, sort = "edge", bookOnly = false, position = "", prop = "" } = {}) {
  let pool = rows;

  if (bookOnly) {
    pool = pool.filter((r) => r.src === "book");
  }

  if (position) {
    pool = pool.filter((r) => r.pos === position);
  }

  if (prop) {
    const want = String(prop).trim().toLowerCase();
    pool = pool.filter((r) => String(r.prop || "").trim().toLowerCase() === want);
  }

  if (streakOnly || minHits > 0) {
    pool = pool.filter((r) => {
      if (streakOnly && !r.streak) return false;
      if (minHits > 0 && (r.l5N < 5 || r.l5Hits < minHits)) return false;
      return true;
    });
  }

  // Default view keeps one market per player. "Show all" and any hit-streak
  // filter (3+, 4+, 5/5) return every matching prop row instead, bypassing
  // the per-game cap and the z threshold.
  const everyRow = all || streakOnly || minHits > 0;
  let ranked;
  if (everyRow) {
    ranked = pool.slice();
  } else {
    const best = new Map();
    for (const r of pool) {
      const cur = best.get(r.player);
      if (!cur || Math.abs(r.zRaw) > Math.abs(cur.zRaw)) best.set(r.player, r);
    }
    ranked = Array.from(best.values());
  }

  if (sort === "streak") {
    ranked.sort((a, b) =>
      b.l5Hits - a.l5Hits ||
      b.l5N - a.l5N ||
      Math.abs(b.zRaw) - Math.abs(a.zRaw) ||
      a.seq - b.seq);
  } else {
    ranked.sort((a, b) => Math.abs(b.zRaw) - Math.abs(a.zRaw) || a.seq - b.seq);
  }

  if (everyRow) return ranked;
  return ranked.filter((r) => Math.abs(r.zRaw) >= minZ).slice(0, Math.max(0, perGame));
}

export function selectRows(result, options = {}) {
  const out = [];
  for (const g of result.games) out.push(...selectGameRows(g.rows, options));
  return out;
}

// --------------------------------------------------------------- streaks ---

export function foldName(name) {
  if (!name) return "";
  let s = String(name).trim().toLowerCase();
  for (const cp of [0x2018, 0x2019, 0x201c, 0x201d]) s = s.split(String.fromCharCode(cp)).join("");
  for (const cp of [0x2013, 0x2014]) s = s.split(String.fromCharCode(cp)).join("-");
  s = s.replace(/'/g, "").replace(/\./g, "");
  s = s.replace(/\s+(jr|sr|ii|iii|iv|v)$/i, "");
  s = s.replace(/[^a-z0-9]/g, "");
  return s;
}

export function lastNameKey(name) {
  const parts = String(name || "").split(/\s+/)
    .filter((x) => x && !/^(jr|sr|ii|iii|iv|v)\.?$/i.test(x));
  return parts.length ? foldName(parts[parts.length - 1]) : "";
}

export function firstNameKey(name) {
  const parts = String(name || "").split(/\s+/)
    .filter((x) => x && !/^(jr|sr|ii|iii|iv|v)\.?$/i.test(x));
  return parts.length ? foldName(parts[0]) : "";
}

// US Eastern offset for a yyyy-mm-dd date: -04:00 during DST, -05:00 otherwise.
function etOffset(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ""));
  if (!m) return "-05:00";
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);

  const nthSunday = (monthIndex, n, hourUtc) => {
    const first = new Date(Date.UTC(y, monthIndex, 1));
    const day = 1 + ((7 - first.getUTCDay()) % 7) + (n - 1) * 7;
    return Date.UTC(y, monthIndex, day, hourUtc);
  };
  const start = nthSunday(2, 2, 7);   // 2nd Sunday in March, 2am EST
  const end = nthSunday(10, 1, 6);    // 1st Sunday in November, 2am EDT
  const t = Date.UTC(y, mo - 1, d, 12);
  return t >= start && t < end ? "-04:00" : "-05:00";
}

// Kickoff timestamp (UTC ms) for an ET date + time, so a Sunday-night game is
// not mistaken for "the same date" as a Monday game. Falls back to null when
// the date or time is missing.
export function kickoffMs(dateStr, timeStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || ""))) return null;
  const m = /^(\d{1,2}):(\d{2})/.exec(String(timeStr || "").trim());
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (hh > 23 || mm > 59) return null;
  const iso = `${dateStr}T${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:00${etOffset(dateStr)}`;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
}

function slateCutoff(row) {
  return kickoffMs(row.date, row.time);
}

/**
 * Annotate every prop row with how often that exact line cleared in the
 * player's last N games (default 5), using the same direction as the play.
 * Only games strictly before the slate game date are used, so there is no
 * look-ahead when scoring a past slate.
 */
export function annotateStreaks(result, logs, count = 5) {
  if (!result) return result;
  const byTeamName = new Map();
  const byName = new Map();
  const players = (logs && logs.players) || {};

  for (const [key, info] of Object.entries(players)) {
    if (!info) continue;
    const k = foldName(info.name || key);
    if (!byName.has(k)) byName.set(k, info);
    if (info.team) byTeamName.set(`${String(info.team).toUpperCase()}|${k}`, info);
  }

  for (const row of result.all) {
    const key = foldName(row.player);
    const info = byTeamName.get(`${String(row.team).toUpperCase()}|${key}`) || byName.get(key);
    if (!info || !Array.isArray(info.games)) continue;

    const cutoff = slateCutoff(row);
    const games = info.games
      .filter((g) => {
        if (!g || !g.date) return false;
        if (cutoff != null && Number.isFinite(Number(g.ts))) return Number(g.ts) < cutoff;
        return cmpOrdinal(g.date, row.date) < 0;
      })
      .sort((a, b) => cmpOrdinal(b.date, a.date))
      .slice(0, Math.max(0, count));

    const values = [];
    const seq = [];
    for (const game of games) {
      const stat = game.stats ? game.stats[row.prop] : undefined;
      if (stat === undefined || stat === null || stat === "-") continue;
      const v = Number(stat);
      if (!Number.isFinite(v)) continue;
      values.push(v);
      const hit = row.side === "Over" ? v > row.lineValue : v < row.lineValue;
      seq.push(hit ? "W" : "L");
    }

    if (values.length === 0) continue;
    const n = values.length;
    const hits = seq.filter((x) => x === "W").length;
    row.l5 = `${hits}/${n}`;
    row.l5N = n;
    row.l5Hits = hits;
    row.l5Seq = seq.join("");
    row.l5Avg = roundHalfEven(values.reduce((a, b) => a + b, 0) / n, 1);
    row.l5Values = values;
    row.streak = n >= count && hits === n;
  }

  return result;
}
