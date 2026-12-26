using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Threading;
using LibVLCSharp.Shared;
using Microsoft.Web.WebView2.Core;

namespace Pearl.Core;

public partial class MainWindow : Window
{

    private LibVLC? _libVLC;
    private MediaPlayer? _mediaPlayer;
    private Media? _currentMedia;
    private TorrentEngine? _torrentEngine;
    private DispatcherTimer? _statsTimer;
    private CancellationTokenSource? _playCts;
    private Task _activePlayTask = Task.CompletedTask;
    private EventHandler<EventArgs>? _perfFirstPlayingHandler;

    // Resume position the UI asked for with PLAY_STREAM. LibVLC silently ignores a seek made before the media's length
    // is known and it is seekable, so the stats timer applies it once, on the first tick where both are true.
    // _hasAppliedResume is the one-shot guard: after it flips, pausing/resuming or any later tick never seeks again.
    private long _pendingResumeMs;
    private long _pendingResumeGeneration;
    private bool _hasAppliedResume = true;
    private DateTime _pendingResumeDeadlineUtc;

    // Generation guard & transition lock to prevent UI freezes, race crashes, and infinite torrent loading
    private long _playbackGeneration;
    private readonly SemaphoreSlim _playbackTransitionLock = new(1, 1);

    private bool _isFullscreen;
    private WindowState _prevWindowState = WindowState.Normal;
    private WindowStyle _prevWindowStyle = WindowStyle.SingleBorderWindow;
    private ResizeMode _prevResizeMode = ResizeMode.CanResize;
    private Rect _prevBounds; // restore bounds (DIPs) saved when entering fullscreen
    private bool _prevTopmost;
    private bool _elementDrivenFullscreen; // fullscreen was started by a page element (iframe/video), not Pearl's own button
    private CoreWebView2? _fullscreenCore;       // the CoreWebView2 whose ContainsFullScreenElementChanged we are subscribed to
    private bool _lastContainsFullScreenElement; // last ContainsFullScreenElement value acted on (drops repeat events)
    private bool _pendingFocusRestore;           // WebView focus is owed (Esc / exit happened while another app was in front)
    // Set PEARL_DEBUG_FULLSCREEN=1 to log every fullscreen transition (Debug output + the perf log).
    private static readonly bool DebugFullscreen = Environment.GetEnvironmentVariable("PEARL_DEBUG_FULLSCREEN") == "1";

    // Ad & Tracker Shield (web/embed playback only). Off until the web UI syncs its saved setting (SET_AD_SHIELD), so a
    // missing sync can never block anything.
    private volatile bool _adShieldEnabled;
    private bool _adShieldFilterActive;
    private volatile string? _adShieldEmbedHost;   // host of the embed currently playing (always allowed)
    private volatile string? _adShieldEmbedDomain; // its registrable domain (its subdomains are always allowed)
    private static readonly HttpClient _vidlinkHttp = new();

    private HttpListener? _vidlinkListener;
    private CancellationTokenSource? _vidlinkListenerCts;
    private Task? _vidlinkListenerTask;

    private LocalStaticServer? _localServer; // serves the packaged web UI on 127.0.0.1

    private int _currentVolume = 100;

    private readonly StreamSniffer _sniffer = new();
    private static readonly HttpClient _http = new()
    {
        Timeout = TimeSpan.FromSeconds(5)
    };

    private static readonly string CrashLogPath = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        "Pearl",
        "crash.log"
    );

    private static void LogCrash(string context, Exception? ex = null, string? detail = null)
    {
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(CrashLogPath)!);
            var sb = new StringBuilder();
            sb.AppendLine($"[{DateTime.UtcNow:O}] [{context}] {detail ?? ""}");
            if (ex != null)
            {
                sb.AppendLine(ex.ToString());
            }
            sb.AppendLine(new string('-', 60));
            File.AppendAllText(CrashLogPath, sb.ToString());
        }
        catch { }
    }

    private static string EnsureWwwrootExtracted()
    {
        // 1. If running in dev or folder mode with wwwroot next to the exe, use it directly
        string localWwwroot = Path.Combine(AppContext.BaseDirectory, "wwwroot");
        if (File.Exists(Path.Combine(localWwwroot, "index.html")))
            return localWwwroot;

        // 2. Otherwise extract embedded wwwroot resources to %LocalAppData%\Pearl\wwwroot
        string appDataWwwroot = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "Pearl",
            "wwwroot"
        );

        var asm = System.Reflection.Assembly.GetExecutingAssembly();
        const string prefix = "Pearl.Core.wwwroot.";

        // Skip re-writing every file on every boot if index.html already exists for this assembly timestamp
        string versionStampPath = Path.Combine(appDataWwwroot, ".stamp");
       string? exePath = Environment.ProcessPath;
        string currentStamp = (!string.IsNullOrEmpty(exePath) && File.Exists(exePath))
        ? File.GetLastWriteTimeUtc(exePath).Ticks.ToString()
        : "pearl-singlefile";
        if (File.Exists(Path.Combine(appDataWwwroot, "index.html")) &&
            File.Exists(versionStampPath) &&
            File.ReadAllText(versionStampPath).Trim() == currentStamp)
        {
            return appDataWwwroot;
        }

        foreach (var resName in asm.GetManifestResourceNames())
        {
            if (!resName.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) continue;

            string relative = resName.Substring(prefix.Length);
            string outPath = relative.StartsWith("assets.", StringComparison.OrdinalIgnoreCase)
                ? Path.Combine(appDataWwwroot, "assets", relative.Substring("assets.".Length))
                : Path.Combine(appDataWwwroot, relative);

            Directory.CreateDirectory(Path.GetDirectoryName(outPath)!);
            using var stream = asm.GetManifestResourceStream(resName);
            if (stream == null) continue;
            using var fs = File.Create(outPath);
            stream.CopyTo(fs);
        }

        try
        {
            Directory.CreateDirectory(appDataWwwroot);
            File.WriteAllText(versionStampPath, currentStamp);
        }
        catch { }

        return appDataWwwroot;
    }

    [System.Runtime.InteropServices.DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

    private void ApplyDarkTitleBar()
    {
        var hwnd = new System.Windows.Interop.WindowInteropHelper(this).Handle;
        if (hwnd == IntPtr.Zero) return;

        int useDarkMode = 1;
        DwmSetWindowAttribute(hwnd, 20, ref useDarkMode, sizeof(int));

        int captionColor = 0x001D1614;
        DwmSetWindowAttribute(hwnd, 35, ref captionColor, sizeof(int));
    }

    // WPF clamps a maximized window (even with WindowStyle.None) to the monitor's WORK area, which excludes the
    // taskbar. True fullscreen therefore keeps the window in the Normal state and sizes it to the whole monitor
    // rectangle (rcMonitor) with SetWindowPos; Windows then also hides the taskbar behind the foreground window.
    [System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
    private struct NativeRect { public int Left, Top, Right, Bottom; }

    [System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential)]
    private struct MonitorInfo
    {
        public int cbSize;
        public NativeRect rcMonitor; // full monitor bounds, in physical pixels
        public NativeRect rcWork;    // work area (monitor minus taskbar) - deliberately not used
        public uint dwFlags;
    }

    private const uint MONITOR_DEFAULTTONEAREST = 2;
    private const uint SWP_NOACTIVATE = 0x0010;
    private const uint SWP_FRAMECHANGED = 0x0020;
    private static readonly IntPtr HWND_TOP = IntPtr.Zero;

    [System.Runtime.InteropServices.DllImport("user32.dll")]
    private static extern IntPtr MonitorFromWindow(IntPtr hwnd, uint flags);

    [System.Runtime.InteropServices.DllImport("user32.dll", CharSet = System.Runtime.InteropServices.CharSet.Auto)]
    private static extern bool GetMonitorInfo(IntPtr hMonitor, ref MonitorInfo info);

    [System.Runtime.InteropServices.DllImport("user32.dll")]
    private static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int cx, int cy, uint flags);

    private bool TryCoverCurrentMonitor()
    {
        var hwnd = new System.Windows.Interop.WindowInteropHelper(this).Handle;
        if (hwnd == IntPtr.Zero) return false;

        var info = new MonitorInfo { cbSize = System.Runtime.InteropServices.Marshal.SizeOf<MonitorInfo>() };
        if (!GetMonitorInfo(MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST), ref info)) return false;

        var r = info.rcMonitor;
        return SetWindowPos(hwnd, HWND_TOP, r.Left, r.Top, r.Right - r.Left, r.Bottom - r.Top,
            SWP_NOACTIVATE | SWP_FRAMECHANGED);
    }

    private void ToggleFullscreen()
    {
        _elementDrivenFullscreen = false; // an explicit toggle from Pearl's UI always wins
        SetFullscreen(!_isFullscreen);
    }

    // Explicit target, never a toggle. The web UI's isFullscreen can lag the real window, and a toggle based on a stale
    // flag does the opposite of what was asked (an embed's F key entering fullscreen when it meant to leave).
    // SetFullscreen(on) is idempotent and always answers with FULLSCREEN_STATE, so the UI resyncs either way.
    private void RequestFullscreen(bool on)
    {
        _elementDrivenFullscreen = false; // an explicit request from Pearl's UI always wins
        if (!on) ExitDomFullscreen();
        SetFullscreen(on);
    }

    // Ends a page / iframe element fullscreen. Safe to call when nothing is fullscreen or the page is going away.
    private void ExitDomFullscreen()
    {
        var core = WebUI.CoreWebView2;
        if (core == null) return;
        try
        {
            _ = core.ExecuteScriptAsync(
                "try { if (document.fullscreenElement) { var p = document.exitFullscreen.call(document); " +
                "if (p && p.catch) p.catch(function () {}); } } catch (e) {}");
        }
        catch
        {
            // WebView2 closing or not ready: nothing to exit.
        }
    }

    // Escape / emergency exit: DOM fullscreen first, then the native window, then focus back to the web UI.
    private void ForceExitFullscreen()
    {
        LogFullscreen("ForceExitFullscreen");
        ExitDomFullscreen();
        _elementDrivenFullscreen = false;
        SetFullscreen(false);
        RestoreWebViewFocus();
    }

    // F11 toggles fullscreen; Escape leaves it (window and element). Only reached while WPF itself holds the keyboard:
    // keys typed into the WebView2's own child window (above all inside a cross-origin iframe) never come through
    // here, so the page's own Escape handler and the embed's button / F key (fs=parent) cover that case.
    private void MainWindow_PreviewKeyDown(object sender, System.Windows.Input.KeyEventArgs e)
    {
        if (e.Key == System.Windows.Input.Key.F11)
        {
            if (!e.IsRepeat) ToggleFullscreen();
            e.Handled = true;
        }
        else if (e.Key == System.Windows.Input.Key.Escape &&
                 (_isFullscreen || WebUI.CoreWebView2?.ContainsFullScreenElement == true))
        {
            ForceExitFullscreen();
            e.Handled = true;
        }
    }

    private void SetFullscreen(bool on)
    {
        LogFullscreen($"SetFullscreen({on})");
        if (on != _isFullscreen)
        {
            if (on)
            {
                _prevWindowState = WindowState;
                _prevWindowStyle = WindowStyle;
                _prevResizeMode = ResizeMode;
                _prevTopmost = Topmost;
                _prevBounds = RestoreBounds; // the normal-size bounds, even if currently maximized

                // Leave Maximized first: a maximized window is pinned to the work area and ignores SetWindowPos.
                WindowState = WindowState.Normal;
                WindowStyle = WindowStyle.None;
                ResizeMode = ResizeMode.NoResize;
                _isFullscreen = true;

                if (!TryCoverCurrentMonitor())
                {
                    // Could not get monitor bounds: fall back to maximized so fullscreen still works.
                    WindowState = WindowState.Maximized;
                }

                // Above the taskbar while active (Deactivated drops it again).
                Topmost = IsActive;
            }
            else
            {
                _isFullscreen = false;
                _elementDrivenFullscreen = false;

                // If a page element is still fullscreen (leaving via Pearl's own button), end it too.
                if (WebUI.CoreWebView2?.ContainsFullScreenElement == true) ExitDomFullscreen();

                Topmost = _prevTopmost;
                WindowState = WindowState.Normal;
                WindowStyle = _prevWindowStyle;
                ResizeMode = _prevResizeMode;

                if (!_prevBounds.IsEmpty)
                {
                    Left = _prevBounds.Left;
                    Top = _prevBounds.Top;
                    Width = _prevBounds.Width;
                    Height = _prevBounds.Height;
                }

                if (_prevWindowState == WindowState.Maximized) WindowState = WindowState.Maximized;

                // Leaving fullscreen (Esc, the embed's own button, Pearl's button) must hand keyboard focus back to the
                // WebView2 control, or the next key press goes nowhere.
                RestoreWebViewFocus();
            }
        }

        // Leaving (or already out): no element-driven fullscreen can still be "owed", even when this was a no-op.
        if (!on) _elementDrivenFullscreen = false;

        PostFullscreenState();
    }

    // Tells the web UI the real window state. Posted on every transition, including element-only changes and Esc exits,
    // so the UI never has to guess.
    private void PostFullscreenState()
    {
        var core = WebUI.CoreWebView2;
        if (core == null) return;

        var json = JsonSerializer.Serialize(new
        {
            action = "FULLSCREEN_STATE",
            isFullscreen = _isFullscreen,
            containsFullScreenElement = core.ContainsFullScreenElement
        });
        core.PostWebMessageAsString(json);
        LogFullscreen("posted FULLSCREEN_STATE");
    }

    private void RestoreWebViewFocus()
    {
        // Deferred: the window style / state changes above are still being applied when this is called.
        _ = Dispatcher.BeginInvoke(DispatcherPriority.Input, new Action(() =>
        {
            if (!IsLoaded) return;
            if (!IsActive)
            {
                _pendingFocusRestore = true; // another app has focus and keeps it; Activated hands it back to the WebView
                return;
            }
            _pendingFocusRestore = false;
            WebUI.Focus();
            System.Windows.Input.Keyboard.Focus(WebUI);
            LogFullscreen("focus restored to WebUI");
        }));
    }

    // ContainsFullScreenElement is the single source of truth for element fullscreen. Unsubscribing first means a
    // re-initialised control, a second Loaded or a recreated CoreWebView2 can never leave two handlers firing.
    private void AttachFullscreenSync(CoreWebView2? core)
    {
        DetachFullscreenSync();
        if (core == null) return;

        core.ContainsFullScreenElementChanged -= Core_ContainsFullScreenElementChanged;
        core.ContainsFullScreenElementChanged += Core_ContainsFullScreenElementChanged;
        _fullscreenCore = core;
        _lastContainsFullScreenElement = core.ContainsFullScreenElement;
    }

    private void DetachFullscreenSync()
    {
        if (_fullscreenCore != null)
        {
            try { _fullscreenCore.ContainsFullScreenElementChanged -= Core_ContainsFullScreenElementChanged; }
            catch (ObjectDisposedException) { }
            catch (InvalidOperationException) { }
            _fullscreenCore = null;
        }
        _lastContainsFullScreenElement = false;
    }

    private void WebUI_CoreWebView2InitializationCompleted(object? sender, CoreWebView2InitializationCompletedEventArgs e)
    {
        if (e.IsSuccess) AttachFullscreenSync(WebUI.CoreWebView2);
    }

    // Element fullscreen (an iframe's own fullscreen button, <video>.requestFullscreen(), Vidrift without fs=parent...)
    // only fills the WebView2 control. Make the whole window follow it so it covers the taskbar too.
    private void Core_ContainsFullScreenElementChanged(object? sender, object e)
    {
        var core = sender as CoreWebView2 ?? WebUI.CoreWebView2;
        if (core == null) return;

        bool element = core.ContainsFullScreenElement;
        if (element == _lastContainsFullScreenElement)
        {
            LogFullscreen($"ignored duplicate ContainsFullScreenElement={element}");
            return;
        }
        _lastContainsFullScreenElement = element;
        LogFullscreen($"ContainsFullScreenElementChanged -> {element}");

        if (element)
        {
            if (!_isFullscreen)
            {
                _elementDrivenFullscreen = true;
                SetFullscreen(true);
            }
            else
            {
                PostFullscreenState(); // window already fullscreen (Pearl's own toggle): just resync the UI
            }
        }
        else if (_elementDrivenFullscreen)
        {
            _elementDrivenFullscreen = false; // consumed here, whatever SetFullscreen does next
            SetFullscreen(false); // restores the window, focus and posts the state
        }
        else
        {
            // The element left fullscreen but the window stays fullscreen: still resync the UI and give focus back.
            PostFullscreenState();
            RestoreWebViewFocus();
        }
    }

    private void LogFullscreen(string message)
    {
        if (!DebugFullscreen) return;
        string line;
        try
        {
            line = $"[FS] {message} | _isFullscreen={_isFullscreen} elementDriven={_elementDrivenFullscreen} " +
                   $"ContainsFullScreenElement={WebUI.CoreWebView2?.ContainsFullScreenElement} WindowState={WindowState} " +
                   $"WebUIKeyboardFocusWithin={WebUI.IsKeyboardFocusWithin}";
        }
        catch (Exception ex)
        {
            line = $"[FS] {message} | (state unavailable: {ex.GetType().Name})";
        }
        System.Diagnostics.Debug.WriteLine(line);
        TorrentEngine.LogPerf(line);
    }

    // ---------------------------------------------------------------------------------------------------------------
    // Ad & Tracker Shield. Scope: web/embed playback. Native LibVLC / torrent playback never touches WebView2's network
    // stack, and everything first-party, every embed player, metadata API and media/caption asset is allow-listed in
    // AdShield.Classify, so blocking can only ever hit third-party ad / tracker hosts.
    // ---------------------------------------------------------------------------------------------------------------

    // File log (Release-safe; Debug.WriteLine is compiled out of Release builds): %LocalAppData%\Pearl\adshield.log.
    // Stops growing at 256 KB. Delete the file to start a fresh capture.
    private static readonly string ShieldLogPath = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Pearl", "adshield.log");

    internal static void LogShield(string message)
    {
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(ShieldLogPath)!);
            var fi = new FileInfo(ShieldLogPath);
            if (fi.Exists && fi.Length > 256 * 1024) return;
            File.AppendAllText(ShieldLogPath, $"[{DateTime.Now:HH:mm:ss.fff}] {message}\n");
        }
        catch { }
    }

    // Packaged-build diagnostics for embeds (sandbox probes, popups, cut-off streams): %LocalAppData%\Pearl\embed-diag.log,
    // same 256 KB cap as the shield log. Popups and one startup line are always logged (rare, small); the per-frame
    // navigation trace needs PEARL_DEBUG_EMBED=1.
    private static readonly string EmbedLogPath = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Pearl", "embed-diag.log");
    private static readonly bool DebugEmbed = Environment.GetEnvironmentVariable("PEARL_DEBUG_EMBED") == "1";

    internal static void LogEmbed(string message)
    {
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(EmbedLogPath)!);
            var fi = new FileInfo(EmbedLogPath);
            if (fi.Exists && fi.Length > 256 * 1024) return;
            File.AppendAllText(EmbedLogPath, $"[{DateTime.Now:HH:mm:ss.fff}] {message}\n");
        }
        catch { }
    }

    // True when the shield should act on traffic: it is on AND the active embed is not allowlisted (vidsrc.sh). For an
    // allowlisted embed this is false, so every handler behaves exactly as it does with the shield switched off.
    private bool ShieldActive => _adShieldEnabled && !AdShield.IsBlockerAllowlisted(_adShieldEmbedHost);

    private void ApplyAdShieldFilter()
    {
        var core = WebUI.CoreWebView2;
        if (core == null) return;

        // The filter is only registered while the shield is on, so a disabled shield adds zero per-request overhead.
        // It is also left off while an allowlisted embed (vidsrc.sh) is the active source, so that player's network
        // traffic is not intercepted at all and behaves exactly as it does with the shield turned off.
        bool wantFilter = ShieldActive;

        if (wantFilter && !_adShieldFilterActive)
        {
            core.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All);
            _adShieldFilterActive = true;
        }
        else if (!wantFilter && _adShieldFilterActive)
        {
            core.RemoveWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All);
            _adShieldFilterActive = false;
        }

        LogShield($"state: enabled={_adShieldEnabled} embedHost={_adShieldEmbedHost ?? "(none)"} " +
                  $"shieldActive={ShieldActive} filterRegistered={_adShieldFilterActive}");
    }

    private void HandleSetAdShield(JsonElement root)
    {
        if (root.TryGetProperty("enabled", out var enabledProp) &&
            (enabledProp.ValueKind == JsonValueKind.True || enabledProp.ValueKind == JsonValueKind.False))
        {
            _adShieldEnabled = enabledProp.GetBoolean();
        }

        if (root.TryGetProperty("embedHost", out var hostProp))
        {
            var host = hostProp.ValueKind == JsonValueKind.String ? hostProp.GetString()?.Trim().ToLowerInvariant() : null;
            if (string.IsNullOrEmpty(host))
            {
                _adShieldEmbedHost = null;
                _adShieldEmbedDomain = null;
            }
            else
            {
                _adShieldEmbedHost = host;
                _adShieldEmbedDomain = AdShield.RegistrableDomain(host);
            }
        }

        ApplyAdShieldFilter();
    }

    private void PostAdBlocked(string url, string domain, string category)
    {
        try
        {
            if (url.Length > 400) url = url.Substring(0, 400);
            var json = JsonSerializer.Serialize(new
            {
                type = "AD_BLOCKED",
                url,
                domain,
                category,
                timestamp = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()
            });

            if (Dispatcher.CheckAccess()) WebUI.CoreWebView2?.PostWebMessageAsJson(json);
            else _ = Dispatcher.InvokeAsync(() => WebUI.CoreWebView2?.PostWebMessageAsJson(json));
        }
        catch { }
    }

    private void WebUI_NewWindowRequested(object? sender, CoreWebView2NewWindowRequestedEventArgs args)
    {
        // Pearl is a single-window app, so a popup is never opened (shield on or off). There are no "approved" popups:
        // embed players are loaded in the iframe itself and never need a second window.
        args.Handled = true;

        // Temporary: spot window.open probes (VidRift), with AdShield on or off.
        LogCrash("NewWindowRequested", detail: $"uri={args.Uri} userInitiated={args.IsUserInitiated}");

        // Note for sandbox / popup probes: with Handled = true the opener's window.open() gets no window back. That is the
        // same in a dev run and in the .exe, so a probe result that differs between the two points at the page origin
        // or saved state instead (see the startup line in this log), but every request is recorded here to prove it.
        LogEmbed($"NewWindowRequested uri={args.Uri} userInitiated={args.IsUserInitiated} name={args.Name} " +
                 $"shieldActive={ShieldActive} embedHost={_adShieldEmbedHost ?? "(none)"}");

        string domain = Uri.TryCreate(args.Uri, UriKind.Absolute, out var uri) ? uri.Host.ToLowerInvariant() : "";

        // Allowlisted sources (vidsrc.sh): the popup is still suppressed (exactly what happens with the shield off) but
        // is neither reported nor counted as a block.
        if (!ShieldActive || AdShield.IsBlockerAllowlisted(domain))
        {
            LogShield($"popup suppressed, not reported: {args.Uri} | embed={_adShieldEmbedHost ?? "(none)"} enabled={_adShieldEnabled}");
            return;
        }

        LogShield($"popup blocked: {args.Uri} | embed={_adShieldEmbedHost ?? "(none)"}");
        PostAdBlocked(args.Uri ?? "", domain, "Popup");
    }

    // Temporary, to find where VidNest's fake "I'm not a robot" overlay comes from. One line per new host and type in
    // embed-diag.log. Remove once the list is settled.
    private readonly HashSet<string> _vidnestSeen = new();

    private void LogVidnestRequest(Uri uri, CoreWebView2WebResourceContext context)
    {
        if (_adShieldEmbedHost != "vidnest.fun") return;
        if (context is CoreWebView2WebResourceContext.Image or CoreWebView2WebResourceContext.Media or
            CoreWebView2WebResourceContext.Font or CoreWebView2WebResourceContext.Stylesheet) return;
        if (!_vidnestSeen.Add($"{context} {uri.Host}")) return;
        string url = uri.AbsoluteUri;
        LogEmbed($"vidnest request {context}: {(url.Length > 160 ? url[..160] : url)}");
    }

    private void WebUI_WebResourceRequested(object? sender, CoreWebView2WebResourceRequestedEventArgs args)
    {
        if (!ShieldActive) return;

        try
        {
            if (!Uri.TryCreate(args.Request.Uri, UriKind.Absolute, out var uri)) return;

            var category = AdShield.Classify(uri, args.ResourceContext, _adShieldEmbedHost, _adShieldEmbedDomain);
            if (category == null)
            {
                LogVidnestRequest(uri, args.ResourceContext);
                return;
            }

            bool isScript = args.ResourceContext == CoreWebView2WebResourceContext.Script ||
                            AdShield.LooksLikeScript(uri);

            // An empty 200 script (or a 204 for pixels/beacons/frames) is a "successful" load, so players never hit
            // an anti-adblock error path or stall waiting on a request that was dropped.
            args.Response = AdShield.CreateBlockedResponse(WebUI.CoreWebView2.Environment, isScript);
            LogShield($"blocked {category}: {args.Request.Uri} | embed={_adShieldEmbedHost ?? "(none)"}");
            PostAdBlocked(args.Request.Uri, uri.Host.ToLowerInvariant(), category);
        }
        catch
        {
            // Never let the shield break a request: on any error the request simply goes through.
        }
    }

    private void WebUI_FrameNavigationStarting(object? sender, CoreWebView2NavigationStartingEventArgs e)
    {
        if (DebugEmbed)
        {
            string referer = "";
            try { if (e.RequestHeaders.Contains("Referer")) referer = e.RequestHeaders.GetHeader("Referer"); } catch { }
            LogEmbed($"FrameNavigationStarting uri={e.Uri} referer={referer} userInitiated={e.IsUserInitiated} " +
                     $"redirected={e.IsRedirected} shieldActive={ShieldActive}");
        }

        try
        {
            // A frame heading to an allowlisted host (vidsrc.sh) makes it the active embed right now, so the bypass
            // never depends on the UI's SET_AD_SHIELD message having arrived first (or arriving at all).
            if (Uri.TryCreate(e.Uri, UriKind.Absolute, out var navUri))
            {
                string navHost = navUri.Host.ToLowerInvariant();
                if (AdShield.IsBlockerAllowlisted(navHost) && !AdShield.IsBlockerAllowlisted(_adShieldEmbedHost))
                {
                    _adShieldEmbedHost = navHost;
                    _adShieldEmbedDomain = AdShield.RegistrableDomain(navHost);
                    LogShield($"allowlisted embed detected from frame navigation: {e.Uri}");
                    ApplyAdShieldFilter();
                }
            }
        }
        catch { }

        // Known hijack targets are canceled whatever the shield setting or the active embed, vidsrc.sh included.
        // Canceling leaves the frame on its current page instead of a "refused to connect" screen.
        if (Uri.TryCreate(e.Uri, UriKind.Absolute, out var target) &&
            (target.Scheme == Uri.UriSchemeHttp || target.Scheme == Uri.UriSchemeHttps) &&
            !IsAppUrl(e.Uri) &&
            AdShield.IsFrameHijack(target))
        {
            e.Cancel = true;
            LogCrash("FrameNavBlocked", detail: e.Uri);
            if (ShieldActive) PostAdBlocked(e.Uri, target.Host.ToLowerInvariant(), "Popup");
            return;
        }

        if (!ShieldActive) return;

        try
        {
            // Unparseable URIs are left alone: the shield must never break a navigation it can't reason about.
            if (!Uri.TryCreate(e.Uri, UriKind.Absolute, out var uri)) return;
            if (AdShield.IsAllowedFrameNavigation(uri, _adShieldEmbedHost, _adShieldEmbedDomain)) return;

            // Off-host redirect inside an embed iframe (store.steampowered.com, youtube.com, opera.com ...): cancel it so the
            // iframe keeps its current page instead of landing on a "refused to connect" error page.
            e.Cancel = true;
            LogCrash("FrameNavBlocked", detail: e.Uri);
            LogShield($"blocked frame navigation: {e.Uri} | embed={_adShieldEmbedHost ?? "(none)"}");
            PostAdBlocked(e.Uri, uri.Host.ToLowerInvariant(), "Popup");
        }
        catch
        {
            // Never let the shield break a navigation: on any error the frame simply navigates.
        }
    }

    private void WebUI_FrameNavigationCompleted(object? sender, CoreWebView2NavigationCompletedEventArgs e)
    {
        // Successful loads, and the cancellations / aborts that switching streams or the guard above cause, are expected.
        if (e.IsSuccess) return;
        if (e.WebErrorStatus == CoreWebView2WebErrorStatus.OperationCanceled) return;
        if (e.WebErrorStatus == CoreWebView2WebErrorStatus.ConnectionAborted) return;

        LogCrash("FrameNavigationCompleted", detail: $"WebErrorStatus={e.WebErrorStatus}");
    }

    private void StartVidlinkProxyListener()
    {
        if (_vidlinkListener != null) return;

        try
        {
            var listener = new HttpListener();
            listener.Prefixes.Add("http://localhost:8080/");
            listener.Start();

            _vidlinkListener = listener;
            _vidlinkListenerCts = new CancellationTokenSource();
            var ct = _vidlinkListenerCts.Token;

            _vidlinkListenerTask = Task.Run(async () =>
            {
                while (!ct.IsCancellationRequested && listener.IsListening)
                {
                    HttpListenerContext ctx;
                    try
                    {
                        ctx = await listener.GetContextAsync().WaitAsync(ct);
                    }
                    catch (OperationCanceledException)
                    {
                        break;
                    }
                    catch (HttpListenerException)
                    {
                        break;
                    }
                    catch (ObjectDisposedException)
                    {
                        break;
                    }
                    catch
                    {
                        continue;
                    }

                    _ = HandleVidlinkRequestAsync(ctx, ct);
                }
            }, ct);
        }
        catch (Exception ex)
        {
            LogCrash("VidLinkProxyStart", ex);
        }
    }

    private static async Task HandleVidlinkRequestAsync(
        HttpListenerContext ctx,
        CancellationToken ct)
    {
        var req = ctx.Request;
        var resp = ctx.Response;

        try
        {
            resp.Headers["Access-Control-Allow-Origin"] = "*";
            resp.Headers["Access-Control-Allow-Methods"] = "GET, OPTIONS";
            resp.Headers["Access-Control-Allow-Headers"] = "*";

            if (string.Equals(req.HttpMethod, "OPTIONS", StringComparison.OrdinalIgnoreCase))
            {
                resp.StatusCode = 204;
                resp.Close();
                return;
            }

            if (!string.Equals(req.HttpMethod, "GET", StringComparison.OrdinalIgnoreCase))
            {
                resp.StatusCode = 405;
                resp.Close();
                return;
            }

            string rawUrl = req.RawUrl ?? "/";
            if (!rawUrl.StartsWith("/"))
                rawUrl = "/" + rawUrl;

            using var forwardReq = new HttpRequestMessage(HttpMethod.Get, "https://vidlink.pro" + rawUrl);
            forwardReq.Headers.Referrer = new Uri("https://vidlink.pro/");
            forwardReq.Headers.TryAddWithoutValidation("Origin", "https://vidlink.pro");

            using var upstreamResp = await _vidlinkHttp.SendAsync(
                forwardReq,
                HttpCompletionOption.ResponseHeadersRead,
                ct
            );

            resp.StatusCode = (int)upstreamResp.StatusCode;

            var contentType = upstreamResp.Content.Headers.ContentType?.ToString();
            if (!string.IsNullOrWhiteSpace(contentType))
            {
                resp.ContentType = contentType;
            }

            byte[] bytes = await upstreamResp.Content.ReadAsByteArrayAsync(ct);
            resp.ContentLength64 = bytes.Length;
            await resp.OutputStream.WriteAsync(bytes, 0, bytes.Length, ct);
            resp.OutputStream.Close();
        }
        catch (OperationCanceledException)
        {
            try { resp.Abort(); } catch { }
        }
        catch (Exception ex)
        {
            Console.WriteLine($"[VidLink Proxy] Error handling {req.RawUrl}: {ex.Message}");
            try
            {
                if (resp.OutputStream.CanWrite)
                {
                    resp.StatusCode = 502;
                    resp.Close();
                }
            }
            catch
            {
                try { resp.Abort(); } catch { }
            }
        }
    }

    public MainWindow()
    {
        File.AppendAllText(
            Path.Combine(Path.GetTempPath(), "pearl-startup.txt"),
            $"{DateTime.UtcNow:O} - MainWindow ctor before InitializeComponent\n"
        );
        InitializeComponent();
        File.AppendAllText(
            Path.Combine(Path.GetTempPath(), "pearl-startup.txt"),
            $"{DateTime.UtcNow:O} - MainWindow ctor after InitializeComponent\n"
        );
        Loaded += MainWindow_Loaded;
        Closed += MainWindow_Closed;
        PreviewKeyDown += MainWindow_PreviewKeyDown;
        WebUI.CoreWebView2InitializationCompleted -= WebUI_CoreWebView2InitializationCompleted;
        WebUI.CoreWebView2InitializationCompleted += WebUI_CoreWebView2InitializationCompleted;

        // While fullscreen, stay above the taskbar only while Pearl is the active window, so Alt+Tab, other apps and
        // message boxes still show on top of it.
        Activated += (_, _) =>
        {
            if (_isFullscreen) Topmost = true;
            if (_pendingFocusRestore) RestoreWebViewFocus(); // focus was owed while another app had the foreground
        };
        Deactivated += (_, _) => { if (_isFullscreen) Topmost = false; };
    }

    private async void MainWindow_Loaded(object sender, RoutedEventArgs e)
{
    var bootSw = System.Diagnostics.Stopwatch.StartNew();
    ApplyDarkTitleBar();
    StartVidlinkProxyListener();

    try
    {
        string userDataFolder = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "Pearl",
            "WebView2Profile"
        );
        Directory.CreateDirectory(userDataFolder);

        var env = await CoreWebView2Environment.CreateAsync(
            browserExecutableFolder: null,
            userDataFolder: userDataFolder,
            // Let embeds (VidLink) start playing with sound, without a click inside their iframe first.
            options: new CoreWebView2EnvironmentOptions("--autoplay-policy=no-user-gesture-required")
        );
        await WebUI.EnsureCoreWebView2Async(env);
         // Messy VidLink hackfix: unmute once when a video starts. Because this stupid source keeps muting itself on startup and theres no other fix....
        await WebUI.CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync(@"
        (() => {
        const isVidlink = (url) => {
            try {
            const u = new URL(url);
            return u.hostname === 'vidlink.pro' || u.hostname.endsWith('.vidlink.pro')
                || u.host === 'localhost:8080';
            } catch { return false; }
        };
        const origins = [location.href, ...Array.from(location.ancestorOrigins || [])];
        if (!origins.some(isVidlink)) return;

        const done = new WeakMap(); // video -> source already handled
        document.addEventListener('playing', (e) => {
            const v = e.target;
            if (!(v instanceof HTMLVideoElement) || done.get(v) === v.currentSrc) return;
            done.set(v, v.currentSrc);
            const unmute = () => {
            v.muted = false;
            if (v.volume === 0) v.volume = 1;
            };
            unmute();
            setTimeout(unmute, 1000); // in case the player mutes again while loading
        }, true);
        })();
        ");
        TorrentEngine.LogPerf($"[PERF] WebView2 ready at {bootSw.ElapsedMilliseconds}ms");

        WebUI.CoreWebView2.Profile.PreferredTrackingPreventionLevel = CoreWebView2TrackingPreventionLevel.None;

        WebUI.CoreWebView2.NewWindowRequested += WebUI_NewWindowRequested;
        WebUI.CoreWebView2.WebResourceRequested += WebUI_WebResourceRequested;
        WebUI.CoreWebView2.FrameNavigationStarting += WebUI_FrameNavigationStarting;
        WebUI.CoreWebView2.FrameNavigationCompleted += WebUI_FrameNavigationCompleted;
        WebUI.CoreWebView2.NavigationStarting += (_, args) =>
        {
            if (!IsAppUrl(args.Uri))
            {
                args.Cancel = true;
            }
        };

        WebUI.CoreWebView2.WebMessageReceived += WebUI_WebMessageReceived;

        AttachFullscreenSync(WebUI.CoreWebView2); // -= then += (see AttachFullscreenSync)
        WebUI.CoreWebView2.IsDocumentPlayingAudioChanged += (_, _) => PostAudioState();

        // Extract wwwroot off the UI thread so cold starts don't stall rendering
        string wwwrootPath = await Task.Run(EnsureWwwrootExtracted);
        string startUrl;
        if (File.Exists(Path.Combine(wwwrootPath, "index.html")))
        {
            try
            {
                _localServer = new LocalStaticServer(wwwrootPath, note => LogCrash("LocalStaticServer", detail: note));
                startUrl = _localServer.BaseUrl;
            }
            catch (Exception ex)
            {
                LogCrash("LocalStaticServer", ex, "loopback server failed to bind; falling back to https://pearl.local");
                WebUI.CoreWebView2.SetVirtualHostNameToFolderMapping(
                    "pearl.local",
                    wwwrootPath,
                    CoreWebView2HostResourceAccessKind.Allow
                );
                startUrl = "https://pearl.local/index.html";
            }
        }
        else
        {
            startUrl = "http://127.0.0.1:5173";
        }
        WebUI.CoreWebView2.Navigate(startUrl);
        LogEmbed($"host start: pageOrigin={new Uri(startUrl).GetLeftPart(UriPartial.Authority)} webView2={env.BrowserVersionString} " +
                 $"profile={userDataFolder} trackingPrevention={WebUI.CoreWebView2.Profile.PreferredTrackingPreventionLevel} " +
                 $"adShieldEnabled={_adShieldEnabled}");

        // Initialize LibVLC and TorrentEngine off the UI thread so startup doesn't freeze on slower disks/CPUs
        await Task.Run(() =>
        {
            LibVLCSharp.Shared.Core.Initialize();
            _libVLC = new LibVLC(
                "--no-video-title-show",
                "--http-user-agent=Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
                "--network-caching=500",
                "--file-caching=500",
                "--http-reconnect",
                "--avcodec-hw=d3d11va",
                "--avcodec-threads=0",
                "--aout=directsound"
            );
            _mediaPlayer = new MediaPlayer(_libVLC);
            _torrentEngine = new TorrentEngine();
        });

        if (_mediaPlayer != null)
        {
            VideoPlayerView.MediaPlayer = _mediaPlayer;

            _mediaPlayer.Playing += (_, _) =>
            {
                _mediaPlayer.Mute = _currentVolume == 0;
                _mediaPlayer.Volume = _currentVolume;
                Dispatcher.Invoke(() =>
                {
                    var audioTracks = _mediaPlayer.AudioTrackDescription.Select(t => new { id = t.Id, name = t.Name });
                    var subTracks = _mediaPlayer.SpuDescription.Select(t => new { id = t.Id, name = t.Name });
                    var tracksJson = JsonSerializer.Serialize(new
                    {
                        type = "TRACKS_LOADED",
                        audioTracks,
                        subTracks,
                        currentAudio = _mediaPlayer.AudioTrack,
                        currentSub = _mediaPlayer.Spu
                    });
                    WebUI.CoreWebView2?.PostWebMessageAsJson(tracksJson);
                });
            };

            _mediaPlayer.EncounteredError += (_, _) =>
            {
                long gen = Volatile.Read(ref _playbackGeneration);
                LogCrash("LibVLC_EncounteredError", detail: $"Generation={gen}");
                PostPlaybackStatus("PLAYBACK_ERROR", gen, "LibVLC could not open that stream URL.");
                Dispatcher.Invoke(() => MessageBox.Show("LibVLC could not open that stream URL.", "Stream Error"));
            };
        }

        if (_torrentEngine != null)
        {
            _torrentEngine.StatsUpdated += (speed, peers, progress) =>
            {
                Dispatcher.InvokeAsync(() =>
                {
                    var json = JsonSerializer.Serialize(new
                    {
                        type = "STREAM_STATS",
                        speed,
                        peers,
                        progress
                    });
                    WebUI.CoreWebView2?.PostWebMessageAsJson(json);
                });
            };
        }

        _statsTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(500) };
        _statsTimer.Tick += (_, _) =>
        {
            _torrentEngine?.PollStats();
            TryApplyPendingResume();
            if (_mediaPlayer != null && _mediaPlayer.IsPlaying)
            {
                var timeJson = JsonSerializer.Serialize(new
                {
                    type = "TIME_UPDATE",
                    currentMs = _mediaPlayer.Time,
                    totalMs = _mediaPlayer.Length
                });
                WebUI.CoreWebView2?.PostWebMessageAsJson(timeJson);
            }
        };
        _statsTimer.Start();

        TorrentEngine.LogPerf($"[PERF] MainWindow_Loaded completed at {bootSw.ElapsedMilliseconds}ms");
    }
    catch (Exception ex)
    {
        LogCrash("MainWindow_Loaded", ex);
        MessageBox.Show(ex.ToString(), "Pearl Startup Error");
    }
}
    private CancellationToken BeginPlaybackGeneration(out long generation)
    {
        generation = Interlocked.Increment(ref _playbackGeneration);
        CancelPendingResume();

        CancellationTokenSource? oldCts = Interlocked.Exchange(ref _playCts, null);
        if (oldCts != null)
        {
            try { oldCts.Cancel(); } catch { }
            oldCts.Dispose();
        }

        var nextCts = new CancellationTokenSource();
        _playCts = nextCts;
        return nextCts.Token;
    }

    private bool IsCurrentPlaybackGeneration(long generation, CancellationToken token)
    {
        return !token.IsCancellationRequested &&
               Volatile.Read(ref _playbackGeneration) == generation;
    }

    private async Task StopMediaOffUiThreadAsync()
    {
        Media? oldMedia = _currentMedia;
        _currentMedia = null;
        MediaPlayer? player = _mediaPlayer;

        await Task.Run(() =>
        {
            try
            {
                if (player != null && (player.IsPlaying || player.Media != null))
                {
                    player.Stop();
                }
            }
            catch { }

            if (oldMedia != null)
            {
                try { oldMedia.Dispose(); } catch { }
            }
        });
    }

    // Tells the web UI whether the embedded page (including iframes) is currently producing audio.
    // The UI uses this so embed watch-time only counts while something is actually playing.
    private void PostAudioState()
    {
        try
        {
            var json = JsonSerializer.Serialize(new
            {
                type = "AUDIO_STATE",
                playing = WebUI.CoreWebView2?.IsDocumentPlayingAudio ?? false
            });
            WebUI.CoreWebView2?.PostWebMessageAsJson(json);
        }
        catch { }
    }

    private void PostPlaybackStatus(string type, long generation, string message)
    {
        string json = JsonSerializer.Serialize(new
        {
            type,
            generation,
            message
        });

        _ = Dispatcher.InvokeAsync(() =>
        {
            WebUI.CoreWebView2?.PostWebMessageAsJson(json);
        });
    }

    private async void WebUI_WebMessageReceived(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        try
        {
            var raw = e.TryGetWebMessageAsString();
            if (string.IsNullOrWhiteSpace(raw)) return;

            using var doc = JsonDocument.Parse(raw);
            var root = doc.RootElement;
            var action = root.TryGetProperty("action", out var actionProp) ? actionProp.GetString() : null;

            switch (action)
            {
                case "ERASE_ALL_DATA":
                    await WebUI.CoreWebView2.Profile.ClearBrowsingDataAsync();
                    WebUI.CoreWebView2.Reload();
                    break;

                case "CHECK_UPDATE":
                    try
                    {
                        var result = await UpdateService.CheckForUpdateAsync();
                        var statusJson = JsonSerializer.Serialize(new
                        {
                            type = "UPDATE_STATUS",
                            available = result.Available,
                            currentVersion = result.CurrentVersion,
                            latestVersion = result.LatestVersion,
                            releaseNotes = result.ReleaseNotes,
                            downloadUrl = result.DownloadUrl,
                            error = result.Error
                        });
                        await Dispatcher.InvokeAsync(() =>
                        {
                            WebUI.CoreWebView2?.PostWebMessageAsJson(statusJson);
                        });
                    }
                    catch (Exception ex)
                    {
                        var errorJson = JsonSerializer.Serialize(new
                        {
                            type = "UPDATE_STATUS",
                            available = false,
                            error = ex.Message
                        });
                        await Dispatcher.InvokeAsync(() =>
                        {
                            WebUI.CoreWebView2?.PostWebMessageAsJson(errorJson);
                        });
                    }
                    break;

                case "INSTALL_UPDATE":
                    var downloadUrl = root.TryGetProperty("downloadUrl", out var dlProp)
                        ? (dlProp.GetString() ?? "")
                        : "";
                    try
                    {
                        await UpdateService.DownloadAndInstallAsync(downloadUrl, percent =>
                        {
                            var progressJson = JsonSerializer.Serialize(new
                            {
                                type = "UPDATE_PROGRESS",
                                percent
                            });
                            _ = Dispatcher.InvokeAsync(() =>
                            {
                                WebUI.CoreWebView2?.PostWebMessageAsJson(progressJson);
                            });
                        });
                    }
                    catch (Exception ex)
                    {
                        LogCrash("UpdateInstall", ex);
                        var failedJson = JsonSerializer.Serialize(new { type = "UPDATE_ERROR", error = ex.Message });
                        _ = Dispatcher.InvokeAsync(() => WebUI.CoreWebView2?.PostWebMessageAsJson(failedJson));
                    }
                    break;

                case "PLAY_STREAM":
                {
                    int season = root.TryGetProperty("season", out var sProp) && sProp.ValueKind == JsonValueKind.Number
                        ? sProp.GetInt32()
                        : 1;
                    int episode = root.TryGetProperty("episode", out var eProp) && eProp.ValueKind == JsonValueKind.Number
                        ? eProp.GetInt32()
                        : 1;

                    var uriList = new List<string>();
                    if (root.TryGetProperty("uris", out var urisProp) && urisProp.ValueKind == JsonValueKind.Array)
                    {
                        uriList.AddRange(urisProp.EnumerateArray()
                            .Select(x => x.GetString() ?? "")
                            .Where(s => !string.IsNullOrWhiteSpace(s)));
                    }
                    else if (root.TryGetProperty("uri", out var singleUriProp))
                    {
                        var singleUri = singleUriProp.GetString() ?? "";
                        if (!string.IsNullOrWhiteSpace(singleUri))
                            uriList.Add(singleUri);
                    }

                    // Where to start, in ms. Absent / 0 = from the beginning (also what the UI sends for finished titles).
                    long resumeMs = root.TryGetProperty("resumeMs", out var resumeProp) &&
                                    resumeProp.ValueKind == JsonValueKind.Number &&
                                    resumeProp.TryGetInt64(out var parsedResumeMs) &&
                                    parsedResumeMs > 0
                        ? parsedResumeMs
                        : 0;

                    // Queue immediately off the UI thread so clicking a torrent never freezes WebView2
                    _activePlayTask = QueuePlaybackAsync(uriList, season, episode, resumeMs);
                    break;
                }

                case "PAUSE_STREAM":
                    _mediaPlayer?.SetPause(true);
                    break;

                case "RESUME_STREAM":
                    _mediaPlayer?.SetPause(false);
                    break;

                case "STOP_STREAM":
                    await StopPlaybackAsync();
                    break;

                case "LOG":
                    var level = root.GetProperty("level").GetString();
                    var message = root.GetProperty("message").GetString();
                    Console.WriteLine($"[{level}] {message}");
                    break;

                case "FETCH_URL":
                    var requestId = root.GetProperty("requestId").GetString();
                    var targetUrl = root.GetProperty("url").GetString() ?? "";
                    _ = Task.Run(async () =>
                    {
                        try
                        {
                            var body = await _http.GetStringAsync(targetUrl);
                            Dispatcher.Invoke(() =>
                            {
                                var reply = JsonSerializer.Serialize(new { type = "FETCH_RESULT", requestId, ok = true, body });
                                WebUI.CoreWebView2?.PostWebMessageAsJson(reply);
                            });
                        }
                        catch (Exception ex)
                        {
                            Dispatcher.Invoke(() =>
                            {
                                var reply = JsonSerializer.Serialize(new { type = "FETCH_RESULT", requestId, ok = false, error = ex.Message });
                                WebUI.CoreWebView2?.PostWebMessageAsJson(reply);
                            });
                        }
                    });
                    break;

                case "SEEK_STREAM":
                    CancelPendingResume();
                    if (_mediaPlayer != null && root.TryGetProperty("position", out var posProp))
                    {
                        _mediaPlayer.Position = (float)posProp.GetDouble();
                    }
                    break;

                case "SET_AUDIO_TRACK":
                    if (_mediaPlayer != null && root.TryGetProperty("trackId", out var audProp))
                    {
                        _mediaPlayer.SetAudioTrack(audProp.GetInt32());
                    }
                    break;

                case "SET_SUB_TRACK":
                    if (_mediaPlayer != null && root.TryGetProperty("trackId", out var subProp))
                    {
                        _mediaPlayer.SetSpu(subProp.GetInt32());
                    }
                    break;

                case "TOGGLE_FULLSCREEN":
                    ToggleFullscreen();
                    break;

                case "SET_FULLSCREEN":
                    if (root.TryGetProperty("on", out var fullscreenOn) &&
                        (fullscreenOn.ValueKind == JsonValueKind.True || fullscreenOn.ValueKind == JsonValueKind.False))
                    {
                        RequestFullscreen(fullscreenOn.GetBoolean());
                    }
                    break;

                case "GET_FULLSCREEN_STATE":
                    PostFullscreenState(); // the UI re-reads the real state after focus shifts / missed events
                    break;

                case "EMBED_DIAG":
                    if (root.TryGetProperty("message", out var embedDiagMessage) &&
                        embedDiagMessage.ValueKind == JsonValueKind.String)
                    {
                        LogEmbed("ui: " + embedDiagMessage.GetString());
                    }
                    break;

                case "SET_AD_SHIELD":
                    HandleSetAdShield(root);
                    break;

                case "SET_VOLUME":
                    if (_mediaPlayer != null && root.TryGetProperty("volume", out var volProp))
                    {
                        double rawVol = volProp.ValueKind == JsonValueKind.Number
                            ? volProp.GetDouble()
                            : double.TryParse(volProp.GetString(), out var parsed) ? parsed : 100;

                        _currentVolume = Math.Clamp((int)Math.Round(rawVol), 0, 100);
                        _mediaPlayer.Mute = _currentVolume == 0;
                        _mediaPlayer.Volume = _currentVolume;
                    }
                    break;

                case "POST_URL":
                    var postReqId = root.GetProperty("requestId").GetString();
                    var postUrl = root.GetProperty("url").GetString() ?? "";
                    var postBody = root.GetProperty("body").GetString() ?? "";
                    _ = Task.Run(async () =>
                    {
                        try
                        {
                            using var content = new StringContent(postBody, Encoding.UTF8, "application/json");
                            using var resp = await _http.PostAsync(postUrl, content);
                            var respText = await resp.Content.ReadAsStringAsync();
                            Dispatcher.Invoke(() =>
                            {
                                var reply = JsonSerializer.Serialize(new { type = "FETCH_RESULT", requestId = postReqId, ok = resp.IsSuccessStatusCode, body = respText });
                                WebUI.CoreWebView2?.PostWebMessageAsJson(reply);
                            });
                        }
                        catch (Exception ex)
                        {
                            Dispatcher.Invoke(() =>
                            {
                                var reply = JsonSerializer.Serialize(new { type = "FETCH_RESULT", requestId = postReqId, ok = false, error = ex.Message });
                                WebUI.CoreWebView2?.PostWebMessageAsJson(reply);
                            });
                        }
                    });
                    break;

                case "PREFETCH_STREAMS":
                    if (_torrentEngine != null && root.TryGetProperty("uris", out var urisEl) && urisEl.ValueKind == JsonValueKind.Array)
                    {
                        var uris = urisEl.EnumerateArray()
                            .Select(x => x.GetString())
                            .Where(s => !string.IsNullOrEmpty(s))
                            .Select(s => s!)
                            .ToList();
                        int prefetchSeason = root.TryGetProperty("season", out var pfSeasonProp) && pfSeasonProp.ValueKind == JsonValueKind.Number
                            ? pfSeasonProp.GetInt32()
                            : 1;
                        int prefetchEpisode = root.TryGetProperty("episode", out var pfEpisodeProp) && pfEpisodeProp.ValueKind == JsonValueKind.Number
                            ? pfEpisodeProp.GetInt32()
                            : 1;
                        _ = _torrentEngine.PrefetchMagnetsAsync(uris, prefetchSeason, prefetchEpisode);
                    }
                    break;
            }
        }
        catch (Exception ex)
        {
            LogCrash("WebMessageReceived", ex);
        }
    }

    private Task QueuePlaybackAsync(
        IReadOnlyList<string> uris,
        int season,
        int episode,
        long resumeMs = 0)
    {
        if (_libVLC == null || _mediaPlayer == null || _torrentEngine == null || uris.Count == 0)
            return Task.CompletedTask;

        CancellationToken requestToken = BeginPlaybackGeneration(out long generation);
        PostPlaybackStatus("PLAYBACK_LOADING", generation, "Connecting to stream...");

        return Task.Run(async () =>
        {
            // 40-second ceiling for torrent metadata/peer discovery so dead swarms never spin forever
            using var timeoutCts = CancellationTokenSource.CreateLinkedTokenSource(requestToken);
            timeoutCts.CancelAfter(TimeSpan.FromSeconds(60));
            CancellationToken effectiveToken = timeoutCts.Token;

            try
            {
                await _playbackTransitionLock.WaitAsync(requestToken);
                try
                {
                    if (!IsCurrentPlaybackGeneration(generation, requestToken))
                        return;

                    await StopMediaOffUiThreadAsync();

                    if (!IsCurrentPlaybackGeneration(generation, requestToken))
                        return;

                    string primaryUri = uris[0];
                    Media? nextMedia = null;

                    if (uris.Count > 1 && primaryUri.StartsWith("magnet:?", StringComparison.OrdinalIgnoreCase))
                    {
                        Stream stream = await _torrentEngine.StartBestMagnetStreamAsync(uris, season, episode, effectiveToken);
                        if (!IsCurrentPlaybackGeneration(generation, requestToken)) return;

                        nextMedia = new Media(_libVLC, new StreamMediaInput(stream));
                        nextMedia.AddOption(":file-caching=500");
                    }
                    else if (primaryUri.StartsWith("magnet:?", StringComparison.OrdinalIgnoreCase))
                    {
                        Stream stream = await _torrentEngine.StartMagnetStreamAsync(primaryUri, season, episode, effectiveToken);
                        if (!IsCurrentPlaybackGeneration(generation, requestToken)) return;

                        nextMedia = new Media(_libVLC, new StreamMediaInput(stream));
                        nextMedia.AddOption(":file-caching=500");
                    }
                    else if (primaryUri.Contains(".m3u8", StringComparison.OrdinalIgnoreCase) ||
                             primaryUri.Contains(".mp4", StringComparison.OrdinalIgnoreCase))
                    {
                        nextMedia = new Media(_libVLC, new Uri(primaryUri));
                    }
                    else
                    {
                        var sniffed = await _sniffer.ExtractAsync(primaryUri, effectiveToken);
                        if (!IsCurrentPlaybackGeneration(generation, requestToken)) return;

                        nextMedia = new Media(_libVLC, new Uri(sniffed.MediaUrl));
                        if (!string.IsNullOrEmpty(sniffed.Referer))
                        {
                            nextMedia.AddOption($":http-referrer={sniffed.Referer}");
                        }
                    }

                    if (!IsCurrentPlaybackGeneration(generation, requestToken) || nextMedia == null)
                    {
                        nextMedia?.Dispose();
                        return;
                    }

                    await Dispatcher.InvokeAsync(() =>
                    {
                        if (!IsCurrentPlaybackGeneration(generation, requestToken))
                        {
                            nextMedia.Dispose();
                            return;
                        }

                        _currentMedia = nextMedia;
                        VideoPlayerView.Visibility = Visibility.Visible;
                        WebUI.DefaultBackgroundColor = System.Drawing.Color.Transparent;
                        _statsTimer?.Start();

                        var player = _mediaPlayer;
                        if (_perfFirstPlayingHandler != null)
                        {
                            player.Playing -= _perfFirstPlayingHandler;
                            _perfFirstPlayingHandler = null;
                        }

                        var playSw = new System.Diagnostics.Stopwatch();
                        EventHandler<EventArgs>? onFirstPlaying = null;
                        onFirstPlaying = (_, _) =>
                        {
                            player.Playing -= onFirstPlaying;
                            _perfFirstPlayingHandler = null;
                            TorrentEngine.LogPerf($"[PERF] LibVLC Playing fired {playSw.ElapsedMilliseconds}ms after Play()");
                        };
                        _perfFirstPlayingHandler = onFirstPlaying;
                        player.Playing += onFirstPlaying;

                        // Armed before Play() so the very first tick that can seek does it; generation-stamped so a
                        // newer stream or a stop (which bumps the generation) can never receive this position.
                        _pendingResumeMs = resumeMs;
                        _pendingResumeGeneration = generation;
                        _pendingResumeDeadlineUtc = DateTime.UtcNow.AddSeconds(60);
                        _hasAppliedResume = resumeMs <= 0;

                        playSw.Start();
                        player.Play(_currentMedia);
                    });
                }
                finally
                {
                    _playbackTransitionLock.Release();
                }
            }
            catch (OperationCanceledException) when (!requestToken.IsCancellationRequested)
            {
                LogCrash("TorrentTimeout", detail: $"Generation={generation}, Season={season}, Episode={episode}");
                if (_torrentEngine != null)
                {
                    try { await _torrentEngine.StopCurrentAsync(); } catch { }
                }
                if (Volatile.Read(ref _playbackGeneration) == generation)
                {
                    PostPlaybackStatus(
                        "PLAYBACK_ERROR",
                        generation,
                        "Timed out after 40s waiting for torrent metadata or peers.");
                }
            }
            catch (OperationCanceledException)
            {
                // Superseded by a newer stream/torrent selection or stop request
            }
            catch (Exception ex)
            {
                LogCrash("QueuePlaybackAsync", ex, $"Generation={generation}");
                if (Volatile.Read(ref _playbackGeneration) == generation)
                {
                    PostPlaybackStatus("PLAYBACK_ERROR", generation, ex.Message);
                    await Dispatcher.InvokeAsync(() => MessageBox.Show(ex.Message, "Playback Error"));
                }
            }
        }, CancellationToken.None);
    }

    private void CancelPendingResume()
    {
        _hasAppliedResume = true;
        _pendingResumeMs = 0;
    }

    /// <summary>UI thread (stats timer). Seeks once to the pending resume position when LibVLC is ready for it.</summary>
    private void TryApplyPendingResume()
    {
        if (_hasAppliedResume) return;

        MediaPlayer? player = _mediaPlayer;
        if (player == null ||
            Volatile.Read(ref _playbackGeneration) != _pendingResumeGeneration ||
            DateTime.UtcNow > _pendingResumeDeadlineUtc)
        {
            CancelPendingResume(); // superseded, or never became seekable: give up rather than seek later
            return;
        }

        long length = player.Length;
        if (!player.IsPlaying || length <= 0 || !player.IsSeekable) return; // not ready yet: the next tick retries

        long target = _pendingResumeMs;
        CancelPendingResume(); // one-shot: set before seeking so nothing can apply it twice

        // A saved position at (or past) the end means this file is shorter than the one that was watched.
        if (target >= length - 5000) return;

        player.Time = target;
    }

    private async Task StopPlaybackAsync()
    {
        BeginPlaybackGeneration(out long generation);
        PostPlaybackStatus("PLAYBACK_STOPPED", generation, "Stopped");

        _statsTimer?.Stop();
        await StopMediaOffUiThreadAsync();

        if (_torrentEngine != null)
        {
            await _torrentEngine.StopCurrentAsync();
        }

        // Restore solid WebView2 background and hide VideoView for smooth browsing
        WebUI.DefaultBackgroundColor = System.Drawing.Color.FromArgb(255, 9, 11, 16);
        VideoPlayerView.Visibility = Visibility.Collapsed;
    }

    // Top-level pages Pearl may navigate to: the dev server, the loopback server (whichever port it got), or the
    // virtual-host fallback. Whole origins are compared, so a lookalike host or port prefix does not pass.
    private bool IsAppUrl(string url)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out var uri)) return false;
        string origin = uri.GetLeftPart(UriPartial.Authority);
        return origin == "http://127.0.0.1:5173" || origin == "https://pearl.local" || origin == _localServer?.Origin;
    }

    private async void MainWindow_Closed(object? sender, EventArgs e)
    {
        DetachFullscreenSync();
        BeginPlaybackGeneration(out _);
        _localServer?.Dispose();
        _localServer = null;

        try
        {
            _vidlinkListenerCts?.Cancel();
            _vidlinkListener?.Stop();
            _vidlinkListener?.Close();
            if (_vidlinkListenerTask != null)
            {
                await _vidlinkListenerTask;
            }
        }
        catch { }
        finally
        {
            _vidlinkListenerCts?.Dispose();
            _vidlinkListener = null;
            _vidlinkListenerCts = null;
            _vidlinkListenerTask = null;
        }

        _statsTimer?.Stop();
        _mediaPlayer?.Dispose();
        _libVLC?.Dispose();
        _sniffer.Dispose();
        if (_torrentEngine != null)
        {
            await _torrentEngine.DisposeAsync();
        }
    }
}

/// <summary>
/// Rules for the Ad &amp; Tracker Shield. <see cref="Classify"/> returns "Ad" / "Tracker" only for third-party requests that
/// match the curated lists AND are not allow-listed; null means "let it through". Allow-listing always wins.
/// </summary>
internal static class AdShield
{
    // Never blocked: the app itself.
    private static readonly HashSet<string> FirstPartyHosts = new(StringComparer.OrdinalIgnoreCase)
    {
        "pearl.local", "localhost", "127.0.0.1", "[::1]", "::1"
    };

    // Never blocked: embed players (vidlink.* / vidsrc.* are matched by label below) and metadata APIs.
    private static readonly HashSet<string> AllowedDomains = new(StringComparer.OrdinalIgnoreCase)
    {
        "vidrift.net", "vidrift.in",
        "themoviedb.org", "tmdb.org", "anilist.co", "tvmaze.com"
    };

    private static readonly string[] AllowedHostLabelPrefixes = { "vidlink", "vidsrc" };

    // Blocker bypass allowlist. Easy to extend: add another VidSrc helper/CDN domain here if one still gets blocked.
    // Matches the host itself or any subdomain (host == "vidsrc.sh" || host.EndsWith(".vidsrc.sh")).
    private static readonly string[] BlockerAllowlistHosts = { "vidsrc.sh", "autoembed.me" };

    // Sites embeds have no reason to frame. Subdomains match too. Add to this list as [FrameNavBlocked] testing
    // turns up more; player and CDN hosts must stay off it.
    private static readonly HashSet<string> HijackDomains = new(StringComparer.OrdinalIgnoreCase)
    {
        "steampowered.com", "steamcommunity.com", "opera.com"
    };

    public static bool IsFrameHijack(Uri uri)
    {
        string host = uri.Host.ToLowerInvariant();
        return MatchesDomainSet(host, HijackDomains) || IsAdHost(host) ||
               MatchesDomainSet(host, TrackerDomains);
    }

    public static bool IsBlockerAllowlisted(string? host)
    {
        if (string.IsNullOrEmpty(host)) return false;
        foreach (var allowed in BlockerAllowlistHosts)
        {
            if (host == allowed || host.EndsWith("." + allowed, StringComparison.Ordinal)) return true;
        }
        return false;
    }

    // Never blocked: media and caption assets, whatever host serves them.
    private static readonly string[] MediaExtensions =
    {
        ".m3u8", ".ts", ".m4s", ".mp4", ".webm", ".mpd", ".vtt", ".srt", ".key"
    };

    // Ad networks, popunder / push-ad scripts. A host matches when it equals an entry or is a subdomain of it.
    private static readonly HashSet<string> AdDomains = new(StringComparer.OrdinalIgnoreCase)
    {
        // Seen as popups from VidNest
        "accurseionizes.qpon", "rabbledtimbery.qpon", "coldlyfeints.click", "hai8g.com",
        "doubleclick.net", "googlesyndication.com", "googleadservices.com", "adservice.google.com", "2mdn.net",
        "adnxs.com", "pubmatic.com", "rubiconproject.com", "openx.net", "adsrvr.org", "casalemedia.com",
        "smartadserver.com", "amazon-adsystem.com", "adform.net", "criteo.com", "criteo.net",
        "taboola.com", "outbrain.com", "mgid.com", "adskeeper.com", "revcontent.com",
        "popads.net", "popcash.net", "popmyads.com", "propellerads.com", "propellerclick.com", "propu.sh",
        "adsterra.com", "highperformanceformat.com", "exoclick.com", "exosrv.com", "exdynsrv.com", "realsrv.com",
        "juicyads.com", "trafficjunky.net", "trafficstars.com", "ero-advertising.com", "adtng.com",
        "clickadu.com", "hilltopads.net", "hilltopads.com", "adcash.com", "a-ads.com",
        "ad-maven.com", "admaven.com", "onclickads.net", "onclkds.com", "oclasrv.com", "onclasrv.com",
        "tsyndicate.com", "monetag.com", "alwingulla.com", "bidvertiser.com", "yllix.com", "richads.com",
        "adspyglass.com", "adsafeprotected.com", "moatads.com"
    };

    // Analytics / tracking / session-replay beacons.
    private static readonly HashSet<string> TrackerDomains = new(StringComparer.OrdinalIgnoreCase)
    {
        "google-analytics.com", "analytics.google.com", "googletagmanager.com",
        "facebook.net", "analytics.tiktok.com", "ads-twitter.com", "analytics.twitter.com",
        "px.ads.linkedin.com", "snap.licdn.com", "bat.bing.com", "clarity.ms",
        "hotjar.com", "hotjar.io", "fullstory.com", "mouseflow.com", "crazyegg.com", "heapanalytics.com",
        "mixpanel.com", "amplitude.com", "segment.io", "segment.com",
        "scorecardresearch.com", "quantserve.com", "quantcount.com", "chartbeat.com", "chartbeat.net",
        "mc.yandex.ru", "mc.yandex.com", "metrika.yandex.ru", "top-fwz1.mail.ru", "top.mail.ru", "counter.yadro.ru",
        "statcounter.com", "histats.com", "cloudflareinsights.com",
        "adobedtm.com", "omtrdc.net", "demdex.net", "bluekai.com", "krxd.net", "everesttech.net"
    };

    /// <summary>"Ad" | "Tracker" when the request must be blocked, otherwise null.</summary>
    public static string? Classify(Uri uri, CoreWebView2WebResourceContext context, string? activeEmbedHost, string? activeEmbedDomain)
    {
        // Only real network requests. data:, blob:, about:, ws: etc. are never ours to block.
        if (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps) return null;

        string host = uri.Host.ToLowerInvariant();
        if (host.Length == 0 || FirstPartyHosts.Contains(host)) return null;

        // Media / captions always pass.
        if (context == CoreWebView2WebResourceContext.Media || context == CoreWebView2WebResourceContext.TextTrack) return null;
        string path = uri.AbsolutePath;
        foreach (var ext in MediaExtensions)
        {
            if (path.EndsWith(ext, StringComparison.OrdinalIgnoreCase)) return null;
        }

        // Allowlisted host, or any request made while an allowlisted embed is the active source: never blocked.
        if (IsBlockerAllowlisted(host) || IsBlockerAllowlisted(activeEmbedHost))
        {
            if (MatchesDomainSet(host, AdDomains) || MatchesDomainSet(host, TrackerDomains))
                MainWindow.LogShield($"allowlisted (would have blocked): {uri} | embed={activeEmbedHost}");
            return null;
        }

        if (IsAllowedHost(host, activeEmbedHost, activeEmbedDomain)) return null;

        if (IsAdHost(host)) return "Ad";
        if (MatchesDomainSet(host, TrackerDomains)) return "Tracker";
        return null;
    }

    /// <summary>True when an iframe may navigate to <paramref name="uri"/>: Pearl's own hosts, about:/blob:/data:, or an allow-listed embed host.</summary>
    public static bool IsAllowedFrameNavigation(Uri uri, string? activeEmbedHost, string? activeEmbedDomain)
    {
        if (uri.Scheme == "about" || uri.Scheme == "blob" || uri.Scheme == "data") return true;
        if (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps) return false;

        string host = uri.Host.ToLowerInvariant();
        if (FirstPartyHosts.Contains(host)) return true;

        if (IsBlockerAllowlisted(host) || IsBlockerAllowlisted(activeEmbedHost))
        {
            if (!IsAllowedHost(host, activeEmbedHost, activeEmbedDomain))
                MainWindow.LogShield($"allowlisted frame navigation: {uri} | embed={activeEmbedHost}");
            return true;
        }

        return IsAllowedHost(host, activeEmbedHost, activeEmbedDomain);
    }

    public static bool LooksLikeScript(Uri uri) =>
        uri.AbsolutePath.EndsWith(".js", StringComparison.OrdinalIgnoreCase) ||
        uri.AbsolutePath.EndsWith(".mjs", StringComparison.OrdinalIgnoreCase);

    public static CoreWebView2WebResourceResponse CreateBlockedResponse(CoreWebView2Environment env, bool isScript)
    {
        // The stream is owned by WebView2 after this call; do not dispose it.
        var empty = new MemoryStream(Array.Empty<byte>());
        return isScript
            ? env.CreateWebResourceResponse(empty, 200, "OK",
                "Content-Type: application/javascript\r\nAccess-Control-Allow-Origin: *\r\nCache-Control: no-store")
            : env.CreateWebResourceResponse(empty, 204, "No Content",
                "Access-Control-Allow-Origin: *\r\nCache-Control: no-store");
    }

    private static bool IsAllowedHost(string host, string? activeEmbedHost, string? activeEmbedDomain)
    {
        if (MatchesDomainSet(host, AllowedDomains)) return true;

        // vidlink.* / vidsrc.* : any non-TLD label that starts with the player name (vidlink.pro, vidsrc.to,
        // vidsrc-embed.ru, embed.vidsrc.xyz ...).
        var labels = host.Split('.');
        for (int i = 0; i < labels.Length - 1; i++)
        {
            foreach (var prefix in AllowedHostLabelPrefixes)
            {
                if (labels[i].StartsWith(prefix, StringComparison.Ordinal)) return true;
            }
        }

        // The embed that is playing right now (covers custom sources) and its sibling subdomains / CDNs.
        if (!string.IsNullOrEmpty(activeEmbedHost) && host == activeEmbedHost) return true;
        if (!string.IsNullOrEmpty(activeEmbedDomain) &&
            (host == activeEmbedDomain || host.EndsWith("." + activeEmbedDomain, StringComparison.Ordinal)))
        {
            return true;
        }

        return false;
    }

    // True when the host, or any parent domain of it (never the bare TLD), is in the set.
    // The ad network behind VidNest's popups keeps making up new .qpon names.
    private static bool IsAdHost(string host) =>
        host.EndsWith(".qpon", StringComparison.Ordinal) || MatchesDomainSet(host, AdDomains);

    private static bool MatchesDomainSet(string host, HashSet<string> set)
    {
        int start = 0;
        while (true)
        {
            if (set.Contains(start == 0 ? host : host.Substring(start))) return true;

            int dot = host.IndexOf('.', start);
            if (dot < 0) return false;
            start = dot + 1;
            if (host.IndexOf('.', start) < 0) return false; // only the TLD is left
        }
    }

    // Approximation of eTLD+1 without a public-suffix list: last two labels, or last three for the common
    // two-letter-TLD second levels (example.co.uk).
    public static string RegistrableDomain(string host)
    {
        if (System.Net.IPAddress.TryParse(host.Trim('[', ']'), out _)) return host;

        var labels = host.Split('.');
        if (labels.Length <= 2) return host;

        string tld = labels[^1];
        string second = labels[^2];
        bool multiPartSuffix = tld.Length == 2 &&
            (second is "co" or "com" or "org" or "net" or "gov" or "edu" or "ac" or "or" or "ne" or "go");

        int take = multiPartSuffix && labels.Length >= 3 ? 3 : 2;
        return string.Join('.', labels.Skip(labels.Length - take));
    }
}