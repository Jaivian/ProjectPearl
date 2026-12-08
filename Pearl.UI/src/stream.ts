import { type MediaItem, type StreamingSource } from './data';
import { nativeFetchJson } from './api';

// ---------- constants ----------
const STORAGE_KEY = 'pearl_sources';
const DEBRID_KEY = 'pearl_debrid';
const TORRENTIO_BASE = 'https://torrentio.strem.fun';
const TMDB_KEY = '63f16b494b9c234af1a87fa7c0e488ac'; // or: import.meta.env.VITE_TMDB_KEY
const KITSU_MAPPINGS = 'https://kitsu.io/api/edge/mappings';

// Extra Torrentio options always applied (see https://torrentio.strem.fun/configure).
// e.g. ['providers=yts,eztv,nyaasi,animetosho', 'sort=seeders']
const BASE_OPTIONS: string[] = ['qualityfilter=scr,cam'];

const STREAM_TTL = 10 * 60 * 1000; // 10 minutes
const MAX_RESULTS = 25;
const MIN_SEEDERS = 5; // torrent-only mode: preferred minimum, relaxed if nothing passes
const PREFER_4K = false; // debrid mode: 4K/HEVC often fails in browsers, so 1080p ranks first
const DEBUG = true; // set true to log each step to the console

// Torrentio infoHash results carry no trackers, so add some for torrent-only mode.
const TRACKERS = [
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://open.stealth.si:80/announce',
  'udp://tracker.torrent.eu.org:451/announce',
  'udp://exodus.desync.com:6969/announce',
  'udp://tracker.openbittorrent.com:6969/announce'
]
  .map((t) => `&tr=${encodeURIComponent(t)}`)
  .join('');

type Quality = StreamingSource['quality'];

function log(...args: unknown[]) {
  if (DEBUG) console.log('[stream]', ...args);
}

// ---------- debrid config ----------
// Provider ids are the option names Torrentio expects in its config path.
export const DEBRID_PROVIDERS = [
  { id: 'realdebrid', label: 'Real-Debrid' },
  { id: 'torbox', label: 'TorBox' },
  { id: 'alldebrid', label: 'AllDebrid' },
  { id: 'premiumize', label: 'Premiumize' },
  { id: 'debridlink', label: 'Debrid-Link' },
  { id: 'easydebrid', label: 'EasyDebrid' },
  { id: 'offcloud', label: 'Offcloud' },
  { id: 'putio', label: 'Put.io (clientId@token)' }
] as const;

export interface DebridConfig {
  provider: (typeof DEBRID_PROVIDERS)[number]['id'];
  key: string;
}

export function getDebridConfig(): DebridConfig | null {
  try {
    const raw = JSON.parse(localStorage.getItem(DEBRID_KEY) || 'null');
    return raw?.provider && raw?.key ? raw : null;
  } catch {
    return null;
  }
}

export function setDebridConfig(cfg: DebridConfig) {
  localStorage.setItem(DEBRID_KEY, JSON.stringify({ provider: cfg.provider, key: cfg.key.trim() }));
  streamCache.clear(); // cached results were built for the previous config
}

export function clearDebridConfig() {
  localStorage.removeItem(DEBRID_KEY);
  streamCache.clear();
}

// Builds e.g. https://torrentio.strem.fun/qualityfilter=scr,cam|realdebrid=KEY/stream
function getTorrentioStreamBase(): string {
  const options = [...BASE_OPTIONS];
  const debrid = getDebridConfig();
  if (debrid) {
    const key = encodeURIComponent(debrid.key).replace(/%40/g, '@'); // put.io needs a literal @
    options.push(`${debrid.provider}=${key}`);
  }
  const segment = options.length ? `/${options.join('|')}` : '';
  return `${TORRENTIO_BASE}${segment}/stream`;
}

// Hide secrets before anything is logged.
function redact(url: string): string {
  let out = url.replace(TMDB_KEY, '***');
  const debrid = getDebridConfig();
  if (debrid) out = out.split(debrid.key).join('***');
  return out;
}

// ---------- saved embed sources ----------
export interface SourceTemplate {
  name: string;
  movieTemplate: string;
  tvTemplate: string;
}

export function getSavedSources(): SourceTemplate[] {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
  } catch {
    return [];
  }
}

export function saveSource(source: SourceTemplate) {
  const list = getSavedSources().filter((s) => s.name !== source.name);
  list.push(source);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
}

export function deleteSource(name: string) {
  const list = getSavedSources().filter((s) => s.name !== name);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
}

export function getEmbedStreams(item: MediaItem, season = 1, episode = 1): StreamingSource[] {
  if (item.streams.length > 0) return item.streams;
  if (item.category === 'sports') return [];

  const id = item.id.replace(/^(tmdb-movie-|tmdb-tv-|anilist-)/, '');

  return getSavedSources().map((src, i) => {
    const rawUrl = item.category === 'movie' ? src.movieTemplate : src.tvTemplate;
    const url = rawUrl
      .replace('{id}', id)
      .replace('{s}', String(season))
      .replace('{e}', String(episode));

    return {
      id: `src-${i}`,
      label: `${src.name} • ${item.title}`,
      quality: '1080p',
      size: 'HLS Stream',
      seeders: 0,
      magnetOrURL: url
    };
  });
}

// ---------- helpers ----------
function toQuality(raw: string): Quality {
  const q = raw.toLowerCase();
  if (q.includes('4k') || q.includes('2160')) return '4K HDR';
  if (q.includes('720')) return '720p';
  return '1080p'; // default for 1080p and anything unrecognized
}

function sizeToGB(size: string): number {
  const m = size.match(/([\d.]+)\s*([KMGT])B/i);
  if (!m) return 0;
  const n = parseFloat(m[1]);
  switch (m[2].toUpperCase()) {
    case 'T':
      return n * 1024;
    case 'G':
      return n;
    case 'M':
      return n / 1024;
    default:
      return n / 1048576;
  }
}

// Penalize formats browsers/WebViews commonly can't decode. Tune to your platform.
function decodeRisk(label: string): number {
  const l = label.toLowerCase();
  let risk = 0;
  if (/x265|hevc|h\.?265/.test(l)) risk += 40;
  if (/av1/.test(l)) risk += 40;
  if (/hdr|dv|dolby.?vision|10.?bit/.test(l)) risk += 30;
  if (/dts|truehd|atmos/.test(l)) risk += 30;
  if (/remux/.test(l)) risk += 20;
  return risk;
}

function hasExactSeasonEpisodeTag(title: string, season: number, episode: number, isAnime: boolean): boolean {
  const clean = title.split('\n')[0];
  const ePad = String(episode).padStart(2, '0');
  const sPad = String(season).padStart(2, '0');

  const exactPatterns = [
    new RegExp(`\\bS0?${season}\\s*E0*${episode}(?!\\d)`, 'i'),
    new RegExp(`\\bS(?:${season}|${sPad})[-_.]?0*${ePad}(?!\\d)`, 'i'),
    new RegExp(`\\b${season}x0*${episode}(?!\\d)`, 'i')
  ];

  if (exactPatterns.some((rx) => rx.test(clean))) return true;

  if (isAnime) {
    return (
      new RegExp(`(?:^|[\\s._\\-\\[\\(])(?:E|EP)\\s*0*${episode}(?!\\d)`, 'i').test(clean) ||
      new RegExp(`\\s-\\s0*${episode}(?:v\\d)?(?:[\\s._\\-\\[\\(]|$)`).test(clean)
    );
  }

  return false;
}

// Higher is better.
function scoreStream(s: StreamingSource): number {
  const risk = decodeRisk(s.label);
  const isDirect = s.magnetOrURL.startsWith('http');
  if (isDirect) {
    // Debrid: speed isn't peer-limited, so rank by playability (quality and decode risk).
    // Size only matters a little, since download speed isn't the bottleneck.
    const q = s.quality === '1080p' ? 20 : s.quality === '4K HDR' ? (PREFER_4K ? 30 : 10) : 5;
    return 1000 + q - risk - sizeToGB(s.size) * 0.1;
  }
  // Torrent: favor seeders, penalize huge files and 4K (buffer-prone) plus risky codecs.
  return s.seeders - sizeToGB(s.size) * 5 - (s.quality === '4K HDR' ? 200 : 0) - risk;
}

function withTimeout<T>(p: Promise<T>, ms = 4500): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      }
    );
  });
}

// Logs the (redacted) URL when a request fails.
async function fetchJson(url: string) {
  try {
    return await nativeFetchJson(url);
  } catch (e) {
    console.warn('[stream] request failed:', redact(url), e);
    throw e;
  }
}

const idCache = new Map<string, string>(); // only successful lookups are cached
const streamCache = new Map<string, { at: number; data: StreamingSource[] }>();

// ---------- ID resolution ----------
// TMDB id -> IMDb id (Torrentio only understands tt... and kitsu:...)
async function getImdbId(item: MediaItem): Promise<string | null> {
  if (/^tt\d+$/.test(item.id)) return item.id;
  const cached = idCache.get(item.id);
  if (cached) return cached;

  // Accepts "tmdb-movie-123", "tmdb-tv-123" and a bare "tmdb-123" (kind taken from category).
  const m = item.id.match(/^tmdb-(?:(movie|tv)-)?(\d+)$/);
  if (!m) {
    log('unrecognized id format, cannot resolve IMDb id:', item.id);
    return null;
  }
  const kind = m[1] || (item.category === 'movie' ? 'movie' : 'tv');

  try {
    const data = await withTimeout(
      fetchJson(`https://api.themoviedb.org/3/${kind}/${m[2]}/external_ids?api_key=${TMDB_KEY}`)
    );
    const imdb: string | null = data?.imdb_id || null;
    if (imdb) idCache.set(item.id, imdb);
    else log('TMDB returned no imdb_id for', item.id);
    return imdb;
  } catch {
    return null;
  }
}

// AniList id -> Kitsu id
async function getKitsuId(item: MediaItem): Promise<string | null> {
  const cached = idCache.get(item.id);
  if (cached) return cached;

  const anilistId = item.id.replace(/^anilist-/, '');
  if (!/^\d+$/.test(anilistId)) return null;

  try {
    const url =
      `${KITSU_MAPPINGS}?filter%5BexternalSite%5D=anilist%2Fanime` +
      `&filter%5BexternalId%5D=${anilistId}&include=item`;
    const data = await withTimeout(fetchJson(url));
    const kitsuId: string | null = data?.data?.[0]?.relationships?.item?.data?.id || null;
    if (kitsuId) idCache.set(item.id, kitsuId);
    else log('no Kitsu mapping for', item.id);
    return kitsuId;
  } catch {
    return null;
  }
}

// ---------- Torrentio ----------
// With debrid, Torrentio labels results in `name`, e.g. "[RD+] Torrentio\n1080p" (instantly
// available/cached) vs "[RD download] Torrentio\n1080p" (must be downloaded to the debrid first).
function isCachedDebrid(s: any): boolean {
  return /\+\]/.test(String(s.name || '').split('\n')[0]);
}

function matchesRequestedEpisode(title: string, season: number, episode: number, isAnime: boolean): boolean {
  const cleanTitle = title.split('\n')[0];

  // 1. Reject universal movie/special/extra tags
  if (/\b(movie|movies|film|special|specials|ova|ona|recap|episode\s+of)\b/i.test(cleanTitle)) {
    return false;
  }

  // 2. Match explicit SxxExx (1 to 4 digits)
  const seMatch = cleanTitle.match(/\bS(\d{1,2})\s*E(\d{1,4})\b/i);
  if (seMatch) {
    const s = parseInt(seMatch[1], 10);
    const e = parseInt(seMatch[2], 10);
    return isAnime ? e === episode : s === season && e === episode;
  }

  const compactMatch = cleanTitle.match(/\bS(\d{1,2})[-_.]?(\d{2,4})(?!\d)/i);
  if (compactMatch) {
    const s = parseInt(compactMatch[1], 10);
    const e = parseInt(compactMatch[2], 10);
    return isAnime ? e === episode : s === season && e === episode;
  }

  // 3. Match explicit 1x02 format
  const xMatch = cleanTitle.match(/\b(\d{1,2})x(\d{1,4})\b/i);
  if (xMatch) {
    const s = parseInt(xMatch[1], 10);
    const e = parseInt(xMatch[2], 10);
    return isAnime ? e === episode : s === season && e === episode;
  }

  // 4. Match explicit episode numbers: E02, EP0002, Episode 2, "- 0002 ", "[0002]"
  const epMatch =
    cleanTitle.match(/(?:^|[\s._\-\[\(])(?:E|EP|Episode)\s*0*(\d{1,4})(?!\d)/i) ||
    cleanTitle.match(/\s-\s0*(\d{1,4})(?:v\d)?(?:[\s._\-\[\(]|$)/) ||
    cleanTitle.match(/\[0*(\d{1,4})(?:v\d)?\]/);
  if (epMatch) {
    return parseInt(epMatch[1], 10) === episode;
  }

  // 5. Allow multi-episode batch packs (e.g., 0001-1100, Batch, Complete, Season 1)
  if (/\b(batch|complete|season\s*\d+|s\d{1,2})\b/i.test(cleanTitle) || /\b0*1\s*[-~]\s*\d{2,4}\b/.test(cleanTitle)) {
    return true;
  }

  // Reject un-numbered standalone releases (typically movies/specials)
  return false;
}

function parseStreams(rawStreams: any[], item: MediaItem, season = 1, episode = 1): StreamingSource[] {
  const debridOn = !!getDebridConfig();
  const isMovie = item.category === 'movie';
  const isAnime = item.id.startsWith('anilist-') || (item.category as string) === 'anime';

  let raw = rawStreams.filter((s) => s && (s.infoHash || s.url));

  // Filter out wrong-episode releases for TV shows and Anime
  if (!isMovie) {
    const episodeMatched = raw.filter((s) =>
      matchesRequestedEpisode(String(s.title || ''), season, episode, isAnime)
    );
    // Keep filtered list if matches exist; fall back to raw only if Torrentio returned nothing matching
    if (episodeMatched.length > 0) {
      raw = episodeMatched;
    }
  }

  if (debridOn) {
    // Only instantly-available results; fall back to everything if none are cached.
    const cachedOnly = raw.filter((s) => s.url && isCachedDebrid(s));
    log(`debrid: ${cachedOnly.length} cached of ${raw.length}`);
    if (cachedOnly.length > 0) raw = cachedOnly;
  }

  const all = raw.map((s, i): StreamingSource => {
    const [name = item.title, ...meta] = String(s.title || '').split('\n');
    const metaLine = meta.join(' ');
    return {
      id: s.infoHash || `torrentio-${i}`,
      label: name,
      quality: toQuality(String(s.name || '').split('\n')[1] || ''),
      size: metaLine.match(/💾\s*([\d.]+\s*[KMGT]B)/i)?.[1] || 'Unknown',
      // Direct (debrid) URLs have no meaningful seeder count; treat them as healthy.
      seeders: s.url ? 999 : Number(metaLine.match(/👤\s*(\d+)/)?.[1] ?? 0),
      magnetOrURL:
        s.url || `magnet:?xt=urn:btih:${s.infoHash}&dn=${encodeURIComponent(name)}${TRACKERS}`
    };
  });

  let sizedPool = all;
  if (!isMovie) {
    const maxSingleEpGB = isAnime ? 5 : 8;
    const singleEpSized = all.filter((s) => {
      const gb = sizeToGB(s.size);
      return gb === 0 || gb <= maxSingleEpGB;
    });
    if (singleEpSized.length > 0) {
      sizedPool = singleEpSized;
    }
  }

  // Prefer healthy torrents, but never return an empty list if streams exist.
  const healthy = sizedPool.filter((s) => s.seeders >= MIN_SEEDERS);
  const pool = healthy.length > 0 ? healthy : sizedPool;
  log(`parsed ${all.length} streams, ${healthy.length} healthy`);

  return pool
    .sort((a, b) => {
      const aExact = !isMovie && hasExactSeasonEpisodeTag(a.label, season, episode, isAnime) ? 1 : 0;
      const bExact = !isMovie && hasExactSeasonEpisodeTag(b.label, season, episode, isAnime) ? 1 : 0;
      if (aExact !== bExact) return bExact - aExact;
      return scoreStream(b) - scoreStream(a);
    })
    .slice(0, MAX_RESULTS);
}
/**
 * Fetches streams for movies, TV shows and anime.
 * Uses debrid (direct HTTP links) when configured via setDebridConfig(), otherwise magnets.
 * Sports are not supported yet (Torrentio has no sports catalog) and return [].
 * Call this early (e.g. when the details page opens) so the cache makes playback instant.
 */
export async function getOutOfBoxStreams(
  item: MediaItem,
  season = 1,
  episode = 1
): Promise<StreamingSource[]> {
  if (item.streams.length > 0) return item.streams;
  if (item.category === 'sports') return [];

  try {
    const isAnime = item.id.startsWith('anilist-') || (item.category as string) === 'anime';
    const isMovie = item.category === 'movie';
    log('request', { id: item.id, category: item.category, isAnime, isMovie, season, episode });

    let type: 'movie' | 'series' | 'anime';
    let videoId: string;

    if (isAnime) {
      const kitsu = await getKitsuId(item);
      if (!kitsu) return [];
      type = 'anime';
      // Each Kitsu entry is a single season, so `season` is ignored.
      videoId = isMovie ? `kitsu:${kitsu}` : `kitsu:${kitsu}:${episode}`;
    } else {
      const imdb = await getImdbId(item);
      if (!imdb) return [];
      type = isMovie ? 'movie' : 'series';
      videoId = isMovie ? imdb : `${imdb}:${season}:${episode}`;
    }

    const path = `${type}/${videoId}`;
    const cached = streamCache.get(path);
    if (cached && Date.now() - cached.at < STREAM_TTL) {
      log('cache hit', path);
      return cached.data;
    }

    const url = `${getTorrentioStreamBase()}/${path}.json`;
    log('fetching', redact(url));
    // Debrid lookups check availability on the provider, so allow a bit more time.
    const data = await withTimeout(fetchJson(url), 20000);
    const streams = parseStreams(data?.streams || [], item, season, episode);

    if (streams.length > 0) streamCache.set(path, { at: Date.now(), data: streams });
    return streams;
  } catch (e) {
    log('failed', e);
    return [];
  }
}

