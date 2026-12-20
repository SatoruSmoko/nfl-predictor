// NFL Predictor web UI. No framework, no build step.
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

const LS = {
  slate: "nfl.slate",
  filters: "nfl.filters.v1"
};

const PROPS = ["Pass yds", "Pass TD", "INT", "Rush yds", "Carries", "Rec", "Rec yds", "Rush TD", "Rec TD"];
const POSITIONS = ["QB", "RB", "WR", "TE"];
const POS_NAMES = {
  QB: "quarterback",
  RB: "running back",
  WR: "wide receiver",
  TE: "tight end"
};

const state = {
  slates: [],
  slate: localStorage.getItem(LS.slate) || "",
  dashboard: null,
  status: null,
  tab: "picks",
  filters: {
    scope: "all",
    date: "",
    includeFinal: false,
    perGame: 4,
    minZ: 0.45,
    minHits: 0,
    position: "",
    prop: "",
    game: "",
    streakOnly: false,
    showAll: false,
    sort: "edge",
    search: ""
  }
};

try {
  const saved = JSON.parse(localStorage.getItem(LS.filters) || "{}");
  Object.assign(state.filters, saved || {});
} catch { /* ignore */ }

const today = new Date().toISOString().slice(0, 10);
if (!state.filters.date) state.filters.date = today;

// ------------------------------------------------------------------ utils ---

function esc(v) {
  return String(v == null ? "" : v)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function pct(v) { return `${Number(v || 0).toFixed(1)}%`; }
function signed(v, digits = 1) {
  const n = Number(v || 0);
  const s = Math.abs(n).toFixed(digits);
  return n > 0 ? `+${s}` : n < 0 ? `-${s}` : (0).toFixed(digits);
}
function one(v) { return Number(v || 0).toFixed(1); }
function two(v) { return Number(v || 0).toFixed(2); }

function confPill(conf) {
  const c = String(conf || "").toUpperCase();
  const map = { HIGH: "high", MED: "med", LEAN: "lean", "TOSS-UP": "toss", SMASH: "smash", PLAY: "play", PASS: "pass" };
  return `<span class="pill ${map[c] || ""}">${esc(conf || "-")}</span>`;
}

function sideClass(side) {
  return side === "Over" ? "side-over" : "side-under";
}

function toast(message, isError = false) {
  const el = $("#toast");
  el.textContent = message;
  el.className = "toast" + (isError ? " err" : "");
  el.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.hidden = true; }, isError ? 6500 : 3800);
}

function overlay(text) {
  $("#overlay-text").textContent = text;
  $("#overlay").hidden = false;
}
function hideOverlay() { $("#overlay").hidden = true; }

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options
  });
  let body = null;
  try { body = await res.json(); } catch { /* ignore */ }
  if (!res.ok) throw new Error((body && body.error) || `Request failed (${res.status})`);
  return body;
}

function saveFilters() {
  localStorage.setItem(LS.filters, JSON.stringify(state.filters));
}

// --------------------------------------------------------------- dashboard ---

function queryString() {
  const f = state.filters;
  const q = new URLSearchParams();
  q.set("slate", state.slate);
  q.set("all", f.scope === "all" ? "1" : "0");
  q.set("date", f.date);
  q.set("includeFinal", f.includeFinal ? "1" : "0");
  q.set("perGame", String(f.perGame));
  q.set("minZ", String(f.minZ));
  q.set("minHits", String(f.minHits));
  q.set("position", f.position || "");
  q.set("prop", f.prop || "");
  q.set("streakOnly", f.streakOnly ? "1" : "0");
  q.set("showAll", f.showAll ? "1" : "0");
  q.set("sort", f.sort);
  return q.toString();
}

async function loadSlates() {
  const data = await api("/api/slates");
  state.slates = data.slates || [];
  if (!state.slate || !state.slates.some((s) => s.leaf === state.slate)) {
    state.slate = data.default || (state.slates[0] && state.slates[0].leaf) || "";
  }
  localStorage.setItem(LS.slate, state.slate);

  const select = $("#slate");
  select.innerHTML = state.slates.map((s) =>
    `<option value="${esc(s.leaf)}"${s.leaf === state.slate ? " selected" : ""}>${esc(s.leaf)} · ${s.season} wk ${s.week}</option>`
  ).join("");
}

function setConn(ok, text) {
  const el = $("#conn");
  el.className = "conn " + (ok ? "ok" : "bad");
  $("#conn-text").textContent = text;
}

async function loadDashboard() {
  if (!state.slate) return;
  try {
    setConn(true, "Loading");
    const data = await api("/api/dashboard?" + queryString());
    state.dashboard = data;
    renderAll();
    setConn(true, "Live");
  } catch (err) {
    setConn(false, "Error");
    toast(err.message, true);
  }
}

// ------------------------------------------------------------------ picks ---

function renderPicks() {
  const d = state.dashboard;
  if (!d) return;
  const rows = d.predictions.rows || [];
  const f = state.filters;

  $("#pick-count").textContent = `${rows.length} game${rows.length === 1 ? "" : "s"}`;

  const high = rows.filter((r) => r.conf === "HIGH").length;
  const gamesWithEdge = rows.filter((r) => Math.abs(r.edge) >= 3).length;
  const avgTotal = rows.length ? rows.reduce((a, r) => a + Number(r.expTotal || 0), 0) / rows.length : 0;
  const best = rows.slice().sort((a, b) => Math.abs(b.edge) - Math.abs(a.edge))[0];

  $("#pick-stats").innerHTML = [
    stat("Games", rows.length, `${d.slate.season} week ${d.slate.week}`),
    stat("High confidence", high, "win prob ≥ 75%", "accent"),
    stat("Model vs market", gamesWithEdge, "games with 3+ pt edge", "blue"),
    stat("Average total", avgTotal ? avgTotal.toFixed(1) : "-", "projected points"),
    stat("Biggest edge", best ? signed(best.edge) : "-", best ? `${best.pick} · ${best.matchup}` : "", "amber")
  ].join("");

  const tbody = $("#pick-table tbody");
  if (rows.length === 0) {
    tbody.innerHTML = "";
    $("#pick-empty").hidden = false;
    $("#pick-empty").textContent = f.includeFinal
      ? "No games matched this scope."
      : "No games matched this scope. Try the whole slate or enable final games.";
  } else {
    $("#pick-empty").hidden = true;
    tbody.innerHTML = rows.map((r) => {
      const travel = r.travel ? esc(r.travel) : `<span class="dim">n/a</span>`;
      return `<tr>
        <td class="nowrap">${esc(r.time)}</td>
        <td class="strong nowrap">${esc(r.matchup)}</td>
        <td class="strong">${esc(r.pick)}</td>
        <td class="num">${pct(r.winPct)}</td>
        <td>${confPill(r.conf)}</td>
        <td class="num score-cell" title="${esc(`${r.awayAbbr} ${r.projAway}: ${r.awayBreakdownLong || r.awayBreakdown} · ${r.homeAbbr} ${r.projHome}: ${r.homeBreakdownLong || r.homeBreakdown}`)}">
          <div class="score-main">${esc(r.score)}</div>
          <div class="score-parts">${esc(r.awayAbbr)}: ${esc(r.awayBreakdown)}</div>
          <div class="score-parts">${esc(r.homeAbbr)}: ${esc(r.homeBreakdown)}</div>
        </td>
        <td class="num">${esc(r.marginText)}</td>
        <td class="num">${one(r.expTotal)}</td>
        <td class="num ${Number(r.edge) >= 0 ? "side-over" : "side-under"}">${signed(r.edge)}</td>
        <td title="${esc(r.h2hDetail)}">${esc(r.h2h5)}</td>
        <td>${momentumCell(r)}</td>
        <td class="dim">${travel}</td>
      </tr>`;
    }).join("");
  }

  const notes = d.predictions.notes || [];
  $("#notes").innerHTML = notes.length
    ? notes.map((n) => `<li>${esc(n)}</li>`).join("")
    : `<li>No travel or market-disagreement flags for this slate.</li>`;
}

function formMini(abbr, f) {
  if (!f || !f.n) {
    return `<div class="mom-row"><span class="dim">${esc(abbr)}</span> <span class="dim">n/a</span></div>`;
  }
  const cls = Number(f.avgDiff) > 0 ? "side-over" : Number(f.avgDiff) < 0 ? "side-under" : "";
  const rec = `${f.w}-${f.l}${f.t ? `-${f.t}` : ""}`;
  return `<div class="mom-row"><span class="dim">${esc(abbr)}</span> <b>${esc(rec)}</b> <span class="${cls}">${signed(f.avgDiff)}</span></div>`;
}

function momentumCell(r) {
  const adj = Number(r.momentumPts || 0);
  const bits = [
    r.awayL5 && r.awayL5.detail ? `${r.awayAbbr} last ${r.awayL5.n}: ${r.awayL5.detail}` : `${r.awayAbbr} last 5: n/a`,
    r.homeL5 && r.homeL5.detail ? `${r.homeAbbr} last ${r.homeL5.n}: ${r.homeL5.detail}` : `${r.homeAbbr} last 5: n/a`
  ];
  if (Math.abs(adj) >= 0.05) bits.push(`Model momentum ${signed(adj, 2)} pts to ${adj > 0 ? r.homeAbbr : r.awayAbbr}`);
  return `<div class="mom" title="${esc(bits.join("\n"))}">` +
    `${formMini(r.awayAbbr, r.awayL5)}${formMini(r.homeAbbr, r.homeL5)}</div>`;
}

function stat(label, value, sub, tone = "") {
  return `<div class="stat ${tone}">
    <div class="label">${esc(label)}</div>
    <div class="value">${esc(value)}</div>
    <div class="sub">${esc(sub || "")}</div>
  </div>`;
}

// ------------------------------------------------------------------ props ---

function allPropRows() {
  const d = state.dashboard;
  if (!d) return [];
  return (d.props.games || []).flatMap((g) => g.rows || []);
}

function teamSearchText(abbr) {
  const teams = (state.dashboard && state.dashboard.teams) || {};
  const t = teams[String(abbr || "").toUpperCase()];
  return t ? t.search : "";
}

function propHaystack(r) {
  return [r.player, r.team, teamSearchText(r.team), r.prop, r.game, r.pos, POS_NAMES[r.pos]]
    .map((v) => String(v || "").toLowerCase())
    .join(" ");
}

// Short terms such as "phi" or "kc" should match a team abbreviation exactly,
// not a fragment of a longer word ("dol-phins") or the opponent in the game
// string. Longer terms still search every field, including the matchup.
function matchesSearch(r, term) {
  if (term.length > 3) return propHaystack(r).includes(term);
  return [r.player, r.team, teamSearchText(r.team), r.prop, r.pos, POS_NAMES[r.pos]]
    .map((v) => String(v || "").toLowerCase())
    .join(" ")
    .split(/[^a-z0-9]+/)
    .some((token) => token === term);
}

// Game dropdown plus the free-text search and position filter, without the
// 400-row cap. Used by both boards so a game selection filters them the same
// way it filters the target table.
function searchFilteredRows(rows) {
  const f = state.filters;
  let out = f.game ? rows.filter((r) => r.game === f.game) : rows;
  const activePos = f.position || positionFromSearch(f.search);
  if (activePos) out = out.filter((r) => r.pos === activePos);
  if (f.prop) out = out.filter((r) => r.prop === f.prop);
  const search = f.search.trim().toLowerCase();
  if (search && !positionFromSearch(search)) {
    out = out.filter((r) => matchesSearch(r, search));
  }
  return out;
}

// "qb", "QBs", "quarterback" or "wide receivers" should filter by position
// exactly, instead of matching letters inside player names.
function positionFromSearch(term) {
  let t = String(term || "").trim().toLowerCase();
  if (!t) return "";
  if (t.endsWith("s")) t = t.slice(0, -1);
  const abbr = t.toUpperCase();
  if (POSITIONS.includes(abbr)) return abbr;
  for (const pos of POSITIONS) {
    if (POS_NAMES[pos] === t) return pos;
  }
  return "";
}

function isFive(row) {
  return row.l5N >= 5 && row.l5Hits === 5;
}

function applyHitFilters(rows, f) {
  let out = rows;
  if (f.minHits > 0) out = out.filter((r) => r.l5N >= 5 && r.l5Hits >= f.minHits);
  if (f.streakOnly) out = out.filter((r) => r.streak);
  return out;
}

// Stable sort that lifts 5/5 rows to the top without changing the order of the rest.
function withFiveFirst(rows) {
  return rows.slice().sort((a, b) => Number(isFive(b)) - Number(isFive(a)));
}

function compareBySort(a, b, sort) {
  if (sort === "streak") {
    return b.l5Hits - a.l5Hits || b.l5N - a.l5N || Math.abs(b.zRaw) - Math.abs(a.zRaw);
  }
  return Math.abs(b.zRaw) - Math.abs(a.zRaw);
}

function gameScopedRows(gameName) {
  const f = state.filters;
  let rows = allPropRows().filter((r) => r.game === gameName);
  if (f.position) rows = rows.filter((r) => r.pos === f.position);
  if (f.prop) rows = rows.filter((r) => r.prop === f.prop);
  // Prefer real book lines when this game/prop scope has them; otherwise
  // fall back to role-baseline estimates instead of showing an empty table.
  const book = rows.filter((r) => r.src === "book");
  if (book.length) rows = book;
  rows = applyHitFilters(rows, f);

  const everyRow = f.showAll || f.streakOnly || f.minHits > 0;
  let list;
  if (everyRow) {
    list = rows.slice();
  } else {
    const best = new Map();
    for (const r of rows) {
      const cur = best.get(r.player);
      if (!cur || Math.abs(r.zRaw) > Math.abs(cur.zRaw)) best.set(r.player, r);
    }
    list = Array.from(best.values());
  }
  list.sort((a, b) => compareBySort(a, b, f.sort));
  list = withFiveFirst(list);
  if (everyRow) return list;

  // 5/5 props always lead the game view and are never cut by the per-game
  // cap or the z threshold; the remaining slots go to the best edges.
  const five = list.filter(isFive);
  const others = list.filter((r) => !isFive(r) && Math.abs(r.zRaw) >= f.minZ);
  return five.concat(others.slice(0, Math.max(0, f.perGame - five.length)));
}

function visiblePropRows() {
  const d = state.dashboard;
  if (!d) return [];
  const f = state.filters;
  const search = f.search.trim().toLowerCase();

  if (search) {
    const searchPos = positionFromSearch(search);
    let rows = searchPos
      ? allPropRows().filter((r) => r.pos === searchPos)
      : allPropRows().filter((r) => matchesSearch(r, search));
    if (f.game) rows = rows.filter((r) => r.game === f.game);
    if (f.position) rows = rows.filter((r) => r.pos === f.position);
    if (f.prop) rows = rows.filter((r) => r.prop === f.prop);
    rows = applyHitFilters(rows, f);
    rows.sort((a, b) => compareBySort(a, b, f.sort));
    if (f.game) rows = withFiveFirst(rows);
    const showEveryRow = f.showAll || f.streakOnly || f.minHits > 0;
    return rows.slice(0, showEveryRow ? rows.length : 400);
  }

  if (f.game) return gameScopedRows(f.game);

  let picks = (d.props.games || []).flatMap((g) => g.picks || []);
  if (f.position) picks = picks.filter((r) => r.pos === f.position);
  if (f.prop) picks = picks.filter((r) => r.prop === f.prop);
  return picks;
}

function l5Cell(row) {
  if (!row.l5N) return `<span class="l5 none">—</span>`;
  const cls = row.streak ? "hot" : row.l5Hits / row.l5N >= 0.8 ? "warm" : "cold";
  const seq = String(row.l5Seq || "").split("").map((c) =>
    `<i class="${c === "W" ? "w" : "l"}">${c}</i>`).join("");
  const values = (row.l5Values || []).join(", ");
  const title = `Last ${row.l5N}: ${row.l5Hits} hit${row.l5Hits === 1 ? "" : "s"}` +
    (values ? ` · ${values}` : "") +
    (row.l5Avg != null ? ` · avg ${row.l5Avg}` : "") +
    " (most recent first)";
  return `<span class="l5 ${cls}" title="${esc(title)}">${row.l5Hits}/${row.l5N}` +
    (seq ? `<span class="seq">${seq}</span>` : "") + `</span>`;
}

function renderProps() {
  const d = state.dashboard;
  if (!d) return;
  const f = state.filters;
  const games = d.props.games || [];
  const rows = visiblePropRows();
  const search = f.search.trim();
  const weatherByGame = new Map(games.map((g) => [g.matchup, g.weather]));
  const wxGames = games.filter((g) => g.weather).length;
  const wxOutdoor = games.filter((g) => g.weather && !g.weather.indoor).length;
  const selectedGame = f.game ? games.find((g) => g.matchup === f.game) : null;
  const selectedRows = selectedGame ? (selectedGame.rows || []) : [];
  const selectedBook = selectedRows.filter((r) => r.src === "book");
  const filterBits = [selectedGame ? selectedGame.matchup : "", f.prop, f.position].filter(Boolean);
  const scopeLabel = filterBits.length ? `${filterBits.join(" · ")} · ` : "";

  $("#prop-count").textContent = scopeLabel + (search
    ? `${rows.length} match${rows.length === 1 ? "" : "es"}`
    : f.showAll || f.streakOnly || f.minHits > 0
      ? `${rows.length} ${f.position ? f.position + " " : ""}row${rows.length === 1 ? "" : "s"}`
      : `${rows.length} ${f.position ? f.position + " " : ""}target${rows.length === 1 ? "" : "s"} · best market per player`);

  const s = d.props.summary || {};
  const scopeSub = [s.position, s.prop].filter(Boolean).join(" · ");
  $("#prop-stats").innerHTML = [
    stat("Targets", s.selected || 0,
      `${scopeSub ? scopeSub + " · " : ""}${s.targetGames || 0} of ${s.games || 0} games`, "accent"),
    stat("5/5 props", s.fiveOfFive || 0, `${s.fourOfFive || 0} at 4/5+ · ${s.priced ? "real lines" : "est lines"}`, "amber"),
    stat("Players matched", s.matchedPlayers || 0, `${s.propPlayers || 0} with props · ${s.rows || 0} rows`, "blue"),
    stat("Game logs", d.props.logs && d.props.logs.available ? d.props.logs.players : "none",
      d.props.logs && d.props.logs.available ? `season ${d.props.logs.season}` : "refresh in Tools"),
    stat("Weather", wxOutdoor, `${wxGames} game(s) · ${weatherSourceName(d.props.weather)} · model only`, "blue"),
    stat("Lines", d.props.lines ? d.props.lines.count : 0, d.props.lines ? d.props.lines.source : "")
  ].join("");

  renderStreakBoard();
  renderPositionBoard();

  const tbody = $("#prop-table tbody");
  if (rows.length === 0) {
    tbody.innerHTML = "";
    const empty = $("#prop-empty");
    empty.hidden = false;
    if (selectedGame && selectedRows.length === 0) {
      if (selectedGame.started) {
        empty.textContent = `${selectedGame.matchup} has already kicked off. Player props can no longer be fetched for it.`;
      } else {
        empty.innerHTML = `No player props are loaded for <b>${esc(selectedGame.matchup)}</b>.<br>` +
          `<button id="btn-fetch-game" class="btn" type="button">Fetch this game's props</button>`;
        $("#btn-fetch-game").addEventListener("click", () => fetchGameProps(selectedGame));
      }
    } else if (selectedGame && selectedBook.length === 0) {
      if (selectedGame.started) {
        empty.textContent = `${selectedGame.matchup} has already kicked off. Only estimated lines are available.`;
      } else {
        empty.innerHTML = `Only estimated lines are available for <b>${esc(selectedGame.matchup)}</b>.<br>` +
          `<button id="btn-fetch-game" class="btn" type="button">Fetch this game's props</button>`;
        $("#btn-fetch-game").addEventListener("click", () => fetchGameProps(selectedGame));
      }
    } else if (selectedGame) {
      empty.textContent = (d.props.logs && d.props.logs.available)
        ? `No ${selectedGame.matchup} props matched these filters. Lower the z threshold, clear the search or prop filter, or turn off the streak filter.`
        : `No ${selectedGame.matchup} props matched. Game logs are not loaded yet; the board still works, but L5 will show —.`;
    } else {
      empty.textContent = (d.props.logs && d.props.logs.available)
        ? "No props matched these filters. Lower the z threshold, clear the search or prop filter, or turn off the streak filter."
        : "No prop targets matched. Game logs are not loaded yet; the board still works, but L5 will show —.";
    }
  } else {
    $("#prop-empty").hidden = true;
    tbody.innerHTML = rows.map((r) => `<tr>
      <td class="dim nowrap">${esc(r.game)}${weatherBadge(r.weather || weatherByGame.get(r.game))}</td>
      <td class="strong nowrap">${esc(r.player)}</td>
      <td class="dim">${esc(r.pos)}</td>
      <td class="nowrap">${esc(r.prop)}</td>
      <td class="num">${one(r.proj)}</td>
      <td class="num">${esc(r.line)}</td>
      <td class="dim src-${esc(r.src)}">${esc(r.src)}</td>
      <td class="${sideClass(r.side)}">${esc(r.side)}</td>
      <td class="num ${Number(r.delta) >= 0 ? "side-over" : "side-under"}">${signed(r.delta)}</td>
      <td class="num">${two(r.z)}</td>
      <td>${confPill(r.conf)}</td>
      <td>${l5Cell(r)}</td>
      <td class="dim" title="${esc(r.why)}">${esc(r.why)}</td>
    </tr>`).join("");
  }

  const badge = $("#prop-badge");
  const hot = s.selected || 0;
  badge.hidden = hot === 0;
  badge.textContent = hot;
}

function renderStreakBoard() {
  const d = state.dashboard;
  const grid = $("#streak-grid");
  const empty = $("#streak-empty");
  const note = $("#streak-note");
  const toggle = $("#streak-toggle");
  const f = state.filters;
  const activePos = f.position || positionFromSearch(f.search);
  const rows = searchFilteredRows(allPropRows());
  const logs = d.props.logs || {};
  const weatherByGame = new Map((d.props.games || []).map((g) => [g.matchup, g.weather]));

  if (!logs.available) {
    grid.innerHTML = "";
    empty.hidden = false;
    note.textContent = "no game logs loaded";
    if (toggle) toggle.hidden = true;
    return;
  }
  empty.hidden = true;

  // Prefer real book lines for the headline board; fall back to role-baseline
  // estimates only when the slate has no priced props at all.
  const priced = rows.filter((r) => r.src === "book");
  let pool = priced.length ? priced : rows;
  const usingBook = priced.length > 0;
  pool = applyHitFilters(pool, f);

  // 5/5 first, then 4/5, then the rest by hit count and edge.
  const sorted = pool.slice().sort((a, b) =>
    b.l5Hits - a.l5Hits ||
    b.l5N - a.l5N ||
    Math.abs(b.zRaw) - Math.abs(a.zRaw));

  // The compact board always shows every 5/5 match (never hidden by the
  // 12-card cap) and fills the remaining cards with the best available plays.
  // "Show all" / any hit-streak filter expands to every matching prop.
  const showEvery = f.showAll || f.streakOnly || f.minHits > 0;
  const five = sorted.filter(isFive);
  const rest = sorted.filter((r) => !isFive(r));
  const visible = showEvery
    ? sorted
    : five.concat(rest.slice(0, Math.max(0, 12 - five.length)));

  const srcLabel = usingBook ? "real lines" : "est lines";
  const scopeLabel = [f.game, f.prop, activePos].filter(Boolean).join(" · ");
  const scopePrefix = scopeLabel ? `${scopeLabel} · ` : "";
  const scopeText = scopeLabel || "this slate";
  const fiveCount = visible.filter(isFive).length;
  const filled = visible.length > fiveCount;
  const hiddenCount = pool.length - visible.length;

  if (!visible.length) {
    note.textContent = `no props match ${scopeText}`;
    grid.innerHTML = `<div class="empty" style="grid-column:1/-1">No player props matched these filters for ${esc(scopeText)}. Clear the prop, game or L5 filters, or turn off Only 5/5.</div>`;
    if (toggle) toggle.hidden = true;
    return;
  }

  const countText = visible.length === pool.length
    ? `${visible.length} shown`
    : `${visible.length} of ${pool.length} shown`;
  const hitText = fiveCount ? `${fiveCount} at 5/5` : "no 5/5 hit";
  const mixText = filled ? (fiveCount ? " · rest best available" : " · best available") : "";
  note.textContent = `${scopePrefix}${countText} · ${hitText}${mixText} · ${srcLabel} · click to filter`;

  if (toggle) {
    toggle.hidden = false;
    if (f.showAll) {
      toggle.textContent = "Top hits only";
      toggle.title = "Hide lower-hit props and return to the compact board";
    } else {
      toggle.hidden = hiddenCount <= 0;
      toggle.textContent = `Show all ${pool.length}`;
      toggle.title = `Show all ${pool.length} matching props, regardless of L5 hits`;
    }
  }

  grid.innerHTML = visible.map((r) => {
    const cls = isFive(r) ? "" : r.l5Hits >= 4 ? " warm" : " cold";
    const values = (r.l5Values || []).slice(0, 5).join(" · ");
    const wx = weatherShort(weatherByGame.get(r.game));
    return `<div class="streak-item${cls}" data-player="${esc(r.player)}" title="Filter to ${esc(r.player)}">
      <div class="top">
        <div>
          <div class="name">${esc(r.player)}</div>
          <div class="meta">${esc(r.team)} · ${esc(r.pos)} · ${esc(r.game)}${wx ? ` · ${esc(wx)}` : ""}</div>
        </div>
        <span class="badge-hot">${r.l5N ? `${r.l5Hits}/${r.l5N}` : "–"}</span>
      </div>
      <div class="line">
        <b class="${sideClass(r.side)}">${esc(r.side)}</b>
        <span>${esc(r.prop)}</span>
        <span class="dim">${esc(r.line)}</span>
        <span class="dim">·</span>
        <span class="dim">z ${two(r.z)}</span>
      </div>
      <div class="scores">L5: ${esc(values || "—")}</div>
    </div>`;
  }).join("");

  grid.querySelectorAll(".streak-item").forEach((el) => {
    el.addEventListener("click", () => {
      state.filters.search = el.dataset.player;
      $("#search").value = state.filters.search;
      saveFilters();
      renderProps();
      $("#prop-table").scrollIntoView({ behavior: "smooth", block: "start" });
    });
  });
}

function renderPositionBoard() {
  const d = state.dashboard;
  if (!d) return;
  const f = state.filters;
  const grid = $("#position-grid");
  const empty = $("#position-empty");
  const note = $("#position-note");
  const logs = d.props.logs || {};

  if (!logs.available) {
    grid.innerHTML = "";
    empty.hidden = false;
    empty.textContent = "No player log data yet. Open Tools & data and refresh game logs.";
    note.textContent = "";
    return;
  }

  // Prefer real book lines; fall back to estimates when the current
  // game/prop/position scope has none priced.
  const activePos = f.position || positionFromSearch(f.search);
  const scopedAll = searchFilteredRows(allPropRows());
  const priced = scopedAll.filter((r) => r.src === "book");
  const scoped = priced.length ? priced : scopedAll;
  const usingBook = priced.length > 0;
  const positions = activePos ? POSITIONS.filter((p) => p === activePos) : POSITIONS;
  grid.classList.toggle("single", Boolean(activePos));
  const groups = positions.map((pos) => {
    let rows = scoped.filter((r) => r.pos === pos);
    if (f.minHits > 0) rows = rows.filter((r) => r.l5N >= 5 && r.l5Hits >= f.minHits);
    if (f.streakOnly) rows = rows.filter((r) => r.streak);
    rows = rows.filter((r) => Math.abs(r.zRaw) >= f.minZ);

    // One market per player, keeping the strongest edge.
    const best = new Map();
    for (const r of rows) {
      const cur = best.get(r.player);
      if (!cur || Math.abs(r.zRaw) > Math.abs(cur.zRaw)) best.set(r.player, r);
    }
    let list = Array.from(best.values());
    if (f.sort === "streak") {
      list.sort((a, b) =>
        b.l5Hits - a.l5Hits || b.l5N - a.l5N || Math.abs(b.zRaw) - Math.abs(a.zRaw));
    } else {
      list.sort((a, b) => Math.abs(b.zRaw) - Math.abs(a.zRaw));
    }
    if (f.game) list = withFiveFirst(list);
    return { pos, rows: list.slice(0, 5), total: list.length };
  });

  const shown = groups.reduce((n, g) => n + g.rows.length, 0);
  if (!shown) {
    grid.innerHTML = "";
    empty.hidden = false;
    note.textContent = "";
    return;
  }
  empty.hidden = true;

  const srcLabel = usingBook ? "real lines" : "est lines";
  note.textContent = `${groups.length} position${groups.length === 1 ? "" : "s"} · top 5 by model edge · ${srcLabel} · click to filter`;

  grid.innerHTML = groups.map(({ pos, rows, total }) => {
    const body = rows.length
      ? rows.map((r, i) => {
        const cls = r.streak ? "hot" : r.l5Hits / Math.max(1, r.l5N) >= 0.8 ? "warm" : "cold";
        const l5 = r.l5N ? `${r.l5Hits}/${r.l5N}` : "—";
        return `<div class="pos-item" data-player="${esc(r.player)}" title="Filter to ${esc(r.player)}">
          <span class="pos-rank">${i + 1}</span>
          <div class="pos-body">
            <div class="pos-name">${esc(r.player)}</div>
            <div class="pos-play"><span class="pos-team">${esc(r.team)}</span> · <b class="${sideClass(r.side)}">${esc(r.side)}</b> ${esc(r.prop)} <b>${esc(r.line)}</b></div>
          </div>
          <div class="pos-right">
            <span class="pos-z ${Number(r.z) >= 0 ? "side-over" : "side-under"}">${signed(r.z, 2)}</span>
            <span class="l5 ${cls}">${esc(l5)}</span>
          </div>
        </div>`;
      }).join("")
      : `<div class="pos-empty">No ${pos} targets for these filters</div>`;
    const count = total > rows.length ? `top ${rows.length} of ${total}` : `${total} target${total === 1 ? "" : "s"}`;
    return `<section class="pos-col">
      <div class="pos-col-head"><h3>${pos}</h3><span class="muted">${count}</span></div>
      <div class="pos-list">${body}</div>
    </section>`;
  }).join("");

  grid.querySelectorAll(".pos-item").forEach((el) => {
    el.addEventListener("click", () => {
      state.filters.search = el.dataset.player;
      $("#search").value = state.filters.search;
      saveFilters();
      renderProps();
      $("#prop-table").scrollIntoView({ behavior: "smooth", block: "start" });
    });
  });
}

// ------------------------------------------------------------------ tools ---

async function loadStatus() {
  if (!state.slate) return;
  try {
    state.status = await api("/api/status?slate=" + encodeURIComponent(state.slate));
    const s = state.status;
    const rows = [
      ["Data folder", s.dataDir],
      ["Slate", s.slate ? `${s.slate.leaf} · ${s.slate.season} week ${s.slate.week} · ${s.slate.games} games` : "-"],
      ["Book lines", `${s.lines.count} line(s) · ${s.lines.source}`],
      ["Game logs", s.logs.available
        ? `${s.logs.players} player(s) · ${s.logs.season} season · generated ${String(s.logs.generated || "").slice(0, 16).replace("T", " ")}`
        : "not loaded (run Game logs)"],
      ["Team form", s.form && s.form.available
        ? `${s.form.teams} team(s) · ${s.form.games} game(s) · generated ${String(s.form.generated || "").slice(0, 16).replace("T", " ")}`
        : "not loaded (run Team form)"],
      ["Weather", s.weather && s.weather.available
        ? `${s.weather.games} game(s) · ${weatherSourceName(s.weather.source)} · ${String(s.weather.fetchedAt || "").slice(0, 16).replace("T", " ")} UTC`
        : "loads automatically (no key)"],
      ["Odds API key", s.oddsKey ? "configured on the server" : "not set (paste one below)"],
      ["Password", s.auth ? (s.authUser ? `on · user ${s.authUser}` : "on (any username)") : "off"]
    ];
    $("#status-list").innerHTML = rows.map(([k, v]) =>
      `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("");

    $("#odds-hint").textContent = s.oddsKey
      ? "A key is configured on the server. Leave the field blank to use it."
      : "No server key. A pasted key is sent to this server for the request only; it is not written to disk.";

    $("#footer-meta").textContent = `${s.slate ? `${s.slate.season} week ${s.slate.week}` : ""} · data ${s.dataDir}`;
  } catch (err) {
    toast(err.message, true);
  }
}

function jobLog(text) {
  const el = $("#job-log");
  el.hidden = false;
  el.textContent = text;
}

async function fetchGameProps(game) {
  if (!game || game.started) {
    toast("This game has already kicked off; props cannot be fetched.", true);
    return;
  }
  const key = $("#odds-key").value.trim();
  const hasServerKey = Boolean(state.status && state.status.oddsKey);
  if (!key && !hasServerKey) {
    toast("Paste an Odds API key in Tools & data first.", true);
    setTab("tools");
    $("#odds-key").focus();
    return;
  }
  const ok = window.confirm(
    `Fetch player props for ${game.matchup} only?\n\nThis uses The Odds API quota for that one game.`
  );
  if (!ok) return;
  await runJob("lines", { game: game.matchup });
}

async function runJob(kind, opts = {}) {
  const labels = {
    logs: "Refreshing game logs from ESPN...",
    h2h: "Rebuilding head-to-head cache from ESPN...",
    "team-form": "Refreshing team last-5 form from ESPN...",
    "game-lines": "Refreshing game lines from ESPN...",
    weather: "Fetching game-day weather from Open-Meteo...",
    lines: "Fetching player prop lines from The Odds API..."
  };
  if (kind === "lines" && opts.game) labels.lines = `Fetching props for ${opts.game}...`;
  overlay(labels[kind] || "Working...");
  try {
    const body = { slate: state.slate, ...opts };
    if (kind === "lines") {
      const key = $("#odds-key").value.trim();
      if (key) body.apiKey = key;
    }
    const res = await api(`/api/refresh/${kind}`, { method: "POST", body: JSON.stringify(body) });

    let msg = "Done.";
    if (kind === "logs") msg = `${res.counts.players} player logs for ${res.season} (${res.counts.failed} failed, ${res.counts.missing} unmatched) in ${res.seconds}s.`;
    if (kind === "h2h") {
      const skipped = (res.skippedStarted || []).length;
      msg = `${res.pairs} matchup(s), ${res.games} game(s) cached in ${res.seconds}s` +
        (skipped ? ` · ${skipped} started game(s) skipped.` : ".");
    }
    if (kind === "team-form") {
      msg = `${res.teams} team(s), ${res.games} completed game(s) cached in ${res.seconds}s` +
        (res.failed ? ` · ${res.failed} failed.` : ".");
    }
    if (kind === "lines") {
      const skipped = (res.skippedStarted || []).length;
      const scope = res.game ? ` for ${res.game}` : "";
      msg = `${res.rows} prop line(s)${scope} from ${res.events} upcoming game(s)` +
        (skipped ? ` · ${skipped} started game(s) skipped.` : ".");
    }
    if (kind === "game-lines") {
      const skipped = (res.skippedStarted || []).length;
      const unpriced = (res.unpriced || []).length;
      msg = `${res.updated} game line(s) updated` +
        (skipped ? ` · ${skipped} started game(s) skipped` : "") +
        (unpriced ? ` · ${unpriced} kept (no full odds)` : "") + ".";
    }
    if (kind === "weather") {
      msg = `${res.games} game(s) · ${res.outdoor} outdoor · ${weatherSourceName(res.source)}` +
        (res.fetchedAt ? ` · ${String(res.fetchedAt).slice(0, 16).replace("T", " ")} UTC` : "") + ".";
    }
    toast(msg);
    jobLog(JSON.stringify(res, null, 2));

    await loadDashboard();
    await loadStatus();
  } catch (err) {
    toast(err.message, true);
    jobLog(err.message);
  } finally {
    hideOverlay();
  }
}

// ------------------------------------------------------------------- tabs ---

function setTab(tab) {
  state.tab = tab;
  $$(".tab").forEach((b) => {
    const on = b.dataset.tab === tab;
    b.classList.toggle("active", on);
    b.setAttribute("aria-selected", on ? "true" : "false");
  });
  $$(".tab-panel").forEach((p) => { p.hidden = p.id !== `tab-${tab}`; });
  history.replaceState(null, "", `#${tab}`);
}

// --------------------------------------------------------------- controls ---

function weatherSourceName(source) {
  return source === "nws" ? "NWS" : "Open-Meteo";
}

function weatherShort(w) {
  if (!w) return "";
  if (w.indoor) return "dome";
  return (w.impact && w.impact.short) || "";
}

function weatherBadge(w) {
  const short = weatherShort(w);
  if (!short || short === "dome") {
    return w && w.indoor ? `<span class="wx wx-in" title="Indoor or roofed stadium">dome</span>` : "";
  }
  const severity = (w.impact && w.impact.severity) || "mild";
  const cls = severity === "high" ? " wx-high" : severity === "moderate" ? " wx-mid" : "";
  const title = (w.impact && w.impact.label) || short;
  return `<span class="wx${cls}" title="${esc(title)}">${esc(short)}</span>`;
}

function syncPropOptions() {
  const sel = $("#prop");
  if (!sel || !state.dashboard) return;
  const rows = allPropRows();
  const extra = Array.from(new Set(rows.map((r) => r.prop))).filter((p) => p && !PROPS.includes(p));
  const present = PROPS.concat(extra).filter((p) => rows.some((r) => r.prop === p));
  const sig = present.join("|");
  if (sel.dataset.sig !== sig) {
    sel.innerHTML = `<option value="">Any</option>` +
      present.map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join("");
    sel.dataset.sig = sig;
  }
  if (state.filters.prop && !present.includes(state.filters.prop)) {
    state.filters.prop = "";
    saveFilters();
  }
  sel.value = state.filters.prop || "";
}

function syncGameOptions() {
  const sel = $("#game");
  if (!sel || !state.dashboard) return;
  const games = state.dashboard.props.games || [];
  const sig = games.map((g) =>
    `${g.matchup}|${g.started ? 1 : 0}|${g.time || ""}|${weatherShort(g.weather)}`).join(";");
  if (sel.dataset.sig !== sig) {
    sel.innerHTML = `<option value="">All games</option>` + games.map((g) => {
      const wx = weatherShort(g.weather);
      const tag = g.started ? " · started" : `${g.time ? ` · ${g.time}` : ""}${wx ? ` · ${wx}` : ""}`;
      return `<option value="${esc(g.matchup)}">${esc(g.matchup + tag)}</option>`;
    }).join("");
    sel.dataset.sig = sig;
  }
  if (state.filters.game && !games.some((g) => g.matchup === state.filters.game)) {
    state.filters.game = "";
    saveFilters();
  }
  sel.value = state.filters.game || "";
}

function syncControls() {
  const f = state.filters;
  $("#pick-date").value = f.date;
  $("#pick-date").disabled = f.scope !== "date";
  $$("#scope-seg button").forEach((b) => b.classList.toggle("active", b.dataset.scope === f.scope));
  $("#include-final").checked = f.includeFinal;

  $("#per-game").value = f.perGame;
  $("#min-z").value = f.minZ;
  $("#min-hits").value = String(f.minHits);
  $("#position").value = f.position || "";
  syncPropOptions();
  syncGameOptions();
  $("#sort").value = f.sort;
  $("#streak-only").checked = f.streakOnly;
  $("#show-all").checked = f.showAll;
  $("#search").value = f.search;
}

function bindControls() {
  let timer = null;
  const reloadSoon = () => {
    saveFilters();
    clearTimeout(timer);
    timer = setTimeout(loadDashboard, 280);
  };
  const reloadNow = () => { saveFilters(); loadDashboard(); };

  $("#slate").addEventListener("change", (e) => {
    state.slate = e.target.value;
    state.filters.scope = "all";
    state.filters.game = "";
    localStorage.setItem(LS.slate, state.slate);
    loadStatus();
    reloadNow();
  });

  $("#btn-refresh").addEventListener("click", () => { loadDashboard(); loadStatus(); });

  $$("#scope-seg button").forEach((b) => b.addEventListener("click", () => {
    state.filters.scope = b.dataset.scope;
    if (state.filters.scope === "date") {
      const dates = (state.dashboard?.predictions.rows || []).map((r) => r.date);
      if (dates.length && !dates.includes(state.filters.date)) state.filters.date = dates[0];
    }
    syncControls();
    reloadNow();
  }));

  $("#pick-date").addEventListener("change", (e) => {
    state.filters.date = e.target.value || today;
    reloadNow();
  });
  $("#include-final").addEventListener("change", (e) => {
    state.filters.includeFinal = e.target.checked;
    reloadNow();
  });

  $("#per-game").addEventListener("change", (e) => {
    state.filters.perGame = Math.max(0, Math.min(20, Number(e.target.value) || 0));
    reloadSoon();
  });
  $("#min-z").addEventListener("change", (e) => {
    state.filters.minZ = Math.max(0, Number(e.target.value) || 0);
    reloadSoon();
  });
  $("#min-hits").addEventListener("change", (e) => {
    state.filters.minHits = Number(e.target.value) || 0;
    state.filters.streakOnly = state.filters.minHits === 5;
    syncControls();
    reloadSoon();
  });
  $("#position").addEventListener("change", (e) => {
    state.filters.position = e.target.value || "";
    saveFilters();
    renderProps();   // filter the table and boards immediately
    reloadSoon();    // refresh server-selected picks and summary counts
  });
  $("#prop").addEventListener("change", (e) => {
    state.filters.prop = e.target.value || "";
    saveFilters();
    renderProps();   // filter the board and table immediately
    reloadNow();     // re-select one market per player inside the chosen prop
  });
  $("#game").addEventListener("change", (e) => {
    state.filters.game = e.target.value || "";
    saveFilters();
    renderProps();   // game scope is applied client-side
  });
  $("#sort").addEventListener("change", (e) => {
    state.filters.sort = e.target.value;
    reloadSoon();
  });
  $("#streak-only").addEventListener("change", (e) => {
    state.filters.streakOnly = e.target.checked;
    state.filters.minHits = e.target.checked ? 5 : 0;
    syncControls();
    reloadNow();
  });
  $("#show-all").addEventListener("change", (e) => {
    state.filters.showAll = e.target.checked;
    saveFilters();
    renderProps();
    reloadSoon();
  });
  $("#streak-toggle").addEventListener("click", () => {
    state.filters.showAll = !state.filters.showAll;
    syncControls();
    saveFilters();
    renderProps();
    reloadSoon();
  });
  $("#search").addEventListener("input", (e) => {
    state.filters.search = e.target.value;
    saveFilters();
    renderProps();
  });

  $$(".tab").forEach((b) => b.addEventListener("click", () => setTab(b.dataset.tab)));

  $("#btn-logs").addEventListener("click", () => runJob("logs"));
  $("#btn-h2h").addEventListener("click", () => runJob("h2h"));
  $("#btn-team-form").addEventListener("click", () => runJob("team-form"));
  $("#btn-game-lines").addEventListener("click", () => runJob("game-lines"));
  $("#btn-weather").addEventListener("click", () => runJob("weather"));
  $("#btn-lines").addEventListener("click", () => runJob("lines"));
}

function renderAll() {
  syncControls();
  renderPicks();
  renderProps();
}

async function boot() {
  bindControls();
  const hash = location.hash.replace("#", "");
  if (["picks", "props", "tools"].includes(hash)) setTab(hash);
  try {
    await loadSlates();
    await loadDashboard();
    await loadStatus();
    if (state.tab === "props") $("#tab-props").hidden = false;
  } catch (err) {
    setConn(false, "Error");
    toast(err.message, true);
  }
}

boot();
