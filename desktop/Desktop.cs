using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Net.Sockets;
using System.Reflection;
using System.Text;
using System.Threading;

namespace Wd0021;

internal static class Desktop
{
    internal static readonly int Port = 8021;

    private static readonly HttpClient Http = new() { Timeout = TimeSpan.FromSeconds(2) };

    internal static string ExeDir
    {
        get
        {
            var path = Environment.ProcessPath;
            if (!string.IsNullOrEmpty(path) && File.Exists(path)) return Path.GetDirectoryName(path)!;
            return AppContext.BaseDirectory;
        }
    }

    internal static string LocalDir
    {
        get
        {
            var root = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            var dir = Path.Combine(root, Program.AppName);
            Directory.CreateDirectory(dir);
            return dir;
        }
    }

    // Keep data next to the .exe, but fall back to %LOCALAPPDATA% when that folder is read only.
    internal static string ResolveWritableDir(string appDir, string name)
    {
        var beside = Path.Combine(appDir, name);
        try
        {
            Directory.CreateDirectory(beside);
            var probe = Path.Combine(beside, ".write-test");
            File.WriteAllText(probe, "ok");
            File.Delete(probe);
            return beside;
        }
        catch
        {
            var fallback = Path.Combine(LocalDir, name);
            Directory.CreateDirectory(fallback);
            return fallback;
        }
    }

    internal static bool ServerUp(int port)
    {
        try
        {
            using var res = Http.GetAsync($"http://127.0.0.1:{port}/health").GetAwaiter().GetResult();
            return res.IsSuccessStatusCode;
        }
        catch
        {
            return false;
        }
    }

    internal static int FreePort(int preferred)
    {
        for (var port = preferred; port < preferred + 40; port++)
        {
            if (IsUp(port)) return port;
        }
        return preferred;
    }

    private static bool IsUp(int port)
    {
        try
        {
            using var listener = new TcpListener(System.Net.IPAddress.Loopback, port);
            listener.Start();
            listener.Stop();
            return true;
        }
        catch
        {
            return false;
        }
    }

    internal static bool WaitForHealth(int port, TimeSpan timeout)
    {
        var end = DateTime.UtcNow + timeout;
        while (DateTime.UtcNow < end)
        {
            if (ServerUp(port)) return true;
            Thread.Sleep(180);
        }
        return ServerUp(port);
    }

    internal static bool WebViewRuntimePresent()
    {
        try
        {
            var version = Microsoft.Web.WebView2.Core.CoreWebView2Environment.GetAvailableBrowserVersionString();
            return !string.IsNullOrWhiteSpace(version);
        }
        catch
        {
            return false;
        }
    }

    // The node server is packed into this exe and written to %LOCALAPPDATA% on first run.
    internal static string EnsureServerExe()
    {
        var asm = Assembly.GetExecutingAssembly();
        var name = asm.GetManifestResourceNames()
            .FirstOrDefault(n => n.EndsWith("wd0021-server.exe", StringComparison.OrdinalIgnoreCase));
        if (name is null)
            throw new FileNotFoundException("The packed server is missing from this build.");

        using var payload = asm.GetManifestResourceStream(name)!;
        var targetDir = Path.Combine(LocalDir, "server", $"build-{payload.Length}");
        var target = Path.Combine(targetDir, "wd0021-server.exe");

        if (File.Exists(target) && new FileInfo(target).Length == payload.Length) return target;

        foreach (var candidate in ServerCandidates(targetDir, target))
        {
            try
            {
                Directory.CreateDirectory(Path.GetDirectoryName(candidate)!);
                using var file = File.Create(candidate);
                payload.Position = 0;
                payload.CopyTo(file);
                return candidate;
            }
            catch
            {
                // Locked by a running copy: try the next slot.
            }
        }

        if (File.Exists(target)) return target;
        throw new IOException("Cannot write the server next to " + LocalDir);
    }

    private static IEnumerable<string> ServerCandidates(string targetDir, string target)
    {
        yield return target;
        for (var i = 2; i < 6; i++)
            yield return Path.Combine($"{targetDir}-{i}", "wd0021-server.exe");
        yield return Path.Combine(LocalDir, "server", $"run-{DateTime.UtcNow:yyyyMMddHHmmss}", "wd0021-server.exe");
    }

    internal static Process StartServer(string serverExe, int port, string dataDir, string soundsDir)
    {
        var info = new ProcessStartInfo(serverExe)
        {
            UseShellExecute = false,
            CreateNoWindow = true,
            WorkingDirectory = ExeDir,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
        };
        info.Environment["PORT"] = port.ToString();
        info.Environment["WD0021_OPEN"] = "0";
        info.Environment["WD0021_DATA_DIR"] = dataDir;
        info.Environment["WD0021_SOUNDS_DIR"] = soundsDir;
        var ffmpeg = Path.Combine(ExeDir, "ffmpeg.exe");
        if (File.Exists(ffmpeg)) info.Environment["WD0021_FFMPEG"] = ffmpeg;

        var process = new Process { StartInfo = info, EnableRaisingEvents = true };
        var log = Path.Combine(dataDir, "server-console.log");
        var writer = new StreamWriter(log, append: false, Encoding.UTF8) { AutoFlush = true };
        void Line(string? text)
        {
            try { writer.WriteLine(text); } catch { }
        }

        process.OutputDataReceived += (_, e) => Line(e.Data);
        process.ErrorDataReceived += (_, e) => Line(e.Data);

        process.Start();
        process.BeginOutputReadLine();
        process.BeginErrorReadLine();
        return process;
    }

    internal static void StopServer(Process? process)
    {
        if (process is null) return;
        try
        {
            if (!process.HasExited)
            {
                process.Kill(entireProcessTree: true);
                process.WaitForExit(4000);
            }
        }
        catch
        {
            // Already gone.
        }
        finally
        {
            try { process.Dispose(); } catch { }
        }
    }
}
