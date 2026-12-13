// The native window: slate picker, model board, prop board, tuning panel, log.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading;
using System.Windows.Forms;

namespace NflPredictor
{
    public sealed class SlateItem
    {
        public string Path;
        public string Name;

        public override string ToString()
        {
            return Name;
        }
    }

    public sealed class MainForm : Form
    {
        private const string AppVersion = "1.0.0";

        private static readonly Color Accent = Color.FromArgb(15, 81, 50);
        private static readonly Color AccentHover = Color.FromArgb(22, 104, 65);
        private static readonly Color HeaderBack = Color.FromArgb(11, 61, 46);
        private static readonly Color HeaderText = Color.FromArgb(178, 205, 192);
        private static readonly Color PageBack = Color.FromArgb(247, 248, 247);
        private static readonly Color DetailBack = Color.FromArgb(242, 245, 242);

        private readonly string _root;
        private readonly UserSettings _settings;

        private ComboBox _cboSlate;
        private DateTimePicker _dtDate;        private CheckBox _chkAll;
        private CheckBox _chkFinal;
        private CheckBox _chkMonday;
        private Button _btnRun;
        private Button _btnH2H;
        private Button _btnResults;

        private TabControl _tabs;
        private TabPage _tabGames;
        private TabPage _tabProps;
        private TabPage _tabSettings;
        private TabPage _tabLog;

        private DataGridView _gridGames;
        private DataGridView _gridProps;
        private TextBox _txtDetail;
        private TextBox _txtLog;
        private Label _lblTitle;
        private Label _lblSub;
        private Label _lblPropsSummary;

        private NumericUpDown _numWml;
        private NumericUpDown _numWspread;
        private NumericUpDown _numWform;
        private NumericUpDown _numSigma;
        private NumericUpDown _numHfa;
        private NumericUpDown _numFormScale;
        private NumericUpDown _numEast;
        private NumericUpDown _numWest;
        private NumericUpDown _numEastCap;
        private NumericUpDown _numWestCap;
        private NumericUpDown _numTzScale;
        private CheckBox _chkNoTz;
        private NumericUpDown _numH2H;
        private ComboBox _cboH2HPersp;
        private TextBox _txtLines;
        private Button _btnBrowseLines;
        private TextBox _txtApiKey;
        private CheckBox _chkShowKey;
        private ComboBox _cboMarkets;
        private Button _btnFetchLines;
        private Label _lblFetch;
        private Button _btnLines;
        private TableLayoutPanel _settingsFlow;
        private GroupBox _liveGroup;

        private NumericUpDown _numMinZ;
        private NumericUpDown _numPerGame;
        private CheckBox _chkShowAll;
        private TextBox _txtSearch;

        private StatusStrip _status;
        private ToolStripStatusLabel _statusText;
        private ToolStripProgressBar _statusProgress;
        private MenuStrip _menu;

        private PredictionResult _last;
        private PropsResult _props;
        private Slate _preview;
        private bool _busy;
        private bool _loading = true;
        private bool _restoredTab;

        public MainForm(string root)
        {
            _root = root;
            _settings = UserSettings.Load();
            _settings.Model.Date = DateTime.Today.ToString("yyyy-MM-dd");

            Text = "NFL Predictor";
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(1260, 800);
            MinimumSize = new Size(1120, 700);
            BackColor = PageBack;
            Font = new Font("Segoe UI", 9F);
            AutoScaleDimensions = new SizeF(96F, 96F);
            AutoScaleMode = AutoScaleMode.Dpi;
            KeyPreview = true;
            DoubleBuffered = true;

            try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); }
            catch { }

            BuildMenu();
            BuildLayout();
            LoadSettingsToUi();
            LoadSlates();

            _loading = false;

            Shown += delegate { OnSlateChanged(); };
            FormClosing += delegate
            {
                if (!_busy)
                {
                    _settings.LastTab = _tabs.SelectedIndex;
                    SaveSettingsFromUi();
                    _settings.Save();
                }
            };
            KeyDown += delegate(object s, KeyEventArgs e)
            {
                if (e.KeyCode == Keys.F5) { RunModel(); e.Handled = true; }
            };
        }

        // ------------------------------------------------------------------ chrome ---

        private void BuildMenu()
        {
            _menu = new MenuStrip();
            _menu.Dock = DockStyle.Fill;
            _menu.BackColor = Color.White;
            _menu.RenderMode = ToolStripRenderMode.System;
            _menu.Padding = new Padding(6, 2, 0, 2);

            ToolStripMenuItem file = new ToolStripMenuItem("&File");
            ToolStripMenuItem open = new ToolStripMenuItem("Open slate...", null, delegate { PickSlateFile(); });
            ToolStripMenuItem results = new ToolStripMenuItem("Open results folder", null, delegate { OpenResults(); });
            ToolStripMenuItem exit = new ToolStripMenuItem("Exit", null, delegate { Close(); });
            file.DropDownItems.Add(open);
            file.DropDownItems.Add(results);
            file.DropDownItems.Add(new ToolStripSeparator());
            file.DropDownItems.Add(exit);

            ToolStripMenuItem model = new ToolStripMenuItem("&Model");
            ToolStripMenuItem run = new ToolStripMenuItem("Run model", null, delegate { RunModel(); });
            run.ShortcutKeys = Keys.F5;
            ToolStripMenuItem h2h = new ToolStripMenuItem("Refresh head-to-head (ESPN)", null, delegate { RefreshH2H(); });
            ToolStripMenuItem lines = new ToolStripMenuItem("Fetch book lines (The Odds API)", null, delegate { FetchLines(); });
            ToolStripMenuItem reset = new ToolStripMenuItem("Reset tuning to defaults", null, delegate { ResetTuning(); });
            model.DropDownItems.Add(run);
            model.DropDownItems.Add(h2h);
            model.DropDownItems.Add(lines);
            model.DropDownItems.Add(new ToolStripSeparator());
            model.DropDownItems.Add(reset);

            ToolStripMenuItem help = new ToolStripMenuItem("&Help");
            help.DropDownItems.Add(new ToolStripMenuItem("About", null, delegate { About(); }));

            _menu.Items.Add(file);
            _menu.Items.Add(model);
            _menu.Items.Add(help);
            MainMenuStrip = _menu;
        }

        private void BuildLayout()
        {
            TableLayoutPanel root = new TableLayoutPanel();
            root.Dock = DockStyle.Fill;
            root.ColumnCount = 1;
            root.RowCount = 5;
            root.Margin = new Padding(0);
            root.Padding = new Padding(0);
            root.RowStyles.Add(new RowStyle(SizeType.Absolute, 26));
            root.RowStyles.Add(new RowStyle(SizeType.Absolute, 70));
            root.RowStyles.Add(new RowStyle(SizeType.Absolute, 56));
            root.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            root.RowStyles.Add(new RowStyle(SizeType.Absolute, 26));

            root.Controls.Add(_menu, 0, 0);
            root.Controls.Add(BuildHeader(), 0, 1);
            root.Controls.Add(BuildOptions(), 0, 2);
            root.Controls.Add(BuildTabs(), 0, 3);
            root.Controls.Add(BuildStatus(), 0, 4);
            Controls.Add(root);
        }

        private StatusStrip BuildStatus()
        {
            _status = new StatusStrip();
            _status.Dock = DockStyle.Fill;
            _status.SizingGrip = false;
            _status.BackColor = Color.White;
            _statusText = new ToolStripStatusLabel("Ready");
            _statusText.Spring = true;
            _statusText.AutoSize = false;
            _statusText.TextAlign = ContentAlignment.MiddleLeft;
            _statusText.Padding = new Padding(10, 0, 0, 0);
            _statusProgress = new ToolStripProgressBar();
            _statusProgress.Style = ProgressBarStyle.Marquee;
            _statusProgress.Visible = false;
            _statusProgress.Width = 120;
            ToolStripStatusLabel version = new ToolStripStatusLabel("Model v" + AppVersion);
            version.ForeColor = Color.Gray;
            _status.Items.Add(_statusText);
            _status.Items.Add(_statusProgress);
            _status.Items.Add(version);
            return _status;
        }

        private Panel BuildHeader()
        {
            Panel header = new Panel();
            header.Dock = DockStyle.Fill;
            header.Margin = new Padding(0);
            header.BackColor = HeaderBack;

            _lblTitle = new Label();
            _lblTitle.Text = "NFL Predictor";
            _lblTitle.Font = new Font("Segoe UI Semibold", 17F, FontStyle.Bold);
            _lblTitle.ForeColor = Color.White;
            _lblTitle.AutoSize = true;
            _lblTitle.Location = new Point(22, 9);
            header.Controls.Add(_lblTitle);

            _lblSub = new Label();
            _lblSub.Text = "Market-anchored win probabilities and player props";
            _lblSub.Font = new Font("Segoe UI", 9F);
            _lblSub.ForeColor = HeaderText;
            _lblSub.AutoSize = true;
            _lblSub.Location = new Point(24, 42);
            header.Controls.Add(_lblSub);

            return header;
        }

        private Control BuildOptions()
        {
            TableLayoutPanel bar = new TableLayoutPanel();
            bar.Dock = DockStyle.Fill;
            bar.Margin = new Padding(0);
            bar.ColumnCount = 2;
            bar.RowCount = 1;
            bar.BackColor = Color.White;
            bar.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            bar.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 532));
            bar.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            bar.Paint += delegate(object s, PaintEventArgs e)
            {
                using (Pen p = new Pen(Color.FromArgb(226, 230, 227)))
                {
                    e.Graphics.DrawLine(p, 0, bar.ClientSize.Height - 1, bar.ClientSize.Width, bar.ClientSize.Height - 1);
                }
            };

            FlowLayoutPanel right = new FlowLayoutPanel();
            right.Dock = DockStyle.Fill;
            right.Margin = new Padding(0);
            right.FlowDirection = FlowDirection.RightToLeft;
            right.WrapContents = false;
            right.Padding = new Padding(0, 11, 14, 0);
            right.BackColor = Color.Transparent;

            _btnRun = MakeButton("Run model", true);
            _btnRun.Click += delegate { RunModel(); };
            _btnH2H = MakeButton("Refresh H2H", false);
            _btnH2H.Click += delegate { RefreshH2H(); };
            _btnLines = MakeButton("Fetch lines", false);
            _btnLines.Click += delegate { FetchLines(); };
            _btnResults = MakeButton("Results", false);
            _btnResults.Click += delegate { OpenResults(); };

            right.Controls.Add(_btnRun);
            right.Controls.Add(_btnLines);
            right.Controls.Add(_btnH2H);
            right.Controls.Add(_btnResults);

            FlowLayoutPanel left = new FlowLayoutPanel();
            left.Dock = DockStyle.Fill;
            left.Margin = new Padding(0);
            left.FlowDirection = FlowDirection.LeftToRight;
            left.WrapContents = false;
            left.Padding = new Padding(18, 12, 0, 0);
            left.BackColor = Color.Transparent;

            left.Controls.Add(MakeLabel("Slate"));

            _cboSlate = new ComboBox();
            _cboSlate.DropDownStyle = ComboBoxStyle.DropDownList;
            _cboSlate.Width = 190;
            _cboSlate.Margin = new Padding(6, 3, 14, 0);
            _cboSlate.SelectedIndexChanged += delegate { OnSlateChanged(); };
            left.Controls.Add(_cboSlate);

            _chkAll = new CheckBox();
            _chkAll.Text = "Whole slate";
            _chkAll.AutoSize = true;
            _chkAll.Margin = new Padding(0, 7, 12, 0);
            _chkAll.CheckedChanged += delegate
            {
                _dtDate.Enabled = !_chkAll.Checked;
                AutoRun();
            };
            left.Controls.Add(_chkAll);

            _dtDate = new DateTimePicker();
            _dtDate.Format = DateTimePickerFormat.Custom;
            _dtDate.CustomFormat = "ddd d MMM yyyy";
            _dtDate.Width = 128;
            _dtDate.Margin = new Padding(0, 3, 12, 0);
            _dtDate.ValueChanged += delegate { AutoRun(); };
            left.Controls.Add(_dtDate);

            _chkMonday = new CheckBox();
            _chkMonday.Text = "Mon";
            _chkMonday.AutoSize = true;
            _chkMonday.Margin = new Padding(0, 7, 12, 0);
            _chkMonday.CheckedChanged += delegate { AutoRun(); };
            left.Controls.Add(_chkMonday);

            _chkFinal = new CheckBox();
            _chkFinal.Text = "Final";
            _chkFinal.AutoSize = true;
            _chkFinal.Margin = new Padding(0, 7, 0, 0);
            _chkFinal.CheckedChanged += delegate { AutoRun(); };
            left.Controls.Add(_chkFinal);

            bar.Controls.Add(left, 0, 0);
            bar.Controls.Add(right, 1, 0);
            return bar;
        }

        private TabControl BuildTabs()
        {
            _tabs = new TabControl();
            _tabs.Dock = DockStyle.Fill;
            _tabs.Margin = new Padding(14, 10, 14, 6);
            _tabs.Padding = new Point(14, 6);

            _tabGames = new TabPage("Games");
            _tabProps = new TabPage("Player props");
            _tabSettings = new TabPage("Settings");
            _tabLog = new TabPage("Log");
            foreach (TabPage page in new TabPage[] { _tabGames, _tabProps, _tabSettings, _tabLog })
            {
                page.BackColor = PageBack;
                page.Padding = new Padding(1);
                _tabs.TabPages.Add(page);
            }

            BuildGamesPage();
            BuildPropsPage();
            BuildSettingsPage();
            BuildLogPage();
            return _tabs;
        }

        // ------------------------------------------------------------------ games ---

        private void BuildGamesPage()
        {
            TableLayoutPanel layout = new TableLayoutPanel();
            layout.Dock = DockStyle.Fill;
            layout.ColumnCount = 1;
            layout.RowCount = 2;
            layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 118));

            _gridGames = NewGrid();
            AddColumn(_gridGames, "Time", "Time", 58, DataGridViewContentAlignment.MiddleLeft, null, 0);
            AddColumn(_gridGames, "Matchup", "Matchup", 104, DataGridViewContentAlignment.MiddleLeft, null, 0);
            AddColumn(_gridGames, "Pick", "Pick", 58, DataGridViewContentAlignment.MiddleCenter, null, 0);
            AddColumn(_gridGames, "WinPct", "Win %", 62, DataGridViewContentAlignment.MiddleRight, "0.0", 0);
            AddColumn(_gridGames, "Conf", "Conf", 78, DataGridViewContentAlignment.MiddleLeft, null, 0);
            AddColumn(_gridGames, "Score", "Proj score", 88, DataGridViewContentAlignment.MiddleCenter, null, 0);
            AddColumn(_gridGames, "Margin", "Margin", 66, DataGridViewContentAlignment.MiddleRight, null, 0);
            AddColumn(_gridGames, "H2H", "H2H5", 76, DataGridViewContentAlignment.MiddleLeft, null, 0);
            AddColumn(_gridGames, "TzAdj", "TZ adj", 60, DataGridViewContentAlignment.MiddleRight, "+0.0;-0.0;0.0", 0);
            AddColumn(_gridGames, "Edge", "Edge", 58, DataGridViewContentAlignment.MiddleRight, "+0.0;-0.0;0.0", 0);
            AddColumn(_gridGames, "Venue", "Venue", 140, DataGridViewContentAlignment.MiddleLeft, null, 100);
            _gridGames.SelectionChanged += delegate { ShowGameDetail(); };
            layout.Controls.Add(_gridGames, 0, 0);

            Panel detail = new Panel();
            detail.Dock = DockStyle.Fill;
            detail.Margin = new Padding(0, 8, 0, 0);
            detail.BackColor = DetailBack;
            detail.Padding = new Padding(14, 8, 14, 8);

            _txtDetail = new TextBox();
            _txtDetail.Dock = DockStyle.Fill;
            _txtDetail.Multiline = true;
            _txtDetail.ReadOnly = true;
            _txtDetail.BorderStyle = BorderStyle.None;
            _txtDetail.BackColor = DetailBack;
            _txtDetail.ForeColor = Color.FromArgb(55, 62, 58);
            _txtDetail.Font = new Font("Segoe UI", 9F);
            _txtDetail.ScrollBars = ScrollBars.Vertical;
            _txtDetail.Text = "Select a game to see travel, head-to-head and market detail.";
            detail.Controls.Add(_txtDetail);

            layout.Controls.Add(detail, 0, 1);
            _tabGames.Controls.Add(layout);
        }

        private void ShowGameDetail()
        {
            if (_gridGames.SelectedRows.Count == 0) { return; }
            PredictionRow r = _gridGames.SelectedRows[0].Tag as PredictionRow;
            if (r == null) { return; }

            StringBuilder sb = new StringBuilder();
            sb.Append(r.Matchup);
            if (!string.IsNullOrEmpty(r.Venue)) { sb.Append("  -  ").Append(r.Venue); }
            if (!string.IsNullOrEmpty(r.Time)) { sb.Append("  -  ").Append(r.Time).Append(" ET"); }
            sb.AppendLine();
            sb.AppendFormat("Pick {0}  {1:0.0}%  ({2})     Model margin {3}     Projected score {4}  (total {5:0.#})",
                r.Pick, r.WinPct, r.Conf, r.MarginText, r.Score, r.ExpTotal);
            sb.AppendLine();
            sb.AppendFormat("Market {0:0.0}% implied   vig {1:0.0}%   edge {2:+0.0;-0.0;0.0} pts   model {3:0.0}% / {4:0.0}%",
                r.MarketP, r.VigPct, r.Edge, r.AwayWinP, r.HomeWinP);
            sb.AppendLine();
            sb.Append("Travel: ").Append(string.IsNullOrEmpty(r.Travel) ? "no body-clock adjustment" : r.Travel);
            sb.AppendLine();
            if (r.H2H5 != "n/a")
            {
                sb.AppendFormat("Head-to-head: {0}  ({1})", r.H2H5, r.H2HSeq);
                if (!string.IsNullOrEmpty(r.H2HDetail)) { sb.Append("   ").Append(r.H2HDetail); }
            }
            else
            {
                sb.Append("Head-to-head: no cached meetings");
            }
            if (!string.IsNullOrEmpty(r.Note))
            {
                sb.AppendLine();
                sb.Append(r.Note);
            }
            _txtDetail.Text = sb.ToString();
        }

        // ------------------------------------------------------------------ props ---

        private void BuildPropsPage()
        {
            TableLayoutPanel layout = new TableLayoutPanel();
            layout.Dock = DockStyle.Fill;
            layout.ColumnCount = 1;
            layout.RowCount = 3;
            layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 46));
            layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 34));

            FlowLayoutPanel filters = new FlowLayoutPanel();
            filters.Dock = DockStyle.Fill;
            filters.FlowDirection = FlowDirection.LeftToRight;
            filters.WrapContents = false;
            filters.Padding = new Padding(0, 8, 0, 0);

            filters.Controls.Add(MakeLabel("Min |z|"));
            _numMinZ = MakeNum(0, 5, 0.05m, 2, _settings.MinZ);
            _numMinZ.Width = 62;
            _numMinZ.ValueChanged += delegate { RefreshProps(); };
            filters.Controls.Add(_numMinZ);

            filters.Controls.Add(MakeLabel("Plays per game"));
            _numPerGame = MakeNum(1, 40, 1, 0, _settings.PerGame);
            _numPerGame.Width = 56;
            _numPerGame.ValueChanged += delegate { RefreshProps(); };
            filters.Controls.Add(_numPerGame);

            _chkShowAll = new CheckBox();
            _chkShowAll.Text = "Every prop";
            _chkShowAll.AutoSize = true;
            _chkShowAll.Margin = new Padding(10, 6, 10, 0);
            _chkShowAll.CheckedChanged += delegate { RefreshProps(); };
            filters.Controls.Add(_chkShowAll);

            filters.Controls.Add(MakeLabel("Filter"));
            _txtSearch = new TextBox();
            _txtSearch.Width = 190;
            _txtSearch.Margin = new Padding(6, 3, 0, 0);
            _txtSearch.TextChanged += delegate { RefreshProps(); };
            filters.Controls.Add(_txtSearch);

            layout.Controls.Add(filters, 0, 0);

            _gridProps = NewGrid();
            AddColumn(_gridProps, "Game", "Game", 104, DataGridViewContentAlignment.MiddleLeft, null, 0);
            AddColumn(_gridProps, "Team", "Team", 50, DataGridViewContentAlignment.MiddleLeft, null, 0);
            AddColumn(_gridProps, "Player", "Player", 154, DataGridViewContentAlignment.MiddleLeft, null, 0);
            AddColumn(_gridProps, "Pos", "Pos", 44, DataGridViewContentAlignment.MiddleLeft, null, 0);
            AddColumn(_gridProps, "Prop", "Prop", 78, DataGridViewContentAlignment.MiddleLeft, null, 0);
            AddColumn(_gridProps, "Proj", "Proj", 58, DataGridViewContentAlignment.MiddleRight, "0.0", 0);
            AddColumn(_gridProps, "Line", "Line", 56, DataGridViewContentAlignment.MiddleRight, null, 0);
            AddColumn(_gridProps, "Src", "Src", 44, DataGridViewContentAlignment.MiddleLeft, null, 0);
            AddColumn(_gridProps, "Side", "Side", 58, DataGridViewContentAlignment.MiddleLeft, null, 0);
            AddColumn(_gridProps, "Delta", "Edge", 56, DataGridViewContentAlignment.MiddleRight, "+0.0;-0.0;0.0", 0);
            AddColumn(_gridProps, "Z", "z", 52, DataGridViewContentAlignment.MiddleRight, "0.00", 0);
            AddColumn(_gridProps, "Conf", "Conf", 66, DataGridViewContentAlignment.MiddleLeft, null, 0);
            AddColumn(_gridProps, "Why", "Why", 190, DataGridViewContentAlignment.MiddleLeft, null, 100);
            layout.Controls.Add(_gridProps, 0, 1);

            _lblPropsSummary = new Label();
            _lblPropsSummary.Dock = DockStyle.Fill;
            _lblPropsSummary.TextAlign = ContentAlignment.MiddleLeft;
            _lblPropsSummary.ForeColor = Color.FromArgb(100, 108, 103);
            _lblPropsSummary.Padding = new Padding(2, 0, 0, 0);
            _lblPropsSummary.Text = "Run the model to price player props.";
            layout.Controls.Add(_lblPropsSummary, 0, 2);

            _tabProps.Controls.Add(layout);
        }

        private void RefreshProps()
        {
            if (_props == null) { return; }
            if (_gridProps == null) { return; }

            int perGame = (int)_numPerGame.Value;
            double minZ = (double)_numMinZ.Value;
            bool all = _chkShowAll.Checked;
            string search = _txtSearch.Text.Trim();

            List<PropRow> rows = PropsEngine.SelectRows(_props, perGame, minZ, all);
            if (search.Length > 0)
            {
                rows = rows.Where(delegate(PropRow r)
                {
                    return Contains(r.Player, search) || Contains(r.Team, search) ||
                           Contains(r.Game, search) || Contains(r.Prop, search) ||
                           Contains(r.Conf, search) || Contains(r.Side, search);
                }).ToList();
            }

            _gridProps.SuspendLayout();
            try
            {
                _gridProps.Rows.Clear();
                foreach (PropRow r in rows)
                {
                    int i = _gridProps.Rows.Add(r.Game, r.Team, r.Player, r.Pos, r.Prop,
                        r.Proj, r.Line, r.Src, r.Side, r.Delta, r.Z, r.Conf, r.Why);
                    DataGridViewRow row = _gridProps.Rows[i];
                    row.Tag = r;
                    ColorizeConf(row.Cells["Conf"], r.Conf);
                    row.Cells["Side"].Style.ForeColor = r.Side == "Over"
                        ? Color.FromArgb(15, 110, 60) : Color.FromArgb(150, 60, 45);
                    if (r.Src == "est") { row.Cells["Line"].Style.ForeColor = Color.FromArgb(120, 126, 122); }
                }
            }
            finally
            {
                _gridProps.ResumeLayout();
            }

            int gamesWithTargets = CountGamesWithTargets(perGame, minZ);
            int noEdge = all ? 0 : _props.Games.Count - gamesWithTargets;
            _tabProps.Text = rows.Count > 0 ? "Player props (" + rows.Count + ")" : "Player props";
            _lblPropsSummary.Text = string.Format(
                "{0} shown of {1} priced props  |  {2} games  |  {3} no edge  |  {4}{5}",
                rows.Count, _props.All.Count, _props.Games.Count, noEdge,
                all ? "every prop" : string.Format("{0} per game, |z| >= {1:0.00}", perGame, minZ),
                search.Length > 0 ? "  |  filtered" : "");
        }

        private int CountGamesWithTargets(int perGame, double minZ)
        {
            if (_props == null) { return 0; }
            int n = 0;
            foreach (PropsGame g in _props.Games)
            {
                if (g.Select(perGame, minZ, false).Count > 0) { n++; }
            }
            return n;
        }

        private static bool Contains(string haystack, string needle)
        {
            return haystack != null && haystack.IndexOf(needle, StringComparison.OrdinalIgnoreCase) >= 0;
        }

        // --------------------------------------------------------------- settings ---

        private void BuildSettingsPage()
        {
            TableLayoutPanel flow = new TableLayoutPanel();
            flow.Dock = DockStyle.Fill;
            flow.ColumnCount = 2;
            flow.RowCount = 4;
            flow.AutoScroll = true;
            flow.Padding = new Padding(14, 12, 14, 12);
            flow.BackColor = PageBack;
            flow.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50));
            flow.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50));
            flow.RowStyles.Add(new RowStyle(SizeType.Absolute, 142));
            flow.RowStyles.Add(new RowStyle(SizeType.Absolute, 142));
            flow.RowStyles.Add(new RowStyle(SizeType.Absolute, 232));
            flow.RowStyles.Add(new RowStyle(SizeType.Absolute, 168));

            GroupBox weights = NewGroup("Market weights", 3);
            TableLayoutPanel wt = (TableLayoutPanel)weights.Tag;
            _numWml = MakeNum(0, 1, 0.01m, 2, _settings.Model.Wml);
            _numWspread = MakeNum(0, 1, 0.01m, 2, _settings.Model.Wspread);
            _numWform = MakeNum(0, 1, 0.01m, 2, _settings.Model.Wform);
            Row(wt, "Moneyline", _numWml);
            Row(wt, "Spread", _numWspread);
            Row(wt, "Form", _numWform);
            flow.Controls.Add(weights, 0, 0);

            GroupBox dist = NewGroup("Spread, form and home field", 3);
            TableLayoutPanel dt = (TableLayoutPanel)dist.Tag;
            _numSigma = MakeNum(5, 30, 0.5m, 1, _settings.Model.Sigma);
            _numHfa = MakeNum(-2, 6, 0.5m, 1, _settings.Model.Hfa);
            _numFormScale = MakeNum(0, 20, 0.5m, 1, _settings.Model.FormScale);
            Row(dt, "Margin sigma (pts)", _numSigma);
            Row(dt, "Home field (pts)", _numHfa);
            Row(dt, "Form scale (pts / log-odds)", _numFormScale);
            flow.Controls.Add(dist, 0, 1);

            GroupBox travel = NewGroup("Travel / body clock", 6);
            TableLayoutPanel tt = (TableLayoutPanel)travel.Tag;
            _numEast = MakeNum(0, 3, 0.05m, 2, _settings.Model.EastPerHour);
            _numWest = MakeNum(0, 3, 0.05m, 2, _settings.Model.WestPerHour);
            _numEastCap = MakeNum(0, 10, 0.5m, 1, _settings.Model.EastCap);
            _numWestCap = MakeNum(0, 10, 0.5m, 1, _settings.Model.WestCap);
            _numTzScale = MakeNum(0, 3, 0.05m, 2, _settings.Model.TzScale);
            Row(tt, "Eastward (pts / hour)", _numEast);
            Row(tt, "Westward (pts / hour)", _numWest);
            Row(tt, "East cap (pts)", _numEastCap);
            Row(tt, "West cap (pts)", _numWestCap);
            Row(tt, "Travel scale", _numTzScale);
            _chkNoTz = new CheckBox();
            _chkNoTz.Text = "Disable the travel term";
            _chkNoTz.AutoSize = true;
            _chkNoTz.Checked = _settings.Model.NoTz;
            _chkNoTz.Dock = DockStyle.Fill;
            RowCheck(tt, _chkNoTz);
            flow.Controls.Add(travel, 0, 2);

            GroupBox history = NewGroup("Head-to-head", 2);
            TableLayoutPanel ht = (TableLayoutPanel)history.Tag;
            _numH2H = MakeNum(0, 10, 1, 0, _settings.Model.H2HCount);
            _cboH2HPersp = new ComboBox();
            _cboH2HPersp.DropDownStyle = ComboBoxStyle.DropDownList;
            _cboH2HPersp.Items.AddRange(new object[] { "pick", "home", "away" });
            _cboH2HPersp.Dock = DockStyle.Fill;
            Row(ht, "Meetings to show", _numH2H);
            Row(ht, "Show from", _cboH2HPersp);
            if (_cboH2HPersp.SelectedIndex < 0) { _cboH2HPersp.SelectedIndex = 0; }
            flow.Controls.Add(history, 1, 0);

            GroupBox lines = NewGroup("Book lines (optional)", 2);
            TableLayoutPanel lt = (TableLayoutPanel)lines.Tag;
            TableLayoutPanel pick = new TableLayoutPanel();
            pick.Dock = DockStyle.Fill;
            pick.ColumnCount = 2;
            pick.RowCount = 1;
            pick.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            pick.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 96));
            pick.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            _txtLines = new TextBox();
            _txtLines.Dock = DockStyle.Fill;
            _txtLines.ReadOnly = true;
            _txtLines.Margin = new Padding(0, 3, 4, 3);
            _btnBrowseLines = new Button();
            _btnBrowseLines.Text = "Browse...";
            _btnBrowseLines.Dock = DockStyle.Fill;
            _btnBrowseLines.FlatStyle = FlatStyle.System;
            _btnBrowseLines.Margin = new Padding(0, 2, 0, 2);
            _btnBrowseLines.Click += delegate { PickLinesFile(); };
            pick.Controls.Add(_txtLines, 0, 0);
            pick.Controls.Add(_btnBrowseLines, 1, 0);
            Row(lt, "CSV (Player,Prop,Line)", pick);

            Label hint = new Label();
            hint.Text = "Props missing from the file fall back to the role baseline and are marked est.";
            hint.AutoSize = false;
            hint.Dock = DockStyle.Fill;
            hint.ForeColor = Color.FromArgb(110, 116, 112);
            Row(lt, "How lines work", hint);
            flow.Controls.Add(lines, 1, 1);

            Panel buttons = new Panel();
            buttons.Dock = DockStyle.Fill;
            buttons.Height = 40;
            Button save = new Button();
            save.Text = "Save settings";
            save.FlatStyle = FlatStyle.System;
            save.Width = 130;
            save.Height = 30;
            save.Location = new Point(0, 0);
            save.Click += delegate
            {
                SaveSettingsFromUi();
                _settings.Save();
                SetStatus("Settings saved to " + UserSettings.FilePath);
                Log("Settings saved.");
            };
            Button reset = new Button();
            reset.Text = "Reset to defaults";
            reset.FlatStyle = FlatStyle.System;
            reset.Width = 140;
            reset.Height = 30;
            reset.Location = new Point(140, 0);
            reset.Click += delegate { ResetTuning(); };

            Label note = new Label();
            note.Text = "Changes apply on the next run (F5). Settings live in %APPDATA%\\NFL Predictor\\settings.json.";
            note.AutoSize = false;
            note.Size = new Size(500, 44);
            note.Location = new Point(0, 46);
            note.ForeColor = Color.FromArgb(110, 116, 112);

            buttons.Controls.Add(save);
            buttons.Controls.Add(reset);
            buttons.Controls.Add(note);
            flow.Controls.Add(buttons, 1, 2);

            GroupBox live = NewGroup("Live lines (The Odds API)", 4);
            TableLayoutPanel lv = (TableLayoutPanel)live.Tag;

            TableLayoutPanel keyRow = new TableLayoutPanel();
            keyRow.Dock = DockStyle.Fill;
            keyRow.ColumnCount = 2;
            keyRow.RowCount = 1;
            keyRow.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            keyRow.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 62));
            keyRow.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            _txtApiKey = new TextBox();
            _txtApiKey.Dock = DockStyle.Fill;
            _txtApiKey.UseSystemPasswordChar = true;
            _txtApiKey.Margin = new Padding(0, 3, 4, 3);
            _chkShowKey = new CheckBox();
            _chkShowKey.Text = "Show";
            _chkShowKey.AutoSize = true;
            _chkShowKey.Margin = new Padding(0, 5, 0, 0);
            _chkShowKey.CheckedChanged += delegate { _txtApiKey.UseSystemPasswordChar = !_chkShowKey.Checked; };
            keyRow.Controls.Add(_txtApiKey, 0, 0);
            keyRow.Controls.Add(_chkShowKey, 1, 0);
            Row(lv, "API key", keyRow);

            _cboMarkets = new ComboBox();
            _cboMarkets.DropDownStyle = ComboBoxStyle.DropDownList;
            _cboMarkets.Items.Add("All props (9 markets)");
            _cboMarkets.Items.Add("Passing only (3 markets)");
            _cboMarkets.SelectedIndex = 0;
            Row(lv, "Markets to fetch", _cboMarkets);
            _cboMarkets.Width = 210;

            TableLayoutPanel fetchRow = new TableLayoutPanel();
            fetchRow.Dock = DockStyle.Fill;
            fetchRow.ColumnCount = 2;
            fetchRow.RowCount = 1;
            fetchRow.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 150));
            fetchRow.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            fetchRow.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            _btnFetchLines = new Button();
            _btnFetchLines.Text = "Fetch lines now";
            _btnFetchLines.Dock = DockStyle.Fill;
            _btnFetchLines.FlatStyle = FlatStyle.System;
            _btnFetchLines.Margin = new Padding(0, 2, 6, 2);
            _btnFetchLines.Click += delegate { FetchLines(); };
            _lblFetch = new Label();
            _lblFetch.AutoSize = false;
            _lblFetch.AutoEllipsis = true;
            _lblFetch.Dock = DockStyle.Fill;
            _lblFetch.TextAlign = ContentAlignment.MiddleLeft;
            _lblFetch.ForeColor = Color.FromArgb(110, 116, 112);
            _lblFetch.Text = "No lines fetched yet";
            fetchRow.Controls.Add(_btnFetchLines, 0, 0);
            fetchRow.Controls.Add(_lblFetch, 1, 0);
            Row(lv, "Odds feed", fetchRow);

            Label liveHint = new Label();
            liveHint.Text = "Key is stored in settings.json. Quota: 9 credits per game (markets x regions).";
            liveHint.AutoSize = false;
            liveHint.Dock = DockStyle.Fill;
            liveHint.ForeColor = Color.FromArgb(110, 116, 112);
            Row(lv, "How it works", liveHint);

            flow.Controls.Add(live, 0, 3);
            flow.SetColumnSpan(live, 2);
            _liveGroup = live;
            _settingsFlow = flow;

            _tabSettings.Controls.Add(flow);
        }

        private void ResetTuning()
        {
            if (MessageBox.Show(this, "Reset every tuning value (weights, sigma, HFA, travel, history) to its default?",
                "Reset tuning", MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes)
            {
                return;
            }

            Parameters p = new Parameters();
            _numWml.Value = (decimal)p.Wml;
            _numWspread.Value = (decimal)p.Wspread;
            _numWform.Value = (decimal)p.Wform;
            _numSigma.Value = (decimal)p.Sigma;
            _numHfa.Value = (decimal)p.Hfa;
            _numFormScale.Value = (decimal)p.FormScale;
            _numEast.Value = (decimal)p.EastPerHour;
            _numWest.Value = (decimal)p.WestPerHour;
            _numEastCap.Value = (decimal)p.EastCap;
            _numWestCap.Value = (decimal)p.WestCap;
            _numTzScale.Value = (decimal)p.TzScale;
            _chkNoTz.Checked = p.NoTz;
            _numH2H.Value = p.H2HCount;
            _cboH2HPersp.SelectedItem = p.H2HPerspective;
            SaveSettingsFromUi();
            _settings.Save();
            Log("Tuning reset to defaults.");
            RunModel();
        }

        private void BuildLogPage()
        {
            _txtLog = new TextBox();
            _txtLog.Dock = DockStyle.Fill;
            _txtLog.Multiline = true;
            _txtLog.ReadOnly = true;
            _txtLog.ScrollBars = ScrollBars.Both;
            _txtLog.WordWrap = false;
            _txtLog.BackColor = Color.FromArgb(252, 252, 251);
            _txtLog.BorderStyle = BorderStyle.None;
            _txtLog.Font = new Font("Consolas", 9F);
            _txtLog.Margin = new Padding(8);
            _tabLog.Controls.Add(_txtLog);
        }

        // ------------------------------------------------------------------- data ---

        private void LoadSlates()
        {
            _cboSlate.Items.Clear();
            string dir = Path.Combine(_root, "data");
            if (!Directory.Exists(dir))
            {
                SetStatus("Data folder not found: " + dir, true);
                return;
            }

            List<string> files = Directory.GetFiles(dir, "*.json")
                .Where(delegate(string f)
                {
                    string n = Path.GetFileName(f);
                    return !n.StartsWith("h2h", StringComparison.OrdinalIgnoreCase) &&
                           !n.StartsWith("usage", StringComparison.OrdinalIgnoreCase);
                })
                .OrderByDescending(delegate(string f) { return File.GetLastWriteTime(f); })
                .ToList();

            foreach (string f in files)
            {
                SlateItem item = new SlateItem();
                item.Path = f;
                item.Name = Path.GetFileName(f);
                _cboSlate.Items.Add(item);
            }

            if (_cboSlate.Items.Count == 0)
            {
                SetStatus("No slate files in " + dir, true);
                return;
            }

            int select = 0;
            for (int i = 0; i < _cboSlate.Items.Count; i++)
            {
                SlateItem it = (SlateItem)_cboSlate.Items[i];
                if (string.Equals(it.Name, _settings.LastSlate, StringComparison.OrdinalIgnoreCase)) { select = i; break; }
            }
            _cboSlate.SelectedIndex = select;
        }

        private void PickSlateFile()
        {
            using (OpenFileDialog dlg = new OpenFileDialog())
            {
                dlg.Title = "Open slate file";
                dlg.Filter = "Slate JSON (*.json)|*.json|All files (*.*)|*.*";
                dlg.InitialDirectory = Path.Combine(_root, "data");
                if (dlg.ShowDialog(this) != DialogResult.OK) { return; }

                SlateItem item = new SlateItem();
                item.Path = dlg.FileName;
                item.Name = Path.GetFileName(dlg.FileName);
                int i = _cboSlate.Items.Add(item);
                _loading = true;
                _cboSlate.SelectedIndex = i;
                _loading = false;
                OnSlateChanged();
            }
        }

        private void PickLinesFile()
        {
            using (OpenFileDialog dlg = new OpenFileDialog())
            {
                dlg.Title = "Open book lines CSV";
                dlg.Filter = "CSV (*.csv)|*.csv|All files (*.*)|*.*";
                if (dlg.ShowDialog(this) != DialogResult.OK) { return; }
                _settings.LinesPath = dlg.FileName;
                _txtLines.Text = dlg.FileName;
                _lblFetch.Text = "Using " + Path.GetFileName(dlg.FileName);
                Log("Book lines: " + dlg.FileName);
                RunModel();
            }
        }

        private void OnSlateChanged()
        {
            if (_loading) { return; }
            SlateItem item = _cboSlate.SelectedItem as SlateItem;
            if (item == null) { return; }

            try
            {
                _preview = SlateLoader.Load(item.Path);
                ApplyDateDefaults(_preview);
                UpdateSubtitle(_preview, 0);
            }
            catch (Exception ex)
            {
                SetStatus(ex.Message, true);
                Log("ERROR loading slate: " + ex.Message);
                return;
            }

            RunModel();
        }

        private void ApplyDateDefaults(Slate slate)
        {
            DateTime today = DateTime.Today;
            DateTime best = DateTime.MinValue;
            bool found = false;

            foreach (Game g in slate.Games)
            {
                DateTime d;
                if (!DateTime.TryParseExact(g.Date, "yyyy-MM-dd", CultureInfo.InvariantCulture,
                    DateTimeStyles.None, out d)) { continue; }
                if (d < today) { continue; }
                if (!found || d < best) { best = d; found = true; }
            }

            if (!found)
            {
                foreach (Game g in slate.Games)
                {
                    DateTime d;
                    if (!DateTime.TryParseExact(g.Date, "yyyy-MM-dd", CultureInfo.InvariantCulture,
                        DateTimeStyles.None, out d)) { continue; }
                    if (!found || d < best) { best = d; found = true; }
                }
            }

            if (found)
            {
                _loading = true;
                _dtDate.Value = best;
                _loading = false;
            }
        }

        private void UpdateSubtitle(Slate slate, int rows)
        {
            if (slate == null) { return; }
            string text = string.Format("{0} season  -  week {1}  -  {2} game(s) on file  -  {3}",
                slate.Season, slate.Week, slate.Games.Count, slate.Leaf);
            _lblSub.Text = text;
        }

        private SlateItem SelectedSlate()
        {
            return _cboSlate.SelectedItem as SlateItem;
        }

        // -------------------------------------------------------------------- run ---

        private void AutoRun()
        {
            if (_loading || _busy) { return; }
            RunModel();
        }

        private Parameters BuildParams()
        {
            Parameters p = _settings.Model;
            p.Wml = (double)_numWml.Value;
            p.Wspread = (double)_numWspread.Value;
            p.Wform = (double)_numWform.Value;
            p.Sigma = (double)_numSigma.Value;
            p.Hfa = (double)_numHfa.Value;
            p.FormScale = (double)_numFormScale.Value;
            p.EastPerHour = (double)_numEast.Value;
            p.WestPerHour = (double)_numWest.Value;
            p.EastCap = (double)_numEastCap.Value;
            p.WestCap = (double)_numWestCap.Value;
            p.TzScale = (double)_numTzScale.Value;
            p.NoTz = _chkNoTz.Checked;
            p.H2HCount = (int)_numH2H.Value;
            p.H2HPerspective = (_cboH2HPersp.SelectedItem as string) ?? "pick";
            p.AllGames = _chkAll.Checked;
            p.Date = _dtDate.Value.ToString("yyyy-MM-dd");
            p.IncludeMonday = _chkMonday.Checked;
            p.IncludeFinal = _chkFinal.Checked;
            return p.Clone();
        }

        private void SaveSettingsFromUi()
        {
            if (_numWml == null) { return; }
            Parameters p = _settings.Model;
            p.Wml = (double)_numWml.Value;
            p.Wspread = (double)_numWspread.Value;
            p.Wform = (double)_numWform.Value;
            p.Sigma = (double)_numSigma.Value;
            p.Hfa = (double)_numHfa.Value;
            p.FormScale = (double)_numFormScale.Value;
            p.EastPerHour = (double)_numEast.Value;
            p.WestPerHour = (double)_numWest.Value;
            p.EastCap = (double)_numEastCap.Value;
            p.WestCap = (double)_numWestCap.Value;
            p.TzScale = (double)_numTzScale.Value;
            p.NoTz = _chkNoTz.Checked;
            p.H2HCount = (int)_numH2H.Value;
            p.H2HPerspective = (_cboH2HPersp.SelectedItem as string) ?? "pick";
            p.AllGames = _chkAll.Checked;
            p.Date = _dtDate.Value.ToString("yyyy-MM-dd");
            p.IncludeMonday = _chkMonday.Checked;
            p.IncludeFinal = _chkFinal.Checked;

            SlateItem item = SelectedSlate();
            if (item != null) { _settings.LastSlate = item.Name; }
            _settings.PerGame = (int)_numPerGame.Value;
            _settings.MinZ = (double)_numMinZ.Value;
            _settings.ShowAllProps = _chkShowAll.Checked;
            _settings.OddsApiKey = _txtApiKey.Text.Trim();
            _settings.OddsMarkets = _cboMarkets.SelectedIndex == 1
                ? UserSettings.MarketsPassing
                : UserSettings.MarketsAll;
        }

        private void LoadSettingsToUi()
        {
            _loading = true;
            _chkAll.Checked = _settings.Model.AllGames;
            _chkMonday.Checked = _settings.Model.IncludeMonday;
            _chkFinal.Checked = _settings.Model.IncludeFinal;
            _dtDate.Enabled = !_chkAll.Checked;

            DateTime parsed;
            if (DateTime.TryParseExact(_settings.Model.Date, "yyyy-MM-dd", CultureInfo.InvariantCulture,
                DateTimeStyles.None, out parsed))
            {
                _dtDate.Value = parsed;
            }

            _numMinZ.Value = Clamp((decimal)_settings.MinZ, _numMinZ.Minimum, _numMinZ.Maximum);
            _numPerGame.Value = Clamp(_settings.PerGame, _numPerGame.Minimum, _numPerGame.Maximum);
            _chkShowAll.Checked = _settings.ShowAllProps;
            _txtLines.Text = _settings.LinesPath;
            _txtApiKey.Text = _settings.OddsApiKey;
            _cboMarkets.SelectedIndex = _settings.OddsMarkets == UserSettings.MarketsPassing ? 1 : 0;
            _lblFetch.Text = string.IsNullOrEmpty(_settings.LinesPath)
                ? "No lines fetched yet"
                : "Using " + Path.GetFileName(_settings.LinesPath);
            _txtSearch.Text = "";
            _loading = false;
        }

        private void RunModel()
        {
            if (_busy) { return; }
            SlateItem item = SelectedSlate();
            if (item == null)
            {
                SetStatus("No slate selected.", true);
                return;
            }

            SaveSettingsFromUi();
            _settings.Save();

            Parameters p = BuildParams();
            string slatePath = item.Path;
            string root = _root;
            string linesPath = _settings.LinesPath;
            int perGame = (int)_numPerGame.Value;
            double minZ = (double)_numMinZ.Value;
            bool showAll = _chkShowAll.Checked;

            SetBusy(true);
            SetStatus("Running the model...");
            ClearStatusError();

            Thread worker = new Thread(delegate()
            {
                try
                {
                    Stopwatch sw = Stopwatch.StartNew();
                    Slate slate = SlateLoader.Load(slatePath);
                    Dictionary<string, List<H2HGame>> pairs = null;
                    string h2hLeaf = "h2h.json";
                    string h2hPath = Path.Combine(root, "data", "h2h.json");
                    try { pairs = H2HLoader.Load(h2hPath, out h2hLeaf); }
                    catch (Exception hx) { h2hLeaf = "h2h.json (" + hx.Message + ")"; }

                    PredictionResult pred = Predictor.Run(slate, pairs, p);
                    pred.H2HName = h2hLeaf;

                    PropsResult props = null;
                    string propsError = null;
                    try
                    {
                        string usagePath = FindUsageFile(root, slate.Season);
                        UsageDoc usage = PropsEngine.LoadUsage(usagePath);
                        string linesSource;
                        Dictionary<string, double> lines = PropsEngine.LoadLines(linesPath, out linesSource);
                        props = PropsEngine.Run(pred, usage, lines, linesSource);
                    }
                    catch (Exception px)
                    {
                        propsError = px.Message;
                    }

                    string resultsDir = Path.Combine(root, "results");
                    string stamp = p.AllGames ? "all" : p.Date;
                    string predCsv = null;
                    string propsCsv = null;
                    if (pred.Rows.Count > 0)
                    {
                        Exporter.WritePredictions(pred, resultsDir, stamp);
                        predCsv = Exporter.PredictionCsvPath(resultsDir, stamp);
                    }
                    if (props != null && props.All.Count > 0)
                    {
                        Exporter.WriteProps(props, resultsDir, stamp, perGame, minZ, showAll);
                        propsCsv = Exporter.PropsCsvPath(resultsDir, stamp);
                    }

                    sw.Stop();
                    BeginInvoke(new Action(delegate()
                    {
                        OnRunComplete(pred, props, propsError, predCsv, propsCsv, sw.Elapsed, perGame, minZ);
                    }));
                }
                catch (Exception ex)
                {
                    BeginInvoke(new Action(delegate() { OnRunError(ex, slatePath); }));
                }
            });
            worker.IsBackground = true;
            worker.Start();
        }

        private void OnRunComplete(PredictionResult pred, PropsResult props, string propsError,
            string predCsv, string propsCsv, TimeSpan elapsed, int perGame, double minZ)
        {
            SetBusy(false);
            _last = pred;
            _props = props;

            UpdateSubtitle(pred.Slate, pred.Rows.Count);

            _gridGames.SuspendLayout();
            try
            {
                _gridGames.Rows.Clear();
                foreach (PredictionRow r in pred.Rows)
                {
                    int i = _gridGames.Rows.Add(r.Time, r.Matchup, r.Pick, r.WinPct, r.Conf, r.Score,
                        r.MarginText, r.H2H5, r.TzAdj, r.Edge, r.Venue);
                    DataGridViewRow row = _gridGames.Rows[i];
                    row.Tag = r;
                    row.Cells["Pick"].Style.Font = new Font("Segoe UI Semibold", 9F, FontStyle.Bold);
                    ColorizeConf(row.Cells["Conf"], r.Conf);
                    if (r.Conf == "HIGH") { row.Cells["WinPct"].Style.ForeColor = Color.FromArgb(15, 110, 60); }
                }
            }
            finally
            {
                _gridGames.ResumeLayout();
            }

            if (pred.Rows.Count > 0)
            {
                _gridGames.ClearSelection();
                _gridGames.Rows[0].Selected = true;
                _tabGames.Text = "Games (" + pred.Rows.Count + ")";
            }
            else
            {
                _tabGames.Text = "Games";
                if (pred.Finals.Count > 0)
                {
                    _txtDetail.Text = "Every game on " + pred.Params.Date + " is already final. " +
                        "Tick \"Whole slate\" or another date to see picks.\r\n\r\n" + string.Join("\r\n", pred.Finals.ToArray());
                }
                else
                {
                    _txtDetail.Text = "No games found for " + pred.Params.Date + ". Tick \"Whole slate\" or choose another date.";
                }
            }

            _tabProps.Text = "Player props";
            if (props != null) { RefreshProps(); }
            else
            {
                _gridProps.Rows.Clear();
                _lblPropsSummary.Text = propsError != null
                    ? "Props unavailable: " + propsError
                    : "No player props for this slate.";
            }

            // log
            Log(string.Format("Run complete in {0:0.00}s - {1} game(s), {2} prop rows.",
                elapsed.TotalSeconds, pred.Rows.Count, props == null ? 0 : props.All.Count));
            Log(string.Format("Slate {0}  |  weights ml {1:0.00} / spread {2:0.00} / form {3:0.00}  |  sigma {4:0.0}  |  HFA {5:0.0}  |  travel {6}",
                pred.Slate.Leaf, pred.NormalizedWml, pred.NormalizedWspread, pred.NormalizedWform,
                pred.Params.Sigma, pred.Params.Hfa,
                pred.Params.NoTz ? "off" : string.Format("east {0:0.00}/h, west {1:0.00}/h, scale {2:0.00}",
                    pred.Params.EastPerHour, pred.Params.WestPerHour, pred.Params.TzScale)));
            if (pred.H2HName != null) { Log("Head-to-head cache: " + pred.H2HName); }
            foreach (string note in pred.Notes) { Log("Note: " + note); }
            foreach (string f in pred.Finals) { Log("Final: " + f); }
            if (props != null)
            {
                foreach (string miss in props.Missing) { Log("Warning: no usage data for " + miss); }
                Log(string.Format("Props source: {0} + {1}  |  lines: {2} ({3} book line(s))",
                    props.SourceLeaf, props.UsageName, props.LinesSource, props.LineCount));
            }
            if (!string.IsNullOrEmpty(propsError)) { Log("Props error: " + propsError); }
            if (predCsv != null) { Log("Wrote " + predCsv); }
            if (predCsv != null) { Log("Wrote " + Path.ChangeExtension(predCsv, ".md")); }
            if (propsCsv != null) { Log("Wrote " + propsCsv); }
            if (propsCsv != null) { Log("Wrote " + Path.ChangeExtension(propsCsv, ".md")); }

            int targets = props == null ? 0 : PropsEngine.SelectRows(props, perGame, minZ, false).Count;
            string summary = pred.Rows.Count == 0
                ? "No games on this date."
                : string.Format("{0} game(s)  |  {1} prop target(s)  |  {2:0.00}s", pred.Rows.Count, targets, elapsed.TotalSeconds);
            SetStatus(summary);

            if (!_restoredTab)
            {
                _restoredTab = true;
                int idx = _settings.LastTab;
                if (idx >= 0 && idx < _tabs.TabPages.Count) { _tabs.SelectedTab = _tabs.TabPages[idx]; }
                else { _tabs.SelectedTab = _tabGames; }
            }
        }

        private void OnRunError(Exception ex, string slatePath)
        {
            SetBusy(false);
            SetStatus(ex.Message, true);
            Log("ERROR: " + ex.ToString());
            MessageBox.Show(this, ex.Message, "Model error", MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }

        private static string FindUsageFile(string root, int season)
        {
            string data = Path.Combine(root, "data");
            string exact = Path.Combine(data, "usage-" + season.ToString(CultureInfo.InvariantCulture) + ".json");
            if (File.Exists(exact)) { return exact; }

            string[] candidates = Directory.GetFiles(data, "usage-*.json");
            if (candidates.Length > 0)
            {
                Array.Sort(candidates, StringComparer.OrdinalIgnoreCase);
                return candidates[candidates.Length - 1];
            }
            throw new FileNotFoundException("No usage file in " + data);
        }

        // -------------------------------------------------------------------- h2h ---

        private void RefreshH2H()
        {
            if (_busy) { return; }
            SlateItem item = SelectedSlate();
            if (item == null) { SetStatus("No slate selected.", true); return; }

            string script = Path.Combine(_root, "Get-H2H.ps1");
            if (!File.Exists(script))
            {
                MessageBox.Show(this, "Get-H2H.ps1 was not found next to the app.", "Refresh H2H",
                    MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }

            SetBusy(true);
            SetStatus("Refreshing head-to-head from ESPN - this takes about a minute...");
            Log("Refreshing head-to-head cache from the ESPN scoreboard feed...");

            string slatePath = item.Path;
            string root = _root;
            Thread worker = new Thread(delegate()
            {
                try
                {
                    string ps = Path.Combine(Environment.SystemDirectory, "WindowsPowerShell\\v1.0\\powershell.exe");
                    ProcessStartInfo psi = new ProcessStartInfo(ps);
                    psi.Arguments = "-NoProfile -ExecutionPolicy Bypass -File \"" + script + "\" -Data \"" + slatePath + "\"";
                    psi.WorkingDirectory = root;
                    psi.UseShellExecute = false;
                    psi.CreateNoWindow = true;
                    psi.RedirectStandardOutput = true;
                    psi.RedirectStandardError = true;
                    psi.StandardOutputEncoding = Encoding.UTF8;
                    psi.StandardErrorEncoding = Encoding.UTF8;

                    Process proc = new Process();
                    proc.StartInfo = psi;
                    proc.OutputDataReceived += delegate(object s, DataReceivedEventArgs e)
                    {
                        if (e.Data != null) { LogAsync(e.Data); }
                    };
                    proc.ErrorDataReceived += delegate(object s, DataReceivedEventArgs e)
                    {
                        if (!string.IsNullOrEmpty(e.Data)) { LogAsync(e.Data); }
                    };

                    proc.Start();
                    proc.BeginOutputReadLine();
                    proc.BeginErrorReadLine();
                    proc.WaitForExit();
                    int code = proc.ExitCode;
                    proc.Dispose();

                    if (code != 0) { throw new InvalidOperationException("Get-H2H.ps1 exited with code " + code + "."); }

                    BeginInvoke(new Action(delegate()
                    {
                        SetBusy(false);
                        Log("Head-to-head cache refreshed.");
                        RunModel();
                    }));
                }
                catch (Exception ex)
                {
                    BeginInvoke(new Action(delegate()
                    {
                        SetBusy(false);
                        SetStatus(ex.Message, true);
                        Log("ERROR refreshing H2H: " + ex.Message);
                    }));
                }
            });
            worker.IsBackground = true;
            worker.Start();
        }

        // ----------------------------------------------------------------- lines ---

        private void FetchLines()
        {
            if (_busy) { return; }

            SlateItem item = SelectedSlate();
            if (item == null) { SetStatus("No slate selected.", true); return; }

            SaveSettingsFromUi();
            _settings.Save();

            if (_settings.OddsApiKey.Length == 0)
            {
                _tabs.SelectedTab = _tabSettings;
                if (_settingsFlow != null && _liveGroup != null)
                {
                    _settingsFlow.ScrollControlIntoView(_liveGroup);
                }
                _txtApiKey.Focus();
                MessageBox.Show(this,
                    "Add an API key first.\r\n\r\n" +
                    "Sign up at https://the-odds-api.com/#get-access (free tier: 500 credits a month), " +
                    "paste the key into Settings > Live lines, then press Fetch lines now.",
                    "Fetch book lines", MessageBoxButtons.OK, MessageBoxIcon.Information);
                return;
            }

            string script = Path.Combine(_root, "Get-PropsLines.ps1");
            if (!File.Exists(script))
            {
                MessageBox.Show(this, "Get-PropsLines.ps1 was not found next to the app.", "Fetch book lines",
                    MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }

            string slatePath = item.Path;
            string markets = _settings.OddsMarkets;
            string apiKey = _settings.OddsApiKey;
            string leaf = Path.GetFileNameWithoutExtension(item.Path);
            string outCsv = Path.Combine(_root, "data", "props-lines-" + leaf + ".csv");
            string root = _root;

            SetBusy(true);
            SetStatus("Fetching player prop lines from The Odds API...");
            Log("Fetching book lines from The Odds API (" + markets.Split(',').Length + " markets, slate " + item.Name + ")...");

            Thread worker = new Thread(delegate()
            {
                string lastError = null;
                try
                {
                    string ps = Path.Combine(Environment.SystemDirectory, "WindowsPowerShell\\v1.0\\powershell.exe");
                    ProcessStartInfo psi = new ProcessStartInfo(ps);
                    psi.Arguments = "-NoProfile -ExecutionPolicy Bypass -File \"" + script + "\"" +
                        " -Data \"" + slatePath + "\"" +
                        " -Out \"" + outCsv + "\"" +
                        " -Markets " + markets +
                        " -ApiKey \"" + apiKey + "\"";
                    psi.WorkingDirectory = root;
                    psi.UseShellExecute = false;
                    psi.CreateNoWindow = true;
                    psi.RedirectStandardOutput = true;
                    psi.RedirectStandardError = true;
                    psi.StandardOutputEncoding = Encoding.UTF8;
                    psi.StandardErrorEncoding = Encoding.UTF8;

                    Process proc = new Process();
                    proc.StartInfo = psi;
                    proc.OutputDataReceived += delegate(object s, DataReceivedEventArgs e)
                    {
                        if (e.Data != null) { LogAsync(e.Data); }
                    };
                    proc.ErrorDataReceived += delegate(object s, DataReceivedEventArgs e)
                    {
                        if (string.IsNullOrEmpty(e.Data)) { return; }
                        if (lastError == null) { lastError = e.Data.Trim(); }
                        LogAsync(e.Data);
                    };

                    proc.Start();
                    proc.BeginOutputReadLine();
                    proc.BeginErrorReadLine();
                    proc.WaitForExit();
                    int code = proc.ExitCode;
                    proc.Dispose();

                    if (code != 0)
                    {
                        throw new InvalidOperationException(lastError ??
                            ("Get-PropsLines.ps1 exited with code " + code + "."));
                    }

                    BeginInvoke(new Action(delegate()
                    {
                        SetBusy(false);
                        _settings.LinesPath = outCsv;
                        _txtLines.Text = outCsv;
                        _settings.Save();
                        _lblFetch.Text = "Fetched " + DateTime.Now.ToString("HH:mm") + " - " + Path.GetFileName(outCsv);
                        Log("Book lines: " + outCsv + " (re-running the model).");
                        RunModel();
                    }));
                }
                catch (Exception ex)
                {
                    string msg = ex.Message;
                    int brace = msg.IndexOf('{');
                    if (brace > 0) { msg = msg.Substring(0, brace).TrimEnd(' ', ':'); }
                    if (msg.Length > 180) { msg = msg.Substring(0, 177) + "..."; }
                    BeginInvoke(new Action(delegate()
                    {
                        SetBusy(false);
                        SetStatus(msg, true);
                        Log("ERROR fetching lines: " + ex.Message);
                    }));
                }
            });
            worker.IsBackground = true;
            worker.Start();
        }

        // ------------------------------------------------------------------ helper ---

        private void SetBusy(bool busy)
        {
            _busy = busy;
            _btnRun.Enabled = !busy;
            _btnH2H.Enabled = !busy;
            _btnResults.Enabled = !busy;
            _cboSlate.Enabled = !busy;
            if (_btnFetchLines != null) { _btnFetchLines.Enabled = !busy; }
            if (_btnLines != null) { _btnLines.Enabled = !busy; }
            _statusProgress.Visible = busy;
            Cursor = busy ? Cursors.WaitCursor : Cursors.Default;
            UseWaitCursor = busy;
        }

        private void SetStatus(string text)
        {
            _statusText.Text = text;
            _statusText.ToolTipText = text;
            _statusText.ForeColor = Color.FromArgb(60, 68, 64);
        }

        private void SetStatus(string text, bool error)
        {
            _statusText.Text = text;
            _statusText.ToolTipText = text;
            _statusText.ForeColor = error ? Color.FromArgb(165, 55, 45) : Color.FromArgb(60, 68, 64);
        }

        private void ClearStatusError()
        {
            _statusText.ForeColor = Color.FromArgb(60, 68, 64);
        }

        private void Log(string message)
        {
            if (_txtLog == null) { return; }
            _txtLog.AppendText("[" + DateTime.Now.ToString("HH:mm:ss") + "] " + message + Environment.NewLine);
        }

        private void LogAsync(string message)
        {
            if (!IsHandleCreated) { return; }
            try
            {
                BeginInvoke(new Action(delegate() { Log(message); }));
            }
            catch
            {
            }
        }

        private void OpenResults()
        {
            string dir = Path.Combine(_root, "results");
            if (!Directory.Exists(dir)) { Directory.CreateDirectory(dir); }
            try { Process.Start("explorer.exe", "\"" + dir + "\""); }
            catch (Exception ex) { SetStatus(ex.Message, true); }
        }

        private void About()
        {
            MessageBox.Show(this,
                "NFL Predictor " + AppVersion + "\r\n\r\n" +
                "Moneyline, spread and form blended into a win probability, then adjusted for travel.\r\n" +
                "Player props are a game-script overlay on role usage.\r\n\r\n" +
                "Project folder:\r\n" + _root + "\r\n\r\n" +
                "The original PowerShell scripts still work: Predict-NFL.ps1, Props-NFL.ps1, Get-H2H.ps1 and Get-PropsLines.ps1.",
                "About NFL Predictor", MessageBoxButtons.OK, MessageBoxIcon.Information);
        }

        // ------------------------------------------------------------------ widgets ---

        private static Label MakeLabel(string text)
        {
            Label l = new Label();
            l.Text = text;
            l.AutoSize = true;
            l.ForeColor = Color.FromArgb(84, 92, 88);
            l.Margin = new Padding(0, 8, 4, 0);
            return l;
        }

        private static Button MakeButton(string text, bool accent)
        {
            Button b = new Button();
            b.Text = text;
            b.Width = 124;
            b.Height = 32;
            b.Margin = new Padding(8, 0, 0, 0);
            b.FlatStyle = FlatStyle.Flat;
            b.Cursor = Cursors.Hand;
            b.UseVisualStyleBackColor = false;
            if (accent)
            {
                b.BackColor = Accent;
                b.ForeColor = Color.White;
                b.Font = new Font("Segoe UI Semibold", 9F, FontStyle.Bold);
                b.FlatAppearance.BorderSize = 0;
                b.FlatAppearance.MouseOverBackColor = AccentHover;
                b.FlatAppearance.MouseDownBackColor = Color.FromArgb(10, 66, 40);
            }
            else
            {
                b.BackColor = Color.White;
                b.ForeColor = Color.FromArgb(40, 60, 50);
                b.Font = new Font("Segoe UI", 9F);
                b.FlatAppearance.BorderSize = 1;
                b.FlatAppearance.BorderColor = Color.FromArgb(206, 214, 209);
                b.FlatAppearance.MouseOverBackColor = Color.FromArgb(240, 245, 241);
            }
            return b;
        }

        private static DataGridView NewGrid()
        {
            DataGridView g = new DataGridView();
            g.Dock = DockStyle.Fill;
            g.BackgroundColor = Color.White;
            g.BorderStyle = BorderStyle.None;
            g.CellBorderStyle = DataGridViewCellBorderStyle.SingleHorizontal;
            g.GridColor = Color.FromArgb(232, 236, 233);
            g.RowHeadersVisible = false;
            g.AllowUserToAddRows = false;
            g.AllowUserToDeleteRows = false;
            g.AllowUserToResizeRows = false;
            g.ReadOnly = true;
            g.SelectionMode = DataGridViewSelectionMode.FullRowSelect;
            g.MultiSelect = false;
            g.AutoSizeColumnsMode = DataGridViewAutoSizeColumnsMode.None;
            g.EnableHeadersVisualStyles = false;
            g.ColumnHeadersHeight = 30;
            g.ColumnHeadersHeightSizeMode = DataGridViewColumnHeadersHeightSizeMode.DisableResizing;
            g.ColumnHeadersBorderStyle = DataGridViewHeaderBorderStyle.Single;
            g.ColumnHeadersDefaultCellStyle.BackColor = Color.FromArgb(240, 244, 241);
            g.ColumnHeadersDefaultCellStyle.ForeColor = Color.FromArgb(30, 58, 44);
            g.ColumnHeadersDefaultCellStyle.SelectionBackColor = Color.FromArgb(240, 244, 241);
            g.ColumnHeadersDefaultCellStyle.Font = new Font("Segoe UI Semibold", 9F);
            g.ColumnHeadersDefaultCellStyle.Padding = new Padding(4, 0, 4, 0);
            g.DefaultCellStyle.Font = new Font("Segoe UI", 9F);
            g.DefaultCellStyle.BackColor = Color.White;
            g.DefaultCellStyle.ForeColor = Color.FromArgb(45, 52, 48);
            g.DefaultCellStyle.SelectionBackColor = Color.FromArgb(218, 234, 224);
            g.DefaultCellStyle.SelectionForeColor = Color.FromArgb(20, 40, 30);
            g.DefaultCellStyle.Padding = new Padding(4, 0, 4, 0);
            g.AlternatingRowsDefaultCellStyle.BackColor = Color.FromArgb(250, 251, 250);
            g.RowTemplate.Height = 25;
            return g;
        }

        private static void AddColumn(DataGridView grid, string name, string header, int width,
            DataGridViewContentAlignment align, string format, int fillWeight)
        {
            DataGridViewTextBoxColumn col = new DataGridViewTextBoxColumn();
            col.Name = name;
            col.HeaderText = header;
            col.Width = width;
            col.ReadOnly = true;
            col.SortMode = DataGridViewColumnSortMode.Automatic;
            col.DefaultCellStyle.Alignment = align;
            if (format != null) { col.DefaultCellStyle.Format = format; }
            if (fillWeight > 0)
            {
                col.AutoSizeMode = DataGridViewAutoSizeColumnMode.Fill;
                col.FillWeight = fillWeight;
                col.MinimumWidth = 80;
            }
            grid.Columns.Add(col);
        }

        private GroupBox NewGroup(string title, int rows)
        {
            GroupBox gb = new GroupBox();
            gb.Text = title;
            gb.Font = new Font("Segoe UI Semibold", 9.5F);
            gb.ForeColor = Color.FromArgb(24, 60, 44);
            gb.Dock = DockStyle.Fill;
            gb.Height = 40 + rows * 30;
            gb.Margin = new Padding(0, 0, 16, 12);
            gb.Padding = new Padding(14, 8, 14, 8);
            gb.BackColor = Color.White;

            TableLayoutPanel t = new TableLayoutPanel();
            t.Dock = DockStyle.Fill;
            t.ColumnCount = 2;
            t.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 214));
            t.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            gb.Controls.Add(t);
            gb.Tag = t;
            return gb;
        }

        private static void Row(TableLayoutPanel t, string label, Control ctl)
        {
            int r = t.RowCount;
            t.RowCount = r + 1;
            t.RowStyles.Add(new RowStyle(SizeType.Absolute, 28));

            Label l = new Label();
            l.Text = label;
            l.Dock = DockStyle.Fill;
            l.TextAlign = ContentAlignment.MiddleLeft;
            l.ForeColor = Color.FromArgb(70, 78, 74);
            l.Font = new Font("Segoe UI", 9F);
            t.Controls.Add(l, 0, r);

            ctl.Dock = DockStyle.Fill;
            ctl.Margin = new Padding(3, 3, 3, 3);
            NumericUpDown num = ctl as NumericUpDown;
            if (num != null)
            {
                num.Dock = DockStyle.None;
                num.Width = 96;
                num.Anchor = AnchorStyles.Left;
                num.Margin = new Padding(3, 5, 3, 3);
            }
            ComboBox cbo = ctl as ComboBox;
            if (cbo != null)
            {
                cbo.Dock = DockStyle.None;
                cbo.Width = 120;
                cbo.Anchor = AnchorStyles.Left;
                cbo.Margin = new Padding(3, 4, 3, 3);
            }
            t.Controls.Add(ctl, 1, r);
        }

        private static void RowCheck(TableLayoutPanel t, CheckBox chk)
        {
            int r = t.RowCount;
            t.RowCount = r + 1;
            t.RowStyles.Add(new RowStyle(SizeType.Absolute, 28));
            chk.Dock = DockStyle.Fill;
            chk.TextAlign = ContentAlignment.MiddleLeft;
            chk.Font = new Font("Segoe UI", 9F);
            chk.ForeColor = Color.FromArgb(70, 78, 74);
            t.SetColumnSpan(chk, 2);
            t.Controls.Add(chk, 0, r);
        }

        private static NumericUpDown MakeNum(decimal min, decimal max, decimal step, int decimals, double value)
        {
            NumericUpDown n = new NumericUpDown();
            n.Minimum = min;
            n.Maximum = max;
            n.Increment = step;
            n.DecimalPlaces = decimals;
            n.Value = Clamp((decimal)value, min, max);
            n.TextAlign = HorizontalAlignment.Right;
            n.Width = 96;
            n.Margin = new Padding(3);
            return n;
        }

        private static decimal Clamp(decimal value, decimal min, decimal max)
        {
            if (value < min) { return min; }
            if (value > max) { return max; }
            return value;
        }

        private static void ColorizeConf(DataGridViewCell cell, string conf)
        {
            if (conf == "HIGH" || conf == "SMASH")
            {
                cell.Style.ForeColor = Color.FromArgb(13, 105, 55);
                cell.Style.Font = new Font("Segoe UI Semibold", 9F, FontStyle.Bold);
            }
            else if (conf == "MED" || conf == "PLAY")
            {
                cell.Style.ForeColor = Color.FromArgb(140, 90, 15);
            }
            else if (conf == "LEAN")
            {
                cell.Style.ForeColor = Color.FromArgb(70, 105, 125);
            }
            else
            {
                cell.Style.ForeColor = Color.FromArgb(135, 140, 136);
            }
        }
    }
}
