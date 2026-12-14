using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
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
    private readonly Dictionary<string, TorrentManager> _warmManagers = new(StringComparer.OrdinalIgnoreCase);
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
        "udp://tracker.cyberia.is:6969/announce",
        "udp://tracker.moeking.me:6969/announce",
        "udp://explodie.org:6969/announce",
        "http://tracker.wf"
    };

    public event Action<string, int, double>? StatsUpdated;

    public TorrentEngine()
    {
        _cacheDir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "Pearl",
            "TorrentCache"
        );
        Directory.CreateDirectory(_cacheDir);

        var settings = new EngineSettingsBuilder
        {
            MaximumConnections = 220,
            MaximumHalfOpenConnections = 60,
            ConnectionTimeout = TimeSpan.FromSeconds(4),
            CacheDirectory = _cacheDir,
            DhtEndPoint = new IPEndPoint(IPAddress.Any, 0),
            AllowPortForwarding = true,
            AutoSaveLoadDhtCache = true,
            AutoSaveLoadMagnetLinkMetadata = true
        }.ToSettings();

        _engine = new ClientEngine(settings);
    }

    public async Task PrefetchMagnetsAsync(IEnumerable<string> magnetUris, int season = 1, int episode = 1, CancellationToken ct = default)
    {
        if (!await _opLock.WaitAsync(0, ct)) return;
        try
        {
            if (_activeManager != null) return;

            var candidates = magnetUris
                .Where(u => u.StartsWith("magnet:?", StringComparison.OrdinalIgnoreCase))
                .Select(u => (Magnet: MagnetLink.Parse(StripSelectOnly(u)), FileIdx: ParseFileIndex(u)))
                .GroupBy(c => c.Magnet.InfoHashes.V1OrV2.ToHex(), StringComparer.OrdinalIgnoreCase)
                .Select(g => g.First())
                .Take(3)
                .ToList();

            if (candidates.Count == 0) return;

            var desiredHashes = new HashSet<string>(
                candidates.Select(c => c.Magnet.InfoHashes.V1OrV2.ToHex()),
                StringComparer.OrdinalIgnoreCase
            );

            // Clean up stale warm managers from a previous modal/episode
            foreach (var staleKey in _warmManagers.Keys.Where(k => !desiredHashes.Contains(k)).ToList())
            {
                if (_warmManagers.Remove(staleKey, out var staleMgr))
                {
                    try
                    {
                        await staleMgr.StopAsync();
                        await _engine.RemoveAsync(staleMgr, RemoveMode.CacheDataAndDownloadedData);
                    }
                    catch { }
                }
            }

            var warmSettings = new TorrentSettingsBuilder
            {
                MaximumConnections = 100,
                MaximumDownloadRate = 0,
                MaximumUploadRate = 1,
                AllowInitialSeeding = false
            }.ToSettings();

            var prefetchSw = System.Diagnostics.Stopwatch.StartNew();
            foreach (var candidate in candidates)
            {
                var parsed = candidate.Magnet;
                string hash = parsed.InfoHashes.V1OrV2.ToHex();
                if (_warmManagers.TryGetValue(hash, out var existingMgr))
                {
                    _ = PrioritizeWarmManagerAsync(existingMgr, hash, season, episode, candidate.FileIdx, prefetchSw, ct);
                    continue;
                }

                var mgr = await _engine.AddStreamingAsync(BuildBoostedMagnet(parsed), _cacheDir, warmSettings);
                await mgr.StartAsync();
                _ = mgr.TrackerManager.AnnounceAsync(ct);
                _ = mgr.DhtAnnounceAsync();
                _warmManagers[hash] = mgr;
                _ = PrioritizeWarmManagerAsync(mgr, hash, season, episode, candidate.FileIdx, prefetchSw, ct);
            }
        }
        finally
        {
            _opLock.Release();
        }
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
            var uniqueCandidates = new List<(string Uri, MagnetLink Magnet, string Hash, int? FileIdx)>();
            var seenHashes = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

            foreach (var uri in magnetUris.Where(u => u.StartsWith("magnet:?", StringComparison.OrdinalIgnoreCase)))
            {
                var parsed = MagnetLink.Parse(StripSelectOnly(uri));
                string hash = parsed.InfoHashes.V1OrV2.ToHex();
                if (seenHashes.Add(hash))
                {
                    uniqueCandidates.Add((uri, parsed, hash, ParseFileIndex(uri)));
                    if (uniqueCandidates.Count == 3) break;
                }
            }

            if (uniqueCandidates.Count == 0)
                throw new ArgumentException("No valid magnet links provided.");

            if (uniqueCandidates.Count == 1)
                return await StartSingleInternalAsync(uniqueCandidates[0].Uri, season, episode, ct);

            var fileIdxByHash = uniqueCandidates.ToDictionary(c => c.Hash, c => c.FileIdx, StringComparer.OrdinalIgnoreCase);

            var perfSw = System.Diagnostics.Stopwatch.StartNew();
            int warmMatched = uniqueCandidates.Count(c => _warmManagers.ContainsKey(c.Hash));
            LogPerf($"[PERF] Race: stream startup begin 0ms (candidates: {uniqueCandidates.Count}, warm managers matched: {warmMatched}/{uniqueCandidates.Count})");

            // Clean up active stream while preserving matching warm managers
            await StopActiveOnlyAsync();

            using var raceCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            var contenders = new List<(TorrentManager Manager, string Hash)>();

            var torrentSettings = new TorrentSettingsBuilder
            {
                MaximumConnections = 140,
                MaximumDownloadRate = 0,
                MaximumUploadRate = 1,
                AllowInitialSeeding = false
            }.ToSettings();

            try
            {
                var addTasks = uniqueCandidates.Select(async item =>
                {
                    if (_warmManagers.Remove(item.Hash, out var warmMgr))
                    {
                        await warmMgr.UpdateSettingsAsync(torrentSettings);
                        return (warmMgr, item.Hash);
                    }

                    var manager = await _engine.AddStreamingAsync(BuildBoostedMagnet(item.Magnet), _cacheDir, torrentSettings);
                    await manager.StartAsync();
                    _ = manager.TrackerManager.AnnounceAsync(raceCts.Token);
                    _ = manager.DhtAnnounceAsync();
                    return (manager, item.Hash);
                });

                contenders.AddRange(await Task.WhenAll(addTasks));

                // Clean up any leftover warm managers not part of this race
                await ClearWarmManagersAsync();

                var payloadWatchers = contenders.ToDictionary(
                    c => c.Hash,
                    c => LogFirstPayloadWhenReady(c.Manager, perfSw, $"Race[{c.Hash[..8]}]", raceCts.Token),
                    StringComparer.OrdinalIgnoreCase);

                var pendingRaceTasks = contenders.Select(async c =>
                {
                    string raceLabel = $"Race[{c.Hash[..8]}]";

                    bool hadMetadata = c.Manager.HasMetadata;
                    if (!c.Manager.HasMetadata)
                        await c.Manager.WaitForMetadataAsync(raceCts.Token);
                    LogPerf($"[PERF] {raceLabel}: metadata ready at {perfSw.ElapsedMilliseconds}ms (already had metadata: {hadMetadata})");

                    var targetFile = SelectVideoFile(c.Manager.Files, season, episode, fileIdxByHash[c.Hash]);
                    foreach (var f in c.Manager.Files)
                    {
                        if (raceCts.IsCancellationRequested) return c;
                        await c.Manager.SetFilePriorityAsync(f, f == targetFile ? Priority.Highest : Priority.DoNotDownload);
                    }

                    var sw = System.Diagnostics.Stopwatch.StartNew();
                    while (!raceCts.IsCancellationRequested)
                    {
                        if (c.Manager.Monitor.DownloadRate >= RaceWinRateBytesPerSecond)
                            break;

                        if (sw.Elapsed >= RaceSlowWinDelay && c.Manager.Monitor.DataBytesReceived > 0)
                            break;

                        try { await Task.Delay(120, raceCts.Token); }
                        catch (OperationCanceledException) { break; }
                    }

                    return c;
                }).ToList();

                (TorrentManager Manager, string Hash)? winner = null;

                while (pendingRaceTasks.Count > 0)
                {
                    Task<(TorrentManager Manager, string Hash)> completedTask = await Task.WhenAny(pendingRaceTasks);
                    pendingRaceTasks.Remove(completedTask);

                    if (completedTask.Status == TaskStatus.RanToCompletion)
                    {
                        winner = await completedTask;
                        break;
                    }

                    // Observe exceptions on failed/cancelled contenders so TaskScheduler never sees unobserved faults
                    _ = completedTask.Exception;
                }

                // Stop every remaining race loop the instant a winner is chosen
                raceCts.Cancel();

                // Observe remaining unfinished race tasks so none fault unobserved
                _ = Task.WhenAll(pendingRaceTasks).ContinueWith(
                    t => _ = t.Exception,
                    TaskContinuationOptions.OnlyOnFaulted | TaskContinuationOptions.ExecuteSynchronously);

                if (winner == null)
                {
                    ct.ThrowIfCancellationRequested();
                    throw new TimeoutException("No torrent contender became ready with metadata or peers in time.");
                }

                var chosenWinner = winner.Value;

                if (payloadWatchers.TryGetValue(chosenWinner.Hash, out var winnerWatcher) && !await winnerWatcher)
                    _ = LogFirstPayloadWhenReady(chosenWinner.Manager, perfSw, $"Race[{chosenWinner.Hash[..8]}]", ct);

                var fallbackHashes = contenders
                    .Where(c => c.Manager != chosenWinner.Manager)
                    .OrderByDescending(c => c.Manager.Monitor.DownloadRate)
                    .ThenByDescending(c => c.Manager.Monitor.DataBytesReceived)
                    .Select(c => c.Hash)
                    .ToList();

                foreach (var loser in contenders.Where(c => c.Manager != chosenWinner.Manager))
                {
                    try
                    {
                        await loser.Manager.StopAsync();
                        await _engine.RemoveAsync(loser.Manager, RemoveMode.CacheDataAndDownloadedData);
                    }
                    catch { }
                }

                _activeManager = chosenWinner.Manager;
                _activeInfoHash = chosenWinner.Hash;
                _stoppedSeeding = false;
                string currentHash = chosenWinner.Hash;

                while (true)
                {
                    var videoFile = SelectVideoFile(_activeManager.Files, season, episode, fileIdxByHash[currentHash]);
                    var stream = await CreateStreamWithTimeoutAsync(_activeManager, videoFile, StreamCreateTimeout, ct);
                    if (stream != null)
                    {
                        _activeVideoStream = stream;
                        LogPerf($"[PERF] Race[{currentHash[..8]}]: CreateStreamAsync finished at {perfSw.ElapsedMilliseconds}ms ({(currentHash == chosenWinner.Hash ? "winner" : "fallback")})");
                        return stream;
                    }

                    LogPerf($"[PERF] CreateStreamAsync timed out at {StreamCreateTimeout.TotalSeconds:F0}s, failing over to next contender (stalled: Race[{currentHash[..8]}], at {perfSw.ElapsedMilliseconds}ms)");
                    await StopActiveOnlyAsync();

                    TorrentManager? next = null;
                    while (next == null && fallbackHashes.Count > 0)
                    {
                        string nextHash = fallbackHashes[0];
                        fallbackHashes.RemoveAt(0);
                        var nextCandidate = uniqueCandidates.First(c => string.Equals(c.Hash, nextHash, StringComparison.OrdinalIgnoreCase));

                        try
                        {
                            next = await StartFallbackContenderAsync(nextCandidate.Magnet, torrentSettings, season, episode, nextCandidate.FileIdx, ct);
                            currentHash = nextHash;
                        }
                        catch (Exception ex) when (!ct.IsCancellationRequested)
                        {
                            LogPerf($"[PERF] Race[{nextHash[..8]}]: fallback contender failed at {perfSw.ElapsedMilliseconds}ms ({ex.GetType().Name}); trying next");
                        }
                    }

                    if (next == null)
                        throw new TimeoutException("Every magnet candidate stalled while creating the video stream.");

                    _activeManager = next;
                    _activeInfoHash = currentHash;
                    _stoppedSeeding = false;
                    LogPerf($"[PERF] Race[{currentHash[..8]}]: fallback contender ready at {perfSw.ElapsedMilliseconds}ms");
                }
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
        var perfSw = System.Diagnostics.Stopwatch.StartNew();
        var parsed = MagnetLink.Parse(StripSelectOnly(magnetUri));
        int? fileIdx = ParseFileIndex(magnetUri);
        string hash = parsed.InfoHashes.V1OrV2.ToHex();
        LogPerf($"[PERF] Single[{hash[..8]}]: stream startup begin 0ms (warm manager matched: {_warmManagers.ContainsKey(hash)}, fileIdx: {(fileIdx?.ToString() ?? "none")})");

        await StopActiveOnlyAsync();

        var torrentSettings = new TorrentSettingsBuilder
        {
            MaximumConnections = 140,
            MaximumDownloadRate = 0,
            MaximumUploadRate = 1,
            AllowInitialSeeding = false
        }.ToSettings();

        if (_warmManagers.Remove(hash, out var warmMgr))
        {
            await ClearWarmManagersAsync();
            await warmMgr.UpdateSettingsAsync(torrentSettings);
            _activeManager = warmMgr;
        }
        else
        {
            await ClearWarmManagersAsync();
            _activeManager = await _engine.AddStreamingAsync(BuildBoostedMagnet(parsed), _cacheDir, torrentSettings);
            await _activeManager.StartAsync();
            _ = _activeManager.TrackerManager.AnnounceAsync(ct);
            _ = _activeManager.DhtAnnounceAsync();
        }

        _activeInfoHash = hash;
        _stoppedSeeding = false;

        _ = LogFirstPayloadWhenReady(_activeManager, perfSw, $"Single[{hash[..8]}]", ct);

        bool hadMetadata = _activeManager.HasMetadata;
        if (!_activeManager.HasMetadata)
        {
            using var metaCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            metaCts.CancelAfter(TimeSpan.FromSeconds(15));
            await _activeManager.WaitForMetadataAsync(metaCts.Token);
        }
        LogPerf($"[PERF] Single[{hash[..8]}]: metadata ready at {perfSw.ElapsedMilliseconds}ms (already had metadata: {hadMetadata})");

        var videoFile = SelectVideoFile(_activeManager.Files, season, episode, fileIdx);
        LogPerf($"[PERF] Single[{hash[..8]}]: selected file '{videoFile.Path}' for S{season}E{episode}");
        foreach (var file in _activeManager.Files)
        {
            await _activeManager.SetFilePriorityAsync(file, file == videoFile ? Priority.Highest : Priority.DoNotDownload);
        }

        _activeVideoStream = await _activeManager.StreamProvider!.CreateStreamAsync(videoFile, prebuffer: false, ct);
        LogPerf($"[PERF] Single[{hash[..8]}]: CreateStreamAsync finished at {perfSw.ElapsedMilliseconds}ms");
        return _activeVideoStream;
    }

    private const int RaceWinRateBytesPerSecond = 300 * 1024;
    private static readonly TimeSpan RaceSlowWinDelay = TimeSpan.FromSeconds(4);
    private static readonly TimeSpan StreamCreateTimeout = TimeSpan.FromSeconds(10);

    private static readonly object PerfLogLock = new();
    private static readonly string PerfLogPath = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        "Pearl",
        "perf.log"
    );

    // [PERF] Writes a timestamped line to the debugger output and appends it to %LOCALAPPDATA%\Pearl\perf.log
    public static void LogPerf(string msg)
    {
        string line = $"{DateTime.Now:HH:mm:ss.fff} {msg}";
        System.Diagnostics.Debug.WriteLine(line);

        try
        {
            lock (PerfLogLock)
            {
                Directory.CreateDirectory(Path.GetDirectoryName(PerfLogPath)!);
                File.AppendAllText(PerfLogPath, line + Environment.NewLine);
            }
        }
        catch { }
    }

    // [PERF] Non-blocking watcher: logs once when the first real payload bytes arrive from peers.
    // Returns true if the first-payload line was logged, false if the watcher exited without seeing payload.
    private static Task<bool> LogFirstPayloadWhenReady(TorrentManager manager, System.Diagnostics.Stopwatch perfSw, string label, CancellationToken ct)
    {
        return Task.Run(async () =>
        {
            try
            {
                while (!ct.IsCancellationRequested && perfSw.Elapsed.TotalSeconds < 60)
                {
                    if (manager.Monitor.DataBytesReceived > 0)
                    {
                        LogPerf($"[PERF] {label}: first payload bytes downloaded at {perfSw.ElapsedMilliseconds}ms (peers available: {manager.Peers.Available})");
                        return true;
                    }

                    if (manager.State == TorrentState.Stopped)
                        return false;

                    await Task.Delay(25, ct);
                }

                if (!ct.IsCancellationRequested)
                    LogPerf($"[PERF] {label}: no payload bytes after {perfSw.ElapsedMilliseconds}ms (stopped watching)");
            }
            catch { }

            return false;
        });
    }

    // Pre-buffers the target episode file on a warm manager as soon as its metadata is available.
    private static async Task PrioritizeWarmManagerAsync(TorrentManager mgr, string hash, int season, int episode, int? fileIdx, System.Diagnostics.Stopwatch sw, CancellationToken ct)
    {
        try
        {
            if (!mgr.HasMetadata)
            {
                using var metaCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                metaCts.CancelAfter(TimeSpan.FromSeconds(45));
                await mgr.WaitForMetadataAsync(metaCts.Token);
            }

            var target = SelectVideoFile(mgr.Files, season, episode, fileIdx);
            foreach (var f in mgr.Files)
            {
                await mgr.SetFilePriorityAsync(f, f == target ? Priority.Highest : Priority.DoNotDownload);
            }

            LogPerf($"[PERF] Prefetch[{hash[..8]}]: metadata ready and S{season}E{episode} file prioritized at {sw.ElapsedMilliseconds}ms");
        }
        catch { }
    }

    // Creates the stream, but gives up (returns null) if CreateStreamAsync has not finished within the timeout.
    private static async Task<Stream?> CreateStreamWithTimeoutAsync(TorrentManager manager, ITorrentManagerFile file, TimeSpan timeout, CancellationToken ct)
    {
        using var createCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        using var delayCts = CancellationTokenSource.CreateLinkedTokenSource(ct);

        // CreateStreamAsync may ignore its token while waiting for header pieces, so the timeout is enforced by racing it against a delay
        var createTask = manager.StreamProvider!.CreateStreamAsync(file, prebuffer: false, createCts.Token);
        var completed = await Task.WhenAny(createTask, Task.Delay(timeout, delayCts.Token));

        if (completed == createTask)
        {
            delayCts.Cancel();
            return await createTask;
        }

        // The delay finished first: either the caller cancelled, or the stream creation timed out
        ct.ThrowIfCancellationRequested();
        createCts.Cancel();

        // If the stalled call ever completes, dispose the late stream; otherwise just observe its exception
        _ = createTask.ContinueWith(t =>
        {
            if (t.Status == TaskStatus.RanToCompletion)
                _ = t.Result.DisposeAsync();
            else
                _ = t.Exception;
        }, TaskScheduler.Default);

        return null;
    }

    // Re-adds a runner-up magnet after the winner stalled: start, resolve metadata (bounded), aim at the target file.
    private async Task<TorrentManager> StartFallbackContenderAsync(MagnetLink magnet, TorrentSettings settings, int season, int episode, int? fileIdx, CancellationToken ct)
    {
        var manager = await _engine.AddStreamingAsync(BuildBoostedMagnet(magnet), _cacheDir, settings);
        try
        {
            await manager.StartAsync();
            _ = manager.TrackerManager.AnnounceAsync(ct);
            _ = manager.DhtAnnounceAsync();

            if (!manager.HasMetadata)
            {
                using var metaCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                metaCts.CancelAfter(StreamCreateTimeout);
                await manager.WaitForMetadataAsync(metaCts.Token);
            }

            var target = SelectVideoFile(manager.Files, season, episode, fileIdx);
            foreach (var f in manager.Files)
            {
                await manager.SetFilePriorityAsync(f, f == target ? Priority.Highest : Priority.DoNotDownload);
            }

            return manager;
        }
        catch
        {
            try
            {
                await manager.StopAsync();
                await _engine.RemoveAsync(manager, RemoveMode.CacheDataAndDownloadedData);
            }
            catch { }

            throw;
        }
    }

    private static MagnetLink BuildBoostedMagnet(MagnetLink parsed)
    {
        var trackers = (parsed.AnnounceUrls ?? Array.Empty<string>())
            .Concat(FallbackTrackers)
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList();

        return new MagnetLink(parsed.InfoHashes.V1OrV2, parsed.Name, trackers);
    }

    // Torrentio's fileIdx arrives as "&so=N" on the magnet (added in Stream.ts). MonoTorrent doesn't use it,
    // so read it ourselves and strip it before handing the magnet to MagnetLink.Parse.
    private static readonly Regex SelectOnlyRegex = new(@"[?&]so=(\d+)", RegexOptions.Compiled | RegexOptions.IgnoreCase);

    private static int? ParseFileIndex(string magnetUri)
    {
        var m = SelectOnlyRegex.Match(magnetUri);
        return m.Success && int.TryParse(m.Groups[1].Value, out var idx) ? idx : null;
    }

    private static string StripSelectOnly(string magnetUri) =>
        Regex.Replace(magnetUri, @"&so=\d+", string.Empty, RegexOptions.IgnoreCase);

    private static ITorrentManagerFile SelectVideoFile(IList<ITorrentManagerFile> files, int season, int episode, int? fileIdx = null)
    {
        // Torrentio tells us exactly which file in a pack is the requested episode, so trust it first.
        if (fileIdx is int idx && idx >= 0 && idx < files.Count && IsVideoFile(files[idx].Path))
            return files[idx];

        var videoFiles = files.Where(f => IsVideoFile(f.Path)).ToList();
        if (videoFiles.Count == 0)
            return files.OrderByDescending(f => f.Length).First();

        if (videoFiles.Count == 1)
            return videoFiles[0];

        var nonExtras = videoFiles
            .Where(f => !Regex.IsMatch(f.Path, @"\b(movie|movies|film|special|specials|ova|ona|nced|ncop|extra|extras)\b", RegexOptions.IgnoreCase))
            .ToList();
        var pool = nonExtras.Count > 0 ? nonExtras : videoFiles;

        if (pool.Count >= 5)
        {
            var sortedSizes = pool.Select(f => f.Length).OrderBy(l => l).ToList();
            long medianSize = sortedSizes[sortedSizes.Count / 2];
            var standardSized = pool.Where(f => f.Length <= medianSize * 2.2).ToList();
            if (standardSized.Count > 0)
                pool = standardSized;
        }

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
                .Where(f => Regex.IsMatch(Path.GetFileNameWithoutExtension(f.Path), pattern, RegexOptions.IgnoreCase))
                .OrderByDescending(f => f.Length)
                .FirstOrDefault();

            if (match != null)
                return match;
        }

        var ordered = pool.OrderBy(f => f.Path, StringComparer.OrdinalIgnoreCase).ToList();
        if (episode >= 1 && episode <= ordered.Count)
            return ordered[episode - 1];

        return pool.OrderByDescending(f => f.Length).First();
    }

    public void PollStats()
    {
        // Copy to a local: _activeManager can be nulled by another thread (StopActiveOnlyAsync) between checks.
        var manager = _activeManager;
        if (manager == null) return;

        double progress = Math.Round(manager.Progress, 1);
        if (!_stoppedSeeding && (manager.State == TorrentState.Seeding || progress >= 100.0))
        {
            _stoppedSeeding = true;
            var managerToStop = manager;
            _ = Task.Run(async () =>
            {
                try { await managerToStop.StopAsync(); } catch { }
            });
        }

        double mbPerSec = manager.Monitor.DownloadRate / (1024.0 * 1024.0);
        string stateLabel = _stoppedSeeding ? "Buffered 100%" : manager.State.ToString();
        string speedText = $"{mbPerSec:F1} MB/s ({stateLabel})";
        int peers = _stoppedSeeding ? 0 : manager.Peers.Available;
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

    private async Task StopActiveOnlyAsync()
    {
        if (_activeVideoStream != null)
        {
            try { await _activeVideoStream.DisposeAsync(); } catch { }
            _activeVideoStream = null;
        }

        if (_activeManager != null)
        {
            try
            {
                await _activeManager.StopAsync();
                await _engine.RemoveAsync(_activeManager, RemoveMode.CacheDataAndDownloadedData);
            }
            catch { }
            _activeManager = null;
        }

        _activeInfoHash = null;
        _stoppedSeeding = false;
    }

    private async Task ClearWarmManagersAsync()
    {
        foreach (var mgr in _warmManagers.Values.ToList())
        {
            try
            {
                await mgr.StopAsync();
                await _engine.RemoveAsync(mgr, RemoveMode.CacheDataAndDownloadedData);
            }
            catch { }
        }

        _warmManagers.Clear();
    }

    private async Task StopInternalAsync()
    {
        await StopActiveOnlyAsync();
        await ClearWarmManagersAsync();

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