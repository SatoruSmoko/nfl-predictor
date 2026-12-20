// File-system data access for the web app. Everything is read from the same
// data/ folder the PowerShell scripts use, so the web app and CLI stay in sync.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

export const ROOT_DIR = ROOT;
export const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(ROOT, "data");

const RESERVED = /^(h2h|usage-|props-lines-|player-logs-|weather-|team-form-)/i;

function readText(file) {
  let text = fs.readFileSync(file, "utf8");
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  return text;
}

function readJson(file) {
  try {
    return JSON.parse(readText(file));
  } catch (err) {
    throw new Error(`Could not parse ${path.basename(file)}: ${err.message}`);
  }
}

export function listSlates() {
  if (!fs.existsSync(DATA_DIR)) return [];
  const out = [];
  for (const name of fs.readdirSync(DATA_DIR)) {
    if (!name.toLowerCase().endsWith(".json")) continue;
    if (RESERVED.test(name)) continue;
    const file = path.join(DATA_DIR, name);
    try {
      const doc = readJson(file);
      if (!Array.isArray(doc.games)) continue;
      const stat = fs.statSync(file);
      out.push({
        leaf: name,
        season: doc.season || 0,
        week: doc.week || 0,
        games: doc.games.length,
        updated: stat.mtime.toISOString(),
        source: doc.source || ""
      });
    } catch {
      // Ignore files that are not slates (or are being written).
    }
  }
  out.sort((a, b) => (b.season - a.season) || (b.week - a.week) || a.leaf.localeCompare(b.leaf));
  return out;
}

export function slatePath(leaf) {
  if (!leaf || path.basename(leaf) !== leaf || !/\.json$/i.test(leaf)) {
    throw new Error("Invalid slate name.");
  }
  const file = path.join(DATA_DIR, leaf);
  if (!fs.existsSync(file)) throw new Error(`Slate not found: ${leaf}`);
  return file;
}

export function loadSlate(leaf) {
  const file = slatePath(leaf);
  const doc = readJson(file);
  return { ...doc, path: file, leaf };
}

export function defaultSlate() {
  const slates = listSlates();
  if (slates.length === 0) throw new Error("No slate JSON files in data/.");
  return slates[0].leaf;
}

export function usagePath(season) {
  const exact = path.join(DATA_DIR, `usage-${season}.json`);
  if (fs.existsSync(exact)) return exact;
  const candidates = fs.existsSync(DATA_DIR)
    ? fs.readdirSync(DATA_DIR).filter((n) => /^usage-.*\.json$/i.test(n)).sort()
    : [];
  if (candidates.length === 0) throw new Error(`No usage file for season ${season} in data/.`);
  return path.join(DATA_DIR, candidates[candidates.length - 1]);
}

export function loadUsage(season) {
  const file = usagePath(season);
  return { ...readJson(file), path: file, leaf: path.basename(file) };
}

export function h2hPath() {
  return path.join(DATA_DIR, "h2h.json");
}

export function loadH2H() {
  const file = h2hPath();
  if (!fs.existsSync(file)) return null;
  const doc = readJson(file);
  if (!doc || !doc.pairs) return null;
  const map = new Map();
  for (const [key, node] of Object.entries(doc.pairs)) {
    map.set(key, Array.isArray(node.games) ? node.games : []);
  }
  return { map, leaf: path.basename(file), generated: doc.generated || "" };
}

export function linesPath(slateLeaf) {
  const base = slateLeaf.replace(/\.json$/i, "");
  return path.join(DATA_DIR, `props-lines-${base}.csv`);
}

export function logsPath(season) {
  return path.join(DATA_DIR, `player-logs-${season}.json`);
}

export function loadLogs(season) {
  const file = logsPath(season);
  if (!fs.existsSync(file)) return null;
  try {
    return { ...readJson(file), path: file, leaf: path.basename(file) };
  } catch {
    return null;
  }
}

export function teamFormPath(season) {
  return path.join(DATA_DIR, `team-form-${season}.json`);
}

export function loadTeamForm(season) {
  const file = teamFormPath(season);
  if (!fs.existsSync(file)) return null;
  try {
    return { ...readJson(file), path: file, leaf: path.basename(file) };
  } catch {
    return null;
  }
}

// Minimal RFC 4180 parser (quoted fields + doubled quotes).
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; }
        else quoted = false;
      } else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n") {
      row.push(cell);
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
      cell = "";
    } else if (ch !== "\r") cell += ch;
  }
  row.push(cell);
  if (row.length > 1 || row[0] !== "") rows.push(row);
  return rows;
}

export function loadLines(slateLeaf) {
  const file = linesPath(slateLeaf);
  const map = new Map();
  if (!fs.existsSync(file)) return { map, source: "role baseline", file: null, count: 0 };

  const rows = parseCsv(readText(file));
  if (rows.length < 2) return { map, source: "role baseline", file, count: 0 };

  const header = rows[0].map((h) => h.trim().toLowerCase());
  const iPlayer = header.indexOf("player");
  const iProp = header.indexOf("prop");
  const iLine = header.indexOf("line");
  if (iPlayer < 0 || iProp < 0 || iLine < 0) {
    throw new Error(`Lines CSV needs Player,Prop,Line columns: ${path.basename(file)}`);
  }

  for (let i = 1; i < rows.length; i++) {
    const cells = rows[i];
    const player = (cells[iPlayer] || "").trim();
    const prop = (cells[iProp] || "").trim();
    const line = (cells[iLine] || "").trim();
    if (!player || !prop || !line) continue;
    const value = Number(line);
    if (!Number.isFinite(value)) continue;
    map.set(`${player.toLowerCase()}|${prop.toLowerCase()}`, value);
  }
  return {
    map,
    source: map.size > 0 ? path.basename(file) : "role baseline",
    file,
    count: map.size
  };
}
