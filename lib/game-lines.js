// Refresh only the game lines (spread/total/moneylines) of a slate from ESPN.
// Games that have already kicked off are left exactly as they are: a live or
// final result must never be re-priced with a stale pregame line.
import fs from "node:fs";
import path from "node:path";
import { buildGame, fetchScoreboard, pairKey } from "./espn.js";
import { gameLabel, gameStarted } from "./schedule.js";

export async function refreshGameLines({ slate, now = Date.now() }) {
  if (!slate || !Array.isArray(slate.games)) throw new Error("Slate has no games.");

  const started = slate.games.filter((g) => gameStarted(g, now)).map(gameLabel);
  const upcoming = slate.games.filter((g) => !gameStarted(g, now));
  if (upcoming.length === 0) {
    throw new Error(`All ${slate.games.length} games on this slate have already kicked off; game lines were not refreshed.`);
  }

  const doc = await fetchScoreboard({ season: slate.season, week: slate.week });
  const events = (Array.isArray(doc.events) ? doc.events : []).map(buildGame).filter(Boolean);
  const wanted = new Map(upcoming.map((g) => [pairKey(g.away.abbr, g.home.abbr), g]));

  const updated = [];
  const missing = [];
  const unpriced = [];
  for (const [key, game] of wanted) {
    const event = events.find((b) => pairKey(b.game.away.abbr, b.game.home.abbr) === key);
    if (!event) { missing.push(gameLabel(game)); continue; }
    // ESPN sometimes drops the odds block for a game. Keep the existing
    // DraftKings line instead of replacing it with -110 / 0 / 44 defaults.
    if (event.missingOdds) { unpriced.push(gameLabel(game)); continue; }
    // Re-check right before writing: the feed call takes a moment.
    if (gameStarted(game, now)) continue;
    game.line = { ...event.game.line };
    updated.push(gameLabel(game));
  }

  const file = slate.path;
  if (updated.length > 0 && file) {
    const { path: _path, leaf: _leaf, ...payload } = slate;
    fs.writeFileSync(file, JSON.stringify(payload, null, 2), "utf8");
  }

  return {
    file: file ? path.basename(file) : "",
    updated: updated.length,
    games: updated,
    skippedStarted: started,
    upcoming: upcoming.length,
    missing,
    unpriced,
    source: "ESPN scoreboard",
    at: new Date(now).toISOString()
  };
}
