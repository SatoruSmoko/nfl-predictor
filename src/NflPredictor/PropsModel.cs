// Player props overlay - native C# port of Props-NFL.ps1.
// Role-based usage priced against a league-average baseline and this game's script.
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;

namespace NflPredictor
{
    public sealed class Role
    {
        public string Pos;
        public double Tgt;
        public double Catch;
        public double Ypt;
        public double Carry;
        public double Ypc;
        public double RecTd;
        public double RushTd;
    }

    public sealed class Volatility
    {
        public double Cv;
        public double Floor;

        public Volatility(double cv, double floor)
        {
            Cv = cv;
            Floor = floor;
        }
    }

    public sealed class PlayerInfo
    {
        public string Name;
        public string Role;
    }

    public sealed class UsageDoc
    {
        public int Season;
        public string Path;
        public Dictionary<string, List<PlayerInfo>> Teams =
            new Dictionary<string, List<PlayerInfo>>(StringComparer.OrdinalIgnoreCase);
    }

    public sealed class Context
    {
        public double Pts;
        public double OppPts;
        public double Total;
        public double Plays;
        public double PassRate;
        public double Att;
        public double Targets;
        public double RushAtt;
        public double PassYds;
        public double RushYds;
        public double PassTD;
        public double RushTD;
    }

    public sealed class PropRow
    {
        public string Date;
        public string Time;
        public string Game;
        public string Team;
        public string Player;
        public string Pos;
        public string Prop;
        public double Proj;
        public string Line;
        public string Src;
        public string Side;
        public double Delta;
        public double Z;
        public double ZRaw;
        public int Seq;
        public string Conf;
        public string Why;
        public double LineValue;
    }

    public sealed class PropsGame
    {
        public string Date;
        public string Time;
        public string Matchup;
        public double Total;
        public double Margin;
        public string Lean;
        public double HomeP;
        public double AwayP;
        public List<PropRow> Rows = new List<PropRow>();
        public PropRow Best;

        public List<PropRow> Select(int perGame, double minZ, bool all)
        {
            // one market per player: the player's strongest prop wins
            Dictionary<string, PropRow> best = new Dictionary<string, PropRow>(StringComparer.Ordinal);
            foreach (PropRow r in Rows)
            {
                PropRow cur;
                if (!best.TryGetValue(r.Player, out cur) || Math.Abs(r.ZRaw) > Math.Abs(cur.ZRaw))
                {
                    best[r.Player] = r;
                }
            }

            List<PropRow> ranked = best.Values
                .OrderByDescending(r => Math.Abs(r.ZRaw))
                .ThenBy(r => r.Seq)
                .ToList();

            if (all) { return ranked; }

            List<PropRow> take = ranked
                .Where(r => Math.Abs(r.ZRaw) >= minZ)
                .Take(Math.Max(0, perGame))
                .ToList();
            return take;
        }
    }

    public sealed class PropsResult
    {
        public List<PropsGame> Games = new List<PropsGame>();
        public List<PropRow> All = new List<PropRow>();
        public List<string> Missing = new List<string>();
        public UsageDoc Usage;
        public string UsageName;
        public string LinesSource;
        public int LineCount;
        public string SourceLeaf;
        public string Stamp;
    }

    public static class PropsEngine
    {
        public static readonly Dictionary<string, Role> RoleTable = BuildRoles();

        public static readonly Dictionary<string, Volatility> Vol = BuildVol();

        private static Dictionary<string, Role> BuildRoles()
        {
            // Share of team volume by role. Targets sum to 0.93, carries to 0.87:
            // the rest is fullbacks, third tight ends and depth receivers.
            Dictionary<string, Role> t = new Dictionary<string, Role>(StringComparer.OrdinalIgnoreCase);
            t["QB"] = new Role { Pos = "QB", Tgt = 0.00, Catch = 0.00, Ypt = 0.0, Carry = 0.12, Ypc = 5.0, RecTd = 0.00, RushTd = 0.16 };
            t["RB1"] = new Role { Pos = "RB", Tgt = 0.13, Catch = 0.76, Ypt = 6.3, Carry = 0.52, Ypc = 4.3, RecTd = 0.10, RushTd = 0.52 };
            t["RB2"] = new Role { Pos = "RB", Tgt = 0.05, Catch = 0.76, Ypt = 6.1, Carry = 0.20, Ypc = 4.2, RecTd = 0.03, RushTd = 0.20 };
            t["WR1"] = new Role { Pos = "WR", Tgt = 0.25, Catch = 0.64, Ypt = 8.8, Carry = 0.02, Ypc = 6.0, RecTd = 0.30, RushTd = 0.02 };
            t["WR2"] = new Role { Pos = "WR", Tgt = 0.17, Catch = 0.63, Ypt = 8.1, Carry = 0.01, Ypc = 6.0, RecTd = 0.18, RushTd = 0.01 };
            t["TE1"] = new Role { Pos = "TE", Tgt = 0.17, Catch = 0.71, Ypt = 7.9, Carry = 0.00, Ypc = 0.0, RecTd = 0.22, RushTd = 0.00 };
            return t;
        }

        private static Dictionary<string, Volatility> BuildVol()
        {
            Dictionary<string, Volatility> v = new Dictionary<string, Volatility>(StringComparer.Ordinal);
            v["Pass yds"] = new Volatility(0.20, 25.0);
            v["Pass TD"] = new Volatility(0.65, 0.35);
            v["INT"] = new Volatility(0.75, 0.35);
            v["Rush yds"] = new Volatility(0.40, 12.0);
            v["Carries"] = new Volatility(0.30, 2.5);
            v["Rec"] = new Volatility(0.32, 1.0);
            v["Rec yds"] = new Volatility(0.36, 10.0);
            v["Rush TD"] = new Volatility(0.95, 0.30);
            v["Rec TD"] = new Volatility(0.85, 0.30);
            return v;
        }

        public static Context NewContext(double pts, double oppPts, double total)
        {
            Context c = new Context();
            c.Pts = pts;
            c.OppPts = oppPts;
            c.Total = total;

            double plays = 62.0 + 0.30 * (total - 44.0) + 0.25 * (oppPts - pts);
            c.Plays = Math.Min(78.0, Math.Max(52.0, plays));
            double pr = 0.575 + 0.006 * (oppPts - pts);
            c.PassRate = Math.Min(0.72, Math.Max(0.48, pr));
            c.Att = c.Plays * c.PassRate * 0.94;
            c.RushAtt = Math.Max(10.0, c.Plays * (1.0 - c.PassRate) - 1.5);
            double ypa = 7.00 + 0.030 * (pts - 21.5);
            double rushYpc = 4.25 + 0.015 * (pts - 21.5);
            c.Targets = c.Att * 0.96;
            c.PassYds = c.Att * ypa;
            c.RushYds = c.RushAtt * rushYpc;
            c.PassTD = 0.068 * pts;
            c.RushTD = 0.030 * pts;
            return c;
        }

        public static Dictionary<string, double> GetPropSet(Context ctx, Role r)
        {
            Dictionary<string, double> h = new Dictionary<string, double>(StringComparer.Ordinal);
            if (r == null) { return h; }

            double effPass = Math.Min(1.15, Math.Max(0.85, (ctx.PassYds / ctx.Att) / 7.0));
            double effRush = Math.Min(1.15, Math.Max(0.85, (ctx.RushYds / ctx.RushAtt) / 4.25));

            double tgt = ctx.Targets * r.Tgt;
            double rec = tgt * r.Catch;
            double recYds = rec * r.Ypt * effPass;
            double recTD = ctx.PassTD * r.RecTd;
            double car = ctx.RushAtt * r.Carry;
            double rushYds = car * r.Ypc * effRush;
            double rushTD = ctx.RushTD * r.RushTd;

            if (r.Pos == "QB")
            {
                h["Pass yds"] = ctx.PassYds;
                h["Pass TD"] = ctx.PassTD;
                h["INT"] = ctx.Att * 0.0215;
                h["Rush yds"] = rushYds;
            }
            else if (r.Pos == "RB")
            {
                h["Rush yds"] = rushYds;
                h["Carries"] = car;
                h["Rec"] = rec;
                h["Rec yds"] = recYds;
                h["Rush TD"] = rushTD;
                h["Rec TD"] = recTD;
            }
            else
            {
                h["Rec"] = rec;
                h["Rec yds"] = recYds;
                h["Rec TD"] = recTD;
            }
            return h;
        }

        public static string Lean(double total, double margin)
        {
            if (Math.Abs(margin) >= 10.0) { return "blowout"; }
            if (total >= 48.0) { return "shootout"; }
            if (total <= 42.0) { return "grinder"; }
            return "balanced";
        }

        public static string Reason(Context ctx, Context baseCtx, string key)
        {
            List<string> bits = new List<string>();
            bool isPass = key.IndexOf("Pass", StringComparison.Ordinal) >= 0 ||
                          key.IndexOf("Rec", StringComparison.Ordinal) >= 0;
            bool isRush = key.IndexOf("Rush", StringComparison.Ordinal) >= 0 ||
                          key.IndexOf("Carries", StringComparison.Ordinal) >= 0;

            if (isPass && ctx.PassRate >= baseCtx.PassRate + 0.02) { bits.Add("pass-heavy script"); }
            if (isRush && ctx.PassRate <= baseCtx.PassRate - 0.02) { bits.Add("run-heavy script"); }
            if (ctx.Total >= 48.0) { bits.Add(string.Format("high total {0:0.0}", ctx.Total)); }
            else if (ctx.Total <= 42.0) { bits.Add(string.Format("low total {0:0.0}", ctx.Total)); }
            if (ctx.Pts >= 26.0) { bits.Add(string.Format("implied {0:0.0} pts", ctx.Pts)); }
            else if (ctx.Pts <= 17.0) { bits.Add(string.Format("implied {0:0.0} pts", ctx.Pts)); }

            if (bits.Count == 0) { return "neutral script"; }
            return string.Join("; ", bits.ToArray());
        }

        public static string FormatHalf(double v)
        {
            double x = Math.Round(v * 2.0) / 2.0;
            return x.ToString("0.0", CultureInfo.InvariantCulture);
        }

        public static UsageDoc LoadUsage(string path)
        {
            if (!File.Exists(path)) { throw new FileNotFoundException("Usage file not found: " + path, path); }
            Dictionary<string, object> doc = Json.Obj(Json.Load(path));
            UsageDoc usage = new UsageDoc();
            usage.Path = path;
            usage.Season = Json.Int(doc, "season", 0);

            Dictionary<string, object> teams = Json.Obj(doc.ContainsKey("teams") ? doc["teams"] : null);
            foreach (KeyValuePair<string, object> t in teams)
            {
                List<PlayerInfo> roster = new List<PlayerInfo>();
                foreach (object raw in Json.Items(t.Value))
                {
                    Dictionary<string, object> pl = Json.Obj(raw);
                    PlayerInfo info = new PlayerInfo();
                    info.Name = Json.Str(pl, "name", "");
                    info.Role = Json.Str(pl, "role", "");
                    if (info.Name.Length > 0) { roster.Add(info); }
                }
                if (roster.Count > 0) { usage.Teams[t.Key] = roster; }
            }
            return usage;
        }

        public static Dictionary<string, double> LoadLines(string path, out string source)
        {
            source = "role baseline";
            Dictionary<string, double> map = new Dictionary<string, double>(StringComparer.Ordinal);
            if (string.IsNullOrEmpty(path)) { return map; }
            if (!File.Exists(path)) { throw new FileNotFoundException("Lines CSV not found: " + path, path); }

            string[] lines = File.ReadAllLines(path);
            if (lines.Length < 2) { return map; }

            string[] header = SplitCsvLine(lines[0]);
            int iPlayer = HeaderIndex(header, "Player");
            int iProp = HeaderIndex(header, "Prop");
            int iLine = HeaderIndex(header, "Line");
            if (iPlayer < 0 || iProp < 0 || iLine < 0) { throw new InvalidDataException("Lines CSV needs Player,Prop,Line columns: " + path); }

            for (int i = 1; i < lines.Length; i++)
            {
                if (string.IsNullOrWhiteSpace(lines[i])) { continue; }
                string[] cells = SplitCsvLine(lines[i]);
                string player = Cell(cells, iPlayer);
                string prop = Cell(cells, iProp);
                string line = Cell(cells, iLine);
                if (player.Length == 0 || prop.Length == 0 || line.Length == 0) { continue; }
                double value;
                if (!double.TryParse(line, NumberStyles.Float, CultureInfo.InvariantCulture, out value)) { continue; }
                map[player.Trim().ToLowerInvariant() + "|" + prop.Trim().ToLowerInvariant()] = value;
            }
            if (map.Count > 0) { source = Path.GetFileName(path); }
            return map;
        }

        public static PropsResult Run(PredictionResult predictions, UsageDoc usage,
            Dictionary<string, double> lines, string linesSource)
        {
            if (predictions == null) { throw new ArgumentNullException("predictions"); }
            if (usage == null) { throw new ArgumentNullException("usage"); }
            if (lines == null) { lines = new Dictionary<string, double>(); }

            PropsResult result = new PropsResult();
            result.Usage = usage;
            result.UsageName = Path.GetFileName(usage.Path);
            result.LinesSource = linesSource ?? "role baseline";
            result.LineCount = lines.Count;
            result.SourceLeaf = "nfl-predictions-" +
                (predictions.Params.AllGames ? "all" : predictions.Params.Date) + ".csv";
            result.Stamp = predictions.Params.AllGames ? "all" : predictions.Params.Date;

            Context baseCtx = NewContext(21.5, 21.5, 44.0);
            Dictionary<string, Dictionary<string, double>> baseSets =
                new Dictionary<string, Dictionary<string, double>>(StringComparer.OrdinalIgnoreCase);
            foreach (KeyValuePair<string, Role> role in RoleTable)
            {
                baseSets[role.Key] = GetPropSet(baseCtx, role.Value);
            }

            double minZ = 0.45;
            int seq = 0;

            foreach (PredictionRow p in predictions.Rows)
            {
                string awayAb = p.AwayAbbr;
                string homeAb = p.HomeAbbr;
                if (string.IsNullOrEmpty(awayAb) || string.IsNullOrEmpty(homeAb)) { continue; }

                double awayPts = p.ProjAway;
                double homePts = p.ProjHome;
                double total = p.ExpTotal;
                double margin = homePts - awayPts;

                PropsGame g = new PropsGame();
                g.Date = p.Date;
                g.Time = p.Time;
                g.Matchup = string.Format("{0} @ {1}", awayAb, homeAb);
                g.Total = total;
                g.Margin = margin;
                g.Lean = Lean(total, margin);
                g.HomeP = p.HomeWinP;
                g.AwayP = p.AwayWinP;

                List<string> sides = new List<string>();
                sides.Add(awayAb);
                sides.Add(homeAb);

                for (int si = 0; si < sides.Count; si++)
                {
                    string ab = sides[si];
                    double pts = si == 0 ? awayPts : homePts;
                    double opp = si == 0 ? homePts : awayPts;

                    List<PlayerInfo> roster;
                    if (!usage.Teams.TryGetValue(ab, out roster) || roster == null)
                    {
                        if (!result.Missing.Contains(ab)) { result.Missing.Add(ab); }
                        continue;
                    }

                    Context ctx = NewContext(pts, opp, total);

                    foreach (PlayerInfo pl in roster)
                    {
                        Role role;
                        if (!RoleTable.TryGetValue(pl.Role, out role)) { continue; }

                        Dictionary<string, double> modelSet = GetPropSet(ctx, role);
                        Dictionary<string, double> baseSet;
                        baseSets.TryGetValue(pl.Role, out baseSet);
                        if (baseSet == null) { continue; }

                        foreach (KeyValuePair<string, double> kv in modelSet)
                        {
                            string key = kv.Key;
                            double proj = kv.Value;
                            double baseVal;
                            if (!baseSet.TryGetValue(key, out baseVal)) { continue; }

                            Volatility v;
                            if (!Vol.TryGetValue(key, out v)) { continue; }

                            double sd = Math.Max(v.Floor, Math.Abs(baseVal) * v.Cv);

                            string lk = pl.Name.Trim().ToLowerInvariant() + "|" + key.Trim().ToLowerInvariant();
                            bool hasBook = lines.ContainsKey(lk);
                            double lineVal = hasBook ? lines[lk] : baseVal;

                            double z = (proj - lineVal) / sd;
                            if (z == 0) { continue; }

                            string sidePlay = z > 0 ? "Over" : "Under";
                            string line = FormatHalf(lineVal);

                            PropRow row = new PropRow();
                            row.Game = g.Matchup;
                            row.Date = g.Date;
                            row.Time = g.Time;
                            row.Team = ab;
                            row.Player = pl.Name;
                            row.Pos = role.Pos;
                            row.Prop = key;
                            row.Proj = Math.Round(proj, 1);
                            row.Line = line;
                            row.Src = hasBook ? "book" : "est";
                            row.Side = sidePlay;
                            row.Delta = Math.Round(proj - lineVal, 1);
                            row.Z = Math.Round(z, 2);
                            row.ZRaw = z;
                            row.Seq = seq++;
                            row.LineValue = lineVal;
                            if (Math.Abs(z) >= 2.2 * minZ) { row.Conf = "SMASH"; }
                            else if (Math.Abs(z) >= 1.55 * minZ) { row.Conf = "PLAY"; }
                            else if (Math.Abs(z) >= minZ) { row.Conf = "LEAN"; }
                            else { row.Conf = "PASS"; }
                            row.Why = Reason(ctx, baseCtx, key);

                            g.Rows.Add(row);
                            result.All.Add(row);
                        }
                    }
                }

                // best prop overall (for the no-edge line)
                if (g.Rows.Count > 0)
                {
                    List<PropRow> rankedAll = g.Select(int.MaxValue, 0.0, true);
                    g.Best = rankedAll[0];
                }

                result.Games.Add(g);
            }

            return result;
        }

        public static List<PropRow> SelectRows(PropsResult result, int perGame, double minZ, bool all)
        {
            List<PropRow> selected = new List<PropRow>();
            if (result == null) { return selected; }
            foreach (PropsGame g in result.Games)
            {
                selected.AddRange(g.Select(perGame, minZ, all));
            }
            return selected;
        }

        public static List<PropsGame> NoEdge(PropsResult result, int perGame, double minZ)
        {
            List<PropsGame> list = new List<PropsGame>();
            if (result == null) { return list; }
            foreach (PropsGame g in result.Games)
            {
                if (g.Select(perGame, minZ, false).Count == 0) { list.Add(g); }
            }
            return list;
        }

        private static int HeaderIndex(string[] header, string name)
        {
            for (int i = 0; i < header.Length; i++)
            {
                string h = header[i].Trim().Trim('"').Trim();
                if (string.Equals(h, name, StringComparison.OrdinalIgnoreCase)) { return i; }
            }
            return -1;
        }

        private static string Cell(string[] cells, int index)
        {
            if (index < 0 || index >= cells.Length) { return ""; }
            return cells[index].Trim().Trim('"').Trim();
        }

        private static string[] SplitCsvLine(string line)
        {
            // Minimal RFC 4180 splitter: handles quoted fields and doubled quotes.
            List<string> cells = new List<string>();
            System.Text.StringBuilder sb = new System.Text.StringBuilder();
            bool quoted = false;
            for (int i = 0; i < line.Length; i++)
            {
                char ch = line[i];
                if (quoted)
                {
                    if (ch == '"')
                    {
                        if (i + 1 < line.Length && line[i + 1] == '"') { sb.Append('"'); i++; }
                        else { quoted = false; }
                    }
                    else { sb.Append(ch); }
                }
                else
                {
                    if (ch == '"') { quoted = true; }
                    else if (ch == ',') { cells.Add(sb.ToString()); sb.Length = 0; }
                    else { sb.Append(ch); }
                }
            }
            cells.Add(sb.ToString());
            return cells.ToArray();
        }
    }
}
