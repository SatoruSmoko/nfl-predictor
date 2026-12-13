// Preferences + model tuning persisted between runs, in %APPDATA%\NFL Predictor.
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Text;

namespace NflPredictor
{
    public sealed class UserSettings
    {
        public Parameters Model = new Parameters();

        public string LastSlate = "";
        public string LinesPath = "";
        public int PerGame = 4;
        public double MinZ = 0.45;
        public bool ShowAllProps;
        public int LastTab;

        // The Odds API. The key is stored in settings.json next to the model
        // tuning; it is only ever used by Get-PropsLines.ps1.
        public string OddsApiKey = "";
        public string OddsMarkets = MarketsAll;
        public string OddsRegions = "us";

        public const string MarketsAll =
            "player_pass_yds,player_pass_tds,player_pass_interceptions,player_rush_yds," +
            "player_rush_attempts,player_receptions,player_reception_yds,player_rush_tds,player_reception_tds";

        public const string MarketsPassing =
            "player_pass_yds,player_pass_tds,player_pass_interceptions";

        public static string Folder
        {
            get
            {
                string dir = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
                    "NFL Predictor");
                if (!Directory.Exists(dir)) { Directory.CreateDirectory(dir); }
                return dir;
            }
        }

        public static string FilePath
        {
            get { return Path.Combine(Folder, "settings.json"); }
        }

        public static UserSettings Load()
        {
            UserSettings s = new UserSettings();
            try
            {
                if (!File.Exists(FilePath)) { return s; }
                Dictionary<string, object> doc = Json.Obj(Json.Load(FilePath));

                s.LastSlate = Json.Str(doc, "LastSlate", "");
                s.LinesPath = Json.Str(doc, "LinesPath", "");
                s.PerGame = Json.Int(doc, "PerGame", 4);
                s.MinZ = Json.Num(doc, "MinZ", 0.45);
                s.ShowAllProps = Json.Bool(doc, "ShowAllProps", false);
                s.LastTab = Json.Int(doc, "LastTab", 0);
                s.OddsApiKey = Json.Str(doc, "OddsApiKey", "");
                s.OddsMarkets = Json.Str(doc, "OddsMarkets", MarketsAll);
                s.OddsRegions = Json.Str(doc, "OddsRegions", "us");

                Dictionary<string, object> m = Json.Obj(doc.ContainsKey("Model") ? doc["Model"] : null);
                Parameters p = s.Model;
                p.Wml = Json.Num(m, "Wml", p.Wml);
                p.Wspread = Json.Num(m, "Wspread", p.Wspread);
                p.Wform = Json.Num(m, "Wform", p.Wform);
                p.Sigma = Json.Num(m, "Sigma", p.Sigma);
                p.Hfa = Json.Num(m, "Hfa", p.Hfa);
                p.FormScale = Json.Num(m, "FormScale", p.FormScale);
                p.EastPerHour = Json.Num(m, "EastPerHour", p.EastPerHour);
                p.WestPerHour = Json.Num(m, "WestPerHour", p.WestPerHour);
                p.EastCap = Json.Num(m, "EastCap", p.EastCap);
                p.WestCap = Json.Num(m, "WestCap", p.WestCap);
                p.TzScale = Json.Num(m, "TzScale", p.TzScale);
                p.NoTz = Json.Bool(m, "NoTz", p.NoTz);
                p.H2HPerspective = Json.Str(m, "H2HPerspective", p.H2HPerspective);
                p.H2HCount = Json.Int(m, "H2HCount", p.H2HCount);
                p.IncludeFinal = Json.Bool(m, "IncludeFinal", p.IncludeFinal);
                p.IncludeMonday = Json.Bool(m, "IncludeMonday", p.IncludeMonday);
                p.AllGames = Json.Bool(m, "AllGames", p.AllGames);
                p.Date = Json.Str(m, "Date", p.Date);
            }
            catch
            {
                // A corrupt settings file must never stop the app from opening.
            }
            return s;
        }

        public void Save()
        {
            StringBuilder sb = new StringBuilder();
            sb.AppendLine("{");
            sb.AppendLine("  \"LastSlate\": " + Str(LastSlate) + ",");
            sb.AppendLine("  \"LinesPath\": " + Str(LinesPath) + ",");
            sb.AppendLine("  \"PerGame\": " + PerGame.ToString(CultureInfo.InvariantCulture) + ",");
            sb.AppendLine("  \"MinZ\": " + Num(MinZ) + ",");
            sb.AppendLine("  \"ShowAllProps\": " + Bool(ShowAllProps) + ",");
            sb.AppendLine("  \"LastTab\": " + LastTab.ToString(CultureInfo.InvariantCulture) + ",");
            sb.AppendLine("  \"OddsApiKey\": " + Str(OddsApiKey) + ",");
            sb.AppendLine("  \"OddsMarkets\": " + Str(OddsMarkets) + ",");
            sb.AppendLine("  \"OddsRegions\": " + Str(OddsRegions) + ",");
            sb.AppendLine("  \"Model\": {");
            sb.AppendLine("    \"Wml\": " + Num(Model.Wml) + ",");
            sb.AppendLine("    \"Wspread\": " + Num(Model.Wspread) + ",");
            sb.AppendLine("    \"Wform\": " + Num(Model.Wform) + ",");
            sb.AppendLine("    \"Sigma\": " + Num(Model.Sigma) + ",");
            sb.AppendLine("    \"Hfa\": " + Num(Model.Hfa) + ",");
            sb.AppendLine("    \"FormScale\": " + Num(Model.FormScale) + ",");
            sb.AppendLine("    \"EastPerHour\": " + Num(Model.EastPerHour) + ",");
            sb.AppendLine("    \"WestPerHour\": " + Num(Model.WestPerHour) + ",");
            sb.AppendLine("    \"EastCap\": " + Num(Model.EastCap) + ",");
            sb.AppendLine("    \"WestCap\": " + Num(Model.WestCap) + ",");
            sb.AppendLine("    \"TzScale\": " + Num(Model.TzScale) + ",");
            sb.AppendLine("    \"NoTz\": " + Bool(Model.NoTz) + ",");
            sb.AppendLine("    \"H2HPerspective\": " + Str(Model.H2HPerspective) + ",");
            sb.AppendLine("    \"H2HCount\": " + Model.H2HCount.ToString(CultureInfo.InvariantCulture) + ",");
            sb.AppendLine("    \"IncludeFinal\": " + Bool(Model.IncludeFinal) + ",");
            sb.AppendLine("    \"IncludeMonday\": " + Bool(Model.IncludeMonday) + ",");
            sb.AppendLine("    \"AllGames\": " + Bool(Model.AllGames) + ",");
            sb.AppendLine("    \"Date\": " + Str(Model.Date));
            sb.AppendLine("  }");
            sb.AppendLine("}");

            File.WriteAllText(FilePath, sb.ToString(), new UTF8Encoding(true));
        }

        public void ResetModel()
        {
            Parameters p = new Parameters();
            p.AllGames = Model.AllGames;
            p.Date = Model.Date;
            Model = p;
        }

        private static string Str(string s)
        {
            if (s == null) { s = ""; }
            StringBuilder sb = new StringBuilder("\"");
            foreach (char c in s)
            {
                if (c == '"' || c == '\\') { sb.Append('\\').Append(c); }
                else if (c < ' ') { sb.Append("\\u").Append(((int)c).ToString("x4", CultureInfo.InvariantCulture)); }
                else { sb.Append(c); }
            }
            sb.Append('"');
            return sb.ToString();
        }

        private static string Num(double v)
        {
            return v.ToString("R", CultureInfo.InvariantCulture);
        }

        private static string Bool(bool b)
        {
            return b ? "true" : "false";
        }
    }
}
