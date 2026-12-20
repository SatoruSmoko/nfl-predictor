import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildTeamForm, teamFormFor } from "../lib/team-form.js";
import { runPredictor } from "../lib/model.js";

function game(date, ts, result, teamScore, oppScore, opp = "XXX") {
  const margin = teamScore - oppScore;
  return {
    id: `${date}-${opp}`, date, ts: Date.parse(ts), week: 1, postseason: false,
    opp, homeAway: "vs", teamScore, oppScore, margin, result
  };
}

test("teamFormFor takes only completed games before kickoff, most recent first", () => {
  const cache = {
    teams: {
      KC: [
        game("2026-11-01", "2026-11-01T18:00:00Z", "W", 30, 20),
        game("2026-11-08", "2026-11-08T18:00:00Z", "L", 17, 24),
        game("2026-11-15", "2026-11-15T18:00:00Z", "W", 27, 20),
        game("2026-11-22", "2026-11-22T18:00:00Z", "W", 31, 17),
        game("2026-11-29", "2026-11-29T18:00:00Z", "L", 20, 23),
        game("2026-12-06", "2026-12-06T18:00:00Z", "W", 28, 21),
        // Same day but after kickoff: must not leak into the slate game.
        game("2026-12-13", "2026-12-14T01:20:00Z", "W", 40, 10)
      ]
    }
  };
  const cutoff = Date.parse("2026-12-13T18:00:00Z");
  const form = teamFormFor(cache, "KC", cutoff, "2026-12-13", 5);
  assert.equal(form.n, 5);
  assert.equal(form.w, 3);
  assert.equal(form.l, 2);
  assert.equal(form.seq, "W L W W L");
  assert.equal(form.diff, (28 - 21) + (20 - 23) + (31 - 17) + (27 - 20) + (17 - 24));
  assert.equal(form.avgDiff, form.diff / 5);
  // Recency weighted: newest game gets weight 5, oldest weight 1.
  const weighted = (7 * 5 + -3 * 4 + 14 * 3 + 7 * 2 + -7 * 1) / 15;
  assert.ok(Math.abs(form.rating - weighted) < 1e-9);
  assert.match(form.detail, /^2026-12-06 vs XXX W 28-21/);
});

test("teamFormFor returns null without a sample", () => {
  assert.equal(teamFormFor(null, "KC", Date.now()), null);
  assert.equal(teamFormFor({ teams: { KC: [] } }, "KC", Date.now()), null);
  assert.equal(teamFormFor({ teams: { KC: [game("2026-11-01", "2026-11-01T18:00:00Z", "W", 30, 20)] } }, "KC", Date.parse("2026-11-01T00:00:00Z")), null);
});

test("momentum moves the model only when team form is supplied", () => {
  const slate = {
    season: 2026, week: 15,
    games: [{
      date: "2026-12-13", timeET: "13:00", venue: "Test Field", neutral: false, venueTz: -6,
      status: "scheduled",
      away: { team: "Away", abbr: "AWY", w: 6, l: 6, t: 0, tz: -6 },
      home: { team: "Home", abbr: "HOM", w: 6, l: 6, t: 0, tz: -6 },
      line: { spread: -3, total: 44, mlAway: 130, mlHome: -150 }
    }]
  };
  const params = { allGames: true, wml: 0, wspread: 0, wform: 1, momScale: 0.5, momCap: 6, momCount: 5 };
  const noForm = runPredictor(slate, null, params, null).rows[0];
  assert.equal(noForm.momentumAdj, 0);
  assert.equal(noForm.awayL5, null);

  const mk = (offset) => [1, 2, 3, 4, 5].map((i) => {
    const d = `2026-11-${String(i * 5).padStart(2, "0")}`;
    const win = offset > 0;
    return game(d, `${d}T18:00:00Z`, win ? "W" : "L",
      win ? 28 + offset : 17, win ? 17 : 28 - offset);
  });
  const teamForm = { teams: { HOM: mk(6), AWY: mk(-6) } };
  const withForm = runPredictor(slate, null, params, teamForm).rows[0];
  assert.ok(withForm.momentumAdj > 0);
  assert.ok(withForm.momentumAdj <= params.momCap);
  assert.equal(withForm.awayL5.n, 5);
  assert.equal(withForm.homeL5.n, 5);
  assert.ok(withForm.expMargin > noForm.expMargin);
  assert.ok(withForm.homeWinP > noForm.homeWinP);
  assert.ok(Math.abs(withForm.momentumPts - withForm.momentumAdj * 1) < 0.011);
});

test("buildTeamForm parses ESPN schedules, ignores non-finals and writes the cache", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nfl-team-form-"));
  const outFile = path.join(dir, "team-form-2026.json");
  const slate = {
    season: 2026, week: 15,
    games: [{
      away: { abbr: "KC" }, home: { abbr: "DEN" },
      date: "2026-12-20", timeET: "13:00", line: { spread: 0, total: 44, mlAway: -110, mlHome: -110 }
    }]
  };
  const seen = [];
  const fetchImpl = async (url) => {
    seen.push(String(url));
    const team = String(url).includes("/kc/") ? "KC" : "DEN";
    const opp = team === "KC" ? "DEN" : "KC";
    const home = team === "KC" ? "home" : "away";
    const away = team === "KC" ? "away" : "home";
    return {
      ok: true,
      json: async () => ({
        events: [
          {
            id: "g1", date: "2026-11-08T18:00:00Z", week: { number: 9 },
            seasonType: { type: 2 },
            competitions: [{
              id: "g1",
              status: { type: { name: "STATUS_FINAL" } },
              competitors: [
                { homeAway: home, team: { abbreviation: team }, score: { value: team === "KC" ? 30 : 17 } },
                { homeAway: away, team: { abbreviation: opp }, score: { value: team === "KC" ? 17 : 30 } }
              ]
            }]
          },
          {
            id: "g2", date: "2027-01-03T18:00:00Z", week: { number: 18 },
            seasonType: { type: 2 },
            competitions: [{
              id: "g2",
              status: { type: { name: "STATUS_SCHEDULED" } },
              competitors: [
                { homeAway: home, team: { abbreviation: team }, score: { value: 0 } },
                { homeAway: away, team: { abbreviation: opp }, score: { value: 0 } }
              ]
            }]
          }
        ]
      })
    };
  };

  try {
    const res = await buildTeamForm({ slate, season: 2026, teams: ["KC", "DEN"], fetchImpl, outFile });
    assert.equal(res.teams, 2);
    assert.equal(res.games, 2);
    assert.equal(seen.length, 2);
    const doc = JSON.parse(fs.readFileSync(outFile, "utf8"));
    assert.equal(doc.teams.KC.length, 1);
    assert.equal(doc.teams.KC[0].result, "W");
    assert.equal(doc.teams.KC[0].margin, 13);
    assert.equal(doc.teams.DEN[0].result, "L");
    assert.equal(doc.teams.DEN[0].margin, -13);
    assert.equal(doc.teams.DEN[0].date, "2026-11-08");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
