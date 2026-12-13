import test from "node:test";
import assert from "node:assert/strict";
import { kickoffMs } from "../lib/model.js";
import { etToday, gameKickoff, gameStarted, upcomingGames } from "../lib/schedule.js";
import { teamIndex } from "../lib/teams.js";

const ISO = (ms) => new Date(ms).toISOString();

test("kickoff converts ET to UTC in standard and daylight time", () => {
  // December: EST, UTC-5.
  assert.equal(ISO(kickoffMs("2026-12-13", "13:00")), "2026-12-13T18:00:00.000Z");
  // September: EDT, UTC-4.
  assert.equal(ISO(kickoffMs("2026-09-13", "13:00")), "2026-09-13T17:00:00.000Z");
  // Sunday night in January.
  assert.equal(ISO(kickoffMs("2027-01-03", "20:20")), "2027-01-04T01:20:00.000Z");
  assert.equal(kickoffMs("2026-12-13", ""), null);
  assert.equal(kickoffMs("not-a-date", "13:00"), null);
});

test("a scheduled game counts as started once its kickoff passes", () => {
  const game = { date: "2026-12-13", timeET: "13:00", status: "scheduled" };
  const kick = gameKickoff(game);
  assert.equal(gameStarted(game, kick - 1), false);
  assert.equal(gameStarted(game, kick), true);
  assert.equal(gameStarted(game, kick + 60_000), true);
});

test("final and live flags win over the clock", () => {
  const base = { date: "2026-12-20", timeET: "13:00" };
  assert.equal(gameStarted({ ...base, status: "final" }, Date.parse("2026-12-01T00:00:00Z")), true);
  assert.equal(gameStarted({ ...base, status: "live" }, Date.parse("2026-12-01T00:00:00Z")), true);
  assert.equal(gameStarted({ ...base, status: "scheduled" }, Date.parse("2026-12-01T00:00:00Z")), false);
});

test("games without a time fall back to their ET calendar date", () => {
  const now = Date.parse("2026-12-13T18:00:00Z"); // Dec 13, 1pm ET
  assert.equal(etToday(now), "2026-12-13");
  assert.equal(gameStarted({ date: "2026-12-12", status: "scheduled" }, now), true);
  assert.equal(gameStarted({ date: "2026-12-13", status: "scheduled" }, now), false);
  assert.equal(gameStarted({ date: "2026-12-14", status: "scheduled" }, now), false);
});

test("upcomingGames drops only games that kicked off", () => {
  const now = Date.parse("2026-12-13T18:00:00Z"); // 13:00 ET
  const games = [
    { date: "2026-12-13", timeET: "13:00", status: "scheduled" },
    { date: "2026-12-13", timeET: "16:05", status: "scheduled" },
    { date: "2026-12-13", timeET: "20:20", status: "scheduled" }
  ];
  assert.equal(upcomingGames(games, now).length, 2);
});

test("team index exposes full name, city, nickname and abbreviation", () => {
  const index = teamIndex([
    { away: { team: "Philadelphia Eagles", abbr: "PHI" }, home: { team: "Dallas Cowboys", abbr: "DAL" } },
    { away: { team: "Kansas City Chiefs", abbr: "KC" }, home: { team: "Las Vegas Raiders", abbr: "LV" } }
  ]);
  assert.equal(index.PHI.name, "Philadelphia Eagles");
  assert.equal(index.PHI.city, "Philadelphia");
  assert.equal(index.PHI.nick, "Eagles");
  assert.match(index.PHI.search, /eagles/);
  assert.match(index.LV.search, /las vegas raiders lv/);
  assert.equal(Object.keys(index).length, 4);
});
