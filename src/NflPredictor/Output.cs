// CSV / Markdown writers. Mirrors the output of the PowerShell scripts so the
// app and the CLI produce interchangeable files.
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;

namespace NflPredictor
{
    public static class Exporter
    {
        private static readonly UTF8Encoding Utf8Bom = new UTF8Encoding(true);

        public static string PredictionCsvPath(string dir, string stamp)
        {
            return Path.Combine(dir, "nfl-predictions-" + stamp + ".csv");
        }

        public static string PredictionMdPath(string dir, string stamp)
        {
            return Path.Combine(dir, "nfl-predictions-" + stamp + ".md");
        }

        public static string PropsCsvPath(string dir, string stamp)
        {
            return Path.Combine(dir, "nfl-props-" + stamp + ".csv");
        }

        public static string PropsMdPath(string dir, string stamp)
        {
            return Path.Combine(dir, "nfl-props-" + stamp + ".md");
        }

        public static void EnsureDir(string dir)
        {
            if (!Directory.Exists(dir)) { Directory.CreateDirectory(dir); }
        }

        public static void WritePredictions(PredictionResult res, string dir, string stamp)
        {
            EnsureDir(dir);
            List<string> lines = new List<string>();

            lines.Add(string.Join(",", new string[]
            {
                "Date","Time","Matchup","AwayTeam","HomeTeam","Pick","PickWinP","Conf",
                "H2H5","H2HSeq","H2HDetail","ExpMargin","ProjAway","ProjHome","ExpTotal",
                "TzAdj","Travel","AwayWinP","HomeWinP","MarketP","Edge","VigPct",
                "Status","Venue","Note"
            }));

            foreach (PredictionRow r in res.Rows)
            {
                lines.Add(string.Join(",", new string[]
                {
                    Q(r.Date), Q(r.Time), Q(r.Matchup), Q(r.AwayTeam), Q(r.HomeTeam),
                    Q(r.Pick), N(r.PickWinP), Q(r.Conf), Q(r.H2H5), Q(r.H2HSeq), Q(r.H2HDetail),
                    N(r.ExpMargin), N(r.ProjAway), N(r.ProjHome), N(r.ExpTotal),
                    N(r.TzAdj), Q(r.Travel), N(r.AwayWinP), N(r.HomeWinP), N(r.MarketP),
                    N(r.Edge), N(r.VigPct), Q(r.Status), Q(r.Venue), Q(r.Note)
                }));
            }

            File.WriteAllText(PredictionCsvPath(dir, stamp), string.Join("\r\n", lines.ToArray()) + "\r\n", Utf8Bom);

            // Markdown
            List<string> md = new List<string>();
            md.Add(string.Format("# NFL picks - {0} season, week {1} ({2})",
                res.Slate.Season, res.Slate.Week, stamp));
            md.Add("");
            md.Add("| Time ET | Matchup | Pick | Win % | Conf | H2H (last 5) | Model margin | Projected score | TZ adj | Travel | Market % | Edge |");
            md.Add("|---|---|---|---|---|---|---|---|---|---|---|---|");

            foreach (PredictionRow r in res.Rows)
            {
                string score = r.Score.Replace("-", " - ");
                string tz = Math.Abs(r.TzAdj) < 0.05 ? "n/a" : string.Format("{0:+0.0;-0.0}", r.TzAdj);
                string travel = string.IsNullOrEmpty(r.Travel) ? "n/a" : r.Travel;
                string edge = (r.Edge >= 0 ? "+" : "") + r.Edge.ToString("0.0", CultureInfo.InvariantCulture);
                md.Add(string.Format("| {0} | {1} | **{2}** | {3} | {4} | {5} | {6} | {7} | {8} | {9} | {10} | {11} |",
                    r.Time, r.Matchup, r.Pick, F1(r.WinPct), r.Conf, r.H2H5, r.MarginText, score,
                    tz, travel, F1(r.MarketP), edge));
            }

            md.Add("");
            md.Add(string.Format(
                "Generated {0}. Weights: moneyline {1:0.00}, spread {2:0.00}, form {3:0.00}; sigma {4:0.0}; HFA {5:0.0} pts. Travel: {6:0.00} pts/hour east (cap {7:0.0}), {8:0.00} pts/hour west (cap {9:0.0}).",
                DateTime.Now.ToString("yyyy-MM-dd HH:mm"),
                res.NormalizedWml, res.NormalizedWspread, res.NormalizedWform,
                res.Params.Sigma, res.Params.Hfa,
                res.Params.EastPerHour, res.Params.EastCap,
                res.Params.WestPerHour, res.Params.WestCap));

            File.WriteAllText(PredictionMdPath(dir, stamp), string.Join("\r\n", md.ToArray()) + "\r\n", Utf8Bom);
        }

        public static void WriteProps(PropsResult res, string dir, string stamp, int perGame, double minZ, bool all)
        {
            EnsureDir(dir);
            List<PropRow> selected = PropsEngine.SelectRows(res, perGame, minZ, all);

            List<string> lines = new List<string>();
            lines.Add(string.Join(",", new string[]
            {
                "Date","Time","Game","Team","Player","Pos","Prop","Proj","Line","Src","Side","Delta","Z","Conf","Why"
            }));

            foreach (PropRow r in selected)
            {
                lines.Add(string.Join(",", new string[]
                {
                    Q(r.Date), Q(r.Time), Q(r.Game), Q(r.Team), Q(r.Player), Q(r.Pos),
                    Q(r.Prop), N(r.Proj), Q(r.Line), Q(r.Src), Q(r.Side), N(r.Delta),
                    N(r.Z), Q(r.Conf), Q(r.Why)
                }));
            }

            File.WriteAllText(PropsCsvPath(dir, stamp), string.Join("\r\n", lines.ToArray()) + "\r\n", Utf8Bom);

            // Markdown
            List<string> md = new List<string>();
            md.Add("# NFL prop targets - " + stamp);
            md.Add("");

            string lineNote = res.LineCount > 0
                ? "Book lines from `" + res.LinesSource + "`; props not in that file fall back to the role baseline."
                : "No book lines supplied, so every line is the role baseline.";

            md.Add(string.Format("Built from `{0}` and `{1}`. {2} A line ending in `*` is estimated. Play the side at that number or better.",
                res.SourceLeaf, res.UsageName, lineNote));
            md.Add("");
            md.Add("## Board");
            md.Add("");
            md.Add("| Time ET | Game | Total | Lean | Best target | Side | z |");
            md.Add("|---|---|---|---|---|---|---|");

            List<PropsGame> targets = res.Games
                .Where(g => g.Select(perGame, minZ, all).Count > 0)
                .OrderByDescending(g => Math.Abs(g.Best != null ? g.Best.ZRaw : 0))
                .ToList();

            foreach (PropsGame g in targets)
            {
                PropRow b = g.Best;
                if (b == null) { continue; }
                string bl = b.Src == "est" ? b.Line + "*" : b.Line;
                md.Add(string.Format("| {0} | {1} | {2} | {3} | {4} ({5}) | **{6} {7}** | {8:0.00} |",
                    g.Time, g.Matchup, F1(g.Total), g.Lean, b.Player, b.Prop, b.Side, bl, b.Z));
            }

            md.Add("");
            md.Add("## By game");
            md.Add("");

            foreach (PropsGame g in res.Games)
            {
                List<PropRow> picks = g.Select(perGame, minZ, all);
                md.Add(string.Format("## {0} - {1} ET", g.Matchup, g.Time));
                md.Add("");
                md.Add(string.Format("Total {0:0.0} ({1}) | model margin {2:+0.0;-0.0;0.0} | win prob {3:0.0}% / {4:0.0}%",
                    g.Total, g.Lean, g.Margin, g.AwayP, g.HomeP));
                md.Add("");

                if (picks.Count == 0)
                {
                    if (g.Best != null)
                    {
                        string bl = g.Best.Src == "est" ? g.Best.Line + "*" : g.Best.Line;
                        md.Add(string.Format("No prop clears the threshold. Closest: **{0}** {1} {2} (proj {3:0.0} vs line {4}, z {5:0.00}).",
                            g.Best.Player, g.Best.Prop, g.Best.Side, g.Best.Proj, bl, g.Best.Z));
                    }
                    else
                    {
                        md.Add("No usage data for this game.");
                    }
                    md.Add("");
                    continue;
                }

                md.Add("| Player | Pos | Prop | Proj | Line | Play | Edge | z | Conf | Why |");
                md.Add("|---|---|---|---|---|---|---|---|---|---|");
                foreach (PropRow t in picks)
                {
                    string tl = t.Src == "est" ? t.Line + "*" : t.Line;
                    md.Add(string.Format("| {0} | {1} | {2} | {3:0.0} | {4} | **{5} {4}** | {6:+0.0;-0.0} | {7:0.00} | {8} | {9} |",
                        t.Player, t.Pos, t.Prop, t.Proj, tl, t.Side, t.Delta, t.Z, t.Conf, t.Why));
                }
                md.Add("");
            }

            md.Add(string.Format("Generated {0}. Game projections come from the win-probability model; usage shares live in `{1}`. Refresh names and roles before betting.",
                DateTime.Now.ToString("yyyy-MM-dd HH:mm"), res.UsageName));

            File.WriteAllText(PropsMdPath(dir, stamp), string.Join("\r\n", md.ToArray()) + "\r\n", Utf8Bom);
        }

        private static string Q(string s)
        {
            if (s == null) { s = ""; }
            return "\"" + s.Replace("\"", "\"\"") + "\"";
        }

        private static string N(double v)
        {
            return v.ToString(CultureInfo.InvariantCulture);
        }

        private static string F1(double v)
        {
            return v.ToString("0.0", CultureInfo.InvariantCulture);
        }
    }
}
