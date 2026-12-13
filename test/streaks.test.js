import test from "node:test";
import assert from "node:assert/strict";
import { annotateStreaks, selectGameRows } from "../lib/model.js";

function row(overrides = {}) {
  return {
    player: "Test Runner",
    team: "KC",
    prop: "Rush yds",
    side: "Over",
    lineValue: 50,
    line: 50,
    date: "2026-11-01",
    time: "13:00",
    ...overrides
  };
}

function game(date, value, extra = {}) {
  return { date, ts: Date.parse(`${date}T18:00:00Z`), stats: { "Rush yds": value }, ...extra };
}

function result(rows) {
  return { all: rows, games: [{ rows }] };
}

test("counts only games before the slate kickoff", () => {
  const r = row();
  const logs = {
    players: {
      "KC|testrunner": {
        name: "Test Runner",
        team: "KC",
        games: [
          game("2026-10-01", 60), // hit
          game("2026-10-08", 40), // miss
          game("2026-10-15", 70), // hit
          game("2026-10-22", 80), // hit
          game("2026-10-29", 55), // hit
          game("2026-11-01", 99), // slate day, must be excluded
          game("2026-11-08", 99)  // after, must be excluded
        ]
      }
    }
  };

  annotateStreaks(result([r]), logs, 5);
  assert.equal(r.l5N, 5);
  assert.equal(r.l5Hits, 4);
  assert.equal(r.l5, "4/5");
  assert.equal(r.l5Seq, "WWWLW");
  assert.equal(r.streak, false);
  assert.deepEqual(r.l5Values, [55, 80, 70, 40, 60]);
});

test("under side flips the comparison and pushes count as misses", () => {
  const r = row({ side: "Under" });
  const logs = {
    players: {
      "KC|testrunner": {
        name: "Test Runner",
        team: "KC",
        games: [
          game("2026-10-01", 40), // hit
          game("2026-10-08", 50), // push -> miss
          game("2026-10-15", 60), // miss
          game("2026-10-22", 30), // hit
          game("2026-10-29", 10)  // hit
        ]
      }
    }
  };

  annotateStreaks(result([r]), logs, 5);
  assert.equal(r.l5Hits, 3);
  assert.equal(r.l5Seq, "WWLLW");
  assert.equal(r.streak, false);
});

test("a short sample is never a streak", () => {
  const r = row();
  const logs = {
    players: {
      "KC|testrunner": {
        name: "Test Runner",
        team: "KC",
        games: [game("2026-10-01", 60), game("2026-10-08", 70), game("2026-10-15", 80)]
      }
    }
  };

  annotateStreaks(result([r]), logs, 5);
  assert.equal(r.l5N, 3);
  assert.equal(r.l5Hits, 3);
  assert.equal(r.l5, "3/3");
  assert.equal(r.streak, false);
});

test("min-hits and streak filters drop or keep the right rows", () => {
  const hot = row({ player: "Hot", l5N: 5, l5Hits: 5, l5: "5/5", streak: true, zRaw: 1.0, seq: 1 });
  const four = row({ player: "Four", l5N: 5, l5Hits: 4, l5: "4/5", streak: false, zRaw: 0.9, seq: 2 });
  const short = row({ player: "Short", l5N: 3, l5Hits: 3, l5: "3/3", streak: false, zRaw: 0.8, seq: 3 });
  const none = row({ player: "None", l5N: 0, l5Hits: 0, l5: "", streak: false, zRaw: 0.7, seq: 4 });

  assert.deepEqual(
    selectGameRows([hot, four, short, none], { minHits: 4, perGame: 9 }).map((r) => r.player),
    ["Hot", "Four"]
  );
  assert.deepEqual(
    selectGameRows([hot, four, short, none], { streakOnly: true, perGame: 9 }).map((r) => r.player),
    ["Hot"]
  );
  assert.deepEqual(
    selectGameRows([hot, four, short, none], { minHits: 0, perGame: 9 }).map((r) => r.player),
    ["Hot", "Four", "Short", "None"]
  );
});

test("streak sort ranks hit count before edge", () => {
  const a = row({ player: "A", l5N: 5, l5Hits: 5, streak: true, zRaw: 0.2, seq: 1 });
  const b = row({ player: "B", l5N: 5, l5Hits: 4, streak: false, zRaw: 3.0, seq: 2 });
  assert.deepEqual(
    selectGameRows([a, b], { perGame: 9, minZ: 0, sort: "streak" }).map((r) => r.player),
    ["A", "B"]
  );
});

test("position filter keeps only that position", () => {
  const qb = row({ player: "QB One", pos: "QB", zRaw: 1.0, seq: 1 });
  const rb = row({ player: "RB One", pos: "RB", zRaw: 2.0, seq: 2 });
  const wr = row({ player: "WR One", pos: "WR", zRaw: 1.5, seq: 3 });
  assert.deepEqual(
    selectGameRows([qb, rb, wr], { position: "QB", perGame: 9, minZ: 0 }).map((r) => r.player),
    ["QB One"]
  );
  assert.deepEqual(
    selectGameRows([qb, rb, wr], { position: "", perGame: 9, minZ: 0 }).map((r) => r.player),
    ["RB One", "WR One", "QB One"]
  );
});
