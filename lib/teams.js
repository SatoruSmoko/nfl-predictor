// Team names for search and display. The slate files already carry the full
// display name and abbreviation; split them so "eagles", "philadelphia" and
// "PHI" all match the same team.
export function teamInfo(team) {
  if (!team || !team.abbr) return null;
  const name = String(team.team || team.name || "").trim();
  const parts = name.split(/\s+/).filter(Boolean);
  const nick = parts.length > 1 ? parts[parts.length - 1] : name;
  const city = parts.length > 1 ? parts.slice(0, -1).join(" ") : "";
  return {
    abbr: String(team.abbr).toUpperCase(),
    name,
    city,
    nick,
    search: [name, city, nick, team.abbr].filter(Boolean).join(" ").toLowerCase()
  };
}

export function teamIndex(games) {
  const out = {};
  for (const game of games || []) {
    for (const team of [game && game.away, game && game.home]) {
      const info = teamInfo(team);
      if (info) out[info.abbr] = info;
    }
  }
  return out;
}
