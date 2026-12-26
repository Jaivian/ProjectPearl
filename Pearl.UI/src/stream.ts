import { type MediaItem, type StreamingSource } from './data';
import { nativeFetchJson, nativePostJson, LIVETV_PREFIX, LIVETV_CATEGORY, ensureHanimeIndex, isAdultEnabled, pickAnimeHit } from './api';
import { getHanimeSource } from './hanime';

// ---------- constants ----------
const STORAGE_KEY = 'pearl_sources';
const DEBRID_KEY = 'pearl_debrid';
const COMET_KEY = 'pearl_comet';
const MEDIAFUSION_KEY = 'pearl_mediafusion';

// Paste your configured addon links here (from each addon's /configure page), or leave '' and set them at
// runtime with setCometUrl() / setMediaFusionUrl(). These links embed your debrid key, so anything pasted
// here ships inside your bundle: fine for a private build, not for anything you distribute.
const DEFAULT_COMET_URL = 'https://comet.elfhosted.com/eyJtYXhSZXN1bHRzUGVyUmVzb2x1dGlvbiI6MCwibWF4U2l6ZSI6MCwiY2FjaGVkT25seSI6ZmFsc2UsInNvcnRDYWNoZWRVbmNhY2hlZFRvZ2V0aGVyIjpmYWxzZSwicmVtb3ZlVHJhc2giOnRydWUsInJlc3VsdEZvcm1hdCI6WyJhbGwiXSwiZGVicmlkU2VydmljZXMiOlt7InNlcnZpY2UiOiJyZWFsZGVicmlkIiwiYXBpS2V5IjoiS0tJMzZRUU9NR1FUT0hZM0RHT0ZXMjdOWVJRRURKUVBDNFRaWlZMWFNGWERYSDZPRjQ1USJ9XSwiZW5hYmxlVG9ycmVudCI6ZmFsc2UsImRlZHVwbGljYXRlU3RyZWFtcyI6dHJ1ZSwic2NyYXBlRGVicmlkQWNjb3VudFRvcnJlbnRzIjp0cnVlLCJkZWJyaWRTdHJlYW1Qcm94eVBhc3N3b3JkIjoiIiwibGFuZ3VhZ2VzIjp7InJlcXVpcmVkIjpbXSwiYWxsb3dlZCI6W10sImV4Y2x1ZGUiOltdLCJwcmVmZXJyZWQiOltdfSwicmVzb2x1dGlvbnMiOnt9LCJvcHRpb25zIjp7InJlbW92ZV9yYW5rc191bmRlciI6LTEwMDAwMDAwMDAwLCJhbGxvd19lbmdsaXNoX2luX2xhbmd1YWdlcyI6ZmFsc2UsInJlbW92ZV91bmtub3duX2xhbmd1YWdlcyI6ZmFsc2V9fQ==/manifest.json'; // https://comet.elfhosted.com/configure
const DEFAULT_MEDIAFUSION_URL = 'https://mediafusion.elfhosted.com/D-Yk9F8Bu8wxL8joxZmBtQqUKuOXscs9ns2972yeaevCL5XEHeezAxiOaZ44u53qTwgGf_No5G-xXT2Feuwp6DEesEKdDoi_jfTdeSEJ9XFzlONVEREc9YQFAcC8bTNT4ESX2jIiataUmai4bI0N-YeQGgKmyP4OWRTBayzthxA4r-nQBIIRP7R-Um_urvuq_gcAhxSzRYHutNlocwQIYb-udBtxMexr1RhEt6fhlq8atly3SmUtPUQ-2xLWp_qzM02_zLddL_32vlmrAVC9LIyBgBmdPzfKfLOXNzmw9AxPUjoFpRaf8ryhHTFUdf4x_gaCjwb1syFDrly2yJMIN4oVUtsklFoJVVvkkahNZOQFlLWGI8llKXWIK5CK_JafjymCCqSOvn1Pbuec0Hxigy8zVWannoBi7A39EvFMD_a5e36A0ArDl4y11g_HzszlzK5fAulH3X9wc3EoCsb-2DFBnX0ppyhQswzqJ9KqIZeUF1uQKhvuM7v5zWELpm_6e2IU9nmJXG0C5sDOVZ7Sb4p6PFaxhyA3lPmMw7soog1HBYJE1qtz8UEpJqRBJT-U1y2KsiINvUUM38euTKaszjaq2rtiNdIPF05HLtkO1xcd5JXYlwX3irH9LhqHxg-6ymDIuSu-_-JlsRMGzsFpsdwRxrx7APQXQOe9nsGE1T5UuKG0KtaO1MZJvUVK5V1B0TxGvNhXOLgDdHHznEIYH7dpwZUz8GGz4UKafaenR_pQNHu_Q0AymwA3zSegHtR7YfCwBjqTpRACR5I1dG9fJDMFnmgXXOBD7O3k7Pn5FAx3NG3GKXm2yVeyZl__uP6AmOOabSMik_cA4LSM6tmKDqUzYGLBxt8smRvwgh8iGHxd4Rkwy6I6S6SQ4x-yNowKr2J0YJI-fm7GNxu4yYdZKnEaysqNadqo8DYXTpB5R4vl1QSqNaIFblh_X3m4-iN9baXRxfa__7hvXCbUVA4Qxd8FFL_ZVZla-y284FQf1JyEQI_crkeLwEYUT3s_o6ZHr3epQRRGwZhaZUR_DH2s-ksjs__kjexiBWFYG7THmdQQCEQcOzE5XMWJeAkse7s5qOF94rN2_xDxDsydHkerhE5zZAOkScpiAzQbHtjOq9mCaHqy_smzHRRmsbVSgozYwU717t4umWcE0pgB0w9KKvGxOB606ws0AJnHwxkjoAV_bgjOdPVgViHAxAQ6bVtUHa9YXmvQKrycpDaJ6NAO7Ocw/manifest.json'; // https://mediafusion.elfhosted.com/configure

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
const TORRENTIO_TIMEOUT = 20000;
const COMET_TIMEOUT = 15000; // Comet may scrape live on a cache miss, so give it time (it never blocks other sources)
const MEDIAFUSION_TIMEOUT = 15000; // same for MediaFusion
const UNKNOWN_SEEDERS = MIN_SEEDERS; // addons don't always report seeders; treat as 'healthy but not top-ranked'

// Live TV stream cache lifetime (channel listing and LIVETV_PREFIX/LIVETV_CATEGORY live in api.ts).
const LIVETV_STREAM_TTL = 2 * 60 * 1000; // live URLs can expire, so cache them briefly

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

// ---------- Comet / MediaFusion config ----------
// Both addons store their settings (including your debrid key) inside the URL you get from their
// /configure page: https://<host>/<config>/manifest.json. Paste that URL in settings; we keep the base
// without /manifest.json.
export function normalizeCometUrl(input: string): string | null {
  const base = input
    .trim()
    .replace(/^stremio:\/\//i, 'https://')
    .replace(/\/manifest\.json.*$/i, '')
    .replace(/\/+$/, '');
  return /^https?:\/\/[^/\s]+/i.test(base) ? base : null;
}

// Alias with an accurate name; the Comet name stays exported for existing callers.
export const normalizeAddonUrl = normalizeCometUrl;

function readSavedBase(key: string, fallback: string): string | null {
  try {
    const saved = localStorage.getItem(key);
    if (saved) return saved;
  } catch {
    // storage unavailable: fall through to the built-in link
  }
  return normalizeCometUrl(fallback);
}

export function getCometBase(): string | null {
  return readSavedBase(COMET_KEY, DEFAULT_COMET_URL);
}

export function setCometUrl(url: string): boolean {
  const base = normalizeCometUrl(url);
  if (!base) return false;
  localStorage.setItem(COMET_KEY, base);
  streamCache.clear(); // cached results were built without/with a different Comet config
  return true;
}

export function clearCometUrl() {
  localStorage.removeItem(COMET_KEY);
  streamCache.clear();
}

export function getMediaFusionBase(): string | null {
  return readSavedBase(MEDIAFUSION_KEY, DEFAULT_MEDIAFUSION_URL);
}

export function setMediaFusionUrl(url: string): boolean {
  const base = normalizeCometUrl(url);
  if (!base) return false;
  localStorage.setItem(MEDIAFUSION_KEY, base);
  streamCache.clear();
  return true;
}

export function clearMediaFusionUrl() {
  localStorage.removeItem(MEDIAFUSION_KEY);
  streamCache.clear();
}

// Addons queried alongside Torrentio. Adding another Stremio addon later is one more entry here.
interface AddonSource {
  label: string;
  base: string;
  timeout: number;
}

function getAddonSources(): AddonSource[] {
  const sources: AddonSource[] = [];
  const comet = getCometBase();
  if (comet) sources.push({ label: 'Comet', base: comet, timeout: COMET_TIMEOUT });
  const mf = getMediaFusionBase();
  if (mf) sources.push({ label: 'MediaFusion', base: mf, timeout: MEDIAFUSION_TIMEOUT });
  return sources;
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
  let out = TMDB_KEY ? url.split(TMDB_KEY).join('***') : url; // (an empty key would match everywhere)
  const debrid = getDebridConfig();
  if (debrid) out = out.split(debrid.key).join('***');
  for (const src of getAddonSources()) {
    // each addon's config segment can contain your debrid key
    const origin = src.base.match(/^https?:\/\/[^/]+/i)?.[0] ?? '';
    out = out.split(src.base).join(`${origin}/***`);
  }
  return out;
}

// ---------- saved embed sources ----------
export interface SourceTemplate {
  name: string;
  movieTemplate: string;
  tvTemplate: string;
  /**
   * For AniList anime, used instead of the TMDB route. Placeholders (case-insensitive, any alias works):
   *   AniList id  {anilist} {anilist_id}      MyAnimeList id  {mal} {MALid}
   *   episode     {e} {episode} {number}      audio (sub / dub)  {audio} {subOrDub}
   * A source whose template needs an id Pearl could not find is skipped (or uses its TMDB movie/tv route instead).
   */
  animeTemplate?: string;
  sandbox?: string | false;
  /** Content-type pills shown next to the source in the links list (e.g. 'Movies', 'Anime'). */
  tags?: string[];
}

// vidsrc.cc was replaced by vidsrc.sh (https://vidsrc.sh/vidsrc/docs/). Saved sources win over DEFAULT_EMBED_SOURCES
// whenever any exist, so a stale vidsrc.cc entry both plays nothing and hides the built-in VidSrc. It is rewritten on read.
const LEGACY_VIDSRC_RE = /^https?:\/\/(?:[\w-]+\.)*vidsrc\.cc(?:[:/?#]|$)/i;
const VIDSRC_SH_RE = /^https?:\/\/vidsrc\.sh\//i;

function isLegacyVidsrcSource(s: any): boolean {
  return (
    !!s &&
    [s.movieTemplate, s.tvTemplate].some((t) => typeof t === 'string' && LEGACY_VIDSRC_RE.test(t.trim()))
  );
}

// Vidrift's docs: a sandboxed iframe cannot play, and its player checks for one. A Vidrift entry saved by an older Pearl
// (or edited by hand) can still carry a sandbox value, and localStorage is per origin: the packaged app is served from
// https://pearl.local and a dev run from 127.0.0.1:5173, so the .exe can hold a saved entry a dev run never had. Such a
// value is cleared on read (and saved as `sandbox: false`), so it can never reach the iframe.
const VIDRIFT_URL_RE = /^https?:\/\/(?:[\w-]+\.)*vidrift\.(?:net|in)(?:[:/?#]|$)/i;
let vidriftSandboxCleared = false;

/** True once, this app start, a saved Vidrift entry's sandbox had to be cleared (diagnostics only). */
export function wasVidriftSandboxCleared(): boolean {
  return vidriftSandboxCleared;
}

function isVidriftSource(s: any): boolean {
  return (
    !!s &&
    [s.movieTemplate, s.tvTemplate].some((t) => typeof t === 'string' && VIDRIFT_URL_RE.test(t.trim()))
  );
}

function clearVidriftSandbox(list: SourceTemplate[]): { list: SourceTemplate[]; changed: boolean } {
  let changed = false;
  const out = list.map((s) => {
    if (!isVidriftSource(s) || typeof s.sandbox !== 'string' || s.sandbox.trim().length === 0) return s;
    changed = true;
    return { ...s, sandbox: false as const };
  });
  if (changed) vidriftSandboxCleared = true;
  return { list: out, changed };
}

function migrateSavedSources(list: SourceTemplate[]): { list: SourceTemplate[]; changed: boolean } {
  const cleared = clearVidriftSandbox(list);
  const legacy = migrateLegacyVidsrc(cleared.list);
  const auto = migrateOldAutoEmbed(legacy.list);
  return { list: auto.list, changed: cleared.changed || legacy.changed || auto.changed };
}

// A saved copy of the old autoembed.cc entry would otherwise keep overriding the new default.
const OLD_AUTOEMBED_RE = /^https?:\/\/(?:[\w-]+\.)*autoembed\.cc(?:[:/?#]|$)/i;

function migrateOldAutoEmbed(list: SourceTemplate[]): { list: SourceTemplate[]; changed: boolean } {
  const modern = DEFAULT_EMBED_SOURCES.find((d) => d.name === 'AutoEmbed')!;
  let changed = false;
  const out = list.map((s) => {
    const isOld = [s?.movieTemplate, s?.tvTemplate].some((t) => typeof t === 'string' && OLD_AUTOEMBED_RE.test(t.trim()));
    if (!isOld) return s;
    changed = true;
    return { ...s, movieTemplate: modern.movieTemplate, tvTemplate: modern.tvTemplate, sandbox: modern.sandbox };
  });
  return { list: out, changed };
}

function migrateLegacyVidsrc(list: SourceTemplate[]): { list: SourceTemplate[]; changed: boolean } {
  if (!list.some(isLegacyVidsrcSource)) return { list, changed: false };

  // Only legacy entries were saved: drop them, so DEFAULT_EMBED_SOURCES (which already has VidSrc) apply again.
  if (list.every(isLegacyVidsrcSource)) return { list: [], changed: true };

  // Mixed list: swap the first legacy entry for the vidsrc.sh one (unless the user already saved one) and drop the rest.
  const modern = DEFAULT_EMBED_SOURCES.find((d) => d.name === 'VidSrc');
  let needsModern = !!modern && !list.some((s) => !isLegacyVidsrcSource(s) && VIDSRC_SH_RE.test(String(s?.movieTemplate ?? '')));
  const out: SourceTemplate[] = [];
  for (const s of list) {
    if (!isLegacyVidsrcSource(s)) {
      out.push(s);
    } else if (needsModern && modern) {
      out.push({ ...modern });
      needsModern = false;
    }
  }
  return { list: out, changed: true };
}

export function getSavedSources(): SourceTemplate[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    const { list, changed } = migrateSavedSources(Array.isArray(parsed) ? parsed : []);
    if (changed) {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
      } catch {
        // storage not writable: the migrated list is still returned for this session
      }
    }
    return list;
  } catch {
    return [];
  }
}

export function saveSource(source: SourceTemplate) {
  const list = getSavedSources().filter((s) => s.name !== source.name);
  list.push(isVidriftSource(source) ? { ...source, sandbox: false } : source); // Vidrift is never sandboxed
  localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
}

export function deleteSource(name: string) {
  const list = getSavedSources().filter((s) => s.name !== name);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
}

const ERROR_STREAM_TEXT_RE =
  /Invalid MediaFusion configuration|OBSOLETE CONFIGURATION,\s*PLEASE RE-CONFIGURE/i;
const ERROR_STREAM_URL_RE = /\/static\/exceptions\//i;

function isAddonErrorStream(s: any): boolean {
  const combinedText = [
    s?.name,
    s?.title,
    s?.description,
    s?.behaviorHints?.filename
  ]
    .filter(Boolean)
    .join(' ');
  const url = typeof s?.url === 'string' ? s.url : '';
  return ERROR_STREAM_TEXT_RE.test(combinedText) || ERROR_STREAM_URL_RE.test(url);
}


export interface EmbedSourceTemplate {
  name: string;
  movieTemplate: string;
  tvTemplate: string;
  animeTemplate?: string;
  sandbox?: string | false;
  /** Content-type pills shown next to the source in the links list. */
  tags?: string[];
}

// Content-type tags. 'Limited Anime' marks partial anime coverage (styled with its own amber tint).
const TAGS_FULL_COVERAGE = ['Movies', 'TV Shows', 'Anime'];
const TAGS_LIMITED_ANIME = ['Movies', 'TV Shows', 'Limited Anime'];
export const TORRENT_SOURCE_TAGS = ['All'];

// Default order = default selection order: VidRift (index 0), VidLink, VidSrc, then the rest in their existing order.
// Pearl also ranks by name at display time (orderEmbedsByPreference in main.ts), so saved lists and the built-in
// VidRift / VidSrc entries follow the same order.

const DEFAULT_EMBED_SOURCES: EmbedSourceTemplate[] = [
  {
    name: 'VidRift',
    movieTemplate: 'https://embed.vidrift.net/embed/movie/{id}',
    tvTemplate: 'https://embed.vidrift.net/embed/tv/{id}/{s}/{e}',
    animeTemplate: 'https://embed.vidrift.net/embed/anilist/{anilist_id}/{episode}',
    sandbox: false,
    tags: TAGS_FULL_COVERAGE,
  },
  {
    name: 'VidLink',
    movieTemplate: 'https://vidlink.pro/movie/{id}?primaryColor=7dd3fc&autoplay=true',
    tvTemplate: 'https://vidlink.pro/tv/{id}/{s}/{e}?primaryColor=7dd3fc&autoplay=true',
    sandbox: 'allow-scripts allow-same-origin allow-forms allow-presentation',
    tags: TAGS_FULL_COVERAGE,
  },
  {
    name: 'VidNest',
    // Docs: https://vidnest.fun/ . main.ts adds ?startAt= when there is progress to resume.
    movieTemplate: 'https://vidnest.fun/movie/{id}',
    tvTemplate: 'https://vidnest.fun/tv/{id}/{s}/{e}',
    animeTemplate: 'https://vidnest.fun/anime/{anilist}/{e}/{audio}',
    sandbox: false, // the player refuses to run sandboxed ("Remove sandboxing")
    tags: TAGS_FULL_COVERAGE,
  },
  {
    name: 'VidSrc',
    // {id}: numeric TMDB id (what Pearl has) or an IMDb tt... id; both are accepted by the embed route.
    // Optional ?startAt= / ?ds_lang= are added by main.ts (buildVidsrcEmbedUrl / withFreshVidsrcResume) via URL.searchParams.
    movieTemplate: 'https://vidsrc.sh/embed/movie/{id}',
    tvTemplate: 'https://vidsrc.sh/embed/tv/{id}/{s}/{e}',
    sandbox: false, // like VidRift: the player does not run inside a sandboxed iframe
    tags: TAGS_LIMITED_ANIME,
  },
  {
    name: 'AutoEmbed',
    // Docs: https://autoembed.me/api/ (TMDB routes). main.ts adds ?resumeAt= when there is progress to resume.
    movieTemplate: 'https://autoembed.me/movie/tmdb/{id}?autoplay=1&color=7dd3fc',
    tvTemplate: 'https://autoembed.me/tv/tmdb/{id}-{s}-{e}?autoplay=1&color=7dd3fc',
    sandbox: false,
    tags: TAGS_LIMITED_ANIME,
  },
  {
    name: '2Embed',
    movieTemplate: 'https://www.2embed.cc/embed/{id}',
    tvTemplate: 'https://www.2embed.cc/embedtv/{id}&s={s}&e={e}',
    sandbox: 'allow-scripts allow-same-origin allow-forms allow-presentation',
    tags: TAGS_LIMITED_ANIME,
  },
];

// Tags for a listed HTTP / embed source. A saved source's own tags win; the built-in providers (including the
// Vidrift / VidSrc.sh entries main.ts builds itself) are matched by label or host; anything else has none.
const PROVIDER_TAG_RULES: { re: RegExp; tags: string[] }[] = [
  { re: /vidrift/i, tags: TAGS_FULL_COVERAGE },
  { re: /vidlink/i, tags: TAGS_FULL_COVERAGE },
  { re: /vidsrc/i, tags: TAGS_LIMITED_ANIME },
  { re: /vidnest/i, tags: TAGS_FULL_COVERAGE },
  { re: /autoembed/i, tags: TAGS_LIMITED_ANIME },
  { re: /2embed/i, tags: TAGS_LIMITED_ANIME }
];

export function getSourceTags(label: string, url: string): string[] {
  const name = label.split(' \u2022 ')[0].trim();
  const saved = getSavedSources().find((s) => s?.name === name);
  if (saved && Array.isArray(saved.tags)) return saved.tags.filter((t) => typeof t === 'string' && t.trim() !== '');
  let host = '';
  try {
    host = new URL(url).hostname;
  } catch {
    // not a URL: label only
  }
  const rule = PROVIDER_TAG_RULES.find((r) => r.re.test(`${name} ${host}`));
  if (rule) return rule.tags;
  const def = DEFAULT_EMBED_SOURCES.find((d) => d.name.toLowerCase() === name.toLowerCase());
  return def?.tags ?? [];
}

interface TmdbMatch {
  tmdbId: number;
  mediaType: 'tv' | 'movie';
}

const anilistToTmdbCache = new Map<string, TmdbMatch | null>();
const anilistToTmdbInflight = new Map<string, Promise<TmdbMatch | null>>();

function normalizeLookupTitle(raw: string): string {
  return raw
    .replace(/\b(?:Season|S)\s*\d+\b/gi, '')
    .replace(/\b\d+(?:nd|rd|th)\s+Season\b/gi, '')
    .replace(/\b(?:Part|Cour)\s*\d+\b/gi, '')
    .replace(/[:\-–]\s*$/, '')
    .trim();
}

function extractSeasonFromTitle(title: string, fallbackSeason: number): number {
  const match =
    title.match(/\b(?:Season|S)\s*(\d+)\b/i) ||
    title.match(/\b(\d+)(?:nd|rd|th)\s+Season\b/i);
  return match ? Number(match[1]) : fallbackSeason;
}


async function resolveAnilistToTmdb(anilistId: string, item: MediaItem): Promise<TmdbMatch | null> {
  if (anilistToTmdbCache.has(anilistId)) {
    return anilistToTmdbCache.get(anilistId) ?? null;
  }

  const existing = anilistToTmdbInflight.get(anilistId);
  if (existing) return existing;

  const task = (async (): Promise<TmdbMatch | null> => {
    const key = TMDB_KEY.trim();
    const primaryTitle = normalizeLookupTitle(item.title || '');
    if (!key || !primaryTitle) {
      anilistToTmdbCache.set(anilistId, null);
      return null;
    }

    const year = typeof item.year === 'number' && item.year > 1900 ? String(item.year) : '';
    const preferMovie =
      item.episodes !== undefined &&
      item.episodes.length === 0 &&
      /\b(movie|film)\b/i.test(item.title || '');

    const searchEndpoint: 'movie' | 'tv' = preferMovie ? 'movie' : 'tv';
    const yearParam = year ? (preferMovie ? `&year=${year}` : `&first_air_date_year=${year}`) : '';

    try {
      const primaryUrl =
        `https://api.themoviedb.org/3/search/${searchEndpoint}?api_key=${encodeURIComponent(key)}` +
        `&query=${encodeURIComponent(primaryTitle)}${yearParam}`;
      const primaryData = await withTimeout(nativeFetchJson(primaryUrl), 4500);
      const primaryHit = pickAnimeHit(primaryData?.results, primaryTitle);

      if (primaryHit?.id) {
        const match: TmdbMatch = { tmdbId: Number(primaryHit.id), mediaType: searchEndpoint };
        anilistToTmdbCache.set(anilistId, match);
        return match;
      }

      const fallbackEndpoint: 'tv' | 'movie' = searchEndpoint === 'tv' ? 'movie' : 'tv';
      const fallbackUrl =
        `https://api.themoviedb.org/3/search/${fallbackEndpoint}?api_key=${encodeURIComponent(key)}` +
        `&query=${encodeURIComponent(primaryTitle)}`;
      const fallbackData = await withTimeout(nativeFetchJson(fallbackUrl), 4500);
      const fallbackHit = pickAnimeHit(fallbackData?.results, primaryTitle);

      if (fallbackHit?.id) {
        const match: TmdbMatch = { tmdbId: Number(fallbackHit.id), mediaType: fallbackEndpoint };
        anilistToTmdbCache.set(anilistId, match);
        return match;
      }

      anilistToTmdbCache.set(anilistId, null);
      return null;
    } catch {
      return null;
    } finally {
      anilistToTmdbInflight.delete(anilistId);
    }
  })();

  anilistToTmdbInflight.set(anilistId, task);
  return task;
}

export async function getEmbedStreams(
  item: MediaItem,
  season = 1,
  episode = 1
): Promise<StreamingSource[]> {
  if (item.streams.length > 0) return item.streams;
  if (isLiveTv(item)) return [];

  const saved = getSavedSources();
  // A saved list replaces the defaults, so VidNest is added to it, or people with saved sources would never see it.
  const sources: SourceTemplate[] =
    saved.length === 0
      ? DEFAULT_EMBED_SOURCES
      : saved.some((s) => /vidnest/i.test(s.name))
        ? saved
        : [...saved, ...DEFAULT_EMBED_SOURCES.filter((d) => d.name === 'VidNest')];
  // A saved VidRift / VidLink entry predates the anime routes: let it use the built-in one (see withDefaultAnimeTemplates).
const sourceList: SourceTemplate[] = item.isAdult === true
  ? sources.map(({ animeTemplate, ...rest }) => rest)
  : withDefaultAnimeTemplates(sources);

 // 1. AniList Anime cards -> Resolve to TMDB ID and build standard TV/Movie embed URLs
  if (item.id.startsWith('anilist-')) {
    const anilistId = item.id.replace(/^anilist-/, '');

    // Hanime is a secondary source offered only while "Include 18+ Content" is on (an item AniList flags as not 18+
    // is skipped; one with no flag, e.g. from older history, is still checked). Independent lookups: the hanime index
    // and the TMDB id both resolve at once.
    const wantHanime = isAdultEnabled() && item.isAdult !== false;
    const numericAnilistId = /^\d+$/.test(anilistId) ? anilistId : '';
    // The MAL id is only looked up when a listed source actually has a {mal} / {MALid} route (VidLink).
    const needsMal = sourceList.some((src) => src.animeTemplate && templateTokens(src.animeTemplate).has('mal'));
    const [hanime, resolved, malId] = await Promise.all([
      wantHanime ? ensureHanimeIndex().then(() => getHanimeSource(item, season, episode)) : Promise.resolve(null),
      resolveAnilistToTmdb(anilistId, item),
      needsMal && numericAnilistId ? resolveMalId(item, numericAnilistId) : Promise.resolve(null)
    ]);

    const extra = hanime ? [hanime] : [];
    const audio = preferredAnimeAudio();
    const effectiveSeason = extractSeasonFromTitle(item.title || '', season);

    // One URL per source, or none when the source can't be built from the ids we have (see buildAnimeEmbedUrl).
    const ids: AnimeEmbedIds = {
      anilistId: numericAnilistId,
      malId: malId ?? '',
      episode,
      audio,
      season: effectiveSeason,
      tmdbId: resolved ? String(resolved.tmdbId) : '',
      mediaType: resolved?.mediaType
    };
    const embeds: StreamingSource[] = [];
    sourceList.forEach((src, i) => {
      const animeUrl = buildAnimeRouteUrl(src, ids);
      const url = animeUrl ?? buildTmdbRouteUrl(src, ids);
      if (!url) {
        // A source with no anime route that simply has no TMDB match is normal; only report a lost AniList / MAL id.
        if (src.animeTemplate) log('anime source skipped (missing id):', src.name, item.id);
        return;
      }
      embeds.push({
        id: `anime-tmdb-src-${i}`,
        label: `${src.name} • ${item.title} Ep ${episode}`,
        quality: '1080p',
        size: 'HLS Stream',
        seeders: 0,
        magnetOrURL: url
      });

      // Backup row: same provider through its TMDB route, only when the row above used the AniList route.
      if (animeUrl && TMDB_BACKUP_HOSTS.includes(hostOfTemplate(src.movieTemplate))) {
        const tmdbUrl = buildTmdbRouteUrl(src, ids);
        if (tmdbUrl && tmdbUrl !== animeUrl) {
          embeds.push({
            id: `anime-tmdb-src-${i}-tmdb`,
            label: `${src.name} (TMDB) • ${item.title} Ep ${episode}`,
            quality: '1080p',
            size: 'HLS Stream',
            seeders: 0,
            magnetOrURL: tmdbUrl
          });
        }
      }
    });

    return [...embeds, ...extra];
  }

  // 2. TMDB Movies & TV Shows (tmdb-movie-..., tmdb-tv-...)
  if (!item.id.startsWith('tmdb-')) return [];

  const id = item.id.replace(/^tmdb-(?:(?:movie|tv)-)?/, ''); // also accepts a bare "tmdb-123"

  return sourceList.map((src, i) => {
    const rawUrl = item.category === 'movie' ? src.movieTemplate : src.tvTemplate;
    const url = rawUrl
      .replace('{id}', encodeURIComponent(id))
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



// ---------- anime embed templates ----------
// Every id a template can ask for. Aliases are matched case-insensitively with "_" / "-" ignored, so {anilist_id},
// {AniListId} and {anilist} are the same token, and {MALid} is {mal}.
type EmbedToken = 'anilist' | 'mal' | 'episode' | 'audio' | 'tmdb' | 'season';

const EMBED_TOKEN_ALIASES: Record<string, EmbedToken> = {
  anilist: 'anilist',
  anilistid: 'anilist',
  mal: 'mal',
  malid: 'mal',
  e: 'episode',
  episode: 'episode',
  number: 'episode',
  audio: 'audio',
  suborbub: 'audio', // placeholder spelled {subOrDub}
  subordub: 'audio',
  id: 'tmdb', // TMDB movie / tv route
  tmdbid: 'tmdb',
  s: 'season',
  season: 'season'
};

const EMBED_TOKEN_RE = /\{([A-Za-z_-]+)\}/g;

function tokenKind(name: string): EmbedToken | undefined {
  return EMBED_TOKEN_ALIASES[name.toLowerCase().replace(/[_-]/g, '')];
}

function templateTokens(template: string): Set<EmbedToken> {
  const found = new Set<EmbedToken>();
  for (const m of template.matchAll(EMBED_TOKEN_RE)) {
    const kind = tokenKind(m[1]);
    if (kind) found.add(kind);
  }
  return found;
}

/**
 * Fills every placeholder in `template`. Returns null when a placeholder needs a value that is missing or empty, so a
 * caller never ends up with a URL like .../anime//1/sub. A placeholder Pearl does not know is left as written.
 */
function fillEmbedTemplate(template: string, values: Partial<Record<EmbedToken, string>>): string | null {
  let missing = false;
  const url = template.replace(EMBED_TOKEN_RE, (whole: string, name: string) => {
    const kind = tokenKind(name);
    if (!kind) return whole;
    const value = values[kind];
    if (value === undefined || value === '') {
      missing = true;
      return whole;
    }
    return encodeURIComponent(value);
  });
  return missing ? null : url;
}

interface AnimeEmbedIds {
  anilistId: string; // '' when not numeric
  malId: string; // '' when unknown
  episode: number;
  audio: 'sub' | 'dub';
  season: number;
  tmdbId: string; // '' when the TMDB lookup found nothing
  mediaType?: 'tv' | 'movie';
}

function animeTemplateValues(ids: AnimeEmbedIds): Partial<Record<EmbedToken, string>> {
  return {
    anilist: ids.anilistId,
    mal: ids.malId,
    // Never an empty or non-numeric episode (VidLink: "number and type should not be empty").
    episode: Number.isInteger(ids.episode) && ids.episode > 0 ? String(ids.episode) : '',
    audio: ids.audio,
    season: String(ids.season),
    tmdb: ids.tmdbId
  };
}

/** The source's own AniList / MAL route, or null when it has none or an id that route needs is missing. */
function buildAnimeRouteUrl(src: SourceTemplate, ids: AnimeEmbedIds): string | null {
  return src.animeTemplate ? fillEmbedTemplate(src.animeTemplate, animeTemplateValues(ids)) : null;
}

/** The source's normal movie / tv route using Pearl's TMDB match, or null when there is no match. */
function buildTmdbRouteUrl(src: SourceTemplate, ids: AnimeEmbedIds): string | null {
  if (!ids.tmdbId) return null;
  const rawUrl = ids.mediaType === 'movie' ? src.movieTemplate : src.tvTemplate;
  return rawUrl ? fillEmbedTemplate(rawUrl, animeTemplateValues(ids)) : null;
}

/**
 * The embed URL for one source and one anime episode, or null to skip the source:
 *  1. its animeTemplate (AniList / MAL route), when every id that template uses is known;
 *  2. otherwise its normal movie / tv template, when the TMDB lookup matched;
 *  3. otherwise null.
 */

/**
 * function buildAnimeEmbedUrl(src: SourceTemplate, ids: AnimeEmbedIds): string | null {
  return buildAnimeRouteUrl(src, ids) ?? buildTmdbRouteUrl(src, ids);
  }
\
 */

// VidRift's AniList route maps the AniList id to TMDB on its own server and shows "No TMDB mapping for AniList N yet"
// for titles it has not mapped. Pearl cannot see inside the iframe, so for these hosts it also lists the TMDB route
// (from Pearl's own title match) as a separate "<name> (TMDB)" row to pick when the AniList one fails.
const TMDB_BACKUP_HOSTS = ['embed.vidrift.net', 'embed.vidrift.in'];

function hostOfTemplate(template: string | undefined): string {
  try {
    return new URL(String(template ?? '').replace(/\{[^}]*\}/g, 'x')).hostname.toLowerCase();
  } catch {
    return '';
  }
}

/**
 * A saved list replaces the defaults, so a VidRift / VidLink entry saved before the anime routes existed has no
 * animeTemplate. Give it the built-in one, but only when it has the same name AND the same host as the default
 * (a mirror or custom URL saved under that name keeps whatever it had).
 */
function withDefaultAnimeTemplates(list: SourceTemplate[]): SourceTemplate[] {
  return list.map((src) => {
    if (src.animeTemplate) return src;
    const name = String(src.name ?? '').trim().toLowerCase();
    const host = hostOfTemplate(src.movieTemplate);
    const builtIn = DEFAULT_EMBED_SOURCES.find(
      (d) => d.animeTemplate && d.name.toLowerCase() === name && host !== '' && hostOfTemplate(d.movieTemplate) === host
    );
    return builtIn ? { ...src, animeTemplate: builtIn.animeTemplate } : src;
  });
}

// ---------- MyAnimeList id (for {mal} / {MALid} routes such as VidLink's) ----------
const ANILIST_GRAPHQL = ['https:/', 'graphql.anilist.co'].join('/');
const malIdCache = new Map<string, string | null>();
const malIdInflight = new Map<string, Promise<string | null>>();

function cleanMalId(value: unknown): string | null {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? String(n) : null;
}

/**
 * Catalog items already carry `malId` (api.ts maps AniList's idMal onto it). Items saved before that field existed
 * (older favorites / watch history) don't, so those are looked up once on AniList and remembered. Returns null when
 * there is no MAL id or the lookup failed; only a definite AniList answer is cached, a failure is retried next time.
 */
async function resolveMalId(item: MediaItem, anilistId: string): Promise<string | null> {
  const known = cleanMalId((item as MediaItem & { malId?: number | string }).malId);
  if (known) return known;

  if (malIdCache.has(anilistId)) return malIdCache.get(anilistId) ?? null;
  const existing = malIdInflight.get(anilistId);
  if (existing) return existing;

  const task = (async (): Promise<string | null> => {
    try {
      const json = await withTimeout(
        nativePostJson(ANILIST_GRAPHQL, {
          query: 'query ($id: Int) { Media(id: $id, type: ANIME) { idMal } }',
          variables: { id: Number(anilistId) }
        }),
        4500
      );
      const media = json?.data?.Media;
      if (!media) return null; // error response: don't cache
      const mal = cleanMalId(media.idMal);
      malIdCache.set(anilistId, mal);
      return mal;
    } catch {
      return null;
    } finally {
      malIdInflight.delete(anilistId);
    }
  })();

  malIdInflight.set(anilistId, task);
  return task;
}

// ---------- helpers ----------
/** The "Default Audio/Subs mode" setting, for routes that carry the choice in the URL. "All" means sub. */
function preferredAnimeAudio(): 'sub' | 'dub' {
  try {
    return JSON.parse(localStorage.getItem('pearl_settings_v1') || '{}')?.defaultAudioSubMode === 'dub' ? 'dub' : 'sub';
  } catch {
    return 'sub';
  }
}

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
// TMDB id -> IMDb id (the stream addons only understand tt... and kitsu:...)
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
  if (!TMDB_KEY) {
    log('no TMDB key configured, cannot resolve IMDb id for', item.id);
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
    // Match the exact AniList mapping rather than trusting the first result.
    const mapping =
      data?.data?.find((m: any) => String(m?.attributes?.externalId) === anilistId) ?? data?.data?.[0];
    const kitsuId: string | null = mapping?.relationships?.item?.data?.id || null;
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

// ---------- Sources: Torrentio + Comet + MediaFusion ----------
interface RawResult {
  streams: any[];
  ok: boolean; // false if the request failed, so partial results aren't cached
}

async function fetchTorrentioStreams(path: string): Promise<RawResult> {
  const url = `${getTorrentioStreamBase()}/${path}.json`;
  log('fetching', redact(url));
  try {
    // Debrid lookups check availability on the provider, so allow a bit more time.
    const data = await withTimeout(fetchJson(url), TORRENTIO_TIMEOUT);
    return { streams: data?.streams || [], ok: true };
  } catch (e) {
    log('torrentio failed', e);
    return { streams: [], ok: false };
  }
}

// Reshape a Comet/MediaFusion stream into the Torrentio layout parseStreams already understands:
//   name:  "<marker>\n<resolution>"      title: "<release name>\n👤 <seeders> 💾 <size>"
// These addons put the release name in behaviorHints.filename and the size in behaviorHints.videoSize (bytes);
// when they don't, we fall back to the first line of `description`/`title`.
function normalizeAddonStream(s: any, addon: string): any | null {
  if (!s || (!s.infoHash && !s.url)) return null;
  if (isAddonErrorStream(s)) return null;
  const nameLine = String(s.name || '');
  if (/\[INFO\]/i.test(nameLine)) return null;

  const hints = s.behaviorHints || {};
  const desc = String(s.description ?? s.title ?? '');
  const release =
    String(hints.filename || '').trim() ||
    desc.split('\n')[0].replace(/^[^\p{L}\p{N}\[(]+/u, '').trim() ||
    addon;

  const probe = `${nameLine} ${desc} ${release}`;
  const resolution = /\b(2160p?|4k|uhd)\b/i.test(probe)
    ? '2160p'
    : /1080/.test(probe)
      ? '1080p'
      : /720/.test(probe)
        ? '720p'
        : '';

  const size =
    typeof hints.videoSize === 'number' && hints.videoSize > 0
      ? `${(hints.videoSize / 1024 ** 3).toFixed(2)} GB`
      : desc.match(/([\d.]+\s*[KMGT]B)/i)?.[1] || 'Unknown';
  const seeders = Number(desc.match(/👤\s*(\d+)/)?.[1] ?? UNKNOWN_SEEDERS);

  // Direct (debrid) links: mark cached ones the same way Torrentio does so isCachedDebrid() works.
  const uncached = /⬇|⏬|⏳|\bdownload\b|uncached/i.test(nameLine);
  const marker = s.url ? (uncached ? `[RD download] ${addon}` : `[RD+] ${addon}`) : addon;

  return {
    infoHash: s.infoHash,
    fileIdx: typeof s.fileIdx === 'number' ? s.fileIdx : undefined,
    url: s.url,
    behaviorHints: hints,
    name: `${marker}\n${resolution}`,
    title: `${release}\n👤 ${seeders} 💾 ${size}`
  };
}

async function fetchAddonStreams(src: AddonSource, paths: string[]): Promise<RawResult> {
  let failed = false;
  for (const p of paths) {
    const url = `${src.base}/stream/${p}.json`;
    log(`fetching ${src.label}`, redact(url));
    try {
      const data = await withTimeout(fetchJson(url), src.timeout);
      const list = (data?.streams || [])
        .map((s: any) => normalizeAddonStream(s, src.label))
        .filter(Boolean);
      log(`${src.label}: ${list.length} usable of ${data?.streams?.length ?? 0} streams via ${p.split('/')[0]}`);
      if (list.length > 0) return { streams: list, ok: true };
    } catch (e) {
      failed = true;
      log(`${src.label} request failed`, e);
    }
  }
  return { streams: [], ok: !failed };
}

// ---------- Live TV (MediaFusion) ----------
// Live channels use the Stremio `tv` type: channel lists come from fetchLiveTvChannels() in api.ts and streams
// are requested here by channel id. No seasons, episodes, seeders or torrent logic applies.
export function isLiveTv(item: MediaItem): boolean {
  return item.id.startsWith(LIVETV_PREFIX) || (item.category as string) === LIVETV_CATEGORY;
}

function liveChannelId(item: MediaItem): string {
  return item.id.startsWith(LIVETV_PREFIX) ? item.id.slice(LIVETV_PREFIX.length) : item.id;
}

/** Resolves playable stream URLs for one live channel. Never throws. */
async function getLiveTvStreams(item: MediaItem): Promise<StreamingSource[]> {
  const base = getMediaFusionBase();
  if (!base) return [];

  const channelId = liveChannelId(item);
  const path = `tv/${channelId}`;
  const cached = streamCache.get(path);
  if (cached && Date.now() - cached.at < LIVETV_STREAM_TTL) {
    log('livetv cache hit', path);
    return cached.data;
  }

  try {
    const url = `${base}/stream/tv/${encodeURIComponent(channelId)}.json`;
    log('fetching livetv', redact(url));
    const data = await withTimeout(fetchJson(url), MEDIAFUSION_TIMEOUT);

    const streams: StreamingSource[] = (Array.isArray(data?.streams) ? data.streams : [])
      .filter((s: any) => s && typeof s.url === 'string' && s.url && !isAddonErrorStream(s))
      .map((s: any, i: number): StreamingSource => {
        const desc = String(s.description ?? s.title ?? '');
        const label = (desc.split('\n')[0] || String(s.name || '').split('\n')[0] || item.title).trim();
        if (s.behaviorHints?.proxyHeaders || s.behaviorHints?.notWebReady) {
          log('livetv stream may need custom headers / non-web format:', label);
        }
        return {
          id: `live-${channelId}-${i}`,
          label,
          quality: toQuality(`${s.name ?? ''} ${desc}`),
          size: 'Live',
          seeders: 0,
          magnetOrURL: s.url
        };
      });

    if (streams.length > 0) streamCache.set(path, { at: Date.now(), data: streams });
    return streams;
  } catch (e) {
    log('livetv stream failed', e);
    return [];
  }
}

// The same release shows up in several sources; key it on its 40-char infoHash, which is also embedded
// in debrid resolve URLs and bingeGroup. Earlier entries (Torrentio) win ties.
const HASH_RE = /\b[0-9a-f]{40}\b/i;

function hashOf(s: any): string | null {
  if (typeof s?.infoHash === 'string' && s.infoHash) return s.infoHash.toLowerCase();
  const m = String(s?.behaviorHints?.bingeGroup || '').match(HASH_RE) || String(s?.url || '').match(HASH_RE);
  return m ? m[0].toLowerCase() : null;
}

function dedupeByHash(list: any[]): any[] {
  const seen = new Set<string>();
  return list.filter((s) => {
    const h = hashOf(s);
    if (!h) return true;
    if (seen.has(h)) return false;
    seen.add(h);
    return true;
  });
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
    // Keep filtered list if matches exist; fall back to raw only if nothing matched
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

  // Season/batch packs: a magnet built from only the infoHash opens the whole pack and the player
  // defaults to its first file (episode 1). Skip those unless the addon gave a fileIdx, a debrid URL
  // (already pointing at the right file), or the title carries the exact episode tag.
  if (!isMovie) {
    const targeted = raw.filter(
      (s) =>
        s.url ||
        typeof s.fileIdx === 'number' ||
        hasExactSeasonEpisodeTag(String(s.title || ''), season, episode, isAnime)
    );
    log(`episode targeting: ${targeted.length} of ${raw.length} can select the requested file`);
    if (targeted.length > 0) raw = targeted;
  }

  const all = raw.map((s, i): StreamingSource => {
    const [name = item.title, ...meta] = String(s.title || '').split('\n');
    const metaLine = meta.join(' ');
    // For packs, fileIdx says which file inside the torrent is the requested episode.
    const fileSelect = typeof s.fileIdx === 'number' ? `&so=${s.fileIdx}` : '';
    return {
      id: s.infoHash || `stream-${i}`,
      label: name,
      quality: toQuality(String(s.name || '').split('\n')[1] || ''),
      size: metaLine.match(/💾\s*([\d.]+\s*[KMGT]B)/i)?.[1] || 'Unknown',
      // Direct (debrid) URLs have no meaningful seeder count; treat them as healthy.
      seeders: s.url ? 999 : Number(metaLine.match(/👤\s*(\d+)/)?.[1] ?? 0),
      magnetOrURL:
        s.url ||
        `magnet:?xt=urn:btih:${s.infoHash}&dn=${encodeURIComponent(name)}${fileSelect}${TRACKERS}`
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
- Fetches streams for movies, TV shows and anime.
- Uses debrid (direct HTTP links) when configured via setDebridConfig(), otherwise magnets.
- Sources: Torrentio, plus Comet (setCometUrl) and MediaFusion (setMediaFusionUrl) when configured.
- Live TV channels (see fetchLiveTvChannels in api.ts) resolve through MediaFusion only.
- Call this early (e.g. when the details page opens) so the cache makes playback instant.
 */
export async function getOutOfBoxStreams(
  item: MediaItem,
  season = 1,
  episode = 1
): Promise<StreamingSource[]> {
  if (item.streams.length > 0) return item.streams;
  if (isLiveTv(item)) return getLiveTvStreams(item);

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

    // Query Torrentio and every configured addon in parallel; any can fail without losing the others.
    // Some addons expect Kitsu ids under series/movie rather than 'anime', so fall back to that for them.
    const addonPaths = isAnime ? [path, `${isMovie ? 'movie' : 'series'}/${videoId}`] : [path];
    const sources = getAddonSources();
    const [torrentio, ...addons] = await Promise.all([
      fetchTorrentioStreams(path),
      ...sources.map((src) => fetchAddonStreams(src, addonPaths))
    ]);

    const merged = dedupeByHash([...torrentio.streams, ...addons.flatMap((a) => a.streams)]);
    log(
      `merged: torrentio ${torrentio.streams.length}` +
        sources.map((src, i) => ` + ${src.label.toLowerCase()} ${addons[i].streams.length}`).join('') +
        ` -> ${merged.length} unique`
    );
    const streams = parseStreams(merged, item, season, episode);

    // Only cache complete results, so a failed source is retried next time instead of hidden for 10 minutes.
    if (streams.length > 0 && torrentio.ok && addons.every((a) => a.ok)) {
      streamCache.set(path, { at: Date.now(), data: streams });
    }
    return streams;
  } catch (e) {
    log('failed', e);
    return [];
  }
}