using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using MonoTorrent;
using MonoTorrent.Client;

namespace Pearl.Core;

public class TorrentEngine : IAsyncDisposable
{
    // ---- tuning ----
    private const int MaxRaceCandidates = 3;
    private static readonly TimeSpan RaceTimeout = TimeSpan.FromSeconds(30);
    private static readonly TimeSpan MetadataTimeout = TimeSpan.FromSeconds(45);
    // Keep prebuffering off: cancelling a prebuffering CreateStreamAsync can leave a
    // half-registered stream inside MonoTorrent's StreamProvider (see OpenVideoStreamAsync).
    private const bool PrebufferStream = false;

    // Stop the torrent (no more uploading) as soon as the selected video is fully downloaded.
    private const bool StopSeedingWhenComplete = true;
    private bool _seedingStopped;

    private readonly ClientEngine _engine;
    private readonly string _cacheDir;
    private readonly SemaphoreSlim _startLock = new(1, 1);

    private TorrentManager? _activeManager;
    private Stream? _activeVideoStream;
    private string? _activeInfoHash;

    // Full announce URLs only. Dead or malformed trackers just burn timeouts.
    private static readonly string[] FallbackTrackers =
    {
        "udp://tracker.opentrackr.org:1337/announce",
        "udp://open.stealth.si:80/announce",
        "udp://tracker.torrent.eu.org:451/announce",
        "udp://exodus.desync.com:6969/announce",
        "udp://tracker.openbittorrent.com:6969/announce",
        "http://tracker.opentrackr.org:1337/announce",
        "udp://explodie.org:6969/announce",
        "udp://tracker.dler.org:6969/announce"
    };

    private sealed record Contender(TorrentManager Manager, string Hash);

    public event Action<string, int, double>? StatsUpdated;

    public TorrentEngine()
    {
        _cacheDir = Path.Combine(Path.GetTempPath(), "PearlCache");
        Directory.CreateDirectory(_cacheDir);

        var settings = new EngineSettingsBuilder
        {
            MaximumConnections = 150,
            MaximumHalfOpenConnections = 25,
            CacheDirectory = _cacheDir,
            DhtEndPoint = new System.Net.IPEndPoint(System.Net.IPAddress.Any, 0),
            AllowPortForwarding = true,
            AutoSaveLoadDhtCache = true,
            AutoSaveLoadMagnetLinkMetadata = true
        }.ToSettings();

        _engine = new ClientEngine(settings);
    }

    // ------------------------------------------------------------------
    // Public API
    // ------------------------------------------------------------------

    /// <param name="fileIndex">
    /// Index of the episode inside the torrent (Torrentio's "fileIdx"). Required for season packs
    /// and anime batches; when null the largest video file is used.
    /// </param>
    public async Task<Stream> StartMagnetStreamAsync(
        string magnetUri, int? fileIndex = null, CancellationToken ct = default)
    {
        await _startLock.WaitAsync(ct);
        try
        {
            var (boosted, infoHash) = BuildBoostedMagnet(magnetUri);

            if (_activeManager != null && _activeInfoHash == infoHash)
            {
                // Same torrent: keep it running and just reopen the stream.
                if (_activeVideoStream != null)
                {
                    await _activeVideoStream.DisposeAsync();
                    _activeVideoStream = null;
                }
            }
            else
            {
                await StopCurrentAsync();

                _activeManager = await _engine.AddStreamingAsync(boosted, _cacheDir, NewTorrentSettings(150));
                _activeInfoHash = infoHash;
                await _activeManager.StartAsync(); // StartAsync already announces to trackers and DHT
            }

            await EnsureMetadataAsync(_activeManager, ct);
            return await OpenVideoStreamAsync(_activeManager, fileIndex, ct);
        }
        finally
        {
            _startLock.Release();
        }
    }

    /// <summary>
    /// Races up to three magnets and streams whichever one is actually receiving data first.
    /// </summary>
    public async Task<Stream> StartBestMagnetStreamAsync(
        IEnumerable<string> magnetUris, int? fileIndex = null, CancellationToken ct = default)
    {
        var candidates = magnetUris
            .Where(u => u.StartsWith("magnet:?", StringComparison.OrdinalIgnoreCase))
            .Distinct()
            .Take(MaxRaceCandidates)
            .ToList();

        if (candidates.Count == 0)
            throw new ArgumentException(
                "No magnet links supplied. Direct (debrid) HTTP URLs don't need the torrent engine - " +
                "play them straight in the player.", nameof(magnetUris));

        if (candidates.Count == 1)
            return await StartMagnetStreamAsync(candidates[0], fileIndex, ct);

        await _startLock.WaitAsync(ct);
        try
        {
            await StopCurrentAsync();

            using var raceCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            raceCts.CancelAfter(RaceTimeout);

            // Split the connection budget so the contenders don't starve each other.
            int perTorrentConnections = Math.Max(30, 150 / candidates.Count);
            var contenders = new List<Contender>();

            try
            {
                foreach (var uri in candidates)
                {
                    var (boosted, hash) = BuildBoostedMagnet(uri);
                    var manager = await _engine.AddStreamingAsync(
                        boosted, _cacheDir, NewTorrentSettings(perTorrentConnections));
                    await manager.StartAsync();
                    contenders.Add(new Contender(manager, hash));
                }

                // First contender with metadata AND bytes flowing wins. Failures and timeouts don't.
                var pending = contenders
                    .Select(c => WarmUpAsync(c, raceCts.Token))
                    .ToList();

                Contender? winner = null;
                while (pending.Count > 0 && winner is null)
                {
                    var finished = await Task.WhenAny(pending);
                    pending.Remove(finished);
                    var (contender, ok) = await finished;
                    if (ok) winner = contender;
                }

                ct.ThrowIfCancellationRequested();

                // Nobody had bytes flowing in time: fall back to any torrent that at least has metadata.
                winner ??= contenders.FirstOrDefault(c => c.Manager.HasMetadata);

                if (winner is null)
                    throw new TimeoutException(
                        "None of the torrents found peers in time. Try another release.");

                raceCts.Cancel(); // stops the remaining warm-ups

                // Clean up the losers in the background so playback isn't delayed by tracker "stopped" announces.
                var losers = contenders.Where(c => c.Manager != winner.Manager).ToList();
                _ = Task.Run(() => RemoveManagersAsync(losers.Select(l => l.Manager)));

                _activeManager = winner.Manager;
                _activeInfoHash = winner.Hash;
            }
            catch
            {
                // Something failed or was cancelled before we picked a winner: don't leak the managers.
                if (_activeManager == null)
                    _ = Task.Run(() => RemoveManagersAsync(contenders.Select(c => c.Manager)));
                throw;
            }

            await EnsureMetadataAsync(_activeManager, ct);
            return await OpenVideoStreamAsync(_activeManager, fileIndex, ct);
        }
        finally
        {
            _startLock.Release();
        }
    }

    public void PollStats()
    {
        var manager = _activeManager;
        if (manager == null) return;

        // PartialProgress only counts files that aren't DoNotDownload, i.e. the video we chose.
        if (StopSeedingWhenComplete && !_seedingStopped && manager.HasMetadata && manager.PartialProgress >= 100)
        {
            _seedingStopped = true;
            _ = StopSeedingAsync(manager);
        }

        double mbPerSec = manager.Monitor.DownloadRate / (1024.0 * 1024.0);
        string speedText = $"{mbPerSec:F1} MB/s ({manager.State})";
        int peers = manager.Peers.Available;
        double progress = Math.Round(manager.Progress, 1);

        StatsUpdated?.Invoke(speedText, peers, progress);
    }

    public async Task StopCurrentAsync()
    {
        if (_activeVideoStream != null)
        {
            await _activeVideoStream.DisposeAsync();
            _activeVideoStream = null;
        }

        if (_activeManager != null)
        {
            var manager = _activeManager;
            _activeManager = null;
            _activeInfoHash = null;
            _seedingStopped = false;

            await manager.StopAsync();
            await _engine.RemoveAsync(manager, RemoveMode.CacheDataAndDownloadedData);
        }
    }

    public async ValueTask DisposeAsync()
    {
        await StopCurrentAsync();
        _engine.Dispose();
        _startLock.Dispose();
    }

    // ------------------------------------------------------------------
    // Internals
    // ------------------------------------------------------------------

    private static TorrentSettings NewTorrentSettings(int maxConnections) =>
        new TorrentSettingsBuilder
        {
            MaximumConnections = maxConnections,
            MaximumDownloadRate = 0
        }.ToSettings();

    private static (MagnetLink Magnet, string Hash) BuildBoostedMagnet(string magnetUri)
    {
        var parsed = MagnetLink.Parse(magnetUri);

        var trackers = (parsed.AnnounceUrls ?? Array.Empty<string>())
            .Concat(FallbackTrackers)
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList();

        var boosted = new MagnetLink(parsed.InfoHashes.V1OrV2, parsed.Name, trackers);
        return (boosted, parsed.InfoHashes.V1OrV2.ToHex());
    }

    // Waits for metadata with an upper bound so a dead torrent can't hang the caller forever.
    private static async Task EnsureMetadataAsync(TorrentManager manager, CancellationToken ct)
    {
        if (manager.HasMetadata) return;

        using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        cts.CancelAfter(MetadataTimeout);
        try
        {
            await manager.WaitForMetadataAsync(cts.Token);
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            throw new TimeoutException("Timed out waiting for torrent metadata (no peers found).");
        }
    }

    // Completes with ok=true only once metadata is known and data is actually arriving.
    private static async Task<(Contender Contender, bool Ok)> WarmUpAsync(Contender c, CancellationToken ct)
    {
        try
        {
            if (!c.Manager.HasMetadata)
                await c.Manager.WaitForMetadataAsync(ct);

            while (c.Manager.Monitor.DownloadRate == 0)
                await Task.Delay(250, ct);

            return (c, true);
        }
        catch (OperationCanceledException)
        {
            return (c, false);
        }
        catch
        {
            return (c, false);
        }
    }

    // Stops all peer traffic (and with it, uploading) but leaves the downloaded data on disk, so the
    // current stream and any replay of the same torrent keep reading from the cache directory.
    private static async Task StopSeedingAsync(TorrentManager manager)
    {
        try
        {
            await manager.StopAsync();
        }
        catch
        {
            // Best effort; StopCurrentAsync will stop and remove it later anyway.
        }
    }

    private async Task RemoveManagersAsync(IEnumerable<TorrentManager> managers)
    {
        foreach (var manager in managers)
        {
            try
            {
                await manager.StopAsync();
                await _engine.RemoveAsync(manager, RemoveMode.CacheDataAndDownloadedData);
            }
            catch
            {
                // Best-effort cleanup; nothing useful to do if a loser fails to stop.
            }
        }
    }

    private async Task<Stream> OpenVideoStreamAsync(
        TorrentManager manager, int? fileIndex, CancellationToken ct)
    {
        var videoFile = PickVideoFile(manager, fileIndex);

        // Only the chosen file should download. The streaming piece picker handles ordering.
        foreach (var file in manager.Files)
        {
            if (file != videoFile)
                await manager.SetFilePriorityAsync(file, Priority.DoNotDownload);
        }

        // Never leave a previous stream open: dispose it before creating the new one.
        if (_activeVideoStream != null)
        {
            await _activeVideoStream.DisposeAsync();
            _activeVideoStream = null;
        }

        try
        {
            _activeVideoStream = await CreateVideoStreamAsync(manager, videoFile, ct);
            return _activeVideoStream;
        }
        catch
        {
            // A cancelled or failed CreateStreamAsync can leave a half-created stream registered in
            // MonoTorrent's StreamProvider. We never got a reference to it, so we can't dispose it, and
            // every later call would throw "must dispose the previous stream". Tearing the torrent down
            // is the only reliable reset; the next play simply adds it again.
            await StopCurrentAsync();
            throw;
        }
    }

    private static ITorrentManagerFile PickVideoFile(TorrentManager manager, int? fileIndex)
    {
        // Packs and batches: Torrentio tells us exactly which file is the requested episode.
        if (fileIndex is int idx && idx >= 0 && idx < manager.Files.Count)
            return manager.Files[idx];

        return manager.Files
                   .Where(f => IsVideoFile(f.Path))
                   .OrderByDescending(f => f.Length)
                   .FirstOrDefault()
               ?? manager.Files.OrderByDescending(f => f.Length).First();
    }

    // One CreateStreamAsync call per stream. Never retry on the same provider after a cancelled or
    // timed-out attempt: the first attempt may already be registered, and the retry would throw.
    private static async Task<Stream> CreateVideoStreamAsync(
        TorrentManager manager, ITorrentManagerFile file, CancellationToken ct)
    {
        return await manager.StreamProvider!.CreateStreamAsync(file, PrebufferStream, ct);
    }

    private static bool IsVideoFile(string path)
    {
        var ext = Path.GetExtension(path).ToLowerInvariant();
        return ext is ".mkv" or ".mp4" or ".avi" or ".webm" or ".mov";
    }
}