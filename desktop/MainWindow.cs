using System;
using System.Drawing;
using System.IO;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace Wd0021;

internal sealed class MainWindow : Form
{
    private readonly string _url;
    private readonly string _dataDir;
    private readonly WebView2 _web = new() { Dock = DockStyle.Fill, DefaultBackgroundColor = Color.FromArgb(13, 14, 20) };
    private readonly Label _status = new()
    {
        Dock = DockStyle.Fill,
        TextAlign = ContentAlignment.MiddleCenter,
        ForeColor = Color.FromArgb(220, 222, 235),
        BackColor = Color.FromArgb(13, 14, 20),
        Font = new Font("Segoe UI", 11f),
        Text = "Starting WD0021 ...",
    };

    private FormWindowState _beforeFullscreen = FormWindowState.Normal;
    private bool _fullscreen;
    private DiscordLoginForm? _loginWindow;

    internal MainWindow(string url, string dataDir)
    {
        _url = url;
        _dataDir = dataDir;

        Text = Program.AppName;
        BackColor = Color.FromArgb(13, 14, 20);
        StartPosition = FormStartPosition.CenterScreen;
        Size = new Size(1340, 900);
        MinimumSize = new Size(940, 640);
        KeyPreview = true;
        try { Icon = Icon.ExtractAssociatedIcon(Environment.ProcessPath!); } catch { }

        Controls.Add(_web);
        Controls.Add(_status);

        Load += async (_, _) => await BootAsync();
        FormClosing += (_, _) => Program.OnWindowClosed();
        KeyDown += OnKeyDown;
    }

    private async System.Threading.Tasks.Task BootAsync()
    {
        try
        {
            var userData = Path.Combine(Desktop.LocalDir, "webview");
            Directory.CreateDirectory(userData);
            var env = await CoreWebView2Environment.CreateAsync(null, userData);
            await _web.EnsureCoreWebView2Async(env);

            var core = _web.CoreWebView2;
            var settings = core.Settings;
            settings.IsStatusBarEnabled = false;
            settings.AreDefaultContextMenusEnabled = false;
            settings.IsZoomControlEnabled = true;
            settings.IsSwipeNavigationEnabled = false;
            settings.IsBuiltInErrorPageEnabled = true;

            core.NewWindowRequested += (_, e) =>
            {
                e.Handled = true;
                OpenExternal(e.Uri);
            };
            // The Live mic button captures the microphone in the panel (getUserMedia).
            // Grant it only to our own local panel origin.
            core.PermissionRequested += (_, e) =>
            {
                if (e.PermissionKind != CoreWebView2PermissionKind.Microphone) return;
                if (!Uri.TryCreate(e.Uri, UriKind.Absolute, out var origin)) return;
                if (origin.Host == "127.0.0.1" || origin.Host == "localhost")
                {
                    e.Handled = true;
                    e.State = CoreWebView2PermissionState.Allow;
                }
            };
            core.NavigationCompleted += (_, e) => OnNavigated(e);
            core.WebMessageReceived += (_, e) => OnPanelMessage(e);
            core.ProcessFailed += (_, e) =>
            {
                if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.BrowserProcessExited ||
                    e.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessExited)
                {
                    ShowStatus("The panel window crashed. Close and start WD0021 again.");
                }
            };
            core.DownloadStarting += (_, e) =>
            {
                e.DownloadOperation.StateChanged += (_, _) => { };
            };

            _web.Source = new Uri(_url);
        }
        catch (Exception err)
        {
            var answer = MessageBox.Show(
                "The built-in Edge WebView2 runtime is missing or broken, so the panel cannot open in this window.\n\n" +
                "Open it in your browser instead?\n\n" + err.Message,
                Program.AppName,
                MessageBoxButtons.YesNo,
                MessageBoxIcon.Warning);
            if (answer == DialogResult.Yes) OpenExternal(_url);
            Close();
        }
    }

    // The panel asks for the Discord login window with a message; the token comes back the same way.
    private void OnPanelMessage(CoreWebView2WebMessageReceivedEventArgs e)
    {
        string json;
        try { json = e.WebMessageAsJson; } catch { return; }
        if (string.IsNullOrWhiteSpace(json)) return;

        string type = "";
        var name = "";
        try
        {
            using var doc = System.Text.Json.JsonDocument.Parse(json);
            if (doc.RootElement.ValueKind != System.Text.Json.JsonValueKind.Object) return;
            if (doc.RootElement.TryGetProperty("type", out var typeValue)) type = typeValue.GetString() ?? "";
            if (doc.RootElement.TryGetProperty("name", out var nameValue)) name = nameValue.GetString() ?? "";
        }
        catch
        {
            return;
        }

        if (type == "discord-login") OpenDiscordLogin(name);
    }

    private void OpenDiscordLogin(string name)
    {
        if (_loginWindow is { IsDisposed: false })
        {
            _loginWindow.Activate();
            return;
        }

        var window = new DiscordLoginForm(DiscordLoginForm.CleanupAndMakeProfile(_dataDir));
        _loginWindow = window;
        window.TokenFound += (token, identity) => PostToPanel(new { type = "discord-token", token, identity, name });
        window.GaveUp += () => PostToPanel(new { type = "discord-login-closed" });
        window.FormClosed += (_, _) => _loginWindow = null;
        window.Show(this);
    }

    private void PostToPanel(object payload)
    {
        var json = System.Text.Json.JsonSerializer.Serialize(payload);
        try { _web.CoreWebView2?.PostWebMessageAsJson(json); } catch { }
    }

    private void OnNavigated(CoreWebView2NavigationCompletedEventArgs e)
    {
        if (e.IsSuccess)
        {
            _status.Visible = false;
            _web.BringToFront();
            return;
        }
        ShowStatus("Cannot reach the panel server (" + e.WebErrorStatus + "). Press F5 to retry.");
        WriteLog("navigation failed: " + e.WebErrorStatus);
    }

    private void ShowStatus(string text)
    {
        _status.Text = text;
        _status.Visible = true;
        _status.BringToFront();
    }

    private void WriteLog(string text)
    {
        try
        {
            File.AppendAllText(Path.Combine(_dataDir, "desktop.log"), $"{DateTime.Now:u} {text}{Environment.NewLine}");
        }
        catch
        {
            // Logging must never break the window.
        }
    }

    private static void OpenExternal(string url)
    {
        try { System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(url) { UseShellExecute = true }); }
        catch { }
    }

    private void OnKeyDown(object? sender, KeyEventArgs e)
    {
        if (e.KeyCode == Keys.F5 || (e.Control && e.KeyCode == Keys.R))
        {
            _web.CoreWebView2?.Reload();
            e.Handled = true;
        }
        else if (e.KeyCode == Keys.F11)
        {
            ToggleFullscreen();
            e.Handled = true;
        }
        else if (e.Control && e.KeyCode == Keys.O)
        {
            OpenExternal(_url);
            e.Handled = true;
        }
    }

    private void ToggleFullscreen()
    {
        _fullscreen = !_fullscreen;
        if (_fullscreen)
        {
            _beforeFullscreen = WindowState;
            FormBorderStyle = FormBorderStyle.None;
            WindowState = FormWindowState.Normal;
            WindowState = FormWindowState.Maximized;
        }
        else
        {
            FormBorderStyle = FormBorderStyle.Sizable;
            WindowState = _beforeFullscreen;
        }
    }
}
