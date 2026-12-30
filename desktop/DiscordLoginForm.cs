using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace Wd0021;

// A second window on Discord's own login page. Discord's page does the whole login (phone QR
// scan, password, and any captcha it wants), so no captcha step can fail here. The window reads
// the token in two ways, then reports it once:
//   1. from the `Authorization` header that Discord's page sends with every API call;
//   2. from the page storage, as a fallback.
internal sealed class DiscordLoginForm : Form
{
    private const string LoginUrl = "https://discord.com/login";

    // Fallback read. A token is a real account token only on the logged-in app page, so the
    // bundle read is guarded by the page path.
    private const string TokenScript = """
        (function () {
          var out = { tok: '', path: location.pathname, ua: navigator.userAgent || '', lang: navigator.language || '', platform: '', mobile: '?0', brands: [] };
          try {
            var d = navigator.userAgentData;
            if (d) {
              out.platform = d.platform || '';
              out.mobile = d.mobile ? '?1' : '?0';
              out.brands = d.brands || [];
            }
          } catch (e) {}
          try {
            var raw = localStorage.getItem('token');
            if (raw) out.tok = String(raw).replace(/^"|"$/g, '');
          } catch (e) {}
          if (!out.tok && out.path.indexOf('/channels') === 0) {
            try {
              var w = window.webpackChunkdiscord_app;
              if (w) {
                var req = w.push([[Symbol()], {}, function (r) { return r; }]);
                w.pop();
                var mods = Object.values(req.c || {});
                for (var i = 0; i < mods.length; i++) {
                  var ex = mods[i] && mods[i].exports;
                  var cand = ex && (ex.Z || ex.default || ex);
                  if (cand && typeof cand.getToken === 'function') {
                    var tok = cand.getToken();
                    if (tok) { out.tok = String(tok); break; }
                  }
                }
              }
            } catch (e) {}
          }
          return JSON.stringify(out);
        })();
        """;

    private readonly WebView2 _web = new() { Dock = DockStyle.Fill };
    private readonly Label _status = new()
    {
        Dock = DockStyle.Top,
        Height = 52,
        TextAlign = ContentAlignment.MiddleCenter,
        ForeColor = Color.FromArgb(225, 227, 240),
        BackColor = Color.FromArgb(24, 26, 36),
        Font = new Font("Segoe UI", 10f),
        Text = "Loading Discord ...",
    };
    private readonly System.Windows.Forms.Timer _timer = new() { Interval = 1000 };
    private readonly string _userData;
    private readonly string _logPath;
    private bool _done;
    private string _lastLogged = "";
    // Headers the login page itself sends to discord.com. Discord now kills a
    // token used by a client whose identity (X-Super-Properties / browser)
    // differs from the one that created it, so the panel gets these too.
    private readonly Dictionary<string, string> _identity = new(StringComparer.OrdinalIgnoreCase);
    private string _jsUserAgent = "", _jsLanguage = "", _jsSecChUa = "", _jsPlatform = "", _jsMobile = "?0";

    // A real account token is three long parts, or the mfa form. Anything else is not a token,
    // so it must never be added as an account.
    private static readonly System.Text.RegularExpressions.Regex TokenShape = new(
        "^(mfa\\.[A-Za-z0-9_-]{60,}|[A-Za-z0-9_-]{20,}\\.[A-Za-z0-9_-]{5,}\\.[A-Za-z0-9_-]{20,})$",
        System.Text.RegularExpressions.RegexOptions.Compiled);

    internal event Action<string, Dictionary<string, string>>? TokenFound;
    internal event Action? GaveUp;

    internal DiscordLoginForm(string userData)
    {
        _userData = userData;
        _logPath = Path.Combine(Path.GetDirectoryName(userData.TrimEnd(Path.DirectorySeparatorChar)) ?? userData, "login.log");
        Text = "Log in to Discord - " + Program.AppName;
        BackColor = Color.FromArgb(24, 26, 36);
        StartPosition = FormStartPosition.CenterScreen;
        Size = new Size(1040, 820);
        MinimumSize = new Size(760, 600);
        try { Icon = Icon.ExtractAssociatedIcon(Environment.ProcessPath!); } catch { }

        Controls.Add(_web);
        Controls.Add(_status);

        Load += async (_, _) => await BootAsync();
        FormClosed += (_, _) =>
        {
            _timer.Stop();
            Log("window closed, token=" + (_done ? "yes" : "no"));
            if (!_done) GaveUp?.Invoke();
        };
        _timer.Tick += async (_, _) => await CheckAsync();
    }

    private async System.Threading.Tasks.Task BootAsync()
    {
        try
        {
            Directory.CreateDirectory(_userData);
            Log("profile " + _userData);
            var env = await CoreWebView2Environment.CreateAsync(null, _userData);
            await _web.EnsureCoreWebView2Async(env);
            var core = _web.CoreWebView2;
            var settings = core.Settings;
            settings.IsStatusBarEnabled = false;
            settings.AreDefaultContextMenusEnabled = false;
            core.NewWindowRequested += (_, e) => e.Handled = true;

            // The logged-in page sends an `Authorization` header on its API calls. That header is
            // the account token, so it is the most direct way to read it.
            core.AddWebResourceRequestedFilter("https://discord.com/api/*", CoreWebView2WebResourceContext.All);
            core.WebResourceRequested += OnResourceRequested;

            core.NavigationCompleted += (_, e) =>
            {
                Log($"navigation done ok={e.IsSuccess} url={_web.Source}");
                if (!e.IsSuccess)
                {
                    _status.Text = "Discord did not load. Check the internet and press F5 in this window.";
                    return;
                }
                _status.Text = "Scan the QR code with your phone (Discord app > Settings > Scan QR Code), or log in with your password.";
            };
            core.NavigationStarting += (_, e) => Log("navigating to " + e.Uri);

            _web.Source = new Uri(LoginUrl);
            _timer.Start();
        }
        catch (Exception err)
        {
            Log("cannot open: " + err.Message);
            MessageBox.Show(
                "The Discord login window cannot open.\n\n" + err.Message,
                Program.AppName,
                MessageBoxButtons.OK,
                MessageBoxIcon.Error);
            Close();
        }
    }

    private static string FindHeader(CoreWebView2HttpRequestHeaders headers, string name)
    {
        try
        {
            foreach (var pair in headers)
            {
                if (string.Equals(pair.Key, name, StringComparison.OrdinalIgnoreCase)) return pair.Value ?? "";
            }
        }
        catch { }
        return "";
    }

    private void Remember(Dictionary<string, string> map, string key, string value)
    {
        if (string.IsNullOrWhiteSpace(value)) return;
        _identity[key] = value.Trim();
    }

    private void CaptureIdentity(CoreWebView2WebResourceRequest request)
    {
        try
        {
            var headers = request.Headers;
            Remember(_identity, "userAgent", FindHeader(headers, "User-Agent"));
            Remember(_identity, "acceptLanguage", FindHeader(headers, "Accept-Language"));
            Remember(_identity, "secChUa", FindHeader(headers, "sec-ch-ua"));
            Remember(_identity, "secChUaMobile", FindHeader(headers, "sec-ch-ua-mobile"));
            Remember(_identity, "secChUaPlatform", FindHeader(headers, "sec-ch-ua-platform"));
            Remember(_identity, "superProperties", FindHeader(headers, "X-Super-Properties"));
            Remember(_identity, "cookie", FindHeader(headers, "Cookie"));
            Remember(_identity, "origin", FindHeader(headers, "Origin"));
            Remember(_identity, "referer", FindHeader(headers, "Referer"));
            Remember(_identity, "secFetchDest", FindHeader(headers, "Sec-Fetch-Dest"));
            Remember(_identity, "secFetchMode", FindHeader(headers, "Sec-Fetch-Mode"));
            Remember(_identity, "secFetchSite", FindHeader(headers, "Sec-Fetch-Site"));
        }
        catch
        {
            // Reading headers must never break the window.
        }
    }

    private void OnResourceRequested(object? sender, CoreWebView2WebResourceRequestedEventArgs e)
    {
        try
        {
            CaptureIdentity(e.Request);
            if (!e.Request.Headers.Contains("Authorization")) return;
            var token = e.Request.Headers.GetHeader("Authorization");
            if (token.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase))
            {
                token = token.Substring(7).Trim();
            }
            else if (token.StartsWith("Bot ", StringComparison.OrdinalIgnoreCase) || token.StartsWith("OAuth ", StringComparison.OrdinalIgnoreCase))
            {
                return;
            }
            token = token.Trim();
            if (!TokenShape.IsMatch(token)) return;
            Accept(token, "network header " + e.Request.Uri);
        }
        catch
        {
            // A request must never break the window.
        }
    }

    private async System.Threading.Tasks.Task CheckAsync()
    {
        if (_done || _web.CoreWebView2 is null) return;
        string raw;
        try
        {
            raw = await _web.CoreWebView2.ExecuteScriptAsync(TokenScript);
        }
        catch
        {
            return;
        }
        string token = "";
        string path = "";
        try
        {
            var json = ReadScriptString(raw);
            if (json.Length == 0) return;
            using var doc = JsonDocument.Parse(json);
            var root = doc.RootElement;
            token = root.TryGetProperty("tok", out var t) ? t.GetString() ?? "" : "";
            path = root.TryGetProperty("path", out var p) ? p.GetString() ?? "" : "";
            _jsUserAgent = root.TryGetProperty("ua", out var ua) ? ua.GetString() ?? "" : "";
            _jsLanguage = root.TryGetProperty("lang", out var lang) ? lang.GetString() ?? "" : "";
            _jsPlatform = root.TryGetProperty("platform", out var plat) ? plat.GetString() ?? "" : "";
            _jsMobile = root.TryGetProperty("mobile", out var mob) ? mob.GetString() ?? "?0" : "?0";
            _jsSecChUa = "";
            if (root.TryGetProperty("brands", out var brands) && brands.ValueKind == JsonValueKind.Array)
            {
                var parts = new List<string>();
                foreach (var brand in brands.EnumerateArray())
                {
                    var b = brand.TryGetProperty("brand", out var bv) ? bv.GetString() ?? "" : "";
                    var v = brand.TryGetProperty("version", out var vv) ? vv.GetString() ?? "" : "";
                    if (!string.IsNullOrEmpty(b)) parts.Add($"\"{b}\";v=\"{v}\"");
                }
                _jsSecChUa = string.Join(", ", parts);
            }
        }
        catch
        {
            return;
        }

        var state = path + " token=" + (token.Length > 0 ? "yes" : "no");
        if (state != _lastLogged)
        {
            _lastLogged = state;
            Log("page " + state);
            _status.Text = path.StartsWith("/channels", StringComparison.OrdinalIgnoreCase)
                ? "Logged in. Reading the account token ..."
                : "Scan the QR code with your phone (Discord app > Settings > Scan QR Code), or log in with your password.";
        }

        if (!TokenShape.IsMatch(token)) return;
        Accept(token, "page storage");
    }

    private static string CleanPlatform(string value)
    {
        var v = (value ?? "").Trim();
        if (v.Length == 0) return "";
        return v.StartsWith("\"") ? v : $"\"{v}\"";
    }

    private async System.Threading.Tasks.Task<Dictionary<string, string>> BuildIdentityAsync()
    {
        var identity = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var pair in _identity)
        {
            if (!string.IsNullOrWhiteSpace(pair.Value)) identity[pair.Key] = pair.Value;
        }
        if (!identity.ContainsKey("userAgent") && !string.IsNullOrEmpty(_jsUserAgent)) identity["userAgent"] = _jsUserAgent;
        if (!identity.ContainsKey("acceptLanguage") && !string.IsNullOrEmpty(_jsLanguage)) identity["acceptLanguage"] = _jsLanguage;
        if (!identity.ContainsKey("secChUa") && !string.IsNullOrEmpty(_jsSecChUa)) identity["secChUa"] = _jsSecChUa;
        if (!identity.ContainsKey("secChUaPlatform") && !string.IsNullOrEmpty(_jsPlatform)) identity["secChUaPlatform"] = CleanPlatform(_jsPlatform);
        if (!identity.ContainsKey("secChUaMobile") && !string.IsNullOrEmpty(_jsMobile)) identity["secChUaMobile"] = _jsMobile;
        if (!string.IsNullOrWhiteSpace(identity.GetValueOrDefault("userAgent")))
        {
            var ua = identity["userAgent"];
            identity["browser"] = ua.Contains("Edg/") ? "Edge" : ua.Contains("Chrome/") ? "Chrome" : "Chrome";
            identity["os"] = ua.Contains("Windows") ? "Windows" : ua.Contains("Mac OS X") ? "Mac OS X" : "Linux";
        }
        // Cloudflare cookies (__dcfduid, __sdcfduid) are sent to Discord on REST.
        if (!identity.ContainsKey("cookie"))
        {
            try
            {
                var cookies = await _web.CoreWebView2!.CookieManager.GetCookiesAsync("https://discord.com");
                var wanted = cookies
                    .Where(c => c.Name == "__dcfduid" || c.Name == "__sdcfduid")
                    .Select(c => $"{c.Name}={c.Value}")
                    .ToList();
                if (wanted.Count > 0) identity["cookie"] = string.Join("; ", wanted);
            }
            catch { }
        }
        return identity;
    }

    private async void Accept(string token, string source)
    {
        if (_done) return;
        _done = true;
        _timer.Stop();
        Log("token found from " + source);
        Dictionary<string, string> identity;
        try { identity = await BuildIdentityAsync(); }
        catch { identity = new Dictionary<string, string>(); }
        TokenFound?.Invoke(token, identity);
        Close();
    }

    private static string ReadScriptString(string raw)
    {
        if (string.IsNullOrWhiteSpace(raw) || raw == "null") return "";
        try
        {
            return JsonSerializer.Deserialize<string>(raw) ?? "";
        }
        catch
        {
            return "";
        }
    }

    private void Log(string text)
    {
        try
        {
            File.AppendAllText(_logPath, $"{DateTime.Now:u} login window: {text}{Environment.NewLine}");
        }
        catch
        {
            // Logging must never break the window.
        }
    }

    // The profile of this window must not be reused: the next login must start logged out.
    internal static string CleanupAndMakeProfile(string dataDir)
    {
        var root = Path.Combine(dataDir, "webview-login");
        try
        {
            if (Directory.Exists(root))
            {
                foreach (var dir in Directory.GetDirectories(root))
                {
                    try { Directory.Delete(dir, true); } catch { }
                }
            }
            var fresh = Path.Combine(root, Guid.NewGuid().ToString("n"));
            Directory.CreateDirectory(fresh);
            return fresh;
        }
        catch
        {
            var fallback = Path.Combine(Path.GetTempPath(), "wd0021-login-" + Guid.NewGuid().ToString("n"));
            Directory.CreateDirectory(fallback);
            return fallback;
        }
    }

    internal string ProfileDir => _userData;
}
