using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using MonoTorrent;
using MonoTorrent.Client;

namespace Pearl.Core;

public class TorrentEngine : IAsyncDisposable
{
    private readonly ClientEngine _engine;
    private readonly string _cacheDir;
    private readonly SemaphoreSlim _opLock = new(1, 1);
    private TorrentManager? _activeManager;
    private Stream? _activeVideoStream;
    private string? _activeInfoHash;
    private bool _stoppedSeeding;

    private static readonly string[] FallbackTrackers =
    {
        "udp://tracker.opentrackr.org:1337/announce",
        "udp://open.stealth.si:80/announce",
        "udp://tracker.torrent.eu.org:451/announce",
        "udp://tracker.bittor.pw:1337/announce",
        "udp://public.popcorn-tracker.org:6969/announce",
        "udp://tracker.dler.org:6969/announce",
        "udp://https://desync.com",
        "http://opentrackr.org",
        "udp://https://openbittorrent.com",
        "udp://tracker.cyberia.is:6969/announce",
        "udp://tracker.moeking.me:6969/announce",
        "udp://explodie.org:6969/announce",
        "http://tracker.wf"
    };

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

    public async Task<Stream> StartMagnetStreamAsync(string magnetUri, int season = 1, int episode = 1, CancellationToken ct = default)
    {
        await _opLock.WaitAsync(ct);
        try
        {
            return await StartSingleInternalAsync(magnetUri, season, episode, ct);
        }
        finally
        {
            _opLock.Release();
        }
    }

    public async Task<Stream> StartBestMagnetStreamAsync(IEnumerable<string> magnetUris, int season = 1, int episode = 1, CancellationToken ct = default)
    {
        await _opLock.WaitAsync(ct);
        try
        {
            var uniqueCandidates = new List<(string Uri, MagnetLink Magnet, string Hash)>();
            var seenHashes = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

            foreach (var uri in magnetUris.Where(u => u.StartsWith("magnet:?", StringComparison.OrdinalIgnoreCase)))
            {
                var parsed = MagnetLink.Parse(uri);
                string hash = parsed.InfoHashes.V1OrV2.ToHex();
                if (seenHashes.Add(hash))
                {
                    uniqueCandidates.Add((uri, parsed, hash));
                    if (uniqueCandidates.Count == 3) break;
                }
            }

            if (uniqueCandidates.Count == 0)
                throw new ArgumentException("No valid magnet links provided.");

            if (uniqueCandidates.Count == 1)
                return await StartSingleInternalAsync(uniqueCandidates[0].Uri, season, episode, ct);

            await StopInternalAsync();

            using var raceCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            var contenders = new List<(TorrentManager Manager, string Hash)>();

            var torrentSettings = new TorrentSettingsBuilder
            {
                MaximumConnections = 120,
                MaximumDownloadRate = 0,
                MaximumUploadRate = 1,
                AllowInitialSeeding = false
            }.ToSettings();

            try
            {
                foreach (var item in uniqueCandidates)
                {
                    var trackers = (item.Magnet.AnnounceUrls ?? Array.Empty<string>())
                        .Concat(FallbackTrackers)
                        .Distinct(StringComparer.OrdinalIgnoreCase)
                        .ToList();

                    var boosted = new MagnetLink(item.Magnet.InfoHashes.V1OrV2, item.Magnet.Name, trackers);
                    var manager = await _engine.AddStreamingAsync(boosted, _cacheDir, torrentSettings);
                    await manager.StartAsync();
                    _ = manager.TrackerManager.AnnounceAsync(raceCts.Token);
                    _ = manager.DhtAnnounceAsync();
                    contenders.Add((manager, item.Hash));
                }

                var winnerTask = await Task.WhenAny(contenders.Select(async c =>
                {
                    if (!c.Manager.HasMetadata)
                        await c.Manager.WaitForMetadataAsync(raceCts.Token);

                    var sw = System.Diagnostics.Stopwatch.StartNew();
                    while (c.Manager.Monitor.DownloadRate == 0 && sw.Elapsed.TotalSeconds < 12 && !raceCts.Token.IsCancellationRequested)
                    {
                        await Task.Delay(250, raceCts.Token);
                    }

                    return c;
                }));

                var winner = await winnerTask;
                raceCts.Cancel();

                foreach (var loser in contenders.Where(c => c.Manager != winner.Manager))
                {
                    await loser.Manager.StopAsync();
                    await _engine.RemoveAsync(loser.Manager, RemoveMode.CacheDataAndDownloadedData);
                }

                _activeManager = winner.Manager;
                _activeInfoHash = winner.Hash;

                var videoFile = SelectVideoFile(_activeManager.Files, season, episode);

                foreach (var file in _activeManager.Files)
                {
                    await _activeManager.SetFilePriorityAsync(file, file == videoFile ? Priority.Immediate : Priority.DoNotDownload);
                }

                _activeVideoStream = await _activeManager.StreamProvider!.CreateStreamAsync(videoFile, prebuffer: false, ct);
                return _activeVideoStream;
            }
            catch
            {
                raceCts.Cancel();
                await StopInternalAsync();
                throw;
            }
        }
        finally
        {
            _opLock.Release();
        }
    }

    private async Task<Stream> StartSingleInternalAsync(string magnetUri, int season, int episode, CancellationToken ct)
    {
        await StopInternalAsync();

        var parsed = MagnetLink.Parse(magnetUri);
        _activeInfoHash = parsed.InfoHashes.V1OrV2.ToHex();

        var allTrackers = (parsed.AnnounceUrls ?? Array.Empty<string>())
            .Concat(FallbackTrackers)
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList();

        var boostedMagnet = new MagnetLink(parsed.InfoHashes.V1OrV2, parsed.Name, allTrackers);

        var torrentSettings = new TorrentSettingsBuilder
        {
            MaximumConnections = 120,
            MaximumDownloadRate = 0,
            MaximumUploadRate = 1,
            AllowInitialSeeding = false
        }.ToSettings();

        _activeManager = await _engine.AddStreamingAsync(boostedMagnet, _cacheDir, torrentSettings);
        await _activeManager.StartAsync();

        _ = _activeManager.TrackerManager.AnnounceAsync(ct);
        _ = _activeManager.DhtAnnounceAsync();

        if (!_activeManager.HasMetadata)
        {
            await _activeManager.WaitForMetadataAsync(ct);
        }

        var videoFile = SelectVideoFile(_activeManager.Files, season, episode);

        foreach (var file in _activeManager.Files)
        {
            var priority = file == videoFile ? Priority.Immediate : Priority.DoNotDownload;
            await _activeManager.SetFilePriorityAsync(file, priority);
        }

        _activeVideoStream = await _activeManager.StreamProvider!.CreateStreamAsync(videoFile, prebuffer: false, ct);
        return _activeVideoStream;
    }

     private static ITorrentManagerFile SelectVideoFile(IList<ITorrentManagerFile> files, int season, int episode)
    {
        var videoFiles = files.Where(f => IsVideoFile(f.Path)).ToList();
        if (videoFiles.Count == 0)
            return files.OrderByDescending(f => f.Length).First();

        if (videoFiles.Count == 1)
            return videoFiles[0];

        // 1. Exclude movie/special/extra folders or filenames inside multi-folder batch packs
        var nonExtras = videoFiles
            .Where(f => !Regex.IsMatch(f.Path, @"\b(movie|movies|film|special|specials|ova|ona|nced|ncop|extra|extras)\b", RegexOptions.IgnoreCase))
            .ToList();
        var pool = nonExtras.Count > 0 ? nonExtras : videoFiles;

        // 2. For multi-episode packs (5+ files), filter out theatrical movies (> 2.2x median episode size)
        if (pool.Count >= 5)
        {
            var sortedSizes = pool.Select(f => f.Length).OrderBy(l => l).ToList();
            long medianSize = sortedSizes[sortedSizes.Count / 2];
            var standardSized = pool.Where(f => f.Length <= medianSize * 2.2).ToList();
            if (standardSized.Count > 0)
                pool = standardSized;
        }

        // 3. Match 1-to-4 digit episode numbers (e.g., S01E02, 1x02, E02, - 0002, [0002])
        var patterns = new[]
        {
            $@"S0*{season}\s*E0*{episode}(?!\d)",
            $@"\b{season}x0*{episode}(?!\d)",
            $@"(?:^|[\s._\-\[\(])(?:E|EP|Episode)\s*0*{episode}(?!\d)",
            $@"\s-\s0*{episode}(?:v\d)?(?:[\s._\-\[\(]|$)",
            $@"\[0*{episode}(?:v\d)?\]",
            $@"(?:^|[\s._\-\[\(])0*{episode}(?:v\d)?(?:[\s._\-\]\)]|$)"
        };

        foreach (var pattern in patterns)
        {
            var match = pool
                .Where(f => Regex.IsMatch(
                    Path.GetFileNameWithoutExtension(f.Path),
                    pattern,
                    RegexOptions.IgnoreCase))
                .OrderByDescending(f => f.Length)
                .FirstOrDefault();

            if (match != null)
                return match;
        }

        // 4. Fallback: sort remaining standard-sized episodes alphabetically and pick the Nth episode
        var ordered = pool.OrderBy(f => f.Path, StringComparer.OrdinalIgnoreCase).ToList();
        if (episode >= 1 && episode <= ordered.Count)
            return ordered[episode - 1];

        return pool.OrderByDescending(f => f.Length).First();
    }

    public void PollStats()
    {
        if (_activeManager == null) return;

        double progress = Math.Round(_activeManager.Progress, 1);

        if (!_stoppedSeeding && (_activeManager.State == TorrentState.Seeding || progress >= 100.0))
        {
            _stoppedSeeding = true;
            var managerToStop = _activeManager;
            _ = Task.Run(async () =>
            {
                try { await managerToStop.StopAsync(); } catch { }
            });
        }

        double mbPerSec = _activeManager.Monitor.DownloadRate / (1024.0 * 1024.0);
        string stateLabel = _stoppedSeeding ? "Buffered 100%" : _activeManager.State.ToString();
        string speedText = $"{mbPerSec:F1} MB/s ({stateLabel})";
        int peers = _stoppedSeeding ? 0 : _activeManager.Peers.Available;
        StatsUpdated?.Invoke(speedText, peers, progress);
}
public async Task StopCurrentAsync()
{
await _opLock.WaitAsync();
try
{
await StopInternalAsync();
}
finally
{
_opLock.Release();
}
}
private async Task StopInternalAsync()
{
if (_activeVideoStream != null)
{
try { await _activeVideoStream.DisposeAsync(); } catch { }
_activeVideoStream = null;
}
_activeManager = null;
_activeInfoHash = null;
_stoppedSeeding = false;
foreach (var manager in _engine.Torrents.ToList())
{
try
{
await manager.StopAsync();
await _engine.RemoveAsync(manager, RemoveMode.CacheDataAndDownloadedData);
}
catch { }
}
}
private static bool IsVideoFile(string path)
{
var ext = Path.GetExtension(path).ToLowerInvariant();
return ext is ".mkv" or ".mp4" or ".avi" or ".webm" or ".mov";
}
public async ValueTask DisposeAsync()
{
await StopCurrentAsync();
_engine.Dispose();
_opLock.Dispose();
}
}