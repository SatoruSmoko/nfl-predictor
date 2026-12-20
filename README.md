# NFL predictor

A small, rerunnable NFL win-probability model. No API keys, no dependencies —
Windows PowerShell 5.1 only. There is also a native desktop app built from the
same model (see [Desktop app](#desktop-app)).

## Run it

```powershell
cd O:\Ai\nfl-predictor
.\Get-H2H.ps1                              # refresh head-to-head results (needs internet)
.\Get-PropsLines.ps1                       # optional: fetch book lines (needs an Odds API key)
.\Predict-NFL.ps1                          # today's games
.\Predict-NFL.ps1 -Date 2026-11-15          # a specific day
.\Predict-NFL.ps1 -Date 2026-11-15 -IncludeMonday   # Sunday + MNF
.\Predict-NFL.ps1 -All                     # whole slate file
.\Predict-NFL.ps1 -IncludeFinal            # also re-score games already finished
```

Output goes to the console plus `results\nfl-predictions-<date>.csv` and `.md`.

Then turn the projections into player-prop targets:

```powershell
.\Props-NFL.ps1                             # newest predictions file
.\Props-NFL.ps1 -PerGame 5 -MinZ 0.35       # wider board
.\Props-NFL.ps1 -Lines .\data\props.csv     # price against your book
```

## Web app

The same model runs as a zero-dependency Node.js web app, so you can use it from
a phone or laptop outside the house. It reads the existing `data\` files and
adds a **last-5-games hit indicator** to every prop (see below).

### Run locally

```powershell
cd O:\Ai\nfl-predictor
node scripts\fetch-logs.js --season 2026   # one-time: cache ESPN game logs
node scripts\fetch-team-form.js --season 2026  # last-5 team results (momentum)
node server.js                             # or: npm start
```

Open <http://localhost:3000>. `npm start` is just `node server.js`; there are no
dependencies to install. If port 3000 is already taken, use another one:

```powershell
$env:PORT = 3100
node server.js          # http://localhost:3100
```

### Build a slate from ESPN

The bundled slates are hand-maintained. For a new week, generate one from
ESPN's public scoreboard (records, ET kickoffs, venues, time zones and
DraftKings spreads/totals/moneylines):

```powershell
node scripts\build-slate.js                 # ESPN's current week
node scripts\build-slate.js --week 14       # a specific week
node scripts\build-slate.js --season 2026 --week 14 --force   # overwrite
```

It writes `data\<season>-week<week>.json` in the same schema the CLI and web
app read, and refuses to overwrite an existing file without `--force`.

### Deploy

The app is a single Node 20+ process. Build the included Docker image or point a
host at `node server.js`.

#### Render (free plan)

A live deployment runs at <https://nfl-predictor-pv5a.onrender.com> behind Basic
auth. `render.yaml` describes it: `node server.js`, health check `/api/health`,
free plan in Oregon, with `APP_USERNAME` set in the Blueprint and `APP_PASSWORD`
entered in the Render dashboard.

Free-plan behavior to expect:

- The service sleeps after 15 minutes without traffic; the next request takes
  about a minute to wake it.
- The filesystem is reset on restart or sleep, so the slate, prop lines and logs
  committed under `data\` come back unchanged. Refreshes made in the UI last only
  until the next restart.
- 750 free instance hours per workspace each month. Attach a paid disk on
  `/app/data` (or set `DATA_DIR`) to keep refreshes across restarts.

```powershell
docker build -t nfl-predictor .
docker run --rm -p 3000:3000 `
  -e APP_USERNAME=brad `
  -e APP_PASSWORD=choose-one `
  -v "${PWD}\data:/app/data" `
  nfl-predictor
```

On Render, Railway, Fly.io or a VPS:

- Start command: `node server.js` (or use the `Dockerfile`).
- Set `APP_PASSWORD` before exposing it publicly. The server then requires HTTP
  Basic auth. Set `APP_USERNAME` as well to require a specific username;
  without it any username is accepted.
- Mount a persistent volume at `/app/data` (or set `DATA_DIR` to a writable
  path). Refreshes rewrite the cache files there; without a volume they reset on
  redeploy.
- Optional: set `ODDS_API_KEY` to enable the **Player props** refresh without
  pasting a key in the UI. A pasted key is used for that request only and is never stored.

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `HOST` | `0.0.0.0` | bind address |
| `APP_PASSWORD` | none | enables Basic auth when set |
| `APP_USERNAME` | none | required username when Basic auth is on (any if unset) |
| `ODDS_API_KEY` | none | server-side key for The Odds API |
| `DATA_DIR` | `./data` | where slates, usage, lines and logs live |

The **Tools & data** tab shows what is loaded and can refresh game logs,
head-to-head results, game lines, game-day weather and player props. Refreshes
write the same files the CLI uses, so the PowerShell commands and the web app
stay interchangeable. Games whose kickoff has passed are skipped: live and final
games are never re-priced, and a props refresh only prices the games still to
come. **Game lines (ESPN)** updates spreads/totals/moneylines without touching
the player-prop CSV; if ESPN has no full odds for a game, its existing line is
kept. **Player props** updates the prop lines without touching the slate lines.
A single-game refresh from the props tab merges that game's rows into the CSV
and leaves every other game's props alone.

On the picks board, each projected score also shows the scoring mix below it
(for example `BUF: 3 TD · 1 FG`), so a 24-20 projection reads as three
touchdowns and a field goal for one side and two touchdowns plus two field
goals for the other. The mix uses league-average scoring rates (about 2.4
touchdowns and 1.7 field goals per team per game) and never shows safeties.
A few totals cannot be reached exactly with touchdowns and field goals, so
those appear with a leading `≈` (for example `≈2 TD` for 15 points). Hovering
a score spells the mix out in full words.

### Last-5 hit indicator

Every prop row and the dedicated **Last-5 hit board** show how many of the
player's last five games cleared the current line on the side the model likes:

- `5/5` means all five cleared it; `4/5`, `3/5` and so on are partial hits.
- The **Last-5 hit board** lists 5/5 props first (every 5/5 matching the
  current filters is always shown, never cut off by the card cap), then 4/5
  props, then fills the remaining cards with the best available plays.
- **Show all** (the toolbar checkbox or the board's **Show all N** button)
  expands the board and the target table to every matching prop, regardless of
  L5 hits or the per-game cap. **Only 5/5**, **Min L5 hits** and the **Prop**
  picker scope both the table and the boards.
- Only games **strictly before** the slate game's kickoff are counted, so a
  later result can never leak into an earlier pick.
- **Over** needs the stat to be greater than the line; **Under** needs it to be
  lower. Pushes count as misses.
- Fewer than five games shows the real sample (`3/3`) and is never labelled a
  streak.
- Use **Min L5 hits** (Any, 3+, 4+, 5/5) or **Only 5/5** to see every matching
  prop, and **Sort → Hit streak first** to rank by the indicator.
- When a real book-line file is loaded for the slate, the headline counts, the
  **Last-5 hit board** and the target list use those priced props only. A player
  with no book line still shows up when you search for them, marked `est`
  (role-baseline estimate). A slate or prop with no book lines falls back to
  estimating every prop.

The colors in the sequence (`W L W W W`) are the last five games, most recent
first. Streaks are confirmation, not a guarantee: the edge (`z`) remains the
forecast, and role, opponent, injuries and game script still matter.

### Position and prop views

Use the **Position** picker to scope the target table, stats and both boards to
QB, RB, WR or TE, and the **Prop** picker to scope them to a single market
(Pass yds, Pass TD, INT, Rush yds, Carries, Rec, Rec yds, Rush TD or Rec TD).
The **Top 5 by position** board ranks the best five targets at each position by
model edge (one market per player, real book lines when available); click a row
to filter the table to that player. The search box also understands `QB`,
`quarterback`, `RB`, `running back`, `WR`, `wide receiver`, `TE` and `tight end`,
including plurals.

The same search box matches teams as well as players: `Eagles`,
`Philadelphia`, `PHI`, `Bills` or `Buffalo` all filter the target table and
both boards to that team's players. Short terms match abbreviations exactly,
so `PHI` shows Eagles players only and does not also pull in the Dolphins.

### Game picker

The **Game** picker in **Player props** scopes the target table, stats and both
boards to one matchup. Within a selected game, 5/5 props are listed first for
the current prop/game scope, and **Show all** reveals every matching prop. If
that game has no prop rows yet, the empty state offers to fetch props for that
game only; confirm the prompt and the app uses The Odds API for that matchup
without replacing the other games in the CSV. Games whose kickoff has passed are
marked **started** and cannot be fetched again.

### Weather

Outdoor games get a game-day forecast from [Open-Meteo](https://open-meteo.com),
which is free and needs no API key. The first dashboard load for a slate fetches
one hourly forecast for every outdoor venue, caches it in
`data/weather-<slate>.json` for three hours, and the **Weather (Open-Meteo)**
button refreshes it on demand. Domes and retractable roofs are treated as
neutral because free sources do not say whether the roof is open.

Weather only shades the **model's own projections**, never the book lines in
`props-lines-*.csv`. Wind and gusts trim passing and receiving volume, rain and
snow add a smaller hit, extreme cold is a minor drag, and the run game gets a
small boost. Each affected game shows a badge (for example `22 mph` or `dome`)
and the reason appears in the `why` column. The effect is deliberately modest:
book totals and prop lines already price in the forecast.

If Open-Meteo rate-limits the host, the app falls back to the National Weather
Service (`api.weather.gov`, also free and keyless) for US venues. NWS only
forecasts seven days out, so very early slates may have no weather until
kickoff gets closer.

### Web files

| File | Purpose |
|---|---|
| `server.js` | HTTP server, API routes, Basic auth, static files |
| `lib/model.js` | Node port of the prediction + props model and the L5 logic |
| `lib/data.js` | slate/usage/lines/h2h/log loading and CSV parsing |
| `lib/logs.js` | ESPN roster + game-log fetcher (writes `player-logs-<season>.json`) |
| `lib/h2h.js` | ESPN scoreboard fetcher (writes `h2h.json`) |
| `lib/team-form.js` | ESPN team-schedule fetcher + last-5 momentum (`team-form-<season>.json`) |
| `lib/odds.js` | The Odds API line fetcher (writes `props-lines-*.csv`) |
| `lib/weather.js` | Open-Meteo game-day forecast + model weather factors |
| `lib/espn.js` | shared ESPN scoreboard parsing (teams, kickoffs, odds) |
| `lib/game-lines.js` | refreshes slate spreads/totals/moneylines from ESPN |
| `lib/schedule.js` | kickoff/`gameStarted` helpers shared by every refresh |
| `lib/teams.js` | team name/city/nickname index used by the team search |
| `public/` | responsive dashboard (no framework, no build step) |
| `scripts/fetch-logs.js` | CLI wrapper for the game-log refresh |
| `scripts/fetch-team-form.js` | CLI wrapper for the team last-5 form refresh |
| `scripts/build-slate.js` | builds a weekly slate from ESPN's scoreboard + odds |
| `test/parity.test.js` | diffs the Node model against `results\*.csv` |
| `test/streaks.test.js` | L5 cutoff, direction, short-sample and filter tests |
| `test/team-form.test.js` | team momentum cutoff, model effect and ESPN schedule parsing |
| `test/schedule.test.js` | kickoff conversion, started-game and team-search tests |
| `test/refresh.test.js` | started-game guards for prop and game-line refreshes |
| `test/weather.test.js` | Open-Meteo sampling, dome neutrality and model shading |
| `test/scoring.test.js` | projected-score touchdown/field-goal breakdown |

```powershell
node --test   # model parity, last-5, kickoff, weather and refresh tests
```

## Desktop app

`dist\NFL Predictor.exe` is a standalone WinForms window around the same model.
It needs nothing but the .NET Framework that ships with Windows, and it reads
the same `data\*.json` slates and writes the same `results\*.csv` / `.md` files.

```powershell
.\build.ps1                # compile + refresh shortcuts
.\build.ps1 -NoShortcut    # compile only
.\build.ps1 -Run           # compile, then launch
```

The build uses the in-box C# 5 compiler (`csc.exe`), so the sources in `src\`
must stay C# 5: no string interpolation, `?.`, tuples or auto-property
initializers. `tools\New-AppIcon.ps1` draws `assets\app.ico` the first time;
`tools\Install-Shortcuts.ps1` puts a shortcut on the desktop and in the Start
menu (that is what the build runs unless you pass `-NoShortcut`).

What the window does:

| Area | Behaviour |
|---|---|
| Slate + options | pick a `data\*.json` file, then whole slate, one date, Monday games or finished games |
| Games tab | the picks table plus a detail line per game (travel, H2H, market) |
| Player props tab | the prop board with live filters for the z threshold, plays per game, every prop and free text |
| Settings tab | every model parameter, the lines CSV, the Odds API key and markets, and "Reset to defaults" |
| Log tab | the same notes the console prints, plus the files written |
| Results button | opens `results\` in Explorer |
| Refresh H2H | runs `Get-H2H.ps1 -Data <selected slate>`, so it still needs internet |
| Fetch lines | runs `Get-PropsLines.ps1` for the selected slate, then re-runs the model |

Settings persist in `%APPDATA%\NFL Predictor\settings.json` (tuning values,
last slate, last tab, prop filters). Every run writes to `results\` exactly
like the CLI, using `all` or the date as the stamp.

`tools\Verify-Port.ps1` is the safety net: it runs `Predict-NFL.ps1 -All`, then
`Props-NFL.ps1` with and without `-All`, runs the C# engine on the same slate,
and diffs predictions, the full prop board and the default selection row by
row. Run it after touching either the C# engine or the PowerShell model. If a
model change is meant to land in the app too, change both sides together; the
PowerShell scripts remain the reference implementation.

## Head-to-head column

`H2H5` shows the last five meetings as `wins-losses` for a reference team, e.g.
`3-2 DAL` means Dallas won three of the last five. By default the reference is
the **pick**, so the numbers sit next to the team they belong to. Change it with:

```powershell
.\Predict-NFL.ps1 -H2HPerspective home   # always from the home team's view
.\Predict-NFL.ps1 -H2HPerspective away
.\Predict-NFL.ps1 -H2HCount 10
```

Rivalries that have only met twice show `2-0 KC`; pairs that have never met show
`n/a`. Games on or after the slate date are excluded, so a matchup cannot count
itself. The CSV also carries `H2HSeq` (most recent first: `W L W W L`) and
`H2HDetail` (season, date and score of each meeting, `*` = postseason).

The data comes from `Get-H2H.ps1`, which walks the ESPN public scoreboard feed
for the seasons listed (default 2026 back to 2020, regular season + playoffs)
and caches only the pairs that appear in the slate file — 13 matchups is about
154 requests and takes a minute. Re-run it whenever you add a new slate.

```powershell
.\Get-H2H.ps1 -Data .\data\2026-week11.json          # merge new matchups in
.\Get-H2H.ps1 -Data .\data\2026-week11.json -Force   # rebuild from scratch
```


## Player props

`Props-NFL.ps1` reads the newest predictions CSV and turns the projected game
script into prop targets. Each player's role usage is priced twice:

1. **Baseline** - the player's usage in a league-average game (21.5 points,
   44 total). This stands in for what the market prices, since books build
   lines off season usage and an average script.
2. **Model** - the same usage at this game's projected team total, opponent
   total and market total.

The gap is the play: above the baseline is an over, below is an under. The
console prints the top plays per game; games where nothing clears the bar are
listed as `no edge` with the closest prop, so every game on the slate is
accounted for.

```powershell
.\Predict-NFL.ps1 -All
.\Props-NFL.ps1
```

Output goes to the console plus `results\nfl-props-<date>.csv` and `.md`.

| Flag | Effect |
|---|---|
| `-PerGame 5` | more targets per game (default 4) |
| `-MinZ 0.35` | looser threshold (default 0.45) |
| `-All` | every prop for every player, ignore the cap |
| `-Lines <csv>` | price against real book lines instead of the baseline |

A lines CSV is just `Player,Prop,Line` (extra columns are ignored; names and
props match case-insensitively):

```csv
Player,Prop,Line
Justin Fields,Pass yds,249.5
Cam Ward,Pass yds,255.5
```

Props missing from that file stay on the role baseline and are marked `est`
in the table and `*` in the Markdown. Without `-Lines` every line is an
estimate, which is fine for ranking plays but not for deciding a number.

### Real book lines (The Odds API)

Hand-typing lines works, but `Get-PropsLines.ps1` can pull the main player prop
markets straight from [The Odds API](https://the-odds-api.com/#get-access).
Sign up for a free key, then:

```powershell
$env:ODDS_API_KEY = 'your-key'
.\Get-PropsLines.ps1 -Data .\data\2026-week11.json
.\Props-NFL.ps1 -Lines .\data\props-lines-2026-week11.csv
```

The script lists the NFL events, calls the event-odds endpoint for every game
on the slate, and writes the consensus (modal) line across the bookmakers in
the region, so a lone 249.5 does not beat five books at 248.5. Output columns
are `Player,Prop,Line,Books,Min,Max,Team,Market`; only the first three matter
to the model.

- Market mapping: `player_pass_yds` to `Pass yds`, `player_pass_tds` to
  `Pass TD`, `player_pass_interceptions` to `INT`, `player_rush_yds` to
  `Rush yds`, `player_rush_attempts` to `Carries`, `player_receptions` to
  `Rec`, `player_reception_yds` to `Rec yds`, `player_rush_tds` to `Rush TD`,
  `player_reception_tds` to `Rec TD`.
- Names are folded (case, punctuation, `Jr.`/`II`) and resolved against
  `data\usage-<season>.json`; unknown names are reported and skipped, and the
  CSV always uses the roster spelling. A name must resolve to one of the two
  teams in that event, so a stale depth chart never gets another team's line.
- Only events inside the slate's kickoff window are queried; a game that has
  already kicked off drops off the feed and keeps its estimated lines. The run
  prints `no event listed` for those games.
- Quota: one request per game at `markets x regions` credits each. All nine
  markets in the US region is 9 credits per game; one market is 1. The free
  tier is 500 credits a month.
- `-Bookmakers draftkings,fanduel` pins the sample instead of a whole region;
  `-MinBooks 2` drops thin markets; `-FixtureDir <dir>` replays saved JSON
  offline (used by `tools\Test-LinesFetch.ps1`).

In the app, **Fetch lines** (options bar or Model menu) runs the same script for
the selected slate, saves the CSV under `data\`, and re-runs the model. Paste
the key into Settings > Live lines first; it is stored in
`%APPDATA%\NFL Predictor\settings.json`.

If the books have not posted player props for a slate yet, the script exits
with a clear message and leaves any existing lines file untouched.

### How to read it

- `Proj` is the model projection, `Line` is the number you can bet.
- `Edge` is `Proj - Line` in the stat's own units.
- `z` divides the edge by the prop's normal spread. A 15-yard edge on a WR is
  less meaningful than 15 yards on a QB because receiver games are noisier.
- `Conf`: `SMASH` at 2.2x `MinZ`, `PLAY` at 1.55x, `LEAN` at 1x, `PASS` below.
- One market per player is shown, so a game cannot fill up with one stat type.

### Roles and usage

`data\usage-2026.json` is the depth chart: a name and a role per player
(`QB`, `RB1`, `RB2`, `WR1`, `WR2`, `TE1`). The role carries the volume shares
(target share, carries, catch rate, yards per target/carry, TD share) in the
`$roleTable` of `Props-NFL.ps1`. Edit names and roles weekly; edit the table
when a backfield or target tree really changes. Props covered: QB pass
yards/TD/INT and rush yards; RB rush yards, carries, receptions, receiving
yards and TDs; WR/TE receptions, receiving yards and receiving TDs.

The output is a game-script overlay, not a player projection model: it knows
about totals, spreads, pace and game-day weather, not injuries or coverage.

## How the number is made

Each game gets three independent estimates of the home team's win probability:

| Component | Weight | Method |
|---|---|---|
| Moneyline | 0.45 | American odds → implied probability → de-vigged (book margin removed proportionally) |
| Spread | 0.35 | Expected margin (`-spread`) → normal CDF with σ = 13.5 points |
| Form | 0.20 | Season W‑L shrunk toward .500 (4-game prior) → log-odds gap → points (`FormScale` 9.0/unit) + 1.5 pt home field + last-5 momentum |
| Travel | shift | Body-clock penalty from crossing time zones, added to the spread and form margins (the moneyline already prices travel, so it is left alone) |

The blended probability picks the winner; the margin blend plus the market
total gives a projected score. Weights, σ, home-field value and the form
scale are all parameters, so the model can be re-tuned without touching code.

### Travel / body-clock adjustment

Each team carries its home `tz` (UTC offset) and each game a `venueTz`. The
script compares the two and charges the travelling team points:

| Direction | Cost | Rationale |
|---|---|---|
| East (team flies toward the venue, clock moves earlier) | **0.75 pt/hour**, cap 3.0 | A Pacific team in a 1:00 pm ET kickoff is playing at 10:00 am body time — the strongest documented travel effect in the NFL |
| West (clock moves later) | **0.25 pt/hour**, cap 1.0 | Late kickoff, but the body clock moves the easy way |

The net (visitor's penalty minus the home team's) is added to the **home**
margin, so a positive value favours the home team. Two teams crossing the
same zones (e.g. both flying to Munich) cancel out. Neutral-site games still
get the check — travel matters even without home field.

This appears as the `TZ adj` column (points, home perspective) plus a
`Travel` text column (`SF 2h E -> +1.50 DAL`) in the CSV/Markdown, and is
called out in the console notes whenever it moves a game by 0.5 points or more.

### Last-5 momentum (web app)

`data/team-form-<season>.json` caches each team's completed games from ESPN's
team schedules. For every slate game, the web model takes both teams' last five
completed games **strictly before that kickoff** (so past results never leak
into an earlier projection) and computes a recency-weighted average point
differential: newest game weight 5, oldest weight 1. The gap between the home
and away ratings is multiplied by `momScale` (default `0.5`), capped at
`±momCap` (default `6.0` points), and shrunk when either team has fewer than
`momCount` (default `5`) games. That adjustment is folded into the existing
form prior; it does not change the component weights.

The picks board's **Momentum** column shows each team's last-5 record and
average margin; hover for the game-by-game results. Refresh the cache from
**Tools & data → Team form**, or run `node scripts/fetch-team-form.js`. Set
`momScale=0` on the API to turn the model effect off while keeping the display.


Why the market carries 80%: closing NFL lines are the most accurate public
forecast available. The form term is a weak prior that gives the model an
opinion of its own — when it disagrees with the market by 8+ points the run
is flagged in the Notes section. Those flags are the interesting games, not
free money.

## Adding a week

Copy `data\2026-week10.json` and update `week` plus the `games` array.
Per game you need:

```json
{
  "date": "2026-11-15", "timeET": "13:00", "venue": "Lambeau Field",
  "neutral": false, "venueTz": -6, "status": "scheduled",
  "away": { "team": "Minnesota Vikings", "abbr": "MIN", "w": 6, "l": 2, "t": 0, "tz": -6 },
  "home": { "team": "Green Bay Packers", "abbr": "GB", "w": 6, "l": 3, "t": 0, "tz": -6 },
  "line": { "spread": -3.0, "total": 42.0, "mlAway": 130, "mlHome": -155 }
}
```

`spread` is the **home** handicap (negative = home favoured). `mlAway` /
`mlHome` are American moneylines. `tz` / `venueTz` are UTC offsets in hours
(ET −5, CT −6, MT −7, PT −8; Munich +1). If `venueTz` is missing the home
team's `tz` is used, and if a team has no `tz` it is treated as local — so old
slate files still run, just without the travel term. Set `"neutral": true`
for international or neutral-site games so home field is not applied.
`status` accepts `scheduled`, `live` or `final` (the last two are noted, not
silently dropped).

```powershell
.\Predict-NFL.ps1 -Data .\data\2026-week11.json
```

## Tuning

```powershell
.\Predict-NFL.ps1 -Wform 0.10              # trust the market more
.\Predict-NFL.ps1 -FormScale 6 -Hfa 2.0    # flatter form term, bigger HFA
.\Predict-NFL.ps1 -Sigma 14                # fatter margin distribution
.\Predict-NFL.ps1 -EastPerHour 1.0         # punish west-to-east travel harder
.\Predict-NFL.ps1 -TzScale 0.5             # halve the whole travel term
.\Predict-NFL.ps1 -NoTz                    # turn travel off entirely
```

## Files

| File | Purpose |
|---|---|
| `Predict-NFL.ps1` | the model; reads a slate + `h2h.json`, writes CSV/Markdown |
| `Props-NFL.ps1` | turns a predictions CSV into player-prop targets |
| `Get-H2H.ps1` | builds/refreshes `data\h2h.json` from the ESPN results feed |
| `Get-PropsLines.ps1` | pulls player prop lines from The Odds API into `data\props-lines-*.csv` |
| `data\2026-week10.json` | prior slate (week 10) |
| `data\2026-week11.json` | current slate: fixtures, records, lines, time zones |
| `data\usage-2026.json` | depth chart: player names mapped to roles |
| `data\h2h.json` | cached last meetings per matchup |
| `src\NflPredictor\*.cs` | the desktop app: model port, props engine, writers, window |
| `build.ps1` | compiles `dist\NFL Predictor.exe` with the in-box C# 5 compiler |
| `tools\Install-Shortcuts.ps1` | desktop + Start menu shortcuts |
| `tools\Verify-Port.ps1` | diffs C# output against the PowerShell scripts |
| `tools\Test-LinesFetch.ps1` | offline fixture test for `Get-PropsLines.ps1` |
| `tools\New-AppIcon.ps1` | draws `assets\app.ico` (white football on green) |

## Caveats

- The form term only sees wins and losses, so it cannot know a 3‑5 team is
  better than its record (injuries, schedule strength, point differential).
  Expect it to disagree with the market on exactly those teams.
- Probabilities are not betting advice and carry no vig/EV analysis.
- Finished games are dropped from the picks by default (`-IncludeFinal` to see
  them) so a late-afternoon rerun does not "predict" a game that already ended.
- `H2H5` is descriptive, not predictive: it is displayed, not folded into the
  probability, because short head-to-head samples are mostly noise (coaching
  changes, rosters, and venue flip year to year).
- Travel is a small effect by design (max 3 points) and the market already
  prices it; the term exists to make the reasoning explicit, not to beat the
  closing line.
- Props use league-average role shares, not each player's season rates, so the
  absolute projections are coarse. The edge (model minus baseline) is the part
  to trust; supply `-Lines` and keep `data\usage-2026.json` current before
  acting on a number.
- Keep `Predict-NFL.ps1` ASCII-only. Windows PowerShell 5.1 reads BOM-less
  UTF-8 files as ANSI and turns characters like `—` into mojibake.
- Records and lines in the data file are a snapshot; refresh them before
  rerunning on game day.
