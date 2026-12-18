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
    private static readonly HttpClient _vidlinkHttp = new();

    private HttpListener? _vidlinkListener;
    private CancellationTokenSource? _vidlinkListenerCts;
    private Task? _vidlinkListenerTask;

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

    private void SetFullscreen(bool on)
    {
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
                if (WebUI.CoreWebView2?.ContainsFullScreenElement == true)
                {
                    _ = WebUI.CoreWebView2.ExecuteScriptAsync("document.fullscreenElement && document.exitFullscreen()");
                }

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
            }
        }

        var json = JsonSerializer.Serialize(new
        {
            type = "FULLSCREEN_STATE",
            isFullscreen = _isFullscreen
        });
        WebUI.CoreWebView2?.PostWebMessageAsJson(json);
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

        // While fullscreen, stay above the taskbar only while Pearl is the active window, so Alt+Tab, other apps and
        // message boxes still show on top of it.
        Activated += (_, _) => { if (_isFullscreen) Topmost = true; };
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
            userDataFolder: userDataFolder
        );
        await WebUI.EnsureCoreWebView2Async(env);
        TorrentEngine.LogPerf($"[PERF] WebView2 ready at {bootSw.ElapsedMilliseconds}ms");

        WebUI.CoreWebView2.IsDocumentPlayingAudioChanged += (_, _) =>
        WebUI.CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(new
        {
            type = "AUDIO_STATE",
            playing = WebUI.CoreWebView2.IsDocumentPlayingAudio
        }));

        WebUI.CoreWebView2.Profile.PreferredTrackingPreventionLevel = CoreWebView2TrackingPreventionLevel.None;

        WebUI.CoreWebView2.NewWindowRequested += (_, args) => args.Handled = true;
        WebUI.CoreWebView2.NavigationStarting += (_, args) =>
        {
            if (!args.Uri.StartsWith("http://127.0.0.1:5173") && !args.Uri.StartsWith("https://pearl.local"))
            {
                args.Cancel = true;
            }
        };

        WebUI.CoreWebView2.WebMessageReceived += WebUI_WebMessageReceived;

        // Element fullscreen (an iframe's own fullscreen button, <video>.requestFullscreen(), Vidrift without fs=parent...)
        // only fills the WebView2 control. Make the whole window follow it so it covers the taskbar too.
        WebUI.CoreWebView2.ContainsFullScreenElementChanged += (_, _) =>
        {
            bool element = WebUI.CoreWebView2.ContainsFullScreenElement;
            if (element && !_isFullscreen)
            {
                _elementDrivenFullscreen = true;
                SetFullscreen(true);
            }
            else if (!element && _elementDrivenFullscreen)
            {
                SetFullscreen(false);
            }
        };
        WebUI.CoreWebView2.IsDocumentPlayingAudioChanged += (_, _) => PostAudioState();

        // Extract wwwroot off the UI thread so cold starts don't stall rendering
        string wwwrootPath = await Task.Run(EnsureWwwrootExtracted);
        if (File.Exists(Path.Combine(wwwrootPath, "index.html")))
        {
            WebUI.CoreWebView2.SetVirtualHostNameToFolderMapping(
                "pearl.local",
                wwwrootPath,
                CoreWebView2HostResourceAccessKind.Allow
            );
            WebUI.Source = new Uri("https://pearl.local/index.html");
        }
        else
        {
            WebUI.Source = new Uri("http://127.0.0.1:5173");
        }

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

                    // Queue immediately off the UI thread so clicking a torrent never freezes WebView2
                    _activePlayTask = QueuePlaybackAsync(uriList, season, episode);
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
        int episode)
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

    private async void MainWindow_Closed(object? sender, EventArgs e)
    {
        BeginPlaybackGeneration(out _);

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