// Parity checks: the web engine must reproduce the reference PowerShell CSV.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadSlate, loadUsage, loadLines, loadH2H, parseCsv } from "../lib/data.js";
import { runPredictor, runProps, selectRows } from "../lib/model.js";

const ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const RESULTS = path.join(ROOT, "results");

function csvRows(name) {
  const text = fs.readFileSync(path.join(RESULTS, name), "utf8").replace(/^\uFEFF/, "");
  const rows = parseCsv(text);
  const header = rows[0];
  return rows.slice(1).filter((r) => r.length > 1).map((r) => {
    const o = {};
    header.forEach((h, i) => { o[h] = r[i]; });
    return o;
  });
}

function near(actual, expected, label, eps = 1e-6) {
  const a = Number(actual);
  const e = Number(expected);
  assert.ok(Number.isFinite(a), `${label}: not a number (${actual})`);
  assert.ok(Math.abs(a - e) < eps, `${label}: expected ${e}, got ${a}`);
}

test("predictions match nfl-predictions-all.csv", () => {
  const slate = loadSlate("2026-week12.json");
  const h2h = loadH2H();
  const pred = runPredictor(slate, h2h.map, { allGames: true });
  const expected = csvRows("nfl-predictions-all.csv");

  assert.equal(pred.rows.length, expected.length, "row count");

  expected.forEach((e, i) => {
    const a = pred.rows[i];
    const label = `${e.Matchup} #${i}`;
    assert.equal(a.date, e.Date, `${label} date`);
    assert.equal(a.time, e.Time, `${label} time`);
    assert.equal(a.matchup, e.Matchup, `${label} matchup`);
    assert.equal(a.pick, e.Pick, `${label} pick`);
    assert.equal(a.conf, e.Conf, `${label} conf`);
    assert.equal(a.h2h5, e.H2H5, `${label} h2h5`);
    assert.equal(a.h2hSeq, e.H2HSeq, `${label} h2hSeq`);
    near(a.pickWinP, e.PickWinP, `${label} win%`);
    near(a.expMargin, e.ExpMargin, `${label} margin`);
    near(a.projAway, e.ProjAway, `${label} proj away`);
    near(a.projHome, e.ProjHome, `${label} proj home`);
    near(a.expTotal, e.ExpTotal, `${label} total`);
    near(a.tzAdj, e.TzAdj, `${label} tz`);
    near(a.awayWinP, e.AwayWinP, `${label} away win%`);
    near(a.homeWinP, e.HomeWinP, `${label} home win%`);
    near(a.marketP, e.MarketP, `${label} market%`);
    near(a.edge, e.Edge, `${label} edge`);
    near(a.vigPct, e.VigPct, `${label} vig`);
  });
});

test("props match nfl-props-all.csv", () => {
  const slate = loadSlate("2026-week12.json");
  const h2h = loadH2H();
  const usage = loadUsage(slate.season);
  const lines = loadLines(slate.leaf);
  const pred = runPredictor(slate, h2h.map, { allGames: true });
  const props = runProps(pred, usage, lines.map, lines.source, {
    minZ: 0.45,
    usageName: usage.leaf,
    sourceLeaf: "nfl-predictions-all.csv",
    stamp: "all"
  });
  // nfl-props-all.csv is the default board from the "all" predictions file
  // (the "all" in the name is the predictions stamp, not the -All switch).
  const rows = selectRows(props, { perGame: 4, minZ: 0.45, all: false });
  const expected = csvRows("nfl-props-all.csv");

  assert.equal(rows.length, expected.length, "row count");

  expected.forEach((e, i) => {
    const a = rows[i];
    const label = `${e.Game} ${e.Player} ${e.Prop} #${i}`;
    assert.equal(a.player, e.Player, `${label} player`);
    assert.equal(a.pos, e.Pos, `${label} pos`);
    assert.equal(a.prop, e.Prop, `${label} prop`);
    assert.equal(a.line, e.Line, `${label} line`);
    assert.equal(a.src, e.Src, `${label} src`);
    assert.equal(a.side, e.Side, `${label} side`);
    assert.equal(a.conf, e.Conf, `${label} conf`);
    near(a.proj, e.Proj, `${label} proj`, 1e-6);
    near(a.delta, e.Delta, `${label} delta`, 1e-6);
    near(a.z, e.Z, `${label} z`, 0.011);
  });
});
