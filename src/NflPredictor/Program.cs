// Entry point for the native NFL Predictor window.
using System;
using System.IO;
using System.Windows.Forms;

namespace NflPredictor
{
    internal static class Program
    {
        [STAThread]
        private static void Main()
        {
            bool first;
            using (System.Threading.Mutex mutex = new System.Threading.Mutex(true, "NflPredictor.SingleInstance", out first))
            {
                if (!first)
                {
                    MessageBox.Show("NFL Predictor is already running.", "NFL Predictor",
                        MessageBoxButtons.OK, MessageBoxIcon.Information);
                    return;
                }

                Run();
            }
        }

        private static void Run()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            Application.ThreadException += delegate(object sender, System.Threading.ThreadExceptionEventArgs e)
            {
                MessageBox.Show(e.Exception.ToString(), "NFL Predictor", MessageBoxButtons.OK, MessageBoxIcon.Error);
            };
            AppDomain.CurrentDomain.UnhandledException += delegate(object sender, UnhandledExceptionEventArgs e)
            {
                Exception ex = e.ExceptionObject as Exception;
                MessageBox.Show(ex != null ? ex.ToString() : "Unknown error", "NFL Predictor",
                    MessageBoxButtons.OK, MessageBoxIcon.Error);
            };

            try
            {
                string root = FindRoot();
                Application.Run(new MainForm(root));
            }
            catch (Exception ex)
            {
                MessageBox.Show(ex.ToString(), "NFL Predictor failed to start",
                    MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }

        // The exe ships in <project>\dist, so walk up until the data folder is found.
        private static string FindRoot()
        {
            string dir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
            for (int i = 0; i < 6; i++)
            {
                if (LooksLikeProject(dir)) { return dir; }
                DirectoryInfo parent = Directory.GetParent(dir);
                if (parent == null) { break; }
                dir = parent.FullName;
            }
            return AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
        }

        private static bool LooksLikeProject(string dir)
        {
            if (!Directory.Exists(Path.Combine(dir, "data"))) { return false; }
            if (Directory.GetFiles(Path.Combine(dir, "data"), "usage-*.json").Length > 0) { return true; }
            return File.Exists(Path.Combine(dir, "Predict-NFL.ps1"));
        }
    }
}
