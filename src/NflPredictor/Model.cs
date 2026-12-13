// NFL win-probability model - native C# port of Predict-NFL.ps1.
// Market-anchored: moneyline, spread and form blended, then travel adjusted.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using System.Web.Script.Serialization;

namespace NflPredictor
{
    // ------------------------------------------------------------------ model ---

    public sealed class TeamInfo
    {
        public string Team;
        public string Abbr;
        public int W;
        public int L;
        public int T;
        public double Tz;
        public bool HasTz;
    }

    public sealed class GameLine
    {
        public double Spread;
        public double Total;
        public double MlAway;
        public double MlHome;
    }

    public sealed class Game
    {
        public string Date;
        public string TimeET;
        public string Venue;
        public string Status;
        public string Note;
        public bool Neutral;
        public double VenueTz;
        public bool HasVenueTz;
        public TeamInfo Away;
        public TeamInfo Home;
        public GameLine Line;
    }

    public sealed class Slate
    {
        public int Season;
        public int Week;
        public string Source;
        public string Path;
        public List<Game> Games = new List<Game>();

        public string Leaf
        {
            get { return Path == null ? "" : System.IO.Path.GetFileName(Path); }
        }
    }

    public sealed class H2HGame
    {
        public string Id;
        public int Season;
        public int Week;
        public bool Postseason;
        public string Date;
        public string Home;
        public string Away;
        public int HomeScore;
        public int AwayScore;
        public string Winner;
    }

    public sealed class Parameters
    {
        public double Wml = 0.45;
        public double Wspread = 0.35;
        public double Wform = 0.20;
        public double Sigma = 13.5;
        public double Hfa = 1.5;
        public double FormScale = 9.0;

        public double EastPerHour = 0.75;
        public double WestPerHour = 0.25;
        public double EastCap = 3.0;
        public double WestCap = 1.0;
        public double TzScale = 1.0;
        public bool NoTz;

        public string H2HPerspective = "pick";
        public int H2HCount = 5;

        public bool IncludeFinal;
        public bool AllGames = true;
        public bool IncludeMonday;
        public string Date = DateTime.Today.ToString("yyyy-MM-dd");

        public Parameters Clone()
        {
            Parameters p = (Parameters)this.MemberwiseClone();
            return p;
        }
    }

    public sealed class TravelPenalty
    {
        public double Pen;
        public double Hours;
        public string Dir;

        public TravelPenalty()
        {
            Dir = "-";
        }
    }

    public sealed class PredictionRow
    {
        public string Date;
        public string Time;
        public string Matchup;
        public string AwayTeam;
        public string HomeTeam;
        public string AwayAbbr;
        public string HomeAbbr;
        public string Pick;
        public string Conf;
        public string Status;
        public string Venue;
        public string Note;
        public string Travel;
        public string H2H5 = "n/a";
        public string H2HSeq = "";
        public string H2HDetail = "";

        public double PickWinP;
        public double WinPct;
        public double ExpMargin;
        public double ExpTotal;
        public double AwayWinP;
        public double HomeWinP;
        public double MarketP;
        public double Edge;
        public double TzAdj;
        public double VigPct;

        public double ProjAway;
        public double ProjHome;

        public string MarginText;
        public string Score;
    }

    public sealed class PredictionResult
    {
        public Slate Slate;
        public Parameters Params;
        public List<PredictionRow> Rows = new List<PredictionRow>();
        public List<string> Notes = new List<string>();
        public List<string> Finals = new List<string>();
        public Dictionary<string, List<H2HGame>> Pairs;
        public string H2HName;
        public double Wsum;
        public double NormalizedWml;
        public double NormalizedWspread;
        public double NormalizedWform;
    }

    // ------------------------------------------------------------------- json ---

    internal static class Json
    {
        private static readonly JavaScriptSerializer Ser = Create();

        private static JavaScriptSerializer Create()
        {
            JavaScriptSerializer s = new JavaScriptSerializer();
            s.MaxJsonLength = int.MaxValue;
            return s;
        }

        public static object Load(string path)
        {
            string text = File.ReadAllText(path, Encoding.UTF8);
            try
            {
                return Ser.DeserializeObject(text);
            }
            catch (Exception ex)
            {
                throw new InvalidDataException("Could not parse " + Path.GetFileName(path) + ": " + ex.Message, ex);
            }
        }

        public static Dictionary<string, object> Obj(object o)
        {
            Dictionary<string, object> d = o as Dictionary<string, object>;
            return d != null ? d : new Dictionary<string, object>();
        }

        public static List<object> Items(object o)
        {
            List<object> list = new List<object>();
            IEnumerable e = o as IEnumerable;
            if (e == null || o is string) { return list; }
            foreach (object x in e) { list.Add(x); }
            return list;
        }

        public static bool Has(Dictionary<string, object> d, string key)
        {
            return d != null && d.ContainsKey(key) && d[key] != null;
        }

        public static string Str(Dictionary<string, object> d, string key, string fallback)
        {
            if (!Has(d, key)) { return fallback; }
            object v = d[key];
            if (v == null) { return fallback; }
            return Convert.ToString(v, CultureInfo.InvariantCulture);
        }

        public static double Num(Dictionary<string, object> d, string key, double fallback)
        {
            if (!Has(d, key)) { return fallback; }
            try { return Convert.ToDouble(d[key], CultureInfo.InvariantCulture); }
            catch { return fallback; }
        }

        public static int Int(Dictionary<string, object> d, string key, int fallback)
        {
            if (!Has(d, key)) { return fallback; }
            try { return Convert.ToInt32(d[key], CultureInfo.InvariantCulture); }
            catch { return fallback; }
        }

        public static bool Bool(Dictionary<string, object> d, string key, bool fallback)
        {
            if (!Has(d, key)) { return fallback; }
            object v = d[key];
            if (v is bool) { return (bool)v; }
            return fallback;
        }
    }

    // ------------------------------------------------------------------ loaders ---

    public static class SlateLoader
    {
        public static Slate Load(string path)
        {
            if (!File.Exists(path)) { throw new FileNotFoundException("Slate file not found: " + path, path); }

            Dictionary<string, object> doc = Json.Obj(Json.Load(path));
            Slate slate = new Slate();
            slate.Path = path;
            slate.Season = Json.Int(doc, "season", 0);
            slate.Week = Json.Int(doc, "week", 0);
            slate.Source = Json.Str(doc, "source", "");

            foreach (object raw in Json.Items(doc.ContainsKey("games") ? doc["games"] : null))
            {
                Dictionary<string, object> g = Json.Obj(raw);
                Game game = new Game();
                game.Date = Json.Str(g, "date", "");
                game.TimeET = Json.Str(g, "timeET", "");
                game.Venue = Json.Str(g, "venue", "");
                game.Status = Json.Str(g, "status", "scheduled");
                game.Note = Json.Str(g, "note", "");
                game.Neutral = Json.Bool(g, "neutral", false);
                if (Json.Has(g, "venueTz"))
                {
                    game.HasVenueTz = true;
                    game.VenueTz = Json.Num(g, "venueTz", 0);
                }
                game.Away = LoadTeam(g, "away");
                game.Home = LoadTeam(g, "home");
                game.Line = new GameLine();
                Dictionary<string, object> line = Json.Obj(g.ContainsKey("line") ? g["line"] : null);
                game.Line.Spread = Json.Num(line, "spread", 0);
                game.Line.Total = Json.Num(line, "total", 0);
                game.Line.MlAway = Json.Num(line, "mlAway", 0);
                game.Line.MlHome = Json.Num(line, "mlHome", 0);
                slate.Games.Add(game);
            }
            return slate;
        }

        private static TeamInfo LoadTeam(Dictionary<string, object> g, string side)
        {
            Dictionary<string, object> t = Json.Obj(g.ContainsKey(side) ? g[side] : null);
            TeamInfo team = new TeamInfo();
            team.Team = Json.Str(t, "team", "");
            team.Abbr = Json.Str(t, "abbr", "");
            team.W = Json.Int(t, "w", 0);
            team.L = Json.Int(t, "l", 0);
            team.T = Json.Int(t, "t", 0);
            if (Json.Has(t, "tz"))
            {
                team.HasTz = true;
                team.Tz = Json.Num(t, "tz", 0);
            }
            return team;
        }
    }

    public static class H2HLoader
    {
        public static Dictionary<string, List<H2HGame>> Load(string path, out string leaf)
        {
            leaf = Path.GetFileName(path);
            Dictionary<string, List<H2HGame>> map =
                new Dictionary<string, List<H2HGame>>(StringComparer.OrdinalIgnoreCase);

            if (string.IsNullOrEmpty(path) || !File.Exists(path)) { return null; }

            Dictionary<string, object> doc = Json.Obj(Json.Load(path));
            if (!doc.ContainsKey("pairs")) { return null; }

            Dictionary<string, object> pairs = Json.Obj(doc["pairs"]);
            foreach (KeyValuePair<string, object> pair in pairs)
            {
                List<H2HGame> games = new List<H2HGame>();
                Dictionary<string, object> node = Json.Obj(pair.Value);
                foreach (object raw in Json.Items(node.ContainsKey("games") ? node["games"] : null))
                {
                    Dictionary<string, object> h = Json.Obj(raw);
                    H2HGame hg = new H2HGame();
                    hg.Id = Json.Str(h, "id", "");
                    hg.Season = Json.Int(h, "season", 0);
                    hg.Week = Json.Int(h, "week", 0);
                    hg.Postseason = Json.Bool(h, "postseason", false);
                    hg.Date = Json.Str(h, "date", "");
                    hg.Home = Json.Str(h, "home", "");
                    hg.Away = Json.Str(h, "away", "");
                    hg.HomeScore = Json.Int(h, "homeScore", 0);
                    hg.AwayScore = Json.Int(h, "awayScore", 0);
                    hg.Winner = Json.Str(h, "winner", "");
                    games.Add(hg);
                }
                map[pair.Key] = games;
            }
            return map.Count == 0 ? null : map;
        }
    }

    // --------------------------------------------------------------- predictor ---

    public static class Predictor
    {
        public static double NormalCdf(double z)
        {
            // Abramowitz & Stegun 7.1.26, |error| < 7.5e-8
            double t = 1.0 / (1.0 + 0.2316419 * Math.Abs(z));
            double d = 0.3989422804014327 * Math.Exp(-0.5 * z * z);
            double p = d * t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 +
                       t * (-1.821255978 + t * 1.330274429))));
            if (z >= 0) { return 1.0 - p; }
            return p;
        }

        public static double ImpliedProb(double ml)
        {
            if (ml < 0) { return (-ml) / ((-ml) + 100.0); }
            return 100.0 / (ml + 100.0);
        }

        public static double ShrunkWinPct(double w, double l, double t)
        {
            double g = w + l + t;
            if (g <= 0) { return 0.5; }
            return (w + 0.5 * t + 2.0) / (g + 4.0);
        }

        public static double Logit(double p)
        {
            p = Math.Min(Math.Max(p, 0.01), 0.99);
            return Math.Log(p / (1.0 - p));
        }

        public static TravelPenalty Travel(double teamTz, double venueTz, Parameters p)
        {
            // Body-clock cost of crossing time zones, in points lost by the travelling team.
            TravelPenalty tp = new TravelPenalty();
            double dir = venueTz - teamTz;
            if (dir > 0)
            {
                tp.Pen = Math.Min(p.EastCap, p.EastPerHour * dir);
                tp.Hours = dir;
                tp.Dir = "E";
            }
            else if (dir < 0)
            {
                tp.Pen = Math.Min(p.WestCap, p.WestPerHour * (-dir));
                tp.Hours = -dir;
                tp.Dir = "W";
            }
            return tp;
        }

        public static PredictionResult Run(Slate slate, Dictionary<string, List<H2HGame>> pairs, Parameters p)
        {
            if (slate == null) { throw new ArgumentNullException("slate"); }
            if (p == null) { p = new Parameters(); }

            double wsum = p.Wml + p.Wspread + p.Wform;
            if (wsum <= 0) { throw new InvalidOperationException("Model weights must sum to a positive number."); }

            PredictionResult result = new PredictionResult();
            result.Slate = slate;
            result.Params = p;
            result.Pairs = pairs;
            result.Wsum = wsum;
            result.NormalizedWml = p.Wml / wsum;
            result.NormalizedWspread = p.Wspread / wsum;
            result.NormalizedWform = p.Wform / wsum;

            foreach (Game g in slate.Games)
            {
                if (!p.AllGames)
                {
                    if (p.IncludeMonday)
                    {
                        if (string.CompareOrdinal(g.Date, p.Date) < 0) { continue; }
                    }
                    else if (!string.Equals(g.Date, p.Date, StringComparison.Ordinal)) { continue; }
                }

                TeamInfo homeT = g.Home;
                TeamInfo awayT = g.Away;
                GameLine line = g.Line;

                if (string.Equals(g.Status, "final", StringComparison.OrdinalIgnoreCase) && !p.IncludeFinal)
                {
                    string res = "final";
                    result.Finals.Add(string.Format("{0}@{1}: {2}", awayT.Abbr, homeT.Abbr, res));
                    continue;
                }

                // 1. market moneyline
                double pAwayRaw = ImpliedProb(line.MlAway);
                double pHomeRaw = ImpliedProb(line.MlHome);
                double overround = pAwayRaw + pHomeRaw;
                double pMlHome = overround == 0 ? 0.5 : pHomeRaw / overround;
                double vig = (overround - 1.0) * 100.0;

                // 2. spread -> normal
                double marginMarket = -line.Spread;

                // 3. travel / body clock
                double tzAdj = 0.0;
                string travelNote = "";
                if (!p.NoTz)
                {
                    double? venueTz = null;
                    if (g.HasVenueTz) { venueTz = g.VenueTz; }
                    else if (homeT.HasTz) { venueTz = homeT.Tz; }

                    if (venueTz.HasValue)
                    {
                        double tzHome = homeT.HasTz ? homeT.Tz : venueTz.Value;
                        double tzAway = awayT.HasTz ? awayT.Tz : venueTz.Value;

                        TravelPenalty penHome = Travel(tzHome, venueTz.Value, p);
                        TravelPenalty penAway = Travel(tzAway, venueTz.Value, p);

                        // points added to the HOME margin
                        tzAdj = p.TzScale * (penAway.Pen - penHome.Pen);

                        List<string> bits = new List<string>();
                        if (penAway.Hours > 0)
                        {
                            bits.Add(string.Format("{0} {1:0}h {2}", awayT.Abbr, penAway.Hours, penAway.Dir));
                        }
                        if (penHome.Hours > 0)
                        {
                            bits.Add(string.Format("{0} {1:0}h {2}", homeT.Abbr, penHome.Hours, penHome.Dir));
                        }
                        if (bits.Count > 0)
                        {
                            travelNote = string.Join(", ", bits.ToArray());
                            if (Math.Abs(tzAdj) >= 0.05)
                            {
                                travelNote += string.Format(" -> {0}{1:0.00} {2}",
                                    tzAdj > 0 ? "+" : "", tzAdj, homeT.Abbr);
                            }
                        }
                    }
                }

                double pSpreadHome = NormalCdf((marginMarket + tzAdj) / p.Sigma);

                // 4. form prior
                double hfaPts = g.Neutral ? 0.0 : p.Hfa;
                double pH = ShrunkWinPct(homeT.W, homeT.L, homeT.T);
                double pA = ShrunkWinPct(awayT.W, awayT.L, awayT.T);
                double formMargin = p.FormScale * (Logit(pH) - Logit(pA)) + hfaPts;
                double pFormHome = NormalCdf((formMargin + tzAdj) / p.Sigma);

                // blend
                double pHome = (p.Wml * pMlHome + p.Wspread * pSpreadHome + p.Wform * pFormHome) / wsum;
                double pAway = 1.0 - pHome;

                double margin = (p.Wml + p.Wspread) / wsum * marginMarket
                                + (p.Wform / wsum) * formMargin + tzAdj;
                double total = line.Total;
                double homePts = Math.Round(total / 2.0 + margin / 2.0, 0);
                double awayPts = Math.Round(total / 2.0 - margin / 2.0, 0);

                TeamInfo pick;
                double winProb;
                if (pHome >= pAway) { pick = homeT; winProb = pHome; }
                else { pick = awayT; winProb = pAway; }

                // 5. head-to-head
                string h2h5 = "n/a";
                string h2hSeq = "";
                string h2hDetail = "";
                TeamInfo h2hRef = h2hPerspectiveTeam(p.H2HPerspective, homeT, awayT, pick);

                if (pairs != null)
                {
                    string pairKey = PairKey(awayT.Abbr, homeT.Abbr);
                    List<H2HGame> stored;
                    if (pairs.TryGetValue(pairKey, out stored) && stored != null)
                    {
                        List<H2HGame> meets = stored
                            .Where(x => string.CompareOrdinal(x.Date, g.Date) < 0)
                            .OrderByDescending(x => x.Date, StringComparer.Ordinal)
                            .Take(Math.Max(0, p.H2HCount))
                            .ToList();

                        if (meets.Count > 0)
                        {
                            int wins = meets.Count(x => string.Equals(x.Winner, h2hRef.Abbr, StringComparison.OrdinalIgnoreCase));
                            int losses = meets.Count - wins;
                            h2h5 = string.Format("{0}-{1} {2}", wins, losses, h2hRef.Abbr);
                            h2hSeq = string.Join(" ", meets.Select(x =>
                                string.Equals(x.Winner, h2hRef.Abbr, StringComparison.OrdinalIgnoreCase) ? "W" : "L").ToArray());
                            h2hDetail = string.Join("; ", meets.Select(x => string.Format("{0}{1} {2} {3}-{4}",
                                x.Season, x.Postseason ? "*" : "", x.Date, x.AwayScore, x.HomeScore)).ToArray());
                        }
                    }
                }

                double delta = (pHome - pMlHome) * 100.0;
                string confidence;
                if (winProb >= 0.75) { confidence = "HIGH"; }
                else if (winProb >= 0.62) { confidence = "MED"; }
                else if (winProb >= 0.55) { confidence = "LEAN"; }
                else { confidence = "TOSS-UP"; }

                PredictionRow row = new PredictionRow();
                row.Date = g.Date;
                row.Time = g.TimeET;
                row.Matchup = string.Format("{0} @ {1}", awayT.Abbr, homeT.Abbr);
                row.AwayTeam = awayT.Team;
                row.HomeTeam = homeT.Team;
                row.AwayAbbr = awayT.Abbr;
                row.HomeAbbr = homeT.Abbr;
                row.Pick = pick.Abbr;
                row.WinPct = Math.Round(100.0 * winProb, 1);
                row.PickWinP = row.WinPct;
                row.MarginText = string.Format("{0}{1:0.0}", margin >= 0 ? "+" : "", margin);
                row.Score = string.Format("{0}-{1}", awayPts, homePts);
                row.MarketP = Math.Round(100.0 * pMlHome, 1);
                row.Edge = Math.Round(delta, 1);
                row.Conf = confidence;
                row.Status = g.Status;
                row.Venue = g.Venue;
                row.Note = g.Note;
                row.AwayWinP = Math.Round(100.0 * pAway, 1);
                row.HomeWinP = Math.Round(100.0 * pHome, 1);
                row.ExpMargin = Math.Round(margin, 1);
                row.ExpTotal = total;
                row.ProjAway = awayPts;
                row.ProjHome = homePts;
                row.TzAdj = Math.Round(tzAdj, 2);
                row.Travel = travelNote;
                row.H2H5 = h2h5;
                row.H2HSeq = h2hSeq;
                row.H2HDetail = h2hDetail;
                row.VigPct = Math.Round(vig, 1);

                result.Rows.Add(row);

                if (Math.Abs(tzAdj) >= 0.5)
                {
                    string beneficiary = tzAdj > 0 ? homeT.Abbr : awayT.Abbr;
                    result.Notes.Add(string.Format("{0}@{1}: travel adjustment {2}{3:0.0} pts to {4} [{5}]",
                        awayT.Abbr, homeT.Abbr, tzAdj > 0 ? "+" : "", tzAdj, beneficiary, travelNote));
                }
                if (Math.Abs(delta) >= 8.0)
                {
                    result.Notes.Add(string.Format("{0}: model is {1:0.0} pts {2} than the market on {3}",
                        string.Format("{0}@{1}", awayT.Abbr, homeT.Abbr), Math.Abs(delta),
                        delta > 0 ? "higher" : "lower", pick.Abbr));
                }
                if (string.Equals(g.Status, "live", StringComparison.OrdinalIgnoreCase))
                {
                    result.Notes.Add(string.Format("{0}@{1}: game already in progress - projection only", awayT.Abbr, homeT.Abbr));
                }
                if (string.Equals(g.Status, "final", StringComparison.OrdinalIgnoreCase))
                {
                    result.Notes.Add(string.Format("{0}@{1}: final - excluded from picks", awayT.Abbr, homeT.Abbr));
                }
            }

            result.Rows = result.Rows
                .OrderBy(r => r.Date, StringComparer.Ordinal)
                .ThenBy(r => r.Time, StringComparer.Ordinal)
                .ThenBy(r => r.Matchup, StringComparer.Ordinal)
                .ToList();

            return result;
        }

        public static string PairKey(string a, string b)
        {
            string[] parts = new string[] { a, b };
            Array.Sort(parts, StringComparer.Ordinal);
            return parts[0] + "|" + parts[1];
        }

        private static TeamInfo h2hPerspectiveTeam(string perspective, TeamInfo home, TeamInfo away, TeamInfo pick)
        {
            if (string.Equals(perspective, "home", StringComparison.OrdinalIgnoreCase)) { return home; }
            if (string.Equals(perspective, "away", StringComparison.OrdinalIgnoreCase)) { return away; }
            return pick;
        }
    }
}
