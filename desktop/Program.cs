using System;
using System.Diagnostics;
using System.IO;
using System.Net.Http;
using System.Linq;
using System.Net.Sockets;
using System.Threading;
using System.Windows.Forms;

namespace Wd0021;

internal static class Program
{
    internal const string AppName = "WD0021";

    private static Process? _server;
    private static bool _ownServer;
    private static string _logFile = "";

    [STAThread]
    private static int Main(string[] args)
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);

        var appDir = Desktop.ExeDir;
        var dataDir = Desktop.ResolveWritableDir(appDir, "data");
        var soundsDir = Desktop.ResolveWritableDir(appDir, "sounds");
        _logFile = Path.Combine(dataDir, "app.log");

        try
        {
            var port = Desktop.Port;
            if (!Desktop.ServerUp(port))
            {
                var serverExe = Desktop.EnsureServerExe();
                port = Desktop.FreePort(Desktop.Port);
                _server = Desktop.StartServer(serverExe, port, dataDir, soundsDir);
                _ownServer = true;
                if (!Desktop.WaitForHealth(port, TimeSpan.FromSeconds(40)))
                {
                    Desktop.StopServer(_server);
                    throw new InvalidOperationException(
                        "The panel server did not start. See " + _logFile);
                }
            }

            var url = $"http://127.0.0.1:{port}/";
            if (args.Contains("--browser") || !Desktop.WebViewRuntimePresent())
            {
                Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
                return 0;
            }

            Application.Run(new MainWindow(url, dataDir));
            return 0;
        }
        catch (Exception err)
        {
            MessageBox.Show(
                err.Message + "\n\n" + err.GetType().Name,
                AppName,
                MessageBoxButtons.OK,
                MessageBoxIcon.Error);
            return 1;
        }
        finally
        {
            if (_ownServer) Desktop.StopServer(_server);
        }
    }

    internal static void StopServer() => Desktop.StopServer(_server);

    internal static void OnWindowClosed()
    {
        if (_ownServer) Desktop.StopServer(_server);
        _ownServer = false;
        _server = null;
    }
}
