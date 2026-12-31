using System;
using System.Diagnostics;
using System.IO;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Reflection;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace Pearl.Core;

public sealed record UpdateCheckResult(
    bool Available,
    string CurrentVersion,
    string LatestVersion,
    string ReleaseNotes,
    string DownloadUrl,
    string? Error = null
);

public static class UpdateService
{
    public const string RepoOwner = "Jaivian";
    public const string RepoName = "ProjectPearl";

    // Written by the installer: the SHA-256 of the PearlSetup.exe it was installed from.
    private const string InstallerHashFile = "installer.sha256";

    private static readonly string CurrentVersion = ResolveCurrentVersion();
    private static readonly HttpClient Http = CreateHttpClient();

    private static string ResolveCurrentVersion()
    {
        var ver = Assembly.GetExecutingAssembly().GetName().Version;
        if (ver == null || (ver.Major == 0 && ver.Minor == 0 && ver.Build <= 0 && ver.Revision <= 0))
            return "1.0.0";

        int major = Math.Max(0, ver.Major);
        int minor = Math.Max(0, ver.Minor);
        int build = Math.Max(0, ver.Build);
        return $"{major}.{minor}.{build}";
    }

    private static HttpClient CreateHttpClient()
    {
        var client = new HttpClient
        {
            Timeout = TimeSpan.FromSeconds(25)
        };
        client.DefaultRequestHeaders.UserAgent.Add(new ProductInfoHeaderValue("PearlApp", CurrentVersion));
        client.DefaultRequestHeaders.Accept.Add(new MediaTypeWithQualityHeaderValue("application/vnd.github+json"));
        return client;
    }

    public static async Task<UpdateCheckResult> CheckForUpdateAsync(CancellationToken ct = default)
    {
        try
        {
            if (string.IsNullOrWhiteSpace(RepoOwner) || string.IsNullOrWhiteSpace(RepoName))
            {
                return new UpdateCheckResult(
                    Available: false,
                    CurrentVersion: CurrentVersion,
                    LatestVersion: CurrentVersion,
                    ReleaseNotes: string.Empty,
                    DownloadUrl: string.Empty,
                    Error: "GitHub repository owner or name is missing in UpdateService."
                );
            }

            string apiUrl = $"https://api.github.com/repos/{RepoOwner}/{RepoName}/releases/latest";
            using var response = await Http.GetAsync(apiUrl, ct);
            response.EnsureSuccessStatusCode();

            await using var stream = await response.Content.ReadAsStreamAsync(ct);
            using var doc = await JsonDocument.ParseAsync(stream, cancellationToken: ct);
            var root = doc.RootElement;

            string rawTag = root.TryGetProperty("tag_name", out var tagProp)
                ? (tagProp.GetString() ?? string.Empty)
                : string.Empty;
            string latestVersion = NormalizeVersion(rawTag);
            string notes = root.TryGetProperty("body", out var bodyProp)
                ? (bodyProp.GetString() ?? string.Empty)
                : string.Empty;

            string downloadUrl = string.Empty;
            string latestHash = string.Empty;
            if (root.TryGetProperty("assets", out var assetsProp) && assetsProp.ValueKind == JsonValueKind.Array)
            {
                foreach (var asset in assetsProp.EnumerateArray())
                {
                    string name = asset.TryGetProperty("name", out var nameProp)
                        ? (nameProp.GetString() ?? string.Empty)
                        : string.Empty;
                    string url = asset.TryGetProperty("browser_download_url", out var urlProp)
                        ? (urlProp.GetString() ?? string.Empty)
                        : string.Empty;

                    if (name.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) && !string.IsNullOrWhiteSpace(url))
                    {
                        downloadUrl = url;
                        latestHash = asset.TryGetProperty("digest", out var digestProp)
                            ? (digestProp.GetString() ?? string.Empty)
                            : string.Empty;
                        break;
                    }
                }
            }

            string effectiveLatest = string.IsNullOrWhiteSpace(latestVersion) ? CurrentVersion : latestVersion;
            var (available, label) = Evaluate(effectiveLatest, latestHash, CurrentVersion, ReadInstalledHash());

            return new UpdateCheckResult(
                Available: available && !string.IsNullOrWhiteSpace(downloadUrl),
                CurrentVersion: CurrentVersion,
                LatestVersion: label,
                ReleaseNotes: notes,
                DownloadUrl: downloadUrl
            );
        }
        catch (Exception ex)
        {
            return new UpdateCheckResult(
                Available: false,
                CurrentVersion: CurrentVersion,
                LatestVersion: CurrentVersion,
                ReleaseNotes: string.Empty,
                DownloadUrl: string.Empty,
                Error: ex.Message
            );
        }
    }

    private static string ReadInstalledHash()
    {
        try
        {
            return File.ReadAllText(Path.Combine(AppContext.BaseDirectory, InstallerHashFile));
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return string.Empty; // dev run or older install: compare versions only
        }
    }

    // Newer version, or the same version with a different installer. The label differs for each hotfix so the front
    // end's "already tried this version" check does not skip it.
    internal static (bool Available, string Label) Evaluate(string latest, string latestHash, string current, string installedHash)
    {
        if (IsVersionNewer(latest, current)) return (true, latest);

        string remote = NormalizeHash(latestHash);
        string local = NormalizeHash(installedHash);
        bool isHotfix = remote.Length == 64 && local.Length == 64 && remote != local
            && Version.TryParse(NormalizeVersion(latest), out var l)
            && Version.TryParse(NormalizeVersion(current), out var c)
            && l == c;

        return isHotfix ? (true, $"{latest} (hotfix {remote[..6]})") : (false, latest);
    }

    private static string NormalizeHash(string hash) =>
        (hash ?? string.Empty).Trim().ToLowerInvariant().Replace("sha256:", string.Empty);

    public static async Task DownloadAndInstallAsync(
        string downloadUrl,
        Action<int>? onProgress = null,
        CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(downloadUrl) || !Uri.TryCreate(downloadUrl, UriKind.Absolute, out var uri))
            throw new ArgumentException("Invalid installer download URL.", nameof(downloadUrl));

        string updatesDir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "Pearl",
            "Updates"
        );
        Directory.CreateDirectory(updatesDir);

        string fileName = Path.GetFileName(uri.LocalPath);
        if (string.IsNullOrWhiteSpace(fileName) || !fileName.EndsWith(".exe", StringComparison.OrdinalIgnoreCase))
            fileName = "PearlSetup.exe";

        string installerPath = Path.Combine(updatesDir, fileName);

        using var response = await Http.GetAsync(uri, HttpCompletionOption.ResponseHeadersRead, ct);
        response.EnsureSuccessStatusCode();

        long? totalBytes = response.Content.Headers.ContentLength;
        await using var sourceStream = await response.Content.ReadAsStreamAsync(ct);
        await using var fileStream = new FileStream(
            installerPath,
            FileMode.Create,
            FileAccess.Write,
            FileShare.None,
            81920,
            useAsync: true
        );

        byte[] buffer = new byte[81920];
        long totalRead = 0;
        int lastReportedPercent = -1;
        int read;

        onProgress?.Invoke(0);

        // The HttpClient timeout stops at the response headers, so a silent connection would otherwise hang forever.
        var stallLimit = TimeSpan.FromSeconds(60);
        using var stall = CancellationTokenSource.CreateLinkedTokenSource(ct);

        while (true)
        {
            stall.CancelAfter(stallLimit); // restarts for every chunk
            try
            {
                read = await sourceStream.ReadAsync(buffer.AsMemory(0, buffer.Length), stall.Token);
            }
            catch (OperationCanceledException) when (!ct.IsCancellationRequested)
            {
                throw new TimeoutException("The download stopped responding. Check your connection and try again.");
            }
            if (read <= 0) break;

            await fileStream.WriteAsync(buffer.AsMemory(0, read), ct);
            totalRead += read;

            if (totalBytes.HasValue && totalBytes.Value > 0)
            {
                int percent = (int)Math.Clamp((totalRead * 100.0) / totalBytes.Value, 0, 100);
                if (percent != lastReportedPercent)
                {
                    lastReportedPercent = percent;
                    onProgress?.Invoke(percent);
                }
            }
        }

        await fileStream.FlushAsync(ct);
        fileStream.Close();

        onProgress?.Invoke(100);

        var psi = new ProcessStartInfo
        {
            FileName = installerPath,
            Arguments = "/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /CLOSEAPPLICATIONS",
            UseShellExecute = true
        };

        Process.Start(psi);
        Environment.Exit(0);
    }

    private static string NormalizeVersion(string version) =>
        (version ?? string.Empty).Trim().TrimStart('v', 'V').Split('-', '+')[0];

    private static bool IsVersionNewer(string candidate, string current)
    {
        if (Version.TryParse(NormalizeVersion(candidate), out var latest) &&
            Version.TryParse(NormalizeVersion(current), out var installed))
        {
            return latest > installed;
        }
        return false;
    }
}