using System;
using System.IO;
using System.Text.Json;
using System.Threading;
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
    private System.Threading.Tasks.Task _activePlayTask = System.Threading.Tasks.Task.CompletedTask;

     private bool _isFullscreen;
    private WindowState _prevWindowState = WindowState.Normal;
    private WindowStyle _prevWindowStyle = WindowStyle.SingleBorderWindow;

    private int _currentVolume = 100;

    
    private readonly StreamSniffer _sniffer = new();
    private static readonly System.Net.Http.HttpClient _http = new()
    {
        Timeout = TimeSpan.FromSeconds(5)
    };

    [System.Runtime.InteropServices.DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

    private void ApplyDarkTitleBar()
    {
        var hwnd = new System.Windows.Interop.WindowInteropHelper(this).Handle;
        if (hwnd == IntPtr.Zero) return;

        // Enable Windows 10/11 Dark Mode title bar (turns white text/buttons light)
        int useDarkMode = 1;
        DwmSetWindowAttribute(hwnd, 20, ref useDarkMode, sizeof(int));

        // Windows 11: Set exact title bar caption color (0x00BBGGRR -> pure black or #0B0D14)
        int captionColor = 0x001D1614;
        DwmSetWindowAttribute(hwnd, 35, ref captionColor, sizeof(int));
    }
     private void ToggleFullscreen()
    {
        if (!_isFullscreen)
        {
            _prevWindowState = WindowState;
            _prevWindowStyle = WindowStyle;

            WindowStyle = WindowStyle.None;
            ResizeMode = ResizeMode.NoResize;
            WindowState = WindowState.Maximized;
            _isFullscreen = true;
        }
        else
        {
            WindowStyle = _prevWindowStyle;
            ResizeMode = ResizeMode.CanResize;
            WindowState = _prevWindowState;
            _isFullscreen = false;
        }

        var json = JsonSerializer.Serialize(new
        {
            type = "FULLSCREEN_STATE",
            isFullscreen = _isFullscreen
        });
        WebUI.CoreWebView2?.PostWebMessageAsJson(json);
    }

    public MainWindow()
    {
        InitializeComponent();
        Loaded += MainWindow_Loaded;
        Closed += MainWindow_Closed;
    }

    private async void MainWindow_Loaded(object sender, RoutedEventArgs e)
    {
        ApplyDarkTitleBar();

        try
        {
            await WebUI.EnsureCoreWebView2Async();
            WebUI.CoreWebView2.NewWindowRequested += (_, args) => args.Handled = true;
            WebUI.CoreWebView2.NavigationStarting += (_, args) =>
            {
                if (!args.Uri.StartsWith("http://127.0.0.1:5173") && !args.Uri.StartsWith("https://pearl.local"))
                {
                    args.Cancel = true;
                }
            };
            
            WebUI.CoreWebView2.WebMessageReceived += WebUI_WebMessageReceived;

            string wwwrootPath = Path.Combine(AppContext.BaseDirectory, "wwwroot");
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


            LibVLCSharp.Shared.Core.Initialize();
           _libVLC = new LibVLC(
                "--http-user-agent=Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
                "--network-caching=500",
                "--http-reconnect",
                "--avcodec-threads=0",
                "--aout=directsound"
            );


            _mediaPlayer = new MediaPlayer(_libVLC);
            VideoPlayerView.MediaPlayer = _mediaPlayer;

            _torrentEngine = new TorrentEngine();
            _torrentEngine.StatsUpdated += (speed, peers, progress) =>
            {
                Dispatcher.Invoke(() =>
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

            _mediaPlayer.Playing += (_, _) =>
            {
                _mediaPlayer.Mute = _currentVolume == 0;
                _mediaPlayer.Volume = _currentVolume;
                Dispatcher.Invoke(() =>
                {
                    var audioTracks = System.Linq.Enumerable.Select(_mediaPlayer.AudioTrackDescription, t => new { id = t.Id, name = t.Name });
                    var subTracks = System.Linq.Enumerable.Select(_mediaPlayer.SpuDescription, t => new { id = t.Id, name = t.Name });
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
                Dispatcher.Invoke(() => MessageBox.Show("LibVLC could not open that stream URL.", "Stream Error"));
            };

        }
        catch (Exception ex)
        {
            MessageBox.Show(ex.ToString(), "Pearl Startup Error");
        }
    }

    private async void WebUI_WebMessageReceived(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        var raw = e.TryGetWebMessageAsString();
        if (string.IsNullOrWhiteSpace(raw)) return;

        using var doc = JsonDocument.Parse(raw);
        var root = doc.RootElement;
        var action = root.GetProperty("action").GetString();

        switch (action)
        {
             case "PLAY_STREAM":
                _playCts?.Cancel();
                try { await _activePlayTask; } catch { }

                int season = root.TryGetProperty("season", out var sProp) && sProp.ValueKind == JsonValueKind.Number
                    ? sProp.GetInt32()
                    : 1;
                int episode = root.TryGetProperty("episode", out var eProp) && eProp.ValueKind == JsonValueKind.Number
                    ? eProp.GetInt32()
                    : 1;

                if (root.TryGetProperty("uris", out var urisProp) && urisProp.ValueKind == JsonValueKind.Array)
                {
                    var uriList = System.Linq.Enumerable.ToList(
                        System.Linq.Enumerable.Where(
                            System.Linq.Enumerable.Select(urisProp.EnumerateArray(), x => x.GetString() ?? ""),
                            s => !string.IsNullOrWhiteSpace(s)
                        )
                    );
                    _activePlayTask = StartPlaybackAsync(uriList, season, episode);
                }
                else
                {
                    var uri = root.GetProperty("uri").GetString() ?? "";
                    _activePlayTask = StartPlaybackAsync(new[] { uri }, season, episode);
                }
                await _activePlayTask;
                break;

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
                _ = System.Threading.Tasks.Task.Run(async () =>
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
                _ = System.Threading.Tasks.Task.Run(async () =>
                {
                    try
                    {
                        using var content = new System.Net.Http.StringContent(postBody, System.Text.Encoding.UTF8, "application/json");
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
        }
    }

        private async System.Threading.Tasks.Task StartPlaybackAsync(
        System.Collections.Generic.IReadOnlyList<string> uris,
        int season = 1,
        int episode = 1)
    {
        if (_libVLC == null || _mediaPlayer == null || _torrentEngine == null || uris.Count == 0) return;

        _playCts?.Cancel();
        _playCts = new CancellationTokenSource();

        _mediaPlayer.Stop();
        _currentMedia?.Dispose();
        _currentMedia = null;

        VideoPlayerView.Visibility = Visibility.Visible;
        WebUI.DefaultBackgroundColor = System.Drawing.Color.Transparent;
        _statsTimer?.Start();

        try
        {
            string primaryUri = uris[0];

            if (uris.Count > 1 && primaryUri.StartsWith("magnet:?", StringComparison.OrdinalIgnoreCase))
            {
                Stream stream = await _torrentEngine.StartBestMagnetStreamAsync(uris, season, episode, _playCts.Token);
                _currentMedia = new Media(_libVLC, new StreamMediaInput(stream));
            }
            else if (primaryUri.StartsWith("magnet:?", StringComparison.OrdinalIgnoreCase))
            {
                Stream stream = await _torrentEngine.StartMagnetStreamAsync(primaryUri, season, episode, _playCts.Token);
                _currentMedia = new Media(_libVLC, new StreamMediaInput(stream));
            }
            else if (primaryUri.Contains(".m3u8", StringComparison.OrdinalIgnoreCase) || primaryUri.Contains(".mp4", StringComparison.OrdinalIgnoreCase))
            {
                _currentMedia = new Media(_libVLC, new Uri(primaryUri));
            }
            else
            {
                var sniffed = await _sniffer.ExtractAsync(primaryUri, _playCts.Token);
                _currentMedia = new Media(_libVLC, new Uri(sniffed.MediaUrl));
                if (!string.IsNullOrEmpty(sniffed.Referer))
                {
                    _currentMedia.AddOption($":http-referrer={sniffed.Referer}");
                }
            }

            _mediaPlayer.Play(_currentMedia);
        }
        catch (OperationCanceledException) { }
        catch (Exception ex)
        {
            MessageBox.Show(ex.Message, "Playback Error");
        }
    }


    private async System.Threading.Tasks.Task StopPlaybackAsync()
    {
        _playCts?.Cancel();
        _statsTimer?.Stop();
        _mediaPlayer?.Stop();
        _currentMedia?.Dispose();
        _currentMedia = null;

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
