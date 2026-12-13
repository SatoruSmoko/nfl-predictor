// Kickoff and "has this game started?" helpers, shared by the dashboard,
// prop refresh and slate-line refresh. Times are ET in the slate files, so
// the UTC conversion must use the same DST-aware offset as the model.
import { kickoffMs } from "./model.js";

export function etToday(now = Date.now()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric", month: "2-digit", day: "2-digit"
  }).format(new Date(now));
}

export function gameKickoff(game) {
  if (!game) return null;
  return kickoffMs(game.date, game.timeET || game.time);
}

/**
 * True when a slate game has already kicked off. The status flag wins, then
 * the kickoff timestamp. Games without a usable time are treated as started
 * only once their ET calendar date is in the past.
 */
export function gameStarted(game, now = Date.now()) {
  if (!game) return false;
  const status = String(game.status || "").toLowerCase();
  if (status === "final" || status === "live") return true;

  const kickoff = gameKickoff(game);
  if (kickoff != null) return kickoff <= now;

  const date = String(game.date || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  return date < etToday(now);
}

export function upcomingGames(games, now = Date.now()) {
  return (games || []).filter((g) => !gameStarted(g, now));
}

export function gameLabel(game) {
  const a = game && game.away && game.away.abbr;
  const h = game && game.home && game.home.abbr;
  return a && h ? `${a} @ ${h}` : "";
}
