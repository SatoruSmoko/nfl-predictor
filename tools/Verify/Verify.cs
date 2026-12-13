// Console harness used to prove the C# port matches the PowerShell model.
// Not shipped with the app.
using System;
using System.Collections.Generic;
using System.IO;
using NflPredictor;

internal static class Verify
{
    private static int Main(string[] args)
    {
        if (args.Length < 4)
        {
            Console.Error.WriteLine("usage: Verify <slate.json> <usage.json> <outDir> <stamp>");
            return 2;
        }

        string slatePath = args[0];
        string usagePath = args[1];
        string outDir = args[2];
        string stamp = args[3];

        Parameters p = new Parameters();
        p.AllGames = true;
        p.Date = "2000-01-01";

        Slate slate = SlateLoader.Load(slatePath);
        string h2hPath = Path.Combine(Path.GetDirectoryName(slatePath), "h2h.json");
        string leaf;
        Dictionary<string, List<H2HGame>> pairs = H2HLoader.Load(h2hPath, out leaf);

        PredictionResult pred = Predictor.Run(slate, pairs, p);
        Exporter.WritePredictions(pred, outDir, stamp);

        UsageDoc usage = PropsEngine.LoadUsage(usagePath);
        string linesSource;
        Dictionary<string, double> lines = PropsEngine.LoadLines("", out linesSource);
        PropsResult props = PropsEngine.Run(pred, usage, lines, linesSource);
        Exporter.WriteProps(props, outDir, stamp, 4, 0.45, true);

        // The app's default board (top 4 per game, |z| >= 0.45) is what lands in
        // results\ and what the window shows, so verify that selection too.
        string defaultDir = Path.Combine(outDir, "default");
        Directory.CreateDirectory(defaultDir);
        Exporter.WriteProps(props, defaultDir, stamp, 4, 0.45, false);

        Console.WriteLine("rows=" + pred.Rows.Count + " props=" + props.All.Count);
        return 0;
    }
}
