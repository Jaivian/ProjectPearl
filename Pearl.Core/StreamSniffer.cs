using System;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;

namespace Pearl.Core;

public record SniffedStream(string MediaUrl, string Referer);

public class StreamSniffer : IDisposable
{
    private readonly WebView2 _probe = new() { Width = 1, Height = 1, Visibility = System.Windows.Visibility.Hidden };
    private TaskCompletionSource<SniffedStream>? _tcs;
    private string _currentPageUrl = "";
    private bool _initialized;

    public async Task<SniffedStream> ExtractAsync(string embedUrl, CancellationToken ct = default)
    {
        if (!_initialized)
        {
            // Without an explicit folder WebView2 puts its profile next to Pearl.exe, inside {app}.
            string profile = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "Pearl",
                "SnifferProfile");
            var env = await CoreWebView2Environment.CreateAsync(userDataFolder: profile);
            await _probe.EnsureCoreWebView2Async(env);
            _probe.CoreWebView2.IsMuted = true;
            _probe.CoreWebView2.NewWindowRequested += (_, e) => e.Handled = true; // Block all popups
            _probe.CoreWebView2.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All);
            _probe.CoreWebView2.WebResourceRequested += OnResourceRequested;
            _initialized = true;
        }

        _tcs?.TrySetCanceled();
        _tcs = new TaskCompletionSource<SniffedStream>();
        _currentPageUrl = embedUrl;

        using var reg = ct.Register(() => _tcs.TrySetCanceled());
        _probe.Source = new Uri(embedUrl);

        var result = await _tcs.Task;
        _probe.Source = new Uri("about:blank"); // Stop background page once stream is caught
        return result;
    }

    private void OnResourceRequested(object? sender, CoreWebView2WebResourceRequestedEventArgs e)
    {
        var uri = e.Request.Uri;
        if (uri.Contains(".m3u8", StringComparison.OrdinalIgnoreCase) ||
            uri.Contains(".mp4", StringComparison.OrdinalIgnoreCase))
        {
            var referer = e.Request.Headers.Contains("Referer")
                ? e.Request.Headers.GetHeader("Referer")
                : _currentPageUrl;

            _tcs?.TrySetResult(new SniffedStream(uri, referer));
        }
    }

    public void Dispose() => _probe.Dispose();
}