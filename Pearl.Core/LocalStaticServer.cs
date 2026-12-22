using System;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Threading;
using System.Threading.Tasks;

namespace Pearl.Core;

/// <summary>Read-only static file server for the packaged web UI, reachable from this machine only.</summary>
internal sealed class LocalStaticServer : IDisposable
{
    // Pinned so the page origin, and with it localStorage, stays the same across launches.
    private const int PreferredPort = 41937;

    private readonly string _root; // full path, with trailing separator
    private readonly HttpListener _listener;
    private readonly string _authority;
    private readonly Action<string> _log;
    private readonly CancellationTokenSource _cts = new();
    private readonly CancellationToken _ct;
    private bool _disposed;

    public string Origin { get; }
    public string BaseUrl => Origin + "/";

    /// <summary>Throws when neither the pinned port nor a free one can be bound.</summary>
    public LocalStaticServer(string wwwrootPath, Action<string> log)
    {
        _root = Path.TrimEndingDirectorySeparator(Path.GetFullPath(wwwrootPath)) + Path.DirectorySeparatorChar;
        _log = log;
        _ct = _cts.Token;

        int port = PreferredPort;
        try
        {
            _listener = Bind(port);
        }
        catch (HttpListenerException ex)
        {
            port = FindFreePort();
            log($"port {PreferredPort} unavailable ({ex.Message}); using {port}. Saved localStorage is not visible on this port.");
            _listener = Bind(port);
        }

        _authority = $"127.0.0.1:{port}";
        Origin = $"http://{_authority}";
        _ = Task.Run(AcceptLoopAsync);
    }

    private static HttpListener Bind(int port)
    {
        var listener = new HttpListener();
        try
        {
            listener.Prefixes.Add($"http://127.0.0.1:{port}/");
            listener.Start();
            return listener;
        }
        catch
        {
            listener.Close();
            throw;
        }
    }

    private static int FindFreePort()
    {
        var probe = new TcpListener(IPAddress.Loopback, 0);
        probe.Start();
        try { return ((IPEndPoint)probe.LocalEndpoint).Port; }
        finally { probe.Stop(); }
    }

    private async Task AcceptLoopAsync()
    {
        while (!_ct.IsCancellationRequested)
        {
            HttpListenerContext ctx;
            try
            {
                ctx = await _listener.GetContextAsync().ConfigureAwait(false);
            }
            catch (Exception ex)
            {
                if (_ct.IsCancellationRequested || !_listener.IsListening) break; // normal shutdown
                _log($"accept failed: {ex.Message}");
                continue;
            }

            _ = HandleAsync(ctx);
        }
    }

    private async Task HandleAsync(HttpListenerContext ctx)
    {
        try
        {
            var req = ctx.Request;
            var res = ctx.Response;
            bool head = req.HttpMethod == "HEAD";

            if (!req.IsLocal || req.UserHostName != _authority)
            {
                res.StatusCode = 403;
            }
            else if (req.HttpMethod != "GET" && !head)
            {
                res.StatusCode = 405;
            }
            else if (Resolve(req.Url!.AbsolutePath) is not { } file)
            {
                res.StatusCode = 404;
            }
            else
            {
                using var fs = File.OpenRead(file);
                res.ContentType = MimeType(file);
                res.Headers["Cache-Control"] = "no-cache";
                res.ContentLength64 = fs.Length;
                if (!head) await fs.CopyToAsync(res.OutputStream, _ct).ConfigureAwait(false);
            }

            res.Close();
        }
        catch
        {
            // Cancelled request or shutdown: drop the connection.
            try { ctx.Response.Abort(); } catch { }
        }
    }

    /// <summary>File to serve for a URL path, or null for a 404.</summary>
    private string? Resolve(string urlPath)
    {
        string relative = Uri.UnescapeDataString(urlPath).TrimStart('/', '\\');
        string full = Path.GetFullPath(Path.Combine(_root, relative));
        if (!full.StartsWith(_root, StringComparison.OrdinalIgnoreCase)) return null; // traversal
        if (File.Exists(full)) return full;

        // SPA fallback for routes only. A missing asset stays a 404 instead of being answered with HTML.
        return Path.HasExtension(relative) ? null : Path.Combine(_root, "index.html");
    }

    private static string MimeType(string file) => Path.GetExtension(file).ToLowerInvariant() switch
    {
        ".html" => "text/html; charset=utf-8",
        ".js" or ".mjs" => "text/javascript; charset=utf-8",
        ".css" => "text/css; charset=utf-8",
        ".json" => "application/json; charset=utf-8",
        ".svg" => "image/svg+xml",
        ".png" => "image/png",
        ".jpg" or ".jpeg" => "image/jpeg",
        ".webp" => "image/webp",
        ".ico" => "image/x-icon",
        ".woff2" => "font/woff2",
        ".wasm" => "application/wasm",
        _ => "application/octet-stream"
    };

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        _cts.Cancel();
        try { _listener.Close(); } catch { }
        _cts.Dispose();
    }
}