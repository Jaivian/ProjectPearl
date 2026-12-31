import './style.css';
import './adultTab.css';
import adultIntroArt from './Pearl18Adult.png';
import { buildSettingsHtml } from './settingsView';
import { type MediaCategory, type MediaItem, type StreamingSource } from './data';
import {
  fetchTrendingAnime,
  fetchTrendingMovies,
  fetchTrendingTV,
  fetchCategoryMovies,
  fetchCategoryTV,
  fetchCategoryAnime,
  fetchAdultCatalog,
  fetchLiveTV,
  searchAllCatalog,
  clearCardCaches,
  clearHanimeCache,
  isAdultEnabled,
  fetchSeasonEpisodes,
  fetchTvSeasons,
  type EpisodeInfo
} from './api';
import { HOME_RECS_CACHE_KEY, loadHomeRecommendations, mediaKey, peekHomeRecommendations } from './recommendations';
import { filterByAdultSetting, isAdultItem, rememberAdultItems } from './adultFilter';
import {
  deleteSource,
  getEmbedStreams,
  getOutOfBoxStreams,
  getSavedSources,
  wasVidriftSandboxCleared,
  getSourceTags,
  saveSource,
  TORRENT_SOURCE_TAGS
} from './stream';
import { creditsWindowStartSec, resolveCreditsKind, shouldAutoCompleteEpisode, type CreditsKind } from './credits';
import {
  addToTotalBlockedCount,
  clearFavorites,
  removeStartMarkHistory,
  clearWatchHistory,
  eraseAllLocalData,
  episodeProgressKey,
  formatWatchDuration,
  getFavorites,
  getTotalBlockedCount,
  getWatchHistoryEntry,
  getWatchHistorySorted,
  isAdShieldEnabled,
  getLastSource,
  getResumePositionSeconds,
  isEpisodeWatched,
  isFavorite,
  markEpisodeWatched,
  recordWatchProgress,
  rememberLastSource,
  RESUME_MIN_SECONDS,
  setAdShieldEnabled,
  setAdultEnabled,
  toggleEpisodeWatched,
  toggleFavorite,
  type LastSource,
  type WatchHistoryEntry,
  type WatchedEpisodeProgress
} from './storage';
import { initUiAudio, type SoundStyle } from './uiAudio';
import { initTranslations, setUiLanguage } from './Translations';

type NavCategory = 'home' | 'all' | MediaCategory | 'favorites' | 'history' | 'settings' | 'adult';

interface UpdateStatusState {
  checking: boolean;
  downloading: boolean;
  progress: number;
  available: boolean;
  currentVersion: string;
  latestVersion: string;
  releaseNotes: string;
  downloadUrl: string;
  error: string | null;
}

const origError = console.error;
console.error = (...args: unknown[]) => {
  origError(...args);
  sendToHost({ action: 'LOG', level: 'ERROR', message: args.map(String).join(' ') });
};

function sendToHost(payload: Record<string, unknown>) {
  const webview = (window as any).chrome?.webview;
  if (webview) {
    webview.postMessage(JSON.stringify(payload));
  } else {
    console.log('[Bridge Mock -> C#]:', payload);
  }
}

let activeCategory: NavCategory = 'home';
let searchQuery = '';
let searchDebounce: number | undefined;
let isPlaying = false;
let hudTimeout: number | undefined;

let moviesCache: MediaItem[] = [];
let tvCache: MediaItem[] = [];
let animeCache: MediaItem[] = [];
let liveTvCache: MediaItem[] = [];

const heroBanner = document.getElementById('hero-banner')!;
const carouselsContainer = document.getElementById('carousels-container')!;
const detailModal = document.getElementById('detail-modal') as HTMLDialogElement;
const modalBody = document.getElementById('modal-body')!;
const detailView = document.getElementById('detail-view') as HTMLElement;
const detailBody = document.getElementById('detail-body') as HTMLElement;
const detailBackBtn = document.getElementById('detail-back-btn') as HTMLButtonElement;
const playerOverlay = document.getElementById('player-overlay')!;
const hudTitle = document.getElementById('hud-title')!;
const hudStats = document.getElementById('hud-stream-stats')!;
const btnPlayPause = document.getElementById('btn-play-pause')!;
const btnReturnEpisodes = document.getElementById('btn-return-episodes') as HTMLButtonElement | null;
const btnPrevEp = document.getElementById('btn-prev-ep') as HTMLButtonElement | null;
const btnNextEp = document.getElementById('btn-next-ep') as HTMLButtonElement | null;
const timeline = document.getElementById('timeline')!;
const timelineProgress = document.getElementById('timeline-progress')!;
const timeDisplay = document.getElementById('time-display')!;
const audioSelect = document.getElementById('audio-track-select') as HTMLSelectElement;
const subSelect = document.getElementById('sub-track-select') as HTMLSelectElement;
const updateDot = document.getElementById('update-dot');
const updateVersionBadge = document.getElementById('update-version-badge');

const CATALOG_CACHE_KEY = 'pearl_catalog_cache_v1';
const CATALOG_CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes

interface CatalogCachePayload {
  savedAt: number;
  /** The "Include 18+ Content" setting the lists were fetched under; a cache from the other setting is ignored. */
  adult?: boolean;
  movies: MediaItem[];
  anime: MediaItem[];
  tv: MediaItem[];
}

function readCatalogCache(): CatalogCachePayload | null {
  try {
    const raw = localStorage.getItem(CATALOG_CACHE_KEY);
    if (!raw) return null;

    const parsed = JSON.parse(raw) as Partial<CatalogCachePayload>;
    if (
      typeof parsed.savedAt !== 'number' ||
      !Array.isArray(parsed.movies) ||
      !Array.isArray(parsed.anime) ||
      !Array.isArray(parsed.tv)
    ) {
      return null;
    }

    if (Date.now() - parsed.savedAt > CATALOG_CACHE_TTL_MS) {
      return null;
    }

    if (Boolean(parsed.adult) !== isAdultEnabled()) {
      return null;
    }

    return {
      savedAt: parsed.savedAt,
      movies: parsed.movies,
      anime: parsed.anime,
      tv: parsed.tv,
    };
  } catch {
    return null;
  }
}

function writeCatalogCache(data: Omit<CatalogCachePayload, 'savedAt'>): void {
  try {
    const payload: CatalogCachePayload = {
      savedAt: Date.now(),
      adult: isAdultEnabled(),
      ...data,
    };
    localStorage.setItem(CATALOG_CACHE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore QuotaExceededError or restricted storage errors so startup never fails
  }
}

// 18+ tab: its own list and its own storage key. Adult-only results never share an entry with the normal catalog
// cache above, so they cannot leak into the other tabs (or be read back as them), and removing the key wipes them.
const ADULT_CATALOG_CACHE_KEY = 'pearl_adult_catalog_cache_v5';
let adultCache: MediaItem[] = [];
type TypeFilter = 'all' | 'movie' | 'tv' | 'anime';
/** Type picked with the 18+ tab's filter buttons; kept until Pearl is closed. */
let adultTypeFilter: TypeFilter = 'all';

/** The 18+ grid with its type filter above it. Filtering is local: nothing is refetched. */
function renderAdultView(items: MediaItem[], heading = '18+'): void {
  // Matches the card's own "2026 • TV" label, which is item.category.
  const shown = adultTypeFilter === 'all' ? items : items.filter((item) => item.category === adultTypeFilter);
  renderSections(
    [{ title: `${heading} (${shown.length})`, items: shown, progressive: true, emptyText: 'No titles of this type right now.' }],
    true
  );
  addTypeFilter('adult-type', adultTypeFilter, (value) => {
    adultTypeFilter = value;
    renderAdultView(items, heading);
  });
}

/** Type picked on the Discover view; separate from the 18+ one. */
let discoverTypeFilter: TypeFilter = 'all';

/** Discover (and its search results) with the same type filter. Rows with nothing of that type are left out. */
function renderDiscoverView(sections: CatalogSection[]): void {
  let shown =
    discoverTypeFilter === 'all'
      ? sections
      : sections
          .map((sec) => ({ ...sec, items: sec.items.filter((item) => item.category === discoverTypeFilter) }))
          .filter((sec) => sec.items.length > 0);
  if (shown.length === 0) {
    shown = [{ title: sections[0]?.title ?? 'Discover', items: [], emptyText: 'No titles of this type right now.' }];
  }
  renderSections(shown, true);
  addTypeFilter('discover-type', discoverTypeFilter, (value) => {
    discoverTypeFilter = value;
    renderDiscoverView(sections);
  });
}

/** The All / Movie / TV / Anime chips, on the same line as the first heading. */
function addTypeFilter(name: string, selected: TypeFilter, onPick: (value: TypeFilter) => void): void {
  const title = carouselsContainer.querySelector('.carousel-title');
  if (!title) return;

  const bar = document.createElement('div');
  bar.className = `type-filter ${name}`;
  bar.setAttribute('role', 'radiogroup');
  bar.setAttribute('aria-label', 'Filter titles by type');
  bar.innerHTML = ([['all', 'All'], ['movie', 'Movie'], ['tv', 'TV'], ['anime', 'Anime']] as const)
    .map(
      ([value, text]) =>
        `<label class="type-chip"><input type="radio" name="${name}" value="${value}"${
          value === selected ? ' checked' : ''
        } /><span>${text}</span></label>`
    )
    .join('');
  bar.addEventListener('change', (e) => {
    onPick((e.target as HTMLInputElement).value as TypeFilter);
    carouselsContainer.querySelector<HTMLInputElement>('.type-filter input:checked')?.focus(); // keyboard users
  });

  const toolbar = document.createElement('div');
  toolbar.className = 'type-toolbar';
  title.before(toolbar);
  toolbar.append(title, bar);
}

interface AdultCatalogCachePayload {
  savedAt: number;
  items: MediaItem[];
}

function readAdultCache(): MediaItem[] | null {
  if (!isAdultEnabled()) return null;
  try {
    const raw = localStorage.getItem(ADULT_CATALOG_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<AdultCatalogCachePayload>;
    if (typeof parsed.savedAt !== 'number' || !Array.isArray(parsed.items)) return null;
    if (Date.now() - parsed.savedAt > CATALOG_CACHE_TTL_MS) return null;
    const items = parsed.items.filter((item) => item?.isAdult === true);
    return items.length > 0 ? items : null;
  } catch {
    return null;
  }
}

function writeAdultCache(items: MediaItem[]): void {
  try {
    const payload: AdultCatalogCachePayload = { savedAt: Date.now(), items };
    localStorage.setItem(ADULT_CATALOG_CACHE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore QuotaExceededError or restricted storage errors
  }
}

function clearAdultCache(): void {
  adultCache = [];
  try {
    localStorage.removeItem(ADULT_CATALOG_CACHE_KEY);
  } catch {
    // Storage unavailable: the in-memory list is already cleared.
  }
}

/**
 * What the 18+ tab lists: api.ts' adult-only fetch (AniList isAdult:true + TMDB entries flagged adult), checked once more
 * here so nothing unflagged can get in. Returns [] (and caches nothing) when the setting is off, or was switched off
 * while loading.
 */
async function loadAdultCatalog(): Promise<MediaItem[]> {
  if (!isAdultEnabled()) return [];
  let fetched: MediaItem[] = [];
  try {
    fetched = await fetchAdultCatalog();
  } catch (err) {
    console.error('18+ catalog failed:', err);
  }
  if (!isAdultEnabled()) return [];

  const seen = new Set<string>();
  const items = fetched.filter((item) => {
    if (item.isAdult !== true || seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
  rememberAdultItems(items);
  if (items.length > 0) writeAdultCache(items);
  return items;
}

// ---------------------------------------------------------------------------
// Pearl settings: persisted preferences (Settings tab)
// ---------------------------------------------------------------------------
const SETTINGS_KEY = 'pearl_settings_v1';

type SourceMode = 'auto' | 'embed' | 'http' | 'torrent';

interface PearlSettings {
  /** UI language. 'en' is the default. */
  language: string;
  uiSounds: boolean;
  /** Pink glow + artwork on entering 18+. Only matters while 18+ content is enabled. */
  adultIntro: boolean;
  soundStyle: SoundStyle;
  /** Install a newer release found by the startup check without asking. */
  autoUpdateOnStartup: boolean;
  /** Which kind of link is listed first in stream lists. 'auto' keeps the built-in order. Nothing is hidden. */
  sourceMode: SourceMode;
  /** Skips background torrent prefetching and races only the clicked magnet when a torrent starts. */
  lowResourceMode: boolean;
  /** Starting mode of the episode-list Audio/Subs button. */
  defaultAudioSubMode: EpisodeAudioSubMode;
  /** While Sub or Dub is active, keep links that carry no audio/subtitle tag. */
  keepUntaggedLinks: boolean;
  /** Preferred subtitle language. 'any' = no preference (previous behaviour). */
  subtitleLanguage: SubtitleLanguage;
  /** When false, new plays and progress are not written to watch history. */
  recordWatchHistory: boolean;
  /** "Are you still watching?" guard. Off by default: autoplay then behaves exactly as before. */
  stillWatchingPromptEnabled: boolean;
  /** Go fullscreen whenever playback of any source starts. */
  autoFullscreen: boolean;
  /** Go fullscreen when Pearl starts. */
  autoFullscreenOnStart: boolean;
  /** With the guard on: how many auto-played episodes in a row before Pearl asks instead of starting the next one. */
  stillWatchingEpisodeLimit: StillWatchingLimit;
}

const STILL_WATCHING_LIMITS = [4, 5] as const;
type StillWatchingLimit = (typeof STILL_WATCHING_LIMITS)[number];

const SOURCE_MODES: readonly SourceMode[] = ['auto', 'embed', 'http', 'torrent'];
const AUDIO_SUB_MODES: readonly EpisodeAudioSubMode[] = ['all', 'sub', 'dub'];

type SubtitleLanguage =
  | 'any' | 'en' | 'vi' | 'es' | 'fr' | 'de' | 'pt' | 'it' | 'ru' | 'ja' | 'ko' | 'zh' | 'ar' | 'id' | 'th' | 'hi' | 'tr';

interface SubtitleLanguageDef {
  id: Exclude<SubtitleLanguage, 'any'>;
  label: string;
  /** Spelled-out names and unambiguous short forms. Safe to look for in link labels, magnet dn= names and URL paths. */
  names: readonly string[];
  /** Short ISO-style codes. Only matched against the player's own subtitle track names, never against links. */
  codes: readonly string[];
}

const SUBTITLE_LANGUAGES: readonly SubtitleLanguageDef[] = [
  { id: 'en', label: 'English', names: ['english', 'eng'], codes: ['en', 'eng'] },
  { id: 'vi', label: 'Vietnamese', names: ['vietnamese', 'tieng viet', 'tiếng việt', 'viet'], codes: ['vi', 'vie', 'vn'] },
  { id: 'es', label: 'Spanish', names: ['spanish', 'espanol', 'español'], codes: ['es', 'spa', 'esp'] },
  { id: 'fr', label: 'French', names: ['french', 'francais', 'français', 'vostfr'], codes: ['fr', 'fre', 'fra'] },
  { id: 'de', label: 'German', names: ['german', 'deutsch'], codes: ['de', 'ger', 'deu'] },
  { id: 'pt', label: 'Portuguese', names: ['portuguese', 'portugues', 'português', 'brazilian', 'ptbr'], codes: ['pt', 'por', 'pt-br'] },
  { id: 'it', label: 'Italian', names: ['italian', 'italiano'], codes: ['it', 'ita'] },
  { id: 'ru', label: 'Russian', names: ['russian'], codes: ['ru', 'rus'] },
  { id: 'ja', label: 'Japanese', names: ['japanese'], codes: ['ja', 'jpn', 'jp'] },
  { id: 'ko', label: 'Korean', names: ['korean'], codes: ['ko', 'kor'] },
  { id: 'zh', label: 'Chinese', names: ['chinese', 'mandarin', 'cantonese'], codes: ['zh', 'chi', 'zho', 'cn'] },
  { id: 'ar', label: 'Arabic', names: ['arabic'], codes: ['ar', 'ara'] },
  { id: 'id', label: 'Indonesian', names: ['indonesian', 'indo', 'bahasa'], codes: ['id', 'ind', 'ina'] },
  { id: 'th', label: 'Thai', names: ['thai'], codes: ['th', 'tha'] },
  { id: 'hi', label: 'Hindi', names: ['hindi'], codes: ['hi', 'hin'] },
  { id: 'tr', label: 'Turkish', names: ['turkish'], codes: ['tr', 'tur'] }
];

// Cues sit on non-alphanumeric boundaries so e.g. "Vietnam" never reads as "viet" and "Thailand" never as "thai".
const escapeRegExp = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const alternation = (terms: readonly string[]) => terms.map(escapeRegExp).join('|');
const LANGUAGE_NAME_CUES = new Map(
  SUBTITLE_LANGUAGES.map((d) => [d.id, new RegExp(`(?<![a-z0-9])(?:${alternation(d.names)})(?![a-z0-9])`)])
);
// "Vietsub", "engsub", "viet-subs", "Vietnamese subtitles": a language name fused to or followed by a sub word.
const LANGUAGE_SUB_CUES = new Map(
  SUBTITLE_LANGUAGES.map((d) => [
    d.id,
    new RegExp(`(?<![a-z0-9])(?:${alternation(d.names)})[\\s._-]*sub(?:s|bed|titles?)?(?![a-z0-9])`)
  ])
);
const LANGUAGE_SUB_CUE_ANY = new RegExp(
  `(?<![a-z0-9])(?:${alternation(SUBTITLE_LANGUAGES.flatMap((d) => d.names))})[\\s._-]*sub(?:s|bed|titles?)?(?![a-z0-9])`
);
const LANGUAGE_TRACK_CUES = new Map(
  SUBTITLE_LANGUAGES.map((d) => [d.id, new RegExp(`(?<![a-z0-9])(?:${alternation([...d.names, ...d.codes])})(?![a-z0-9])`)])
);
// A link offering many subtitle languages satisfies any preference.
const STREAM_MULTI_LANG_SUB_CUE = /(?<![a-z0-9])multi[\s._-]*(?:sub|lang)/;

// Languages a link's text explicitly mentions (label, magnet dn= name, or URL path/query).
function detectStreamSubLanguages(stream: StreamingSource): Set<SubtitleLanguage> {
  const text = getStreamCueText(stream);
  const found = new Set<SubtitleLanguage>();
  for (const d of SUBTITLE_LANGUAGES) {
    if (LANGUAGE_NAME_CUES.get(d.id)!.test(text) || LANGUAGE_SUB_CUES.get(d.id)!.test(text)) found.add(d.id);
  }
  return found;
}

// For the native player's own subtitle track names, which are structured ("Track 2 - [Vietnamese]", "vie").
function subtitleTrackMatchesLanguage(trackName: string, language: SubtitleLanguage): boolean {
  if (language === 'any') return false;
  return LANGUAGE_TRACK_CUES.get(language)?.test(trackName.toLowerCase()) ?? false;
}

// These defaults match Pearl's behaviour before the Settings tab existed.
const DEFAULT_SETTINGS: PearlSettings = {
  language: 'en',
  uiSounds: true,
  adultIntro: true,
  soundStyle: 'pearl',
  autoUpdateOnStartup: false,
  sourceMode: 'auto',
  lowResourceMode: false,
  defaultAudioSubMode: 'all',
  keepUntaggedLinks: true,
  subtitleLanguage: 'any',
  recordWatchHistory: true,
  stillWatchingPromptEnabled: false,
  autoFullscreen: false,
  autoFullscreenOnStart: false,
  stillWatchingEpisodeLimit: 5
};

// Unknown / corrupt / missing fields fall back to the default, so a bad stored value can never break startup.
function sanitizeSettings(raw: unknown): PearlSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof PearlSettings, unknown>>;
  const bool = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback);
  return {
    sourceMode: SOURCE_MODES.find((m) => m === r.sourceMode) ?? DEFAULT_SETTINGS.sourceMode,
    lowResourceMode: bool(r.lowResourceMode, DEFAULT_SETTINGS.lowResourceMode),
    autoUpdateOnStartup: bool(r.autoUpdateOnStartup, DEFAULT_SETTINGS.autoUpdateOnStartup),
    language: SUBTITLE_LANGUAGES.find((d) => d.id === r.language)?.id ?? DEFAULT_SETTINGS.language,
    uiSounds: bool(r.uiSounds, DEFAULT_SETTINGS.uiSounds),
    adultIntro: bool(r.adultIntro, DEFAULT_SETTINGS.adultIntro),
    soundStyle: ['pearl', 'glass', 'wood', 'soft', 'deep'].includes(r.soundStyle as string)
      ? (r.soundStyle as SoundStyle)
      : DEFAULT_SETTINGS.soundStyle,
    defaultAudioSubMode:
      AUDIO_SUB_MODES.find((m) => m === r.defaultAudioSubMode) ?? DEFAULT_SETTINGS.defaultAudioSubMode,
    keepUntaggedLinks: bool(r.keepUntaggedLinks, DEFAULT_SETTINGS.keepUntaggedLinks),
    subtitleLanguage:
      r.subtitleLanguage === 'any'
        ? 'any'
        : SUBTITLE_LANGUAGES.find((d) => d.id === r.subtitleLanguage)?.id ?? DEFAULT_SETTINGS.subtitleLanguage,
    recordWatchHistory: bool(r.recordWatchHistory, DEFAULT_SETTINGS.recordWatchHistory),
    autoFullscreen: bool(r.autoFullscreen, DEFAULT_SETTINGS.autoFullscreen),
    autoFullscreenOnStart: bool(r.autoFullscreenOnStart, DEFAULT_SETTINGS.autoFullscreenOnStart),
    stillWatchingPromptEnabled: bool(r.stillWatchingPromptEnabled, DEFAULT_SETTINGS.stillWatchingPromptEnabled),
    stillWatchingEpisodeLimit:
      STILL_WATCHING_LIMITS.find((n) => n === Number(r.stillWatchingEpisodeLimit)) ?? DEFAULT_SETTINGS.stillWatchingEpisodeLimit
  };
}

function loadSettings(): PearlSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    return sanitizeSettings(raw ? JSON.parse(raw) : null);
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function saveSettings(next: PearlSettings): boolean {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
    return true;
  } catch {
    return false;
  }
}

// Read at the moment of use everywhere (never copied), so a change applies immediately.
let pearlSettings: PearlSettings = loadSettings();

// Applies + persists. Returns false only if the value could not be written to storage.
function commitSettings(next: PearlSettings): boolean {
  const prev = pearlSettings;
  pearlSettings = sanitizeSettings(next);
  if (prev.language !== pearlSettings.language) setUiLanguage(pearlSettings.language);
  if (prev.defaultAudioSubMode !== pearlSettings.defaultAudioSubMode) {
    // Only when the default itself changed, so unrelated toggles never reset a mode chosen this session.
    episodeStreamAudioSubMode = pearlSettings.defaultAudioSubMode;
  }
  return saveSettings(pearlSettings);
}

// Keep a second Pearl window (e.g. the HUD window) in sync when settings change in this one.
window.addEventListener('storage', (e) => {
  if (e.key !== null && e.key !== SETTINGS_KEY) return;
  const prev = pearlSettings;
  pearlSettings = loadSettings();
  setUiLanguage(pearlSettings.language);
  if (prev.defaultAudioSubMode !== pearlSettings.defaultAudioSubMode) {
    episodeStreamAudioSubMode = pearlSettings.defaultAudioSubMode;
  }
  if (activeCategory === 'settings') renderSettingsView();
});

// Same classification playback uses: magnet = torrent, plain http page = embed, direct media file = http.
function classifyStreamKind(stream: StreamingSource): Exclude<SourceMode, 'auto'> {
  const raw: string = stream.magnetOrURL;
  if (raw.toLowerCase().startsWith('magnet:?')) return 'torrent';
  return isEmbedPageStream(stream) ? 'embed' : 'http';
}

// Stable reorder: the preferred kind first, everything else keeps its relative order. Never removes links.
function orderStreamsBySourcePreference(streams: StreamingSource[]): StreamingSource[] {
  const preferred = pearlSettings.sourceMode;
  if (preferred === 'auto') return streams;
  return streams
    .map((stream, index) => ({ stream, index, hit: classifyStreamKind(stream) === preferred }))
    .sort((a, b) => Number(b.hit) - Number(a.hit) || a.index - b.index)
    .map((x) => x.stream);
}

// Content-type pills for a listed link: torrents support everything ('All'); HTTP / embed sources use their tags.
function sourceTagsFor(stream: StreamingSource): string[] {
  if (classifyStreamKind(stream) === 'torrent') return TORRENT_SOURCE_TAGS;
  return getSourceTags(stream.label, stream.magnetOrURL);
}

function sourceTagClass(tag: string): string {
  const key = tag.toLowerCase().replace(/[^a-z]+/g, '-').replace(/^-|-$/g, '');
  return `source-tag source-tag--${key}`;
}

function renderSourceTags(stream: StreamingSource): string {
  const tags = sourceTagsFor(stream);
  if (tags.length === 0) return '';
  const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  return `<div class="source-tags" aria-label="Supports: ${esc(tags.join(', '))}">${tags
    .map((t) => `<span class="${sourceTagClass(t)}">${esc(t)}</span>`)
    .join('')}</div>`;
}

let settingsConfirmTimer: number | undefined;

let settingsStatusTimer: number | undefined;

// Shows a short-lived toast (the text stays in the aria-live region for screen readers).
function setSettingsStatus(text: string): void {
  const el = document.getElementById('settings-status');
  if (!el) return;
  el.textContent = text;
  el.classList.add('show');
  window.clearTimeout(settingsStatusTimer);
  settingsStatusTimer = window.setTimeout(() => el.classList.remove('show'), 3500);
}

/**
 * Persists the "Include 18+ Content" choice, then drops every cached list fetched under the old value (in-memory card
 * caches, the saved catalog and the loaded rows) and reloads the catalogs. Returns false, changing nothing, when the
 * value could not be stored.
 */
async function applyAdultContentChange(on: boolean): Promise<boolean> {
  if (!setAdultEnabled(on)) return false;

  if (!on) dismissOpenAdultContent(); // before anything re-renders: no 18+ page / player / banner may stay up
  clearCardCaches();
  clearAdultCache(); // the 18+ list is rebuilt under the new setting (and wiped from storage when turned off)
  syncAdultTab(on); // animates the 18+ tab in / out; if it is the open tab, switches back to Home first
  if (on) playAdultIntro();
  else stopAdultIntro();
  if (!on) clearHanimeCache(); // free the index; hanime sources are only offered while 18+ is on
  try {
    localStorage.removeItem(CATALOG_CACHE_KEY);
  } catch {
    // Storage unavailable: the in-memory lists are still cleared below.
  }
  moviesCache = [];
  tvCache = [];
  animeCache = [];

  try {
    await loadTrendingCatalogs();
  } catch (err) {
    console.error('Catalog reload failed:', err);
  }

  // Search results and category rows are rebuilt from the fresh lists. (The Settings tab is left alone; refreshCatalogView
  // would only re-render it, and the catalog tabs re-render when opened.)
  if (activeCategory !== 'settings') void refreshCatalogView();
  refreshSettingsCounts();
  return true;
}

/**
 * 18+ was just turned off: close whatever 18+ title is still open (the player, the detail page) and drop it as the
 * featured banner. Only the screen changes; its saved progress and favorite state are left exactly as they are.
 */
function dismissOpenAdultContent(): void {
  const playing = currentBaseItem ?? currentPlayItem;
  if (playing && isAdultItem(playing)) stopPlayback();
  if (currentDetailItem && isAdultItem(currentDetailItem)) closeDetailView();
  if (activeHeroItem && isAdultItem(activeHeroItem)) {
    activeHeroItem = null;
    activeHeroKey = '';
  }
}

/** The Settings tab is not re-rendered on a toggle, so update its history / favorites counts in place. */
function refreshSettingsCounts(): void {
  const set = (id: string, text: string) => {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  };
  try {
    const history = visibleHistoryCount();
    set('settings-stat-history', history.toLocaleString());
    set('settings-history-count', `${history.toLocaleString()} title${history === 1 ? '' : 's'}`);
    set('settings-stat-favorites', visibleFavoritesCount().toLocaleString());
  } catch {
    // Storage unreadable: leave the counts as they were.
  }
}

function renderSettingsView(): void {
  window.clearTimeout(settingsConfirmTimer);
  heroBanner.style.display = 'none';

  const count = (read: () => number): number => {
    try {
      return read();
    } catch {
      return 0; // storage unreadable: show 0 rather than break the page
    }
  };
  let cachePresent = false;
  try {
    cachePresent = localStorage.getItem(CATALOG_CACHE_KEY) !== null;
  } catch {
    // Storage unavailable: treat as no cache.
  }

  // Real posters for the Settings preview: the person's own titles first, then the cached catalog. Never 18+.
  const cached = readCatalogCache();
  const previewItems = [
    ...getWatchHistorySorted().map((entry) => entry.item),
    ...getFavorites(),
    ...(cached ? [...cached.movies, ...cached.tv, ...cached.anime] : [])
  ];
  const uniquePosters = (items: typeof previewItems): string[] => [
  ...new Set(
    new Map(
      items.filter((i) => i.poster && !isAdultItem(i)).map((i) => [i.title.toLowerCase(), i.poster])
    ).values()
  )
];
const posters = uniquePosters(previewItems);

  carouselsContainer.innerHTML = buildSettingsHtml({
    posters: posters.slice(0, 18),
    ...pearlSettings,
    subtitleLanguages: SUBTITLE_LANGUAGES.map((d) => ({ id: d.id, label: d.label })),
    adultEnabled: isAdultEnabled(),
    adShieldEnabled: isAdShieldEnabled(),
    autoUpdateOnStartup: pearlSettings.autoUpdateOnStartup,
    uiSounds: pearlSettings.uiSounds,
    soundStyle: pearlSettings.soundStyle,
    blockedTotal: getTotalBlockedCount(),
    historyCount: count(visibleHistoryCount),
    favoritesCount: count(visibleFavoritesCount),
    cachePresent
  });

  if (posters.length < 18) {
  void Promise.all([fetchTrendingMovies(), fetchTrendingTV()])
    .then(([movies, tv]) => {
      const all = uniquePosters([...previewItems, ...movies, ...tv]);
      document.querySelectorAll<HTMLElement>('span[data-poster-slot]').forEach((slot) => {
        const next = all.find((src) => !posters.includes(src));
        if (!next) return;
        posters.push(next);
        const img = document.createElement('img');
        img.src = next;
        img.alt = '';
        img.style.cssText = slot.style.cssText + ';object-fit:cover';
        slot.replaceWith(img);
      });
    })
    .catch(() => {}); // offline: the empty slots stay blank
}

  const applyPatch = (patch: Partial<PearlSettings>) => {
    const ok = commitSettings({ ...pearlSettings, ...patch });
    setSettingsStatus(ok ? 'Saved.' : 'Applied for this session, but could not be saved to storage.');
  };

  document.getElementById('settings-language')?.addEventListener('change', (e) =>
  {
    applyPatch({ language: (e.target as HTMLSelectElement).value });
    // Reload with empty catalog caches so every title and description is fetched again in the new language.
    for (const key of [CATALOG_CACHE_KEY, ADULT_CATALOG_CACHE_KEY, HOME_RECS_CACHE_KEY]) localStorage.removeItem(key);
    location.reload();
  }
  );
  document.getElementById('settings-source-mode')?.addEventListener('change', (e) =>
    applyPatch({ sourceMode: (e.target as HTMLSelectElement).value as SourceMode })
  );
  document.getElementById('settings-low-resource')?.addEventListener('change', (e) =>
    applyPatch({ lowResourceMode: (e.target as HTMLInputElement).checked })
  );
  document.getElementById('settings-sound-style')?.addEventListener('change', (e) =>
    applyPatch({ soundStyle: (e.target as HTMLInputElement).value as SoundStyle })
  );
  document.getElementById('settings-manage-sources')?.addEventListener('click', openSourcesModal);
  document.getElementById('settings-ui-sounds')?.addEventListener('change', (e) =>
    applyPatch({ uiSounds: (e.target as HTMLInputElement).checked })
  );
  document.getElementById('settings-auto-update')?.addEventListener('change', (e) =>
    applyPatch({ autoUpdateOnStartup: (e.target as HTMLInputElement).checked })
  );
  document.getElementById('settings-default-audio-sub')?.addEventListener('change', (e) =>
    applyPatch({ defaultAudioSubMode: (e.target as HTMLSelectElement).value as EpisodeAudioSubMode })
  );
  document.getElementById('settings-keep-untagged')?.addEventListener('change', (e) =>
    applyPatch({ keepUntaggedLinks: (e.target as HTMLInputElement).checked })
  );
  document.getElementById('settings-subtitle-language')?.addEventListener('change', (e) =>
    applyPatch({ subtitleLanguage: (e.target as HTMLSelectElement).value as SubtitleLanguage })
  );
  document.getElementById('settings-record-history')?.addEventListener('change', (e) =>
    applyPatch({ recordWatchHistory: (e.target as HTMLInputElement).checked })
  );
  document.getElementById('settings-fullscreen-on-start')?.addEventListener('change', (e) =>
    applyPatch({ autoFullscreenOnStart: (e.target as HTMLInputElement).checked })
  );
  document.getElementById('settings-auto-fullscreen')?.addEventListener('change', (e) =>
    applyPatch({ autoFullscreen: (e.target as HTMLInputElement).checked })
  );
  document.getElementById('settings-still-watching')?.addEventListener('change', (e) =>
    applyPatch({ stillWatchingPromptEnabled: (e.target as HTMLInputElement).checked })
  );
  document.getElementById('settings-still-watching-limit')?.addEventListener('change', (e) =>
    applyPatch({ stillWatchingEpisodeLimit: Number((e.target as HTMLInputElement).value) as StillWatchingLimit })
  );

  document.getElementById('settings-ad-shield')?.addEventListener('change', (e) => {
    const on = (e.target as HTMLInputElement).checked;
    setAdShieldEnabled(on);
    syncAdShieldToHost();
    renderShield();
    setSettingsStatus(on ? 'Ad & Tracker Shield is on.' : 'Ad & Tracker Shield is off.');
  });

  document.getElementById('settings-adult-content')?.addEventListener('change', async (e) => {
    const input = e.target as HTMLInputElement;
    const on = input.checked;
    input.disabled = true;
    setSettingsStatus('Updating catalog...');
    const saved = await applyAdultContentChange(on);
    input.disabled = false;
    if (!saved) {
      input.checked = !on;
      setSettingsStatus('Could not save this setting to storage.');
      return;
    }
    // The Settings tab is not re-rendered on a toggle, so enable / disable the dependent switch in place.
    const intro = document.getElementById('settings-adult-intro') as HTMLInputElement | null;
    if (intro) intro.disabled = !on;
    setSettingsStatus(on ? '18+ content is included.' : '18+ content is hidden.');
  });

  document.getElementById('settings-adult-intro')?.addEventListener('change', (e) => {
    const on = (e.target as HTMLInputElement).checked;
    if (!on) stopAdultIntro();
    applyPatch({ adultIntro: on });
  });

  document.getElementById('settings-reset')?.addEventListener('click', () => {
    const ok = commitSettings({ ...DEFAULT_SETTINGS });
    if (isAdultEnabled()) void applyAdultContentChange(false);
    setAdShieldEnabled(true);
    syncAdShieldToHost();
    renderShield();
    renderSettingsView();
    setSettingsStatus(ok ? 'Settings reset to defaults.' : 'Reset for this session, but could not be saved to storage.');
  });

  // Two-step confirm (no window.confirm): first click arms the button, a second click within 6s clears.
  const clearHistoryBtn = document.getElementById('settings-clear-history') as HTMLButtonElement | null;
  if (clearHistoryBtn) {
    let armed = false;
    const disarm = () => {
      armed = false;
      clearHistoryBtn.textContent = 'Clear watch history';
      clearHistoryBtn.classList.remove('armed');
    };
    clearHistoryBtn.addEventListener('click', () => {
      window.clearTimeout(settingsConfirmTimer);
      if (!armed) {
        armed = true;
        clearHistoryBtn.textContent = 'Click again to confirm';
        clearHistoryBtn.classList.add('armed');
        settingsConfirmTimer = window.setTimeout(disarm, 6000);
        return;
      }
      disarm();
      try {
        clearWatchHistory();
        renderSettingsView();
        setSettingsStatus('Watch history cleared.');
      } catch (err) {
        console.error('Could not clear watch history:', err);
        setSettingsStatus('Could not clear watch history.');
      }
    });
  }

  confirmTwice('settings-clear-favorites', () => {
    clearFavorites();
    localStorage.removeItem(HOME_RECS_CACHE_KEY); // built partly from favorites
    renderSettingsView();
    setSettingsStatus('Favorites cleared.');
  });

  confirmTwice('settings-erase-all', () => {
    stopPlayback(); // saves progress now, so it is erased with the rest
    eraseAllLocalData();
    // The host also clears cookies and other sites' storage, then reloads.
    if ((window as any).chrome?.webview) sendToHost({ action: 'ERASE_ALL_DATA' });
    else window.location.reload();
  });

  const clearCacheBtn = document.getElementById('settings-clear-cache') as HTMLButtonElement | null;
  clearCacheBtn?.addEventListener('click', async () => {
    clearCacheBtn.disabled = true;
    setSettingsStatus('Clearing catalog cache...');
    try {
      localStorage.removeItem(CATALOG_CACHE_KEY);
    } catch {
      // Nothing stored or storage unavailable; the in-memory lists are still cleared below.
    }
    clearAdultCache();
    moviesCache = [];
    tvCache = [];
    animeCache = [];
    liveTvCache = [];

    let reloaded = false;
    try {
      reloaded = await loadTrendingCatalogs();
    } catch (err) {
      console.error('Catalog reload failed:', err);
    }

    if (activeCategory === 'settings') {
      renderSettingsView();
      setSettingsStatus(
        reloaded
          ? 'Catalog cache cleared and reloaded.'
          : 'Cache cleared, but the catalogs could not be reloaded. They will load when you open a catalog tab or restart.'
      );
    } else if (activeCategory === 'all' || activeCategory === 'home') {
      refreshCatalogView();
    }
  });
}

/** Same two-step confirm as "Clear watch history": the second click within 6s runs the action. */
function confirmTwice(id: string, action: () => void): void {
  const btn = document.getElementById(id) as HTMLButtonElement | null;
  if (!btn) return;
  const label = btn.textContent;
  let timer: number | undefined;
  const disarm = () => {
    window.clearTimeout(timer);
    btn.textContent = label;
    btn.classList.remove('armed');
  };
  btn.addEventListener('click', () => {
    if (!btn.classList.contains('armed')) {
      btn.textContent = 'Click again to confirm';
      btn.classList.add('armed');
      timer = window.setTimeout(disarm, 6000);
      return;
    }
    disarm();
    try {
      action();
    } catch (err) {
      console.error('Could not clear data:', err);
      setSettingsStatus('Could not clear the data.');
    }
  });
}

// The Settings tab button is created here when index.html doesn't already contain one, styled like its siblings.
function ensureSettingsTab(): void {
  const tabs = document.getElementById('category-tabs');
  if (!tabs || tabs.querySelector('[data-category="settings"]')) return;
  const sibling = tabs.querySelector<HTMLElement>('.tab');
  const tab = document.createElement(sibling ? sibling.tagName.toLowerCase() : 'button');
  tab.className = 'tab';
  tab.dataset.category = 'settings';
  tab.textContent = 'Settings';
  if (tab instanceof HTMLButtonElement) tab.type = 'button';
  tabs.appendChild(tab);
}

// 18+ tab: always the last tab in the bar, present only while "Include 18+ Content" is on. It animates in and out (see
// adultTab.css); on the way out it is disabled, aria-hidden and out of the tab order straight away, and removed from
// the DOM once the animation has had time to finish. One timer serves both directions and every call clears the
// previous one first, so rapid on / off / on toggling can never leave a stale removal or a stuck animation class.
const ADULT_TAB_ENTER_MS = 250;
const ADULT_TAB_EXIT_MS = 220;
let adultTabTimer: number | undefined;

function setAdultTabGap(tab: HTMLElement, tabs: HTMLElement): void {
  const gap = parseFloat(getComputedStyle(tabs).columnGap);
  tab.style.setProperty('--tab-adult-gap', `${Number.isFinite(gap) ? gap : 0}px`);
}

// 18+ entrance: a pink border glow with the artwork fading into the middle. Decorative only (never takes clicks).
const ADULT_INTRO_MS = 4500; // keep in step with the animations in adultTab.css
let adultIntroTimer: number | undefined;

function stopAdultIntro(): void {
  window.clearTimeout(adultIntroTimer);
  document.querySelector('.adult-intro')?.remove();
}

function playAdultIntro(): void {
  stopAdultIntro(); // restart instead of stacking
  if (!pearlSettings.adultIntro) return;
  const intro = document.createElement('div');
  intro.className = 'adult-intro';
  intro.setAttribute('aria-hidden', 'true');
  const art = document.createElement('img');
  art.className = 'adult-intro-art';
  art.src = adultIntroArt;
  art.alt = '';
  intro.appendChild(art);
  document.body.appendChild(intro);
  adultIntroTimer = window.setTimeout(stopAdultIntro, ADULT_INTRO_MS);
}

// Back to the first tab (Home) when the 18+ tab that was open goes away.
function leaveAdultTab(): void {
  const tabs = document.getElementById('category-tabs');
  const target =
    tabs?.querySelector<HTMLElement>('[data-category="home"]') ??
    tabs?.querySelector<HTMLElement>('.tab:not(.tab-adult)') ??
    null;
  document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
  target?.classList.add('active');
  activeCategory = (target?.dataset.category as NavCategory | undefined) || 'home';
  clearTimeout(searchDebounce);
  void refreshCatalogView();
}

function syncAdultTab(on: boolean, animate = true): void {
  const tabs = document.getElementById('category-tabs');
  if (!tabs) return;
  window.clearTimeout(adultTabTimer);
  let tab = tabs.querySelector<HTMLButtonElement>('[data-category="adult"]');

  if (on) {
    if (!tab) {
      tab = document.createElement('button');
      tab.type = 'button';
      tab.className = 'tab tab-adult';
      tab.dataset.category = 'adult';
      tab.textContent = '18+';
      tab.setAttribute('aria-label', '18+ content');
    }
    if (tabs.lastElementChild !== tab) tabs.appendChild(tab); // after Settings and any other tab
    tab.disabled = false;
    tab.removeAttribute('aria-hidden');
    tab.removeAttribute('tabindex');
    tab.classList.remove('is-leaving', 'is-entering');
    if (animate) {
      setAdultTabGap(tab, tabs);
      void tab.offsetWidth; // restart the animation if the tab was still on its way out
      tab.classList.add('is-entering');
      const entering = tab;
      // The class only exists for the animation: leaving it on would keep the tab's overflow clipped.
      adultTabTimer = window.setTimeout(() => entering.classList.remove('is-entering'), ADULT_TAB_ENTER_MS + 60);
    }
    return;
  }

  if (activeCategory === 'adult') leaveAdultTab();
  if (!tab) return;
  tab.disabled = true;
  tab.setAttribute('aria-hidden', 'true');
  tab.tabIndex = -1;
  tab.classList.remove('active', 'is-entering');
  if (!animate) {
    tab.remove();
    return;
  }
  setAdultTabGap(tab, tabs);
  tab.classList.add('is-leaving');
  const leaving = tab;
  adultTabTimer = window.setTimeout(() => leaving.remove(), ADULT_TAB_EXIT_MS + 60);
}

let updateState: UpdateStatusState = {
  checking: false,
  downloading: false,
  progress: 0,
  available: false,
  currentVersion: '1.0.2',
  latestVersion: '1.0.2',
  releaseNotes: '',
  downloadUrl: '',
  error: null
};

let isUpdatesModalOpen = false;
/** True while the Updates view is shown as the startup popup: "Remind me later" replaces "Check for Updates". */
let isStartupUpdatePrompt = false;
/** True when the current updateState.error came from downloading or launching the installer, not from the check. */
let installFailed = false;

const UPDATE_SNOOZE_DAY_KEY = 'pearl_update_snooze_day_v1';
// Version auto-update last tried. If it is still offered on the next start, ask instead of installing in a loop.
const AUTO_UPDATE_TRIED_KEY = 'pearl_auto_update_tried_v1';
let startupCheckReturned = false;
let startupNoticesShown = false;
let startupUpdateHandled = false;

/** Local calendar day, YYYY-MM-DD. */
function localDay(): string {
  const d = new Date();
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

/** Runs once, after both the startup check has answered and the VPN notice step is over. */
function maybeHandleStartupUpdate(): void {
  if (startupUpdateHandled || !startupCheckReturned || !startupNoticesShown || isHudWindow) return;
  if (detailModal.open) {
    detailModal.addEventListener('close', maybeHandleStartupUpdate, { once: true });
    return;
  }
  startupUpdateHandled = true;
  if (!updateState.available || !updateState.downloadUrl || isPlaying) return; // never interrupt playback

  if (pearlSettings.autoUpdateOnStartup && localStorage.getItem(AUTO_UPDATE_TRIED_KEY) !== updateState.latestVersion) {
    localStorage.setItem(AUTO_UPDATE_TRIED_KEY, updateState.latestVersion);
    openUpdatesModal(); // shows download progress, so Pearl closing is not a surprise
    startUpdateInstall();
  } else if (localStorage.getItem(UPDATE_SNOOZE_DAY_KEY) !== localDay()) {
    openUpdatesModal(true);
  }
}

function startUpdateInstall(): void {
  if (!updateState.downloadUrl || updateState.downloading) return;
  updateState.downloading = true;
  updateState.progress = 0;
  updateState.error = null;
  installFailed = false;
  renderUpdatesModalContent();
  sendToHost({ action: 'INSTALL_UPDATE', downloadUrl: updateState.downloadUrl });
}

function renderUpdateIndicator() {
  if (updateVersionBadge && updateState.currentVersion) {
    updateVersionBadge.textContent = `v${updateState.currentVersion.replace(/^v/i, '')}`;
  }
  if (updateDot) {
    updateDot.classList.toggle('hidden', !updateState.available);
  }
}

function renderUpdatesModalContent() {
  if (!isUpdatesModalOpen) return;

  const installedLabel = `v${updateState.currentVersion.replace(/^v/i, '')}`;
  const latestLabel = `v${updateState.latestVersion.replace(/^v/i, '')}`;

  let statusMessage = 'Click "Check for Updates" to query GitHub Releases.';
  if (updateState.checking) {
    statusMessage = 'Checking GitHub for a newer release...';
  } else if (updateState.error) {
    statusMessage = `${installFailed ? 'Update failed' : 'Update check failed'}: ${updateState.error}`;
  } else if (updateState.downloading) {
    statusMessage = `Downloading installer... ${updateState.progress}%`;
  } else if (updateState.available) {
    statusMessage = `Update available: ${latestLabel} (installed: ${installedLabel})`;
  } else if (updateState.latestVersion) {
    statusMessage = `You are up to date (${installedLabel}).`;
  }

  modalBody.innerHTML = `
    <div class="modal-body-inner" style="padding-top: 28px;">
      <button class="modal-close" id="close-modal-btn">✕</button>
      <h2 style="font-size: 1.4rem; margin-bottom: 6px;">Pearl Updates</h2>
      <p style="color: var(--text-muted); font-size: 0.88rem; margin-bottom: 14px;">
        Installed version: <strong>${installedLabel}</strong> • Latest release: <strong>${latestLabel}</strong>
      </p>
      <p style="font-size: 0.9rem; margin-bottom: 12px;">${statusMessage}</p>

      ${
        updateState.releaseNotes
          ? `<div class="update-notes-box" style="margin-bottom: 14px;">${formatReleaseNotesHtml(
              updateState.releaseNotes
            )}</div>`
          : ''
      }

      ${
        updateState.downloading || updateState.progress > 0
          ? `<div class="update-progress-track" style="margin-bottom: 16px;">
               <div class="update-progress-fill" id="update-progress-fill" style="width: ${Math.max(
                 0,
                 Math.min(100, updateState.progress)
               )}%;"></div>
             </div>`
          : ''
      }

      <div style="display: flex; gap: 10px; flex-wrap: wrap;">
        ${
          isStartupUpdatePrompt
            ? `<button id="btn-remind-later" class="hud-btn" ${updateState.downloading ? 'disabled' : ''}>Remind me later</button>`
            : `<button id="btn-run-update-check" class="hud-btn" ${
                updateState.checking || updateState.downloading ? 'disabled' : ''
              }>${updateState.checking ? 'Checking...' : 'Check for Updates'}</button>`
        }
        ${
          updateState.available && updateState.downloadUrl
            ? `<button id="btn-download-install-update" class="btn-primary" ${
                updateState.downloading ? 'disabled' : ''
              }>
                 ${updateState.downloading ? `Installing (${updateState.progress}%)...` : 'Download & Install'}
               </button>`
            : ''
        }
      </div>
    </div>
  `;

  document.getElementById('close-modal-btn')?.addEventListener('click', () => {
    isUpdatesModalOpen = false;
    detailModal.close();
  });

  document.getElementById('btn-run-update-check')?.addEventListener('click', () => {
    updateState.checking = true;
    updateState.error = null;
    renderUpdatesModalContent();
    sendToHost({ action: 'CHECK_UPDATE' });
  });

  document.getElementById('btn-download-install-update')?.addEventListener('click', startUpdateInstall);

  document.getElementById('btn-remind-later')?.addEventListener('click', () => {
    localStorage.setItem(UPDATE_SNOOZE_DAY_KEY, localDay());
    detailModal.close();
  });
}

function openUpdatesModal(asStartupPrompt = false) {
  modalSession++;
  isStartupUpdatePrompt = asStartupPrompt;
  isUpdatesModalOpen = true;
  renderUpdatesModalContent();
  detailModal.showModal();
}

detailModal.addEventListener('close', () => {
  isUpdatesModalOpen = false;
  releaseEmbedFullscreen('modal-close', { leaveApp: false });
});

document.getElementById('btn-updates')?.addEventListener('click', () => {
  if (!pearlSettings.autoUpdateOnStartup) startupUpdateHandled = true; // already looking at it
  openUpdatesModal();
});

let activeDragTrack: HTMLElement | null = null;
let dragStartX = 0;
let dragScrollStart = 0;
let didDrag = false;
let lastDragX = 0;
let dragVelocity = 0;
let inertiaRaf = 0;



carouselsContainer.addEventListener('mousedown', (e) => {
  if (e.button !== 0) return;
  cancelAnimationFrame(inertiaRaf);

  let el = e.target as HTMLElement | null;
  while (el && el !== carouselsContainer) {
    const overflowX = getComputedStyle(el).overflowX;
// Only real scrollers: a hovered card also overflows (zoomed poster), but it is overflow: hidden.
    if ((overflowX === 'auto' || overflowX === 'scroll') && el.scrollWidth > el.clientWidth + 4) {
      activeDragTrack = el;
      break;
    }
    el = el.parentElement;
  }
  if (!activeDragTrack) return;

  didDrag = false;
  dragStartX = e.pageX;
  lastDragX = e.pageX;
  dragVelocity = 0;
  dragScrollStart = activeDragTrack.scrollLeft;
  activeDragTrack.classList.add('dragging');
});

window.addEventListener('mousemove', (e) => {
  if (!activeDragTrack) return;
  const walk = e.pageX - dragStartX;
  dragVelocity = e.pageX - lastDragX;
  lastDragX = e.pageX;

  if (Math.abs(walk) > 5) {
    didDrag = true;
    e.preventDefault();
    activeDragTrack.scrollLeft = dragScrollStart - walk;
  }
});

window.addEventListener('mouseup', () => {
  if (!activeDragTrack) return;
  const track = activeDragTrack;
  activeDragTrack = null;

  let velocity = dragVelocity;
  const glide = () => {
    if (Math.abs(velocity) < 0.5) {
      track.classList.remove('dragging');
      return;
    }
    track.scrollLeft -= velocity;
    velocity *= 0.92;
    inertiaRaf = requestAnimationFrame(glide);
  };
  inertiaRaf = requestAnimationFrame(glide);
});

carouselsContainer.addEventListener(
  'click',
  (e) => {
    if (didDrag) {
      e.preventDefault();
      e.stopPropagation();
      didDrag = false;
    }
  },
  true
);

let activeHeroItem: MediaItem | null = null;
let activeHeroKey = '';
let heroDomInitialized = false;

let heroBadgeEl: HTMLSpanElement | null = null;
let heroTitleEl: HTMLHeadingElement | null = null;
let heroOverviewEl: HTMLParagraphElement | null = null;
let heroWatchBtnEl: HTMLButtonElement | null = null;

function ensureHeroDom() {
  if (heroDomInitialized) return;

  heroBanner.innerHTML = '';
  const content = document.createElement('div');
  content.className = 'hero-content';

  heroBadgeEl = document.createElement('span');
  heroBadgeEl.className = 'hero-badge';

  heroTitleEl = document.createElement('h2');
  heroTitleEl.className = 'hero-title';

  heroOverviewEl = document.createElement('p');
  heroOverviewEl.className = 'hero-overview';

  heroWatchBtnEl = document.createElement('button');
  heroWatchBtnEl.type = 'button';
  heroWatchBtnEl.className = 'btn-primary';
  heroWatchBtnEl.id = 'hero-watch-btn';
  heroWatchBtnEl.textContent = '▶ Watch Now';

  heroWatchBtnEl.addEventListener('click', () => {
    if (!activeHeroItem) return;
    openDetailModal(activeHeroItem, {
      historyMode: activeHeroKey.endsWith(':1'),
    });
  });

  content.append(heroBadgeEl, heroTitleEl, heroOverviewEl, heroWatchBtnEl);
  heroBanner.appendChild(content);
  heroDomInitialized = true;
}

function renderHero(item: MediaItem, hideHeart = false) {
  if (!item) return;

  const nextKey = `${item.id}:${hideHeart ? '1' : '0'}`;
  if (nextKey === activeHeroKey && heroDomInitialized) return;

  activeHeroKey = nextKey;
  activeHeroItem = item;
  ensureHeroDom();

  const bgUrl = item.backdrop || item.poster;
  if (bgUrl) {
    heroBanner.style.backgroundImage = `url("${bgUrl.replace(/"/g, '%22')}")`;
  } else {
    heroBanner.style.backgroundImage = 'none';
  }

  if (heroBadgeEl) heroBadgeEl.textContent = `FEATURED • ${item.category.toUpperCase()}`;
  if (heroTitleEl) heroTitleEl.textContent = item.title;
  if (heroOverviewEl) heroOverviewEl.textContent = item.overview;
}

function createCardElement(
  item: MediaItem,
  options?: {
    hideFavoriteButton?: boolean;
    historyMode?: boolean;
    onFavoriteToggled?: () => void;
    /** 0-100. When set, a thin watch-progress bar is drawn along the bottom edge of the card (Continue Watching). */
    progressPct?: number;
  },
  eagerImage = false
): HTMLElement {
  const hideHeart = Boolean(
    options?.hideFavoriteButton || options?.historyMode || activeCategory === 'history'
  );

  const card = document.createElement('div');
  card.className = 'media-card';
  card.dataset.mediaId = item.id;

  const img = document.createElement('img');
  img.src = item.poster || item.backdrop;
  img.alt = item.title;
  img.decoding = 'async';
  if (!eagerImage) {
    img.loading = 'lazy';
  }
  card.appendChild(img);

  if (!hideHeart) {
    const favActive = isFavorite(item.id);
    const favBtn = document.createElement('button');
    favBtn.type = 'button';
    favBtn.className = `card-fav-btn${favActive ? ' active' : ''}`;
    favBtn.textContent = '♥';
    favBtn.setAttribute('aria-label', favActive ? 'Remove from Favorites' : 'Add to Favorites');
    favBtn.setAttribute('title', favActive ? 'Remove from Favorites' : 'Add to Favorites');

    favBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const nowFav = toggleFavorite(item);
      favBtn.classList.toggle('active', nowFav);
      favBtn.setAttribute('aria-label', nowFav ? 'Remove from Favorites' : 'Add to Favorites');
      favBtn.setAttribute('title', nowFav ? 'Remove from Favorites' : 'Add to Favorites');
      options?.onFavoriteToggled?.();
    });

    card.appendChild(favBtn);
  }

  const rating = document.createElement('span');
  rating.className = 'card-rating';
  rating.textContent = `★ ${item.rating}`;
  card.appendChild(rating);

  const overlay = document.createElement('div');
  overlay.className = 'card-overlay';

  const title = document.createElement('div');
  title.className = 'card-title';
  title.textContent = item.title;

  const meta = document.createElement('div');
  meta.className = 'card-meta';
  meta.textContent = `${item.year} • ${item.category.toUpperCase()}`;
  if (isAdultItem(item)) {
    const badge = document.createElement('span');
    badge.className = 'badge-adult';
    badge.textContent = '18+';
    meta.append(' ', badge);
  }

  overlay.append(title, meta);
  card.appendChild(overlay);

  if (typeof options?.progressPct === 'number' && options.progressPct > 0) {
    const track = document.createElement('div');
    track.className = 'card-progress';
    track.style.cssText =
      'position:absolute;left:0;right:0;bottom:0;height:4px;background:rgba(255,255,255,0.25);z-index:3;pointer-events:none;';
    const fill = document.createElement('div');
    fill.className = 'card-progress-fill';
    fill.style.cssText = `height:100%;width:${Math.min(100, options.progressPct).toFixed(1)}%;background:var(--accent, #e50914);`;
    track.appendChild(fill);
    card.appendChild(track);
  }

  card.addEventListener('click', () => {
    openDetailModal(item, { historyMode: Boolean(options?.historyMode) });
  });

  return card;
}

interface CatalogSection {
  title: string;
  items: MediaItem[];
  /** Per-section card options; they override the options passed to renderSections(). */
  options?: { hideFavoriteButton?: boolean; historyMode?: boolean };
  /** mediaId -> 0-100 watch progress, drawn as a bar on the card. */
  progress?: Map<string, number>;
  /** When set and `items` is empty, the heading is still drawn with this message under it instead of being skipped. */
  emptyText?: string;
  /** Long grids only: draw a first batch now and append the rest as the user scrolls (see renderSections). */
  progressive?: boolean;
}

const PROGRESSIVE_FIRST_BATCH = 48;
const PROGRESSIVE_BATCH = 48;
// Observers of the sections drawn by the last renderSections call; disconnected when the next render replaces them.
let progressiveObservers: IntersectionObserver[] = [];

function renderSections(
  sections: CatalogSection[],
  gridMode = false,
  options?: {
    hideFavoriteButton?: boolean;
    historyMode?: boolean;
    onFavoriteToggled?: () => void;
  }
) {
  // Safety net for every shelf and grid: whatever list a caller built, hidden 18+ titles are dropped here too.
  const adultOn = isAdultEnabled();
  sections.forEach((sec) => rememberAdultItems(sec.items)); // learn which ids are 18+ while they still carry the flag
  sections = sections.map((sec) => ({ ...sec, items: filterByAdultSetting(sec.items, adultOn) }));

  const sectionHidesFav = (sec: CatalogSection) =>
    Boolean(
      (sec.options?.hideFavoriteButton ?? options?.hideFavoriteButton) ||
        (sec.options?.historyMode ?? options?.historyMode)
    );
  const leadSection = sections.find((s) => s.items.length > 0);
  const leadItem = leadSection?.items[0];
  if (leadItem && leadSection) {
    renderHero(leadItem, sectionHidesFav(leadSection));
  } else if (activeHeroItem && !isShowable(activeHeroItem)) {
    // Nothing left to feature and the banner still shows a title that is now hidden: take it down.
    activeHeroItem = null;
    activeHeroKey = '';
    heroBanner.style.display = 'none';
  }

  let heroHoverTimer: number | undefined;
  const scheduleHeroUpdate = (item: MediaItem, hideFav: boolean) => {
    window.clearTimeout(heroHoverTimer);
    heroHoverTimer = window.setTimeout(() => {
      renderHero(item, hideFav);
    }, 120);
  };

  progressiveObservers.forEach((observer) => observer.disconnect());
  progressiveObservers = [];

  const containerFrag = document.createDocumentFragment();
  let cardIndex = 0;

  for (const sec of sections) {
    if (!sec.items.length && !sec.emptyText) continue;

    const section = document.createElement('section');
    section.className = `carousel-section${gridMode ? ' grid-mode' : ''}`;

    const heading = document.createElement('h2');
    heading.className = 'carousel-title';
    heading.textContent = sec.title;
    section.appendChild(heading);

    if (!sec.items.length) {
      const msg = document.createElement('p');
      msg.style.color = 'var(--text-muted)';
      msg.textContent = sec.emptyText ?? '';
      section.appendChild(msg);
      containerFrag.appendChild(section);
      continue;
    }

    const secHidesFav = sectionHidesFav(sec);

    const row = document.createElement('div');
    row.className = 'carousel-row';

    const buildCards = (items: MediaItem[]): DocumentFragment => {
      const frag = document.createDocumentFragment();
      for (const item of items) {
        const card = createCardElement(item, {
          ...options,
          ...sec.options,
          progressPct: sec.progress?.get(item.id)
        });
        const img = card.querySelector('img');
        if (img) {
          img.decoding = 'async';
          // Keep first ~10 cards eager so above-the-fold posters pop fast; lazy-load the rest
          if (cardIndex >= 10) {
            img.loading = 'lazy';
          }
        }
        cardIndex++;

        card.addEventListener('mouseenter', () => scheduleHeroUpdate(item, secHidesFav), { passive: true });
        frag.appendChild(card);
      }
      return frag;
    };

    const batched =
      Boolean(sec.progressive) && sec.items.length > PROGRESSIVE_FIRST_BATCH && 'IntersectionObserver' in window;
    let rendered = batched ? PROGRESSIVE_FIRST_BATCH : sec.items.length;

    row.appendChild(buildCards(sec.items.slice(0, rendered)));
    section.appendChild(row);

    if (batched) {
      // A 1px marker under the grid. When it comes within ~900px of the viewport the next batch is appended; the
      // marker moves down with it, and is re-observed so a tall window keeps filling until it is off screen.
      const sentinel = document.createElement('div');
      sentinel.setAttribute('aria-hidden', 'true');
      sentinel.style.height = '1px';
      section.appendChild(sentinel);

      const observer = new IntersectionObserver(
        (entries) => {
          if (!entries.some((entry) => entry.isIntersecting)) return;
          if (!sentinel.isConnected) {
            observer.disconnect(); // this view was replaced
            return;
          }
          row.appendChild(buildCards(sec.items.slice(rendered, rendered + PROGRESSIVE_BATCH)));
          rendered += PROGRESSIVE_BATCH;
          if (rendered >= sec.items.length) {
            observer.disconnect();
            sentinel.remove();
            return;
          }
          observer.unobserve(sentinel);
          observer.observe(sentinel);
        },
        { rootMargin: '900px 0px' }
      );
      observer.observe(sentinel);
      progressiveObservers.push(observer);
    }
    containerFrag.appendChild(section);
  }

  carouselsContainer.replaceChildren(containerFrag);
}

// ---------------------------------------------------------------------------
// Home tab: Continue Watching -> Recommended For You -> New Picks (always in this order).
// ---------------------------------------------------------------------------
const HOME_ROW_LIMIT = 20;

/** Watch progress (0-100) of the episode (or movie) the user last played; 0 when unknown. */
function historyProgressPct(entry: WatchHistoryEntry): number {
  const episodes = entry.episodes ?? {};
  let latest: WatchedEpisodeProgress | undefined = episodes[episodeProgressKey(entry.lastSeason, entry.lastEpisode)];
  if (!latest) {
    for (const ep of Object.values(episodes)) {
      if (!latest || (ep.updatedAt ?? 0) >= (latest.updatedAt ?? 0)) latest = ep;
    }
  }
  if (!latest) return 0;
  if (latest.completed) return 100;
  const duration = Number(latest.durationSeconds ?? 0);
  const watched = Number(latest.secondsWatched ?? 0);
  if (!(duration > 0) || !(watched > 0)) return 0;
  return Math.max(2, Math.min(100, (watched / duration) * 100));
}

/** With "Include 18+ Content" off, titles flagged 18+ are hidden everywhere a card is drawn. They stay saved. */
function isShowable(item: MediaItem): boolean {
  return isAdultEnabled() || !isAdultItem(item);
}

/** Filters a card list by the current 18+ setting (a copy; the stored / cached list is never changed). */
function visibleItems(items: readonly MediaItem[]): MediaItem[] {
  return filterByAdultSetting(items, isAdultEnabled());
}

const visibleHistoryCount = (): number => getWatchHistorySorted().filter((entry) => isShowable(entry.item)).length;
const visibleFavoritesCount = (): number => visibleItems(getFavorites()).length;

function buildContinueWatching(): { items: MediaItem[]; progress: Map<string, number> } {
  const items: MediaItem[] = [];
  const progress = new Map<string, number>();
  const seen = new Set<string>();
  for (const entry of getWatchHistorySorted()) {
    if (seen.has(entry.item.id) || !isShowable(entry.item)) continue;
    seen.add(entry.item.id);
    items.push(entry.item);
    const pct = historyProgressPct(entry);
    if (pct > 0) progress.set(entry.item.id, pct);
    if (items.length >= HOME_ROW_LIMIT) break;
  }
  return { items, progress };
}

/**
 * New Picks. With favorites or watch history: recent, well-rated titles from the loaded catalogs, leaning toward the
 * categories (movie / TV / anime) the user actually watches and saves. With neither: just the newest movies and TV
 * shows. Anything already in the rows above is skipped.
 */
function buildNewPicks(taken: Set<string>): MediaItem[] {
  const thisYear = new Date().getFullYear();
  const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);

  // Taste signal: how much of the user's history + favorites falls in each category.
  const affinity: Record<string, number> = {};
  let signal = 0;
  const tally = (item: MediaItem) => {
    affinity[item.category] = (affinity[item.category] ?? 0) + 1;
    signal += 1;
  };
  getWatchHistorySorted().filter((entry) => isShowable(entry.item)).forEach((entry) => tally(entry.item));
  visibleItems(getFavorites()).forEach(tally);
  const personalized = signal > 0;

  const recencyOf = (item: MediaItem) => {
    const year = num(item.year);
    return year > 0 ? Math.max(0, 1 - (thisYear - year) / 5) : 0;
  };
  const scoreOf = (item: MediaItem): number => {
    const rating = num(item.rating) / 10;
    if (!personalized) return recencyOf(item) * 0.7 + rating * 0.3;
    const share = (affinity[item.category] ?? 0) / signal;
    return recencyOf(item) * 0.35 + rating * 0.3 + share * 0.35;
  };

  // No signal: movies and TV only, newest first. Signal: every catalog, weighted by taste.
  const caches = personalized ? [moviesCache, tvCache, animeCache] : [moviesCache, tvCache];
  const perCategory = personalized ? 12 : 10;

  const pool = (onlyRecent: boolean) => {
    const picked: { item: MediaItem; score: number }[] = [];
    const seen = new Set<string>();
    for (const cache of caches) {
      const ranked = cache
        .filter((item) => {
          const key = mediaKey(item);
          if (taken.has(item.id) || (key !== null && taken.has(key))) return false;
          if (seen.has(item.id) || !(item.poster || item.backdrop) || !isShowable(item)) return false;
          return !onlyRecent || num(item.year) >= thisYear - 1;
        })
        .map((item) => ({ item, score: scoreOf(item) }))
        .sort((a, b) => b.score - a.score)
        .slice(0, perCategory);
      for (const r of ranked) {
        seen.add(r.item.id);
        picked.push(r);
      }
    }
    return picked;
  };

  // The "just new" mode sticks to this year and last; if the catalogs hold too few of those, widen to everything.
  let picked = personalized ? pool(false) : pool(true);
  if (!personalized && picked.length < 8) picked = pool(false);

  return picked
    .sort((a, b) => b.score - a.score)
    .slice(0, HOME_ROW_LIMIT)
    .map((r) => r.item);
}

/**
 * Renders the three Home rows. Continue Watching is omitted only when watch history is empty; Recommended For You
 * and New Picks keep their heading (with a message) while loading or empty, so the layout never loses a row.
 */
function renderHomeRows(recs: MediaItem[], recsState: 'loading' | 'ready'): void {
  const cont = buildContinueWatching();

  const taken = new Set<string>();
  const take = (item: MediaItem) => {
    taken.add(item.id);
    const key = mediaKey(item);
    if (key) taken.add(key);
  };
  cont.items.forEach(take);
  const recItems = visibleItems(recs).filter((item) => !taken.has(item.id));
  recItems.forEach(take);
  const picks = buildNewPicks(taken);

  const sections: CatalogSection[] = [];
  if (cont.items.length > 0) {
    // historyMode = same resume-focused detail page as the History tab (and no heart, as there).
    sections.push({
      title: 'Continue Watching',
      items: cont.items,
      progress: cont.progress,
      options: { historyMode: true, hideFavoriteButton: true }
    });
  }
  sections.push({
    title: 'Recommended For You',
    items: recItems,
    options: { historyMode: false, hideFavoriteButton: false },
    emptyText: recsState === 'loading' ? 'Loading recommendations...' : 'No recommendations available right now.'
  });
  sections.push({
    title: 'New Picks',
    items: picks,
    options: { historyMode: false, hideFavoriteButton: false },
    emptyText: 'Nothing new to show yet.'
  });

  renderSections(sections, false);
}

// Bumped on every refresh so a slow catalog search can never paint over a newer view (e.g. after a tab switch).
let catalogViewToken = 0;

// History and Favorites filter their own stored items locally; they never trigger a catalog search.
// Settings has nothing to filter, so it is grouped here too: the search bar never triggers a catalog search there.
function isLocalFilterTab(category: NavCategory): boolean {
  return category === 'favorites' || category === 'history' || category === 'settings';
}

// Returns a new array (never the stored one), so filtering can't mutate History or Favorites data.
function filterItemsByQuery(items: MediaItem[], query: string): MediaItem[] {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return items.slice();
  return items.filter((item) => {
    const haystack = `${item.title} ${item.year}`.toLowerCase();
    return tokens.every((t) => haystack.includes(t));
  });
}

function showEmptyMessage(text: string): void {
  const p = document.createElement('p');
  p.style.color = 'var(--text-muted)';
  p.textContent = text;
  carouselsContainer.replaceChildren(p);
}

async function refreshCatalogView() {
  const viewToken = ++catalogViewToken;

  if (activeCategory === 'settings') {
    // Bumping the token above already drops any in-flight catalog search. Search-bar events also land here, so
    // don't rebuild a view that is already showing (it would reset open controls and the confirm state).
    if (!carouselsContainer.querySelector('#pearl-settings-view')) renderSettingsView();
    return;
  }
  if (activeCategory === 'adult' && !isAdultEnabled()) {
    leaveAdultTab(); // the 18+ tab is gone while the setting is off
    return;
  }
  heroBanner.style.display = '';

  if (!isLocalFilterTab(activeCategory) && searchQuery.trim().length > 1) {
    carouselsContainer.innerHTML = `<p style="color: var(--text-muted);">Searching "${searchQuery}"...</p>`;
    const found = await searchAllCatalog(searchQuery);
    if (viewToken !== catalogViewToken) return;
    // The 18+ tab only ever lists adult-flagged titles, search results included.
    const results = activeCategory === 'adult' ? found.filter((item) => item.isAdult === true) : visibleItems(found);
    if (activeCategory === 'adult') {
      renderAdultView(results, `Search Results for "${searchQuery}"`);
      return;
    }
    const resultSection = { title: `Search Results for "${searchQuery}" (${results.length})`, items: results, emptyText: 'No results found.' };
    if (activeCategory === 'all') renderDiscoverView([resultSection]);
    else renderSections([resultSection], true);
    return;
  }

  if (activeCategory === 'home') {
    // Three rows: Continue Watching, Recommended For You, New Picks. Paint instantly from what is local (history,
    // cached recommendations, loaded catalogs); a stale or missing recommendations cache is refreshed after.
    const cachedRecs = peekHomeRecommendations();
    const shown = Boolean(cachedRecs && cachedRecs.items.length > 0);
    renderHomeRows(shown ? cachedRecs!.items : [], shown || cachedRecs?.fresh ? 'ready' : 'loading');

    if (!cachedRecs?.fresh) {
      const freshRecs = await loadHomeRecommendations();
      if (viewToken !== catalogViewToken || activeCategory !== 'home') return;

      const changed = freshRecs.map((i) => i.id).join() !== (cachedRecs?.items ?? []).map((i) => i.id).join();
      // Swap rows in only while this view is still at the top (or nothing real was shown yet), so the page never
      // jumps under the user.
      if ((!shown && (changed || freshRecs.length === 0)) || (changed && window.scrollY < 100)) {
        renderHomeRows(freshRecs, 'ready');
      }
    }
  } else if (activeCategory === 'all') {
    renderDiscoverView([
      { title: 'Trending Movies', items: visibleItems(moviesCache) },
      { title: 'Popular Anime (Live AniList)', items: visibleItems(animeCache) },
      { title: 'Top TV Shows', items: visibleItems(tvCache) }
    ]);
  } else if (activeCategory === 'movie') {
    const shownMovies = visibleItems(moviesCache);
    if (shownMovies.length > 0) renderSections([{ title: `Movies (${shownMovies.length})`, items: shownMovies }], true);
    const fullMovies = await fetchCategoryMovies();
    if (activeCategory === 'movie' && fullMovies.length > 0) {
      moviesCache = fullMovies;
      const shownFull = visibleItems(fullMovies);
      renderSections([{ title: `Movies (${shownFull.length})`, items: shownFull }], true);
    }
  } else if (activeCategory === 'anime') {
    const shownAnime = visibleItems(animeCache);
    if (shownAnime.length > 0) renderSections([{ title: `Anime (${shownAnime.length})`, items: shownAnime }], true);
    const fullAnime = await fetchCategoryAnime();
    if (activeCategory === 'anime' && fullAnime.length > 0) {
      animeCache = fullAnime;
      const shownFull = visibleItems(fullAnime);
      renderSections([{ title: `Anime (${shownFull.length})`, items: shownFull }], true);
    }
  } else if (activeCategory === 'tv') {
    const shownTV = visibleItems(tvCache);
    if (shownTV.length > 0) renderSections([{ title: `TV Shows (${shownTV.length})`, items: shownTV }], true);
    const fullTV = await fetchCategoryTV();
    if (activeCategory === 'tv' && fullTV.length > 0) {
      tvCache = fullTV;
      const shownFull = visibleItems(fullTV);
      renderSections([{ title: `TV Shows (${shownFull.length})`, items: shownFull }], true);
    }
  } else if (activeCategory === 'adult') {
    const cachedAdult = readAdultCache();
    if (cachedAdult) {
      adultCache = cachedAdult;
      renderAdultView(cachedAdult);
    } else {
      if (adultCache.length > 0) {
        renderAdultView(adultCache);
      }
      else carouselsContainer.innerHTML = renderCatalogSkeletonGrid();
      const items = await loadAdultCatalog();
      if (viewToken !== catalogViewToken || activeCategory !== 'adult') return;
      if (items.length > 0) {
        adultCache = items;
        renderAdultView(items);
      } else if (adultCache.length === 0) {
        showEmptyMessage('No 18+ titles found right now.');
      }
    }
  } else if (activeCategory === 'livetv') {
    if (liveTvCache.length > 0) {
      renderSections([{ title: `Live TV (${liveTvCache.length})`, items: liveTvCache }], true);
    } else {
      carouselsContainer.innerHTML = `<p style="color: var(--text-muted);">Loading Live TV channels...</p>`;
    }
    const liveItems = await fetchLiveTV();
    if (activeCategory === 'livetv' && liveItems.length > 0) {
      liveTvCache = liveItems;
      renderSections([{ title: `Live TV (${liveItems.length})`, items: liveItems }], true);
    } else if (activeCategory === 'livetv' && liveTvCache.length === 0) {
      carouselsContainer.innerHTML = `<p style="color: var(--text-muted);">No Live TV channels available.</p>`;
    }
  } else if (activeCategory === 'favorites') {
    const allFavs = visibleItems(getFavorites());
    if (allFavs.length === 0) {
      carouselsContainer.innerHTML = `<p style="color: var(--text-muted);">No favorites yet. Click ♥ on any card to save it here.</p>`;
      return;
    }
    const favQuery = searchQuery.trim();
    const favs = filterItemsByQuery(allFavs, favQuery);
    if (favs.length === 0) {
      showEmptyMessage(`No favorites match "${favQuery}".`);
      return;
    }
    renderSections(
      [{ title: favQuery ? `Favorites (${favs.length} of ${allFavs.length})` : `Favorites (${favs.length})`, items: favs }],
      true,
      {
        hideFavoriteButton: false,
        historyMode: false,
        onFavoriteToggled: () => {
          if (activeCategory === 'favorites') {
            refreshCatalogView();
          }
        }
      }
    );
  } else if (activeCategory === 'history') {
    const historyEntries = getWatchHistorySorted();
    const allHistoryItems = visibleItems(historyEntries.map((entry) => entry.item));
    if (allHistoryItems.length === 0) {
      carouselsContainer.innerHTML = `<p style="color: var(--text-muted);">No watch history yet. Start watching to track progress.</p>`;
      return;
    }
    const historyQuery = searchQuery.trim();
    const historyItems = filterItemsByQuery(allHistoryItems, historyQuery);
    if (historyItems.length === 0) {
      showEmptyMessage(`No watch history matches "${historyQuery}".`);
      return;
    }
    renderSections(
      [{
        title: historyQuery
          ? `Watch History (${historyItems.length} of ${allHistoryItems.length})`
          : `Watch History (${historyItems.length})`,
        items: historyItems
      }],
      true,
      {
        hideFavoriteButton: true,
        historyMode: true
      }
    );
  }
}

// Bumped every time the modal body is rebuilt, so late async results from an old modal are dropped.
let modalSession = 0;

// ---------------------------------------------------------------------------
// Detail page (#detail-view): replaces the old detail modal. It swaps with #app-shell, uses the normal page scroll,
// and remembers the home view's scroll position and focus so Back lands exactly where the user left.
// ---------------------------------------------------------------------------
let detailViewOpen = false;
let currentDetailItem: MediaItem | null = null; // the title the detail page is showing (cleared when it closes)
let detailReturnScrollY = 0;
let detailReturnFocus: HTMLElement | null = null;
let detailFavoritesChanged = false; // the hero heart was toggled: home cards must be re-synced on return

// Home cards are not re-rendered while the detail page is open, so mirror the saved favorite state onto their hearts.
function syncCardFavoriteButtons(): void {
  document.querySelectorAll<HTMLElement>('.media-card').forEach((card) => {
    const btn = card.querySelector<HTMLElement>('.card-fav-btn');
    const id = card.dataset.mediaId;
    if (!btn || !id) return;
    const fav = isFavorite(id);
    const label = fav ? 'Remove from Favorites' : 'Add to Favorites';
    btn.classList.toggle('active', fav);
    btn.setAttribute('aria-label', label);
    btn.setAttribute('title', label);
  });
}

function openDetailView(): void {
  if (!detailViewOpen) {
    detailReturnScrollY = window.scrollY;
    detailReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    detailViewOpen = true;
  }
  detailView.hidden = false;
  document.body.classList.add('detail-open');
  window.scrollTo(0, 0);
  detailBackBtn.focus({ preventScroll: true });
}

function closeDetailView(): void {
  if (!detailViewOpen) return;
  releaseEmbedFullscreen('detail-close', { leaveApp: false });
  detailViewOpen = false;
  modalSession++; // late async results for this page must not touch the next one
  currentDetailItem = null;
  detailView.classList.remove('detail-view--adult');
  detailView.hidden = true;
  detailBody.innerHTML = '';
  document.body.classList.remove('detail-open');
  window.scrollTo(0, detailReturnScrollY);
  detailReturnFocus?.focus({ preventScroll: true });
  detailReturnFocus = null;

  if (detailFavoritesChanged) {
    detailFavoritesChanged = false;
    syncCardFavoriteButtons();
    if (activeCategory === 'favorites' || activeCategory === 'home') {
      // Favorites lists exactly the saved items; Home's recommendations are seeded from them. Both rebuild
      // synchronously up to their first await, so the scroll position can be restored right after the call.
      void refreshCatalogView();
      window.scrollTo(0, detailReturnScrollY);
    }
  }
}

detailBackBtn.addEventListener('click', closeDetailView);
window.addEventListener('keydown', (e) => {
  if (!detailViewOpen || detailModal.open || isPlaying) return;
  if (e.key === 'Escape' || e.key === 'BrowserBack' || e.key === 'GoBack') {
    e.preventDefault();
    closeDetailView();
  }
});
// Mouse "back" button.
window.addEventListener('mouseup', (e) => {
  if (e.button !== 3 || !detailViewOpen || detailModal.open || isPlaying) return;
  e.preventDefault();
  closeDetailView();
});

// ---------------------------------------------------------------------------
// Episode list: Audio / Subtitles filter for stream links (TV + Anime episode lists)
// ---------------------------------------------------------------------------
type EpisodeAudioSubMode = 'all' | 'sub' | 'dub';

// Module-level so the choice survives "Return to episodes" / re-opening the modal during a session.
let episodeStreamAudioSubMode: EpisodeAudioSubMode = pearlSettings.defaultAudioSubMode;

function nextEpisodeAudioSubMode(mode: EpisodeAudioSubMode): EpisodeAudioSubMode {
  return mode === 'all' ? 'sub' : mode === 'sub' ? 'dub' : 'all';
}

function episodeAudioSubButtonLabel(mode: EpisodeAudioSubMode, hiddenCount = 0): string {
  const name = mode === 'sub' ? 'Sub' : mode === 'dub' ? 'Dub' : 'All';
  return hiddenCount > 0 && mode !== 'all'
    ? `Audio/Subs: ${name} (${hiddenCount} hidden)`
    : `Audio/Subs: ${name}`;
}

// Cues are matched on non-alphanumeric boundaries so "Dubai", "Subaru" or "substitute" never match.
const STREAM_DUAL_CUE = /(?<![a-z0-9])(?:dual|multi)[\s._-]*audio(?![a-z0-9])/;
const STREAM_DUB_CUE = /(?<![a-z0-9])(?:(?:eng(?:lish)?)[\s._-]*)?dub(?:bed|s)?(?![a-z0-9])/;
const STREAM_SUB_CUE =
  /(?<![a-z0-9])(?:(?:eng(?:lish)?|hard|soft|multi)[\s._-]*)?sub(?:bed|s|title[sd]?)?(?![a-z0-9])/;

// Text that may carry audio/subtitle cues: the label, plus the magnet's dn= name or an HTTP link's
// path/query (never the host or tracker URLs, which could match by accident).
function getStreamCueText(stream: StreamingSource): string {
  const raw = stream.magnetOrURL ?? '';
  let linkText = '';
  try {
    if (/^magnet:\?/i.test(raw)) {
      linkText = new URLSearchParams(raw.slice(raw.indexOf('?') + 1)).get('dn') ?? '';
    } else if (/^https?:\/\//i.test(raw)) {
      const u = new URL(raw);
      linkText = decodeURIComponent(`${u.pathname} ${u.search}`);
    }
  } catch {
    // Malformed link text just means no extra cues.
  }
  return `${stream.label ?? ''} ${linkText}`.toLowerCase();
}

function classifyStreamAudioSub(stream: StreamingSource): { sub: boolean; dub: boolean } {
  const text = getStreamCueText(stream);
  // "Dual/Multi audio" carries the original track and a dub, so it satisfies both modes.
  const dual = STREAM_DUAL_CUE.test(text);
  return {
    dub: dual || STREAM_DUB_CUE.test(text),
    // A language fused to "sub" (e.g. "Vietsub") is a subtitle tag too.
    sub: dual || STREAM_SUB_CUE.test(text) || LANGUAGE_SUB_CUE_ANY.test(text)
  };
}

// Links with no cue at all are kept unless the "Keep untagged links" setting is off (it is on by default),
// so a usable link is not hidden just because it is untagged.
//
// With a preferred subtitle language, Sub mode also uses the language written on the link:
//  - a link that names the preferred language is kept, even if it has no other tag;
//  - a sub-tagged link that names only other languages is hidden (multi-sub and dual-audio links always pass);
//  - a link that names no language is judged by the normal rules above.
function streamMatchesAudioSubMode(stream: StreamingSource, mode: EpisodeAudioSubMode): boolean {
  if (mode === 'all') return true;
  const preferred = pearlSettings.subtitleLanguage;
  const useLanguage = mode === 'sub' && preferred !== 'any';
  const tags = classifyStreamAudioSub(stream);

  if (!tags.sub && !tags.dub) {
    if (useLanguage && detectStreamSubLanguages(stream).has(preferred)) return true;
    return pearlSettings.keepUntaggedLinks;
  }

  const matchesMode = mode === 'sub' ? tags.sub : tags.dub;
  if (!matchesMode) return false;

  if (useLanguage) {
    const languages = detectStreamSubLanguages(stream);
    const text = getStreamCueText(stream);
    if (languages.size > 0 && !languages.has(preferred) && !STREAM_MULTI_LANG_SUB_CUE.test(text) && !STREAM_DUAL_CUE.test(text)) {
      return false;
    }
  }
  return true;
}

const WATCHED_CHECK_SVG =
  '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" focusable="false"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>';

function setWatchToggleState(btn: HTMLButtonElement, watched: boolean): void {
  const label = watched ? 'Mark as unwatched' : 'Mark as watched';
  btn.setAttribute('aria-pressed', String(watched));
  btn.setAttribute('aria-label', label);
  btn.title = label;
}

/** Updates every visible card of that episode in place (class + button), so nothing re-renders or loses scroll/focus. */
function syncEpisodeWatchedUi(mediaType: string, mediaId: string, season: number, episode: number): void {
  const watched = isEpisodeWatched(mediaType, mediaId, season, episode);
  document.querySelectorAll<HTMLElement>('.episode-card').forEach((card) => {
    if (
      card.dataset.mediaId !== mediaId ||
      card.dataset.mediaType !== mediaType ||
      Number(card.dataset.season) !== season ||
      Number(card.dataset.episode) !== episode
    ) {
      return;
    }
    card.classList.toggle('episode-watched', watched);
    const btn = card.querySelector<HTMLButtonElement>('.episode-watch-toggle');
    if (btn) setWatchToggleState(btn, watched);
  });
}

function createEpisodeCard(
  item: MediaItem,
  ep: EpisodeInfo,
  onSelect: (ep: EpisodeInfo) => void,
  watchProgress?: WatchedEpisodeProgress
): HTMLElement {
  const card = document.createElement('div');
  card.className = 'episode-card';
  card.style.cursor = 'pointer';
  card.tabIndex = 0;
  card.setAttribute('role', 'button');
  card.setAttribute('aria-pressed', 'false'); // flipped by markActiveEpisode when the card is the armed (selected) one
  card.dataset.episode = String(ep.episode);
  card.dataset.season = String(ep.season);
  card.dataset.mediaId = item.id;
  card.dataset.mediaType = item.category;
  const watched = isEpisodeWatched(item.category, item.id, ep.season, ep.episode);
  card.classList.toggle('episode-watched', watched);

  const fallbackImg = item.backdrop || item.poster;

  const thumb = document.createElement('div');
  thumb.className = 'episode-thumb';

  const img = document.createElement('img');
  img.alt = '';
  img.loading = 'lazy';
  img.src = ep.thumbnail || fallbackImg;
  img.onerror = () => {
    img.onerror = null;
    if (fallbackImg) img.src = fallbackImg;
  };

  const badge = document.createElement('span');
  badge.className = 'episode-badge';
  badge.textContent = item.category === 'tv' ? `S${ep.season} • E${ep.episode}` : `Ep ${ep.episode}`;

  thumb.append(img, badge);

  const info = document.createElement('div');
  info.className = 'episode-info';

  const title = document.createElement('div');
  title.className = 'episode-title';
  title.textContent = ep.title || `Episode ${ep.episode}`;
  info.appendChild(title);

  if (ep.overview) {
    const overview = document.createElement('p');
    overview.className = 'episode-overview';
    overview.textContent = ep.overview;
    info.appendChild(overview);
  }

  if (watchProgress && watchProgress.secondsWatched > 0) {
    const hasDuration =
      typeof watchProgress.durationSeconds === 'number' && watchProgress.durationSeconds > 0;
    const pct = hasDuration
      ? Math.max(2, Math.min(100, (watchProgress.secondsWatched / watchProgress.durationSeconds!) * 100))
      : 100;
    const timestampLabel = hasDuration
      ? `Watched ${formatWatchDuration(watchProgress.secondsWatched)} / ${formatWatchDuration(watchProgress.durationSeconds!)}`
      : `Watched ${formatWatchDuration(watchProgress.secondsWatched)}`;

    const progressWrap = document.createElement('div');
    progressWrap.className = 'episode-progress-wrap';
    progressWrap.innerHTML = `
      <span class="episode-progress-meta">${timestampLabel}</span>
      <div class="episode-progress-bar">
        <div class="episode-progress-fill" style="width: ${pct.toFixed(1)}%;"></div>
      </div>
    `;
    info.appendChild(progressWrap);
  }

  // Top-right badge: a green check when watched, and the quick toggle (also reachable with right-click / long-press).
  const watchBtn = document.createElement('button');
  watchBtn.type = 'button';
  watchBtn.className = 'episode-watch-toggle';
  watchBtn.style.cursor = 'pointer';
  watchBtn.innerHTML = WATCHED_CHECK_SVG;
  setWatchToggleState(watchBtn, watched);

  const toggleWatched = () => {
    toggleEpisodeWatched(item.category, item.id, ep.season, ep.episode);
    syncEpisodeWatchedUi(item.category, item.id, ep.season, ep.episode);
  };
  watchBtn.addEventListener('click', (e) => {
    e.stopPropagation(); // must not select / play the episode
    toggleWatched();
  });
  card.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    toggleWatched();
  });

  card.append(thumb, info, watchBtn);

  card.addEventListener('click', () => onSelect(ep));
  card.addEventListener('keydown', (e) => {
    if (e.target !== card) return; // Enter / Space on the toggle button belongs to the button
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onSelect(ep);
    }
  });

  return card;
}

let lastDetailHistoryMode = false; // the detail page currently / last open was the Continue Watching (history) one

async function openDetailModal(item: MediaItem, options?: { historyMode?: boolean }) {
  // 18+ titles are hidden while the setting is off, so no path (card, hero, "back to details") may open one.
  if (!isShowable(item)) return;
  currentDetailItem = item;
  // Pink accents follow the title's 18+ tag, not the tab it was opened from.
  detailView.classList.toggle('detail-view--adult', isAdultItem(item));
  const session = ++modalSession;
  const historyMode = Boolean(options?.historyMode);
  lastDetailHistoryMode = historyMode;
  const historyEntry: WatchHistoryEntry | undefined = historyMode
    ? getWatchHistoryEntry(item.id)
    : undefined;

  const isSeries = item.category === 'tv' || item.category === 'anime';
  let selectedSeason = 1;
  let selectedEpisode = 1;
  let seasonEpisodesMap = new Map<number, EpisodeInfo[]>();
  let availableSeasonNumbers: number[] = [];

  const panelTag = isSeries ? 'details' : 'div';
  const panelHeadTag = isSeries ? 'summary' : 'div';
  detailBody.innerHTML = `
    <section class="detail-hero">
      <div class="detail-hero-bg" style="background-image: url('${item.backdrop || item.poster}')"></div>
      ${item.poster ? `<img class="detail-poster" src="${item.poster}" alt="" loading="lazy" onerror="this.remove()" />` : ''}
      <div class="detail-hero-text">
        <h2 class="detail-title">${item.title}</h2>
        <span class="detail-meta">${item.year} • ★ ${item.rating}${historyMode ? ' • Watch History' : ''}</span>
        <p class="detail-overview">${item.overview}</p>
        <div class="detail-actions">
          <button type="button" id="detail-play-btn" class="btn-primary detail-play-btn" disabled>▶ Play</button>
          ${
            historyMode
              ? `<button type="button" id="detail-goto-btn" class="detail-goto-btn" title="Open the full page for this title">Go to page</button>`
              : `<button type="button" id="detail-fav-btn" class="detail-fav-btn${isFavorite(item.id) ? ' active' : ''}" aria-pressed="${isFavorite(item.id)}" title="${isFavorite(item.id) ? 'Remove from Favorites' : 'Add to Favorites'}"><span class="detail-fav-icon" aria-hidden="true">♥</span><span class="detail-fav-label">${isFavorite(item.id) ? 'Favorited' : 'Add to Favorites'}</span></button>`
          }
        </div>
      </div>
    </section>
    ${
      isSeries
        ? `
      <section class="detail-section">
        <div class="season-bar" id="season-bar" style="${item.category === 'tv' || historyMode ? '' : 'display: none;'}">
          <select id="season-select" class="hud-select" hidden></select>
          <div class="season-strip" id="season-strip" role="group" aria-label="Seasons"></div>
        </div>
        <div class="episode-grid" id="episode-grid"><p class="episode-status">Loading episodes...</p></div>
      </section>`
        : ''
    }
    <section class="detail-section">
      <${panelTag} class="sources-panel"${isSeries ? ' open' : ''}>
        <${panelHeadTag} class="sources-head">
          <h3 class="sources-title">Available Streams</h3>
          <span class="sources-context" id="sources-context"></span>
        </${panelHeadTag}>
        <div class="sources-body">
          <div class="sources-toolbar">
            <div id="stream-filter-bar" style="display: flex; gap: 6px; flex-wrap: wrap;">
              <button type="button" class="pill active" data-stream-filter="all">All</button>
              <button type="button" class="pill" data-stream-filter="http">⚡ Direct / Embed</button>
              <button type="button" class="pill" data-stream-filter="torrent">🧲 Torrents</button>
            </div>
            ${
              isSeries
                ? `<button type="button" class="pill${episodeStreamAudioSubMode === 'all' ? '' : ' active'}" id="episode-audio-filter-btn" title="Cycle stream links: All / Sub / Dub. ${pearlSettings.keepUntaggedLinks ? 'Links without audio or subtitle tags stay visible.' : 'Links without audio or subtitle tags are hidden in Sub/Dub (see Settings).'}">${episodeAudioSubButtonLabel(episodeStreamAudioSubMode)}</button>`
                : ''
            }
          </div>
          <div class="stream-list" id="modal-stream-list">
            <p style="color: var(--text-muted); font-size: 0.9rem;">Finding streams...</p>
          </div>
        </div>
      </${panelTag}>
    </section>
  `;

  openDetailView();

  const streamList = document.getElementById('modal-stream-list')!;
  const playBtn = document.getElementById('detail-play-btn') as HTMLButtonElement | null;
  const favBtn = document.getElementById('detail-fav-btn') as HTMLButtonElement | null;

  // Same toggle + saved state the card hearts use (toggleFavorite / isFavorite).
  favBtn?.addEventListener('click', () => {
    const nowFav = toggleFavorite(item);
    favBtn.classList.toggle('active', nowFav);
    favBtn.setAttribute('aria-pressed', String(nowFav));
    favBtn.title = nowFav ? 'Remove from Favorites' : 'Add to Favorites';
    const label = favBtn.querySelector('.detail-fav-label');
    if (label) label.textContent = nowFav ? 'Favorited' : 'Add to Favorites';
    detailFavoritesChanged = true;
  });

  // Stream rows currently listed for the selected episode, in display order, and the row element of each. Play /
  // Resume and episode-card clicks launch one of these by clicking its row, so they go through the exact same
  // startPlayback handler as picking the stream by hand.
  let renderedStreams: StreamingSource[] = [];
  const rowFor = new Map<StreamingSource, HTMLElement>();
  let streamsComplete = false; // true once the torrent search has finished too
  let pendingAutoPlayKey: string | null = null; // episode whose card was clicked and is waiting for its links
  // Two-click flow: the first click on a card only "arms" it (selects it and shows its sources); a second click on the
  // armed card plays. This is the user's own choice, separate from `selectedEpisode`, which also holds the default
  // (resume target / episode 1) that is loaded without any click. Lives in this closure, so it is gone whenever the
  // page is closed or another show is opened.
  let armedEpisodeKey: string | null = null;
  const episodeKey = (season: number | undefined, episode: number) => `${item.id}:${season ?? 0}:${episode}`;

  const pickPreferred = () =>
    choosePreferredStream(renderedStreams, getLastSource(item.id), streamsComplete, pearlSettings.sourceMode);

  // Play / Resume: the source last used if it is listed (a saved preference whose source no longer exists is ignored),
  // else the best one: index 0 of the ordered list = VidRift -> VidLink -> VidSrc -> rest.
  playBtn?.addEventListener('click', () => {
    const pick = pickPreferred() ?? renderedStreams[0];
    (pick ? rowFor.get(pick) : streamList.querySelector<HTMLElement>('.source-row'))?.click();
  });

  // A film gets one episode-style card of its own. Clicking it does what Play does.
  if (item.category === 'movie') {
    const card = createEpisodeCard(
      item,
      { season: 1, episode: 1, title: item.title, overview: item.overview, thumbnail: item.backdrop || item.poster },
      () => playBtn?.click(),
      getWatchHistoryEntry(item.id)?.episodes?.[episodeProgressKey(1, 1)]
    );
    card.querySelector('.episode-badge')!.textContent = 'Movie';
    const section = document.createElement('section');
    section.className = 'detail-section';
    const grid = document.createElement('div');
    grid.className = 'episode-grid';
    grid.appendChild(card);
    section.appendChild(grid);
    detailBody.querySelector('.detail-hero')!.after(section);
  }

  // Continue Watching -> the full page (all seasons, favorites button). Same openDetailModal the cards use; the Back
  // button still returns to the row / tab this page was opened from.
  document.getElementById('detail-goto-btn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    void openDetailModal(item, { historyMode: false });
  });
  const episodeGrid = document.getElementById('episode-grid');
  const seasonBar = document.getElementById('season-bar');
  const seasonSelect = document.getElementById('season-select') as HTMLSelectElement | null;
  const seasonStrip = document.getElementById('season-strip');
  const sourcesContext = document.getElementById('sources-context');

  const filterBar = document.getElementById('stream-filter-bar');
  let streamFilter: 'all' | 'http' | 'torrent' = 'all';

  // Episode-list Audio/Subs filter (series only; movies have no episode list, so no button and no filtering).
  const audioSubBtn = document.getElementById('episode-audio-filter-btn') as HTMLButtonElement | null;
  let rerenderStreams: (() => void) | null = null;
  const activeAudioSubMode = (): EpisodeAudioSubMode => (isSeries ? episodeStreamAudioSubMode : 'all');
  const updateAudioSubButton = (hiddenCount = 0) => {
    if (!audioSubBtn) return;
    audioSubBtn.textContent = episodeAudioSubButtonLabel(episodeStreamAudioSubMode, hiddenCount);
    audioSubBtn.classList.toggle('active', episodeStreamAudioSubMode !== 'all');
  };

  const applyStreamFilter = (streams: StreamingSource[]) => {
    if (streamFilter === 'http') {
      return streams.filter((s) => !s.magnetOrURL.toLowerCase().startsWith('magnet:?'));
    }
    if (streamFilter === 'torrent') {
      return streams.filter((s) => s.magnetOrURL.toLowerCase().startsWith('magnet:?'));
    }
    return streams;
  };

  let loadGeneration = 0;
  let episodeGeneration = 0;
  let lastLoadedEpisodeKey = '';
  const isStale = (gen: number) => gen !== loadGeneration || session !== modalSession;

  const loadStreamsForSelection = async () => {
    const gen = ++loadGeneration;
    // The links rendered below belong to THIS episode. Snapshot it so a rerender (filter change) or a
    // click can never pick up a different episode if the selection changes while rows are on screen.
    const streamSeason = selectedSeason;
    const streamEpisode = selectedEpisode;
    lastLoadedEpisodeKey = `${streamSeason}:${streamEpisode}`;
    if (sourcesContext) {
      sourcesContext.textContent = !isSeries ? '' : item.category === 'tv' ? `S${streamSeason} • E${streamEpisode}` : `Ep ${streamEpisode}`;
    }
    if (playBtn) {
      const savedEp = getWatchHistoryEntry(item.id)?.episodes?.[episodeProgressKey(streamSeason, streamEpisode)];
      const savedSeconds = Number(savedEp?.secondsWatched ?? 0);
      playBtn.disabled = true;
      playBtn.textContent = savedSeconds > HISTORY_START_MARK_SECONDS && !savedEp?.completed ? '▶ Resume' : '▶ Play';
    }
    rerenderStreams = null; // the previous episode's rows are gone; the filter button must not rerender them
    renderedStreams = [];
    rowFor.clear();
    streamsComplete = false;
    streamList.innerHTML = `<p style="color: var(--text-muted); font-size: 0.9rem;">Finding streams...</p>`;
    updateAudioSubButton();

    const displayItem: MediaItem & { selectedSeason?: number; selectedEpisode?: number } = isSeries
      ? {
          ...item,
          title:
            item.category === 'tv'
              ? `${item.title} • S${String(streamSeason).padStart(2, '0')}E${String(streamEpisode).padStart(2, '0')}`
              : `${item.title} • Ep ${streamEpisode}`,
          selectedSeason: streamSeason,
          selectedEpisode: streamEpisode
        }
      : item;

    const renderStreamRows = (streams: StreamingSource[], renderOptions?: { skipPrefetch?: boolean }) => {
      if (isStale(gen)) return;
      rerenderStreams = () => renderStreamRows(streams, { skipPrefetch: true });

      // Audio/Subs mode first, so backup torrents raced at playback also respect it.
      const mode = activeAudioSubMode();
      const modeStreams = streams.filter((s) => streamMatchesAudioSubMode(s, mode));
      updateAudioSubButton(streams.length - modeStreams.length);

      const backupMagnets = modeStreams
        .filter((s) => s.magnetOrURL.toLowerCase().startsWith('magnet:?'))
        .sort((a, b) => (b.seeders ?? 0) - (a.seeders ?? 0))
        .map((s) => s.magnetOrURL);

      if (backupMagnets.length > 0 && !renderOptions?.skipPrefetch && !pearlSettings.lowResourceMode) {
        sendToHost({ action: 'PREFETCH_STREAMS', uris: backupMagnets.slice(0, 3) });
      }

      const visibleStreams = orderStreamsBySourcePreference(applyStreamFilter(modeStreams));
      streamList.innerHTML = '';

      renderedStreams = visibleStreams;
      rowFor.clear();

      // A clicked episode card plays as soon as the right stream is on the list (see choosePreferredStream).
      const autoPlayIfRequested = () => {
        if (pendingAutoPlayKey !== `${streamSeason}:${streamEpisode}`) return;
        const pick = pickPreferred();
        if (pick) {
          pendingAutoPlayKey = null;
          rowFor.get(pick)?.click();
        } else if (streamsComplete) {
          pendingAutoPlayKey = null; // nothing to play
        }
      };

      if (visibleStreams.length === 0) {
        autoPlayIfRequested();
        if (playBtn) playBtn.disabled = true;
        streamList.innerHTML = `<p style="color: var(--text-muted); font-size: 0.9rem;">No streams match this filter.</p>`;
        return;
      }

      visibleStreams.forEach((stream) => {
        const isHttp = !stream.magnetOrURL.toLowerCase().startsWith('magnet:?');
       const row = document.createElement('div');
        row.className = 'stream-item source-row';
        row.tabIndex = 0;
        row.setAttribute('role', 'button');
        row.innerHTML = `
          <div>
            <div style="font-weight: 600; font-size: 0.92rem;">${stream.label}</div>
            <div style="font-size: 0.78rem; color: var(--text-muted); margin-top: 3px;">
              ${isHttp ? 'Instant HTTP / Embed' : `Size: ${stream.size} • Seeders: ${stream.seeders}`}
            </div>
            ${renderSourceTags(stream)}
          </div>
          <div class="stream-badges">
            <span class="pill quality">${stream.quality}</span>
            <span class="pill">▶ Play</span>
          </div>
        `;
        row.addEventListener('click', () =>
          startPlayback(displayItem, stream, backupMagnets, streamSeason, streamEpisode, {
            baseItem: item,
            seasonEpisodesMap,
            availableSeasons: availableSeasonNumbers
          })
        );
        row.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            row.click();
          }
        });
        streamList.appendChild(row);
        rowFor.set(stream, row);
      });
      if (playBtn) playBtn.disabled = false;
      autoPlayIfRequested();
    };

    const embedStreams = await getEmbedStreamsWithVidrift(item, streamSeason, streamEpisode);
    if (isStale(gen)) return;
    if (embedStreams.length > 0) {
      renderStreamRows(embedStreams);
    }

    const outOfBoxStreams = await getOutOfBoxStreams(item, streamSeason, streamEpisode);
    if (isStale(gen)) return;

    const allStreams = [...embedStreams, ...outOfBoxStreams];
    streamsComplete = true;
    if (allStreams.length === 0) {
      pendingAutoPlayKey = null;
      streamList.innerHTML = `<p style="color: var(--text-muted); font-size: 0.9rem;">No streams found for this episode.</p>`;
      return;
    }

    renderStreamRows(allStreams);
  };

  audioSubBtn?.addEventListener('click', () => {
    episodeStreamAudioSubMode = nextEpisodeAudioSubMode(episodeStreamAudioSubMode);
    updateAudioSubButton();
    // Re-render the links already fetched for the active episode through the same renderStreamRows
    // path used on episode selection: no refetch, selected episode untouched. If links are still
    // loading (rerenderStreams is null), the new mode is picked up when they render.
    rerenderStreams?.();
  });

  filterBar?.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest('button[data-stream-filter]') as HTMLButtonElement | null;
    if (!btn) return;
    streamFilter = (btn.dataset.streamFilter as 'all' | 'http' | 'torrent') || 'all';
    filterBar.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === btn));
    loadStreamsForSelection();
  });

  const markActiveEpisode = () => {
    episodeGrid?.querySelectorAll<HTMLElement>('.episode-card').forEach((card) => {
      card.classList.toggle('active', Number(card.dataset.episode) === selectedEpisode);
      const armed = armedEpisodeKey === episodeKey(Number(card.dataset.season), Number(card.dataset.episode));
      card.classList.toggle('selected', armed);
      card.setAttribute('aria-pressed', String(armed));
    });
  };

  // Brief pulse on the sources panel so it is obvious where to pick a source after the first click.
  let sourcesPulseTimer = 0;
  const pulseSourcesPanel = () => {
    const panel = sourcesContext?.closest<HTMLElement>('.sources-panel');
    if (!panel) return;
    if (panel instanceof HTMLDetailsElement) panel.open = true;
    panel.classList.add('sources-attention');
    window.clearTimeout(sourcesPulseTimer);
    sourcesPulseTimer = window.setTimeout(() => panel.classList.remove('sources-attention'), 1400);
  };

  const selectEpisode = (ep: EpisodeInfo) => {
    selectedSeason = ep.season;
    selectedEpisode = ep.episode;
    lastLoadedEpisodeKey = `${selectedSeason}:${selectedEpisode}`;
    markActiveEpisode();
    loadStreamsForSelection();
  };

  // Every episode card (Continue Watching and full details page, all seasons) is created with this handler.
  // First click: select the episode and show its sources, so the user can pick one. Second click on the selected card:
  // play it (the source last used, else the best one). A click on another card just moves the selection.
  const handleEpisodeCardClick = (ep: EpisodeInfo) => {
    const key = `${ep.season}:${ep.episode}`;
    const armedKey = episodeKey(ep.season, ep.episode);

    if (armedEpisodeKey !== armedKey) {
      armedEpisodeKey = armedKey;
      pendingAutoPlayKey = null; // a play queued for a previously clicked episode must not fire
      if (lastLoadedEpisodeKey === key) {
        markActiveEpisode(); // its links are already listed (or loading): nothing to refetch
      } else {
        selectEpisode(ep); // also refreshes the card states and loads this episode's links
      }
      pulseSourcesPanel();
      return;
    }

    if (lastLoadedEpisodeKey === key && renderedStreams.length > 0) {
      const pick = pickPreferred();
      if (pick) {
        rowFor.get(pick)?.click();
        return;
      }
      pendingAutoPlayKey = key; // waiting for the torrent links; the final render launches it
      return;
    }
    pendingAutoPlayKey = key;
    selectEpisode(ep);
  };

  const getFilteredEpisodesForSeason = (seasonNum: number, rawEpisodes: EpisodeInfo[]): EpisodeInfo[] => {
    const sorted = [...rawEpisodes].sort((a, b) => (a.season - b.season) || (a.episode - b.episode));
    // Continue Watching lists every episode (watched ones carry the green check). Only when the show's episode list
    // is unavailable does it fall back to rebuilding the watched ones from the saved history below.
    if (!historyMode || sorted.length > 0) return sorted;

    const entry = getWatchHistoryEntry(item.id);
    if (!entry) return [];

    const watchedEps = Object.values(entry.episodes || {}).filter(
      (ep) => Number(ep.season) === Number(seasonNum) && Number(ep.secondsWatched ?? 0) > 0
    );
    if (watchedEps.length === 0) return [];

    const byEpNum = new Map<number, EpisodeInfo>();
    for (const ep of sorted) {
      byEpNum.set(ep.episode, ep);
    }

    const watchedNums = Array.from(new Set(watchedEps.map((w) => Number(w.episode)))).sort((a, b) => a - b);
    return watchedNums.map((epNum) => {
      const existing = byEpNum.get(epNum);
      const savedMeta = watchedEps.find((w) => Number(w.episode) === epNum);
      return (
        existing ?? {
          season: seasonNum,
          episode: epNum,
          title: savedMeta?.title || `Episode ${epNum}`,
          overview: '',
          thumbnail: item.backdrop || item.poster
        }
      );
    });
  };

  const renderEpisodes = (episodes: EpisodeInfo[]) => {
    if (!episodeGrid) return;
    episodeGrid.innerHTML = '';

    if (episodes.length === 0) {
      episodeGrid.innerHTML = `<p class="episode-status">${
        historyMode ? 'No watched episodes in this season yet.' : 'No episodes listed for this season yet.'
      }</p>`;
      return;
    }

    if (!episodes.some((e) => e.episode === selectedEpisode)) {
      // Finished the last episode of this season: land on its last one rather than jumping back to episode 1.
      const last = episodes[episodes.length - 1];
      selectedEpisode = historyMode && selectedEpisode > last.episode ? last.episode : episodes[0].episode;
    }

    const entry = getWatchHistoryEntry(item.id);
    const frag = document.createDocumentFragment();

    // Continue Watching splits the (already season-filtered) list into "Watched" and "All episodes", each under a
    // labelled divider. Watched = started or marked watched. A card appears in both groups, and a click on either
    // selects the same episode.
    const groupHead = (label: string, count: number, kind: 'watched' | 'all') => {
      const head = document.createElement('div');
      head.className = `episode-group-head ${kind}`;
      head.setAttribute('role', 'heading');
      head.setAttribute('aria-level', '4');
      const text = document.createElement('span');
      text.className = 'episode-group-label';
      text.textContent = label;
      const badge = document.createElement('span');
      badge.className = 'episode-group-count';
      badge.textContent = String(count);
      const rule = document.createElement('span');
      rule.className = 'episode-group-rule';
      rule.setAttribute('aria-hidden', 'true');
      head.append(text, badge, rule);
      return head;
    };
    const addCards = (list: EpisodeInfo[]) =>
      list.forEach((ep) => {
        const progress = entry?.episodes?.[episodeProgressKey(ep.season, ep.episode)];
        frag.appendChild(createEpisodeCard(item, ep, handleEpisodeCardClick, progress));
      });

    if (historyMode) {
      const watched = episodes.filter(
        (ep) =>
          Number(entry?.episodes?.[episodeProgressKey(ep.season, ep.episode)]?.secondsWatched ?? 0) > 0 ||
          isEpisodeWatched(item.category, item.id, ep.season, ep.episode)
      );
      if (watched.length > 0) {
        frag.appendChild(groupHead('Watched', watched.length, 'watched'));
        addCards(watched);
      }
      frag.appendChild(groupHead('All episodes', episodes.length, 'all'));
    }
    addCards(episodes);
    episodeGrid.appendChild(frag);

    markActiveEpisode();
  };

  const loadEpisodes = async () => {
    const gen = ++episodeGeneration;
    lastLoadedEpisodeKey = '';
    armedEpisodeKey = null; // season switch / first load: nothing is armed until the user clicks a card
    // Selection is changing (season switch / first load): invalidate in-flight stream loads and clear the
    // old episode's links so they can't be filtered or clicked while the new season's episodes load.
    loadGeneration++;
    rerenderStreams = null;
    renderedStreams = [];
    rowFor.clear();
    streamsComplete = false;
    pendingAutoPlayKey = null;
    streamList.innerHTML = '';
    if (episodeGrid) episodeGrid.innerHTML = `<p class="episode-status">Loading episodes...</p>`;

    const rawEpisodes = await fetchSeasonEpisodes(item, selectedSeason);
    if (gen !== episodeGeneration || session !== modalSession) return;

    seasonEpisodesMap.set(selectedSeason, [...rawEpisodes].sort((a, b) => a.episode - b.episode));
    const visibleEpisodes = getFilteredEpisodesForSeason(selectedSeason, rawEpisodes);

    renderEpisodes(visibleEpisodes);
    if (visibleEpisodes.length === 0) {
      streamList.innerHTML = '';
      return;
    }

    const key = `${selectedSeason}:${selectedEpisode}`;
    if (lastLoadedEpisodeKey !== key) {
      await loadStreamsForSelection();
    }
  };

  // Where to continue: the last-watched episode, or the one after it when that one is finished.
  const resolveResumeTarget = (): { season: number; episode: number } | null => {
    if (!historyEntry) return null;
    const season = Math.max(1, Number(historyEntry.lastSeason) || 1);
    const episode = Math.max(1, Number(historyEntry.lastEpisode) || 1);
    return isEpisodeWatched(item.category, item.id, season, episode) ? { season, episode: episode + 1 } : { season, episode };
  };

  const initSeries = async () => {
    let seasonsList: { number: number; name?: string }[] = [{ number: 1, name: 'Season 1' }];
    let haveFullSeasonList = false;

    if (item.category === 'tv') {
      const seasons = await fetchTvSeasons(item);
      if (session !== modalSession) return;
      if (seasons.length > 0) {
        seasonsList = seasons;
        haveFullSeasonList = true;
      }
    }

    // With the show's real season list, Continue Watching offers every season. Only without one (anime, or the
    // lookup failed) does it fall back to the seasons found in the watch history.
    if (historyMode && !haveFullSeasonList) {
      const watchedSeasonsSet = new Set<number>();
      for (const ep of Object.values(historyEntry?.episodes || {})) {
        if (Number(ep.secondsWatched ?? 0) > 0) {
          watchedSeasonsSet.add(Math.max(1, Number(ep.season) || 1));
        }
      }

      const watchedSeasonsSorted = Array.from(watchedSeasonsSet).sort((a, b) => a - b);
      seasonsList = seasonsList.filter((s) => watchedSeasonsSorted.includes(s.number));

      if (seasonsList.length === 0 && watchedSeasonsSorted.length > 0) {
        seasonsList = watchedSeasonsSorted.map((num) => ({ number: num, name: `Season ${num}` }));
      }
    }

    availableSeasonNumbers = seasonsList.map((s) => s.number);

    if (seasonSelect) {
      seasonSelect.innerHTML = '';
      seasonsList.forEach((s) =>
        seasonSelect.add(new Option(s.name || `Season ${s.number}`, String(s.number)))
      );
      if (seasonBar) {
        seasonBar.style.display = seasonsList.length > 1 || item.category === 'tv' ? '' : 'none';
      }
    }

    if (seasonsList.length === 0) {
      if (episodeGrid) {
        episodeGrid.innerHTML = `<p class="episode-status">No watched episodes recorded yet.</p>`;
      }
      streamList.innerHTML = '';
      return;
    }

    const resume = historyMode ? resolveResumeTarget() : null;
    selectedSeason = resume && seasonsList.some((s) => s.number === resume.season) ? resume.season : seasonsList[0].number;
    if (resume && resume.season === selectedSeason) selectedEpisode = resume.episode;
    if (seasonSelect) {
      // Swipeable season pills drive the (hidden) select, so the selection logic below stays unchanged.
      const syncSeasonPills = () => {
        seasonStrip?.querySelectorAll<HTMLButtonElement>('.season-pill').forEach((pill) => {
          const on = pill.dataset.season === seasonSelect.value;
          pill.classList.toggle('active', on);
          pill.setAttribute('aria-pressed', String(on));
        });
      };
      seasonStrip?.replaceChildren(
        ...seasonsList.map((s) => {
          const pill = document.createElement('button');
          pill.type = 'button';
          pill.className = 'season-pill';
          pill.dataset.season = String(s.number);
          pill.textContent = s.name || `Season ${s.number}`;
          pill.addEventListener('click', () => {
            if (seasonSelect.value === String(s.number)) return;
            seasonSelect.value = String(s.number);
            seasonSelect.dispatchEvent(new Event('change'));
          });
          return pill;
        })
      );
      seasonSelect.addEventListener('change', syncSeasonPills);
      seasonSelect.value = String(selectedSeason);
      syncSeasonPills();
      seasonSelect.addEventListener('change', () => {
        selectedSeason = Number(seasonSelect.value);
        selectedEpisode = 1;
        loadEpisodes();
      });
    }

    await loadEpisodes();
  };

  if (isSeries) {
    await initSeries();
  } else {
    await loadStreamsForSelection();
  }
}

const embedIframe = document.getElementById('embed-iframe') as HTMLIFrameElement;
const hudBottom = document.querySelector('.hud-bottom') as HTMLElement;

let playerMode: 'native' | 'iframe' = 'native';
let currentPlayItem: MediaItem | null = null;
let currentBaseItem: MediaItem | null = null;
let currentPlayStream: StreamingSource | null = null;
let currentBackupMagnets: string[] = [];
let currentPlaySeason = 1;
let currentPlayEpisode = 1;
let currentPlaybackSeconds = 0;
let currentDurationSeconds: number | undefined;

// Watch-progress tracking state (see saveWatchProgress)
const PROGRESS_SAVE_INTERVAL_MS = 5000;
let lastKnownPlaybackSeconds = 0;
let autoWatchedKey = ''; // episode already auto-marked watched in this play session (a manual un-mark must stick)
// Credits-based auto-complete (credits.ts): real playback seen inside the predicted credits window.
let creditsCompletedKey = ''; // episode already auto-completed in this play session
let creditsTailPos: number | null = null; // position at the previous tick (null = no tick seen yet)
let creditsTailAt = 0; // wall-clock time of the previous tick
let playedInTailSec = 0;
let lastProgressSaveAt = 0;
let allowProgressReset = false; // true only after an explicit restart of the current episode

// Embed fallback: most embed providers (Vidrift, VidSrc, autoembed, ...) are cross-origin iframes that never
// report their playback position, so for those we count the time the embed is actually open instead.
let embedFallbackBaseSeconds = 0; // progress already saved for this episode when playback started
let currentResumeSeconds = 0; // position this playback session started from (0 = from the beginning)
let embedFallbackElapsedMs = 0; // time the embed has been open this session
let embedFallbackLastTick = 0;
let embedReportedPosition = false; // true once the embed sends real position events -> fallback turns off
let documentPlayingAudio = false; // from the host: the web page (incl. iframes) is producing audio right now
let seasonEpisodesMap = new Map<number, EpisodeInfo[]>();
let availableSeasons: number[] = [];

// ---------------------------------------------------------------------------
// Vidrift embed support
// ---------------------------------------------------------------------------

const VIDRIFT_BASE = 'https://embed.vidrift.net';
const VIDRIFT_SOURCE_NAME = 'Vidrift';
// Vidrift is served from both domains (it can redirect between them), so accept either as a trusted origin.
const VIDRIFT_ORIGINS = ['https://embed.vidrift.net', 'https://embed.vidrift.in'];
// fs=parent: the player's fullscreen button sends `vidrift:fullscreen` to Pearl instead of fullscreening only the
// iframe, so Vidrift gets the same app-level fullscreen as the built-in player (see handleVidriftFullscreenMessage).
const VIDRIFT_QUERY = 'fs=parent';
let fullscreenPendingTarget: boolean | null = null; // fullscreen change asked of the host, not yet confirmed
let embedFullscreenActive = false; // body.embed-fullscreen is applied (HUD / click-catcher overlays are inert)
let lastHostElementFullscreen = false; // host-reported CoreWebView2.ContainsFullScreenElement
let lastDocumentFullscreen = false; // document.fullscreenElement !== null at the last fullscreenchange

/** Returns the trusted Vidrift origin of a stream URL, or null when it is not a Vidrift embed. */
function getVidriftOrigin(stream: StreamingSource | null): string | null {
  if (!stream) return null;
  try {
    const origin = new URL(stream.magnetOrURL).origin;
    return VIDRIFT_ORIGINS.includes(origin) ? origin : null;
  } catch {
    return null;
  }
}

function isVidriftStream(stream: StreamingSource | null): boolean {
  return getVidriftOrigin(stream) !== null;
}

/**
 * Pearl's own Vidrift entry already carries fs=parent. A Vidrift entry from the saved / default source list does not,
 * so its fullscreen button and F key would fullscreen the iframe element itself (the path that can desync from the
 * window) instead of asking Pearl. Every Vidrift stream is normalised here, so they all behave the same.
 */
function withVidriftFullscreenParam(stream: StreamingSource): StreamingSource {
  if (!isVidriftStream(stream)) return stream;
  try {
    const url = new URL(stream.magnetOrURL);
    if (url.searchParams.get('fs') === 'parent') return stream;
    url.searchParams.set('fs', 'parent');
    return { ...stream, magnetOrURL: url.toString() };
  } catch {
    return stream;
  }
}

export type VidriftMediaRequest =
  | { kind: 'movie'; tmdbId: string | number }
  | { kind: 'tv'; tmdbId: string | number; season: number; episode: number }
  | { kind: 'anime'; anilistId: string | number; episode: number };

/** Optional external IDs on a MediaItem. Missing IDs simply mean "no Vidrift source". */
type MediaItemExternalIds = { tmdbId?: number | string; imdbId?: string; anilistId?: number | string };

export function buildVidriftEmbedUrl(req: VidriftMediaRequest): string | null {
  if (req.kind === 'movie') {
    const id = String(req.tmdbId).trim();
    return id ? `${VIDRIFT_BASE}/embed/movie/${encodeURIComponent(id)}` : null;
  }

  if (req.kind === 'tv') {
    const id = String(req.tmdbId).trim();
    const season = Math.max(1, Math.floor(req.season || 1));
    const episode = Math.max(1, Math.floor(req.episode || 1));
    return id
      ? `${VIDRIFT_BASE}/embed/tv/${encodeURIComponent(id)}/${season}/${episode}`
      : null;
  }

  const anilistId = String(req.anilistId).trim();
  const episode = Math.max(1, Math.floor(req.episode || 1));
  return anilistId
    ? `${VIDRIFT_BASE}/embed/anilist/${encodeURIComponent(anilistId)}/${episode}`
    : null;
}

function getVidriftSource(item: MediaItem, season: number, episode: number): StreamingSource | null {
  const ids = item as MediaItem & MediaItemExternalIds;
  let url: string | null = null;

  if (item.category === 'movie') {
    url = buildVidriftEmbedUrl({ kind: 'movie', tmdbId: ids.tmdbId ?? '' });
  } else if (item.category === 'tv') {
    url = buildVidriftEmbedUrl({ kind: 'tv', tmdbId: ids.tmdbId ?? '', season, episode });
  } else if (item.category === 'anime') {
    url = buildVidriftEmbedUrl({ kind: 'anime', anilistId: ids.anilistId ?? '', episode });
  }

  if (!url) return null;

  return {
    id: `vidrift:${item.id}:${season}:${episode}`,
    label: `${VIDRIFT_SOURCE_NAME} • Embed`,
    quality: 'Auto',
    size: 'Embed',
    seeders: 0,
    magnetOrURL: `${url}?${VIDRIFT_QUERY}`
  };
}

// Most successful embeds first, in this order: Vidrift, VidLink, VidNest, VidSrc. Everything else keeps its relative order
// after them. Matched on the label or host, so saved / default entries and mirrors are ranked too.
const EMBED_PREFERENCE = [/vidrift/i, /vidlink/i, /vidnest/i, /vidsrc/i];

function embedPreferenceRank(stream: StreamingSource): number {
  let host = '';
  try {
    host = new URL(stream.magnetOrURL).hostname;
  } catch {
    // not a URL (magnet link): ranked last
  }
  const rank = EMBED_PREFERENCE.findIndex((re) => re.test(`${stream.label} ${host}`));
  return rank === -1 ? EMBED_PREFERENCE.length : rank;
}

function orderEmbedsByPreference(streams: StreamingSource[]): StreamingSource[] {
  return streams
    .map((stream, index) => ({ stream, index, rank: embedPreferenceRank(stream) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((x) => x.stream);
}

function sourceProviderName(stream: StreamingSource): string {
  return stream.label.split(' • ')[0].trim();
}

/**
 * Which listed stream a card click / Play should launch. `streams` is the list as displayed (already ordered
 * Vidrift -> VidLink -> VidNest -> VidSrc, then the rest). The source last played wins when it is on the list; otherwise the best
 * one, i.e. the top. Returns null when the right answer has not arrived yet: torrent links only come with the full
 * list, so a torrent preference (last played, or Settings) waits for it.
 */
function choosePreferredStream(
  streams: StreamingSource[],
  last: LastSource | null,
  complete: boolean,
  sourceMode: string,
  kindOf: (s: StreamingSource) => LastSource['kind'] = classifyStreamKind
): StreamingSource | null {
  if (streams.length === 0) return null;
  const wantsTorrent = last ? last.kind === 'torrent' : sourceMode === 'torrent';
  if (wantsTorrent) {
    if (!complete) return null;
    return streams.find((s) => kindOf(s) === 'torrent') ?? streams[0];
  }
  if (last) {
    const same = streams.find((s) => kindOf(s) === last.kind && sourceProviderName(s) === last.provider);
    if (same) return same;
  }
  return streams[0];
}

// Built-in sources (Vidrift, VidSrc) are merged with the saved / default ones, then ordered Vidrift -> VidLink ->
// VidSrc. The name is historical: every caller that needs "all embed sources for this episode" goes through here.
async function getEmbedStreamsWithVidrift(
  item: MediaItem,
  season: number,
  episode: number
): Promise<StreamingSource[]> {
  // VidSrc's availability check runs alongside the normal lookup and is capped by its own short timeout.
  const [streams, vidsrc] = await Promise.all([
    getEmbedStreams(item, season, episode),
    getVidsrcSource(item, season, episode).catch(() => null)
  ]);
  const bare = (u: string) => u.split('?')[0];
  const extras = [getVidriftSource(item, season, episode), vidsrc].filter(
    (src): src is StreamingSource => src !== null
  );
  if (extras.length === 0) return orderEmbedsByPreference(streams.map(withVidriftFullscreenParam));
  // A built-in source wins over a same-URL entry from the default/saved list: it carries the resume position,
  // ds_lang (VidSrc) and fs=parent (Vidrift), which the plain template entry lacks.
  const extraUrls = new Set(extras.map((e) => bare(e.magnetOrURL)));
  return orderEmbedsByPreference([
    ...extras,
    ...streams.filter((s) => !extraUrls.has(bare(s.magnetOrURL))).map(withVidriftFullscreenParam)
  ]);
}

// ---------------------------------------------------------------------------
// VidSrc embed support (https://vidsrc.sh/vidsrc/docs/)
// ---------------------------------------------------------------------------

const VIDSRC_BASE = 'https://vidsrc.sh';
// Not plain "VidSrc", so it can never collide with a source of that name the user saved themselves.
const VIDSRC_SOURCE_NAME = 'VidSrc.sh';
// All VidSrc mirrors serve identical content. Add a mirror origin here to have Pearl treat it as VidSrc. The C# host
// already trusts any host whose first label starts with "vidsrc", and a custom domain is trusted through the
// active-embed-host sync (SET_AD_SHIELD), so no host change is needed for either.
const VIDSRC_ORIGINS = [VIDSRC_BASE];
const VIDSRC_AVAILABILITY_TIMEOUT_MS = 2500;
const VIDSRC_AVAILABILITY_TTL_MS = 5 * 60 * 1000; // the info endpoint is cached ~5 min server-side
const VIDSRC_UNKNOWN_TTL_MS = 30 * 1000;
// Same threshold as storage.ts RESET_TICK_SECONDS: a player that is (re)starting reports ~0-2s.
const VIDSRC_MIN_PROGRESS_SECONDS = 2;
let vidsrcAdvanceKey = ''; // episode a 'completed' auto-advance was already started for (completed can repeat)
let embedEpisodeConfirmed = false; // true once the embed has reported the S/E Pearl opened it on (see syncInPlayerEpisode)

function isVidsrcStream(stream: StreamingSource | null): boolean {
  if (!stream) return false;
  try {
    return VIDSRC_ORIGINS.includes(new URL(stream.magnetOrURL).origin);
  } catch {
    return false;
  }
}

export type VidsrcMediaRequest =
  | { kind: 'movie'; tmdbId?: string | number; imdbId?: string }
  | { kind: 'tv'; tmdbId?: string | number; imdbId?: string; season: number; episode: number };

export interface VidsrcEmbedOptions {
  /** Resume position in seconds. Omitted when <= 0. */
  startAt?: number;
  /** Default subtitle language: an ISO code, or a comma-separated priority list of up to 3 ("en,fr"). */
  dsLang?: string;
  /** TV only. Lets the player auto-play the next episode itself. Off by default: Pearl advances episodes itself. */
  autonext?: boolean;
  base?: string;
}

/** TMDB (numeric) is preferred, an IMDb id (tt...) is the fallback. Null when neither is usable. */
function pickVidsrcId(req: VidsrcMediaRequest): string | null {
  const tmdb = String(req.tmdbId ?? '').trim();
  if (/^\d+$/.test(tmdb)) return tmdb;
  const imdb = String(req.imdbId ?? '').trim().toLowerCase();
  return /^tt\d+$/.test(imdb) ? imdb : null;
}

function normalizeVidsrcLang(value: string | undefined): string {
  return (value ?? '')
    .split(',')
    .map((part) => part.trim().toLowerCase())
    .filter((part) => /^[a-z]{2,3}$/.test(part))
    .slice(0, 3)
    .join(',');
}

export function buildVidsrcEmbedUrl(req: VidsrcMediaRequest, options: VidsrcEmbedOptions = {}): string | null {
  const id = pickVidsrcId(req);
  if (!id) return null;

  const path =
    req.kind === 'movie'
      ? `/embed/movie/${id}`
      : `/embed/tv/${id}/${Math.max(1, Math.floor(req.season || 1))}/${Math.max(1, Math.floor(req.episode || 1))}`;
  const url = new URL(path, options.base ?? VIDSRC_BASE);

  const startAt = Math.floor(options.startAt ?? 0);
  if (startAt > 0) url.searchParams.set('startAt', String(startAt));

  const lang = normalizeVidsrcLang(options.dsLang);
  if (lang) url.searchParams.set('ds_lang', lang);

  if (options.autonext && req.kind === 'tv') url.searchParams.set('autonext', '1');
  return url.toString();
}

export type VidsrcAvailability = 'available' | 'missing' | 'unknown';
const vidsrcAvailabilityCache = new Map<string, { value: VidsrcAvailability; until: number }>();

/**
 * Optional availability check against /info/movie/{id}.json or /info/tv/{id}/{season}/{episode}.json.
 * Only a definite 404 says "missing". A timeout, network error, CORS/CSP block or any other status is 'unknown',
 * and the caller then loads the embed directly.
 */
export async function checkVidsrcAvailability(
  req: VidsrcMediaRequest,
  timeoutMs: number = VIDSRC_AVAILABILITY_TIMEOUT_MS
): Promise<VidsrcAvailability> {
  const id = pickVidsrcId(req);
  if (!id) return 'missing';

  const path =
    req.kind === 'movie'
      ? `/info/movie/${id}.json`
      : `/info/tv/${id}/${Math.max(1, Math.floor(req.season || 1))}/${Math.max(1, Math.floor(req.episode || 1))}.json`;

  const cached = vidsrcAvailabilityCache.get(path);
  if (cached && cached.until > Date.now()) return cached.value;

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  let value: VidsrcAvailability = 'unknown';
  try {
    const res = await fetch(`${VIDSRC_BASE}${path}`, { signal: controller.signal, cache: 'no-store' });
    value = res.ok ? 'available' : res.status === 404 ? 'missing' : 'unknown';
  } catch {
    value = 'unknown';
  } finally {
    window.clearTimeout(timer);
  }

  vidsrcAvailabilityCache.set(path, {
    value,
    until: Date.now() + (value === 'unknown' ? VIDSRC_UNKNOWN_TTL_MS : VIDSRC_AVAILABILITY_TTL_MS)
  });
  return value;
}

/**
 * Nothing in the catalog layer sets tmdbId / imdbId on a MediaItem, so those fields are normally empty and the
 * ids live in item.id ("tmdb-movie-123", "tmdb-tv-456", or a bare "tt0123456"). Explicit fields win when present.
 */
function resolveVidsrcExternalIds(item: MediaItem): { tmdbId?: string; imdbId?: string } {
  const ids = item as MediaItem & MediaItemExternalIds;
  const fromId = item.id.match(/^tmdb-(?:(?:movie|tv)-)?(\d+)$/);
  const imdbFromId = /^tt\d+$/i.test(item.id) ? item.id : undefined;
  return {
    tmdbId: ids.tmdbId !== undefined && ids.tmdbId !== '' ? String(ids.tmdbId) : fromId?.[1],
    imdbId: ids.imdbId || imdbFromId
  };
}

async function getVidsrcSource(item: MediaItem, season: number, episode: number): Promise<StreamingSource | null> {
  const ids = resolveVidsrcExternalIds(item);
  let req: VidsrcMediaRequest;
  if (item.category === 'movie') {
    req = { kind: 'movie', tmdbId: ids.tmdbId, imdbId: ids.imdbId };
  } else if (item.category === 'tv') {
    req = { kind: 'tv', tmdbId: ids.tmdbId, imdbId: ids.imdbId, season, episode };
  } else {
    return null; // VidSrc has no anime endpoint
  }

  // No startAt here: the resume position is applied when the embed loads (appendResumeParam), so Reload and
  // Next Source use the position at that moment, not the one from when this list was built.
  const url = buildVidsrcEmbedUrl(req, {
    dsLang: pearlSettings.subtitleLanguage === 'any' ? undefined : pearlSettings.subtitleLanguage
  });
  if (!url) return null;

  if ((await checkVidsrcAvailability(req)) === 'missing') return null;

  return {
    id: `vidsrc:${item.id}:${season}:${episode}`,
    label: `${VIDSRC_SOURCE_NAME} • Embed`,
    quality: 'Auto',
    size: 'Embed',
    seeders: 0,
    magnetOrURL: url
  };
}

// ---------------------------------------------------------------------------
// Resume position for embeds
// ---------------------------------------------------------------------------

// Providers whose embed URL accepts a start time. Only list a provider whose docs name the parameter: an unknown
// parameter is ignored at best, and can break the embed at worst. Everything not listed is left untouched.
//   vidsrc:  https://vidsrc.sh/vidsrc/docs/  ->  startAt (seconds)
//   autoembed: https://autoembed.me/api/     ->  resumeAt (seconds)
//   vidlink: https://vidlink.pro             ->  startAt (seconds). The player's own saved progress wins over it, so it
//            only decides where a first visit (or another device) starts.
// Vidrift has no URL parameter: it takes a `vidrift:resume` message once the iframe has loaded (sendResumeToVidrift).
const RESUME_PARAM_PROVIDERS: Record<string, { param: string; hosts: string[] }> = {
  vidsrc: { param: 'startAt', hosts: ['vidsrc.sh'] },
  vidlink: { param: 'startAt', hosts: ['vidlink.pro'] },
  autoembed: { param: 'resumeAt', hosts: ['autoembed.me'] },
  vidnest: { param: 'startAt', hosts: ['vidnest.fun'] }
};

// Vidrift resume, sent once when the iframe that was just loaded fires `load` (docs: safe before the video is ready).
let pendingVidriftResume: { stream: StreamingSource; seconds: number } | null = null;

/**
 * Adds the provider's start-time parameter to an embed URL. Returns the URL unchanged when the provider has no
 * known parameter, the URL already carries one, or there is nothing worth resuming (10s or less). The URL host must
 * belong to the provider too, so a custom source that merely shares its name is never touched.
 */
function appendResumeParam(sourceId: string, url: string, resumeSeconds: number): string {
  const provider = RESUME_PARAM_PROVIDERS[sourceId.trim().toLowerCase().replace(/\.sh$/, '')];
  if (!provider || !(resumeSeconds > RESUME_MIN_SECONDS)) return url;
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    if (!provider.hosts.some((h) => host === h || host.endsWith(`.${h}`))) return url;
    if (u.searchParams.has(provider.param)) return url;
    u.searchParams.set(provider.param, String(Math.floor(resumeSeconds)));
    return u.toString();
  } catch {
    return url;
  }
}

function isVidlinkStream(stream: StreamingSource | null): boolean {
  if (!stream) return false;
  try {
    const host = new URL(stream.magnetOrURL).hostname.toLowerCase();
    return host === 'vidlink.pro' || host.endsWith('.vidlink.pro');
  } catch {
    return false;
  }
}

/** Where a (re)load of the current embed should start. Read fresh each time so Reload / Next Source keep up. */
function embedResumeSeconds(): number {
  const base = currentBaseItem ?? currentPlayItem;
  if (!base) return 0;
  // After an explicit restart the saved value is stale until new progress overwrites it: trust the live position.
  if (allowProgressReset) {
    const live = Math.floor(lastKnownPlaybackSeconds);
    return live > RESUME_MIN_SECONDS ? live : 0;
  }
  return getResumePositionSeconds(base.id, currentPlaySeason, currentPlayEpisode);
}

const RESUME_HINT_VISIBLE_MS = 12000;
let resumeHintTimer: number | undefined;

const resumeHintEl = document.createElement('div');
resumeHintEl.id = 'resume-hint';
resumeHintEl.style.cssText =
  'display:none;align-items:center;gap:8px;margin:4px 0 0;padding:2px 10px;border-radius:999px;' +
  'font-size:0.75rem;color:var(--text-muted);background:rgba(255,255,255,0.08);width:fit-content;';
const resumeHintText = document.createElement('span');
const btnResumeRestart = document.createElement('button');
btnResumeRestart.type = 'button';
btnResumeRestart.className = 'hud-btn';
btnResumeRestart.textContent = 'Restart from 0:00';
btnResumeRestart.title = 'Start this one over from the beginning';
resumeHintEl.append(resumeHintText, btnResumeRestart);
resumeHintEl.id = 'hud-resume';
// Its own card under the top bar (positioned by style.css); it fades with the bar.
document.querySelector('.hud-top')!.appendChild(resumeHintEl);

function hideResumeHint(): void {
  if (resumeHintTimer !== undefined) {
    window.clearTimeout(resumeHintTimer);
    resumeHintTimer = undefined;
  }
  resumeHintEl.style.display = 'none';
}

/**
 * `applied` = Pearl actually started playback there; otherwise the provider cannot take a start time, so just tell them.
 * `canRestart` = "Restart from 0:00" really works for this player (VidLink keeps its own saved progress, which a
 * reload cannot clear, so it only gets the hint).
 */
function showResumeHint(seconds: number, applied: boolean, canRestart: boolean = applied): void {
  hideResumeHint();
  if (!(seconds > RESUME_MIN_SECONDS)) return;
  resumeHintText.textContent = applied
    ? `Resume at ${formatWatchDuration(seconds)}`
    : `You left off at ${formatWatchDuration(seconds)}`;
  btnResumeRestart.style.display = applied && canRestart ? '' : 'none';
  resumeHintEl.style.display = 'inline-flex';
  resumeHintTimer = window.setTimeout(hideResumeHint, RESUME_HINT_VISIBLE_MS);
}

btnResumeRestart.addEventListener('click', () => restartCurrentFromBeginning());

// ---------------------------------------------------------------------------
// Embed lifecycle + recovery controls (Reload / Next Source)
// ---------------------------------------------------------------------------

const EMBED_SLOW_LOAD_MS = 15000;
let embedLoadTimer: number | undefined;
let embedActionToken = 0;

function isEmbedPageStream(stream: StreamingSource | null): stream is StreamingSource {
  return (
    !!stream &&
    /^https?:\/\//i.test(stream.magnetOrURL) &&
    !/\.(m3u8|mp4|webm)(\?|#|$)/i.test(stream.magnetOrURL)
  );
}

function ensureRecoveryButton(id: string, label: string, title: string): HTMLButtonElement {
  const existing = document.getElementById(id) as HTMLButtonElement | null;
  if (existing) return existing;

  const btn = document.createElement('button');
  btn.id = id;
  btn.type = 'button';
  btn.className = 'hud-btn';
  btn.textContent = label;
  btn.title = title;
  btn.style.display = 'none';
  return btn;
}

const btnEmbedReload = ensureRecoveryButton(
  'btn-embed-reload',
  'Reload',
  'Reload this embed (try this after a Cloudflare challenge or a stall)'
);
const btnEmbedNextSource = ensureRecoveryButton(
  'btn-embed-next-source',
  'Next Source',
  'Switch to the next embed source for this title'
);

{
  // Reload and Next Source sit between the episode-list button and the shield.
  const actions = document.getElementById('hud-actions')!;
  const shieldWrap = document.getElementById('shield-wrap');
  if (!btnEmbedReload.isConnected) actions.insertBefore(btnEmbedReload, shieldWrap);
  if (!btnEmbedNextSource.isConnected) actions.insertBefore(btnEmbedNextSource, shieldWrap);
}

function setEmbedRecoveryVisible(visible: boolean): void {
  btnEmbedReload.style.display = visible ? '' : 'none';
  btnEmbedNextSource.style.display = visible ? '' : 'none';
}

function updateEmbedRecoveryControls(): void {
  setEmbedRecoveryVisible(playerMode === 'iframe' && isEmbedPageStream(currentPlayStream));
}

function clearEmbedLoadTimer(): void {
  if (embedLoadTimer !== undefined) {
    window.clearTimeout(embedLoadTimer);
    embedLoadTimer = undefined;
  }
}

function armEmbedLoadTimer(): void {
  clearEmbedLoadTimer();
  embedLoadTimer = window.setTimeout(() => {
    embedLoadTimer = undefined;
    if (playerMode === 'iframe' && document.body.classList.contains('iframe-mode')) {
      hudStats.textContent = 'Embed is slow or blocked - try Reload or Next Source.';
    }
  }, EMBED_SLOW_LOAD_MS);
}

embedIframe.addEventListener('load', () => {
  if (embedIframe.getAttribute('src') === 'about:blank' || embedIframe.style.display === 'none') return;
  clearEmbedLoadTimer();
  sendFullscreenStateToVidrift();
  sendResumeToVidrift();
});

// ---------------------------------------------------------------------------------------------------------------
// Ad & Tracker Shield. The host (MainWindow) does the blocking and reports each hit as AD_BLOCKED; this section keeps
// the per-stream log, drives the Green Shield button / popover, and keeps the host's on/off state in sync.
// It is only ever active during web/embed playback: native LibVLC / torrent playback never shows or counts anything.
// ---------------------------------------------------------------------------------------------------------------

type ShieldCategory = 'Popup' | 'Ad' | 'Tracker';

interface ShieldHit {
  domain: string;
  category: ShieldCategory;
  count: number;
  sampleUrl: string;
  firstAt: number;
  lastAt: number;
}

const shieldWrap = document.getElementById('shield-wrap') as HTMLElement;
const btnShield = document.getElementById('btn-shield') as HTMLButtonElement;
const shieldCountEl = document.getElementById('shield-count') as HTMLElement;
const shieldPopover = document.getElementById('shield-popover') as HTMLElement;
const shieldStatusEl = document.getElementById('shield-status') as HTMLElement;
const shieldStatStreamEl = document.getElementById('shield-stat-stream') as HTMLElement;
const shieldStatAllEl = document.getElementById('shield-stat-all') as HTMLElement;
const shieldCatPopupEl = document.getElementById('shield-cat-popup') as HTMLElement;
const shieldCatAdEl = document.getElementById('shield-cat-ad') as HTMLElement;
const shieldCatTrackerEl = document.getElementById('shield-cat-tracker') as HTMLElement;
const shieldListEl = document.getElementById('shield-list') as HTMLElement;
const shieldEmptyEl = document.getElementById('shield-empty') as HTMLElement;

const SHIELD_CATEGORY_LABEL: Record<ShieldCategory, string> = { Popup: 'Popup', Ad: 'Ad', Tracker: 'Tracker' };
const SHIELD_MAX_LIST_ROWS = 500;

// Deduplicated by `category|domain` for the CURRENT stream only; reset whenever a stream starts or switches.
let shieldHits = new Map<string, ShieldHit>();
let shieldSessionActive = false;
let shieldRenderTimer: number | undefined;

/** Host of the embed that is playing right now; the host always allows it (covers custom sources). */
function getActiveEmbedHost(): string | null {
  const stream = currentPlayStream;
  if (playerMode !== 'iframe' || !isEmbedPageStream(stream)) return null;
  try {
    return new URL(stream.magnetOrURL).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/** Pushes the saved on/off state (and the active embed host) to the C# host. Safe to call at any time. */
function syncAdShieldToHost(embedHost: string | null = getActiveEmbedHost()): void {
  sendToHost({ action: 'SET_AD_SHIELD', enabled: isAdShieldEnabled(), embedHost });
}

function shieldStreamTotal(): number {
  let total = 0;
  for (const hit of shieldHits.values()) total += hit.count;
  return total;
}

function shieldCategoryTotal(category: ShieldCategory): number {
  let total = 0;
  for (const hit of shieldHits.values()) if (hit.category === category) total += hit.count;
  return total;
}

function scheduleShieldRender(): void {
  if (shieldRenderTimer !== undefined) return;
  shieldRenderTimer = window.setTimeout(renderShield, 120); // bursts of hits collapse into one repaint
}

function renderShield(): void {
  shieldRenderTimer = undefined;

  const enabled = isAdShieldEnabled();
  const streamTotal = shieldStreamTotal();

  shieldWrap.hidden = !shieldSessionActive;
  btnShield.classList.toggle('off', !enabled);
  btnShield.title = enabled
    ? `Ad & Tracker Shield: ${streamTotal} blocked on this stream`
    : 'Ad & Tracker Shield is off (turn it on in Settings)';
  shieldCountEl.hidden = !enabled;
  shieldCountEl.textContent = streamTotal > 999 ? '999+' : String(streamTotal);

  if (shieldPopover.hidden) return;

  shieldStatusEl.textContent = enabled ? 'Active' : 'Off';
  shieldStatusEl.classList.toggle('off', !enabled);
  shieldStatStreamEl.textContent = streamTotal.toLocaleString();
  shieldStatAllEl.textContent = getTotalBlockedCount().toLocaleString();
  shieldCatPopupEl.textContent = String(shieldCategoryTotal('Popup'));
  shieldCatAdEl.textContent = String(shieldCategoryTotal('Ad'));
  shieldCatTrackerEl.textContent = String(shieldCategoryTotal('Tracker'));

  const hits = [...shieldHits.values()].sort((a, b) => b.lastAt - a.lastAt).slice(0, SHIELD_MAX_LIST_ROWS);
  const scrollTop = shieldListEl.scrollTop;
  const rows = hits.map((hit) => {
    // Everything here is network-supplied, so it is only ever written with textContent (never innerHTML).
    const li = document.createElement('li');
    li.className = 'shield-item';
    li.title = hit.sampleUrl;

    const domain = document.createElement('span');
    domain.className = 'shield-item-domain';
    domain.textContent = hit.count > 1 ? `${hit.domain} (\u00d7${hit.count})` : hit.domain;

    const tag = document.createElement('span');
    tag.className = `shield-tag shield-tag-${hit.category.toLowerCase()}`;
    tag.textContent = SHIELD_CATEGORY_LABEL[hit.category];

    const url = document.createElement('span');
    url.className = 'shield-item-url';
    url.textContent = `${new Date(hit.lastAt).toLocaleTimeString([], { hour12: false })}  ${hit.sampleUrl}`;

    li.append(domain, tag, url);
    return li;
  });
  shieldListEl.replaceChildren(...rows);
  shieldListEl.scrollTop = scrollTop;
  shieldEmptyEl.hidden = rows.length > 0;
}

function openShieldPopover(): void {
  shieldPopover.hidden = false;
  btnShield.setAttribute('aria-expanded', 'true');
  renderShield();
}

function closeShieldPopover(): void {
  if (shieldPopover.hidden) return;
  shieldPopover.hidden = true;
  btnShield.setAttribute('aria-expanded', 'false');
}

/** A new embed stream started or switched (next source, next episode, mode change): start counting from zero. */
function beginShieldSession(): void {
  shieldHits = new Map();
  shieldSessionActive = true;
  closeShieldPopover();
  syncAdShieldToHost(); // before the iframe navigates, so the host knows which embed host is the active one
  renderShield();
}

/** The player closed, or playback moved to a native / torrent stream: hide the shield entirely. */
function endShieldSession(): void {
  const wasActive = shieldSessionActive;
  shieldSessionActive = false;
  shieldHits = new Map();
  closeShieldPopover();
  // No embed is active any more. Passed explicitly because stopPlayback() calls this before it clears currentPlayStream.
  if (wasActive) syncAdShieldToHost(null);
  renderShield();
}

interface AdBlockedMessage {
  url?: string;
  domain?: string;
  category?: string;
  timestamp?: number;
}

function recordAdBlocked(msg: AdBlockedMessage): void {
  // Late hits from a player that has already closed, or from a native stream, are not part of any stream.
  if (!shieldSessionActive || !isAdShieldEnabled()) return;

  const category: ShieldCategory | null =
    msg.category === 'Popup' || msg.category === 'Ad' || msg.category === 'Tracker' ? msg.category : null;
  const url = typeof msg.url === 'string' ? msg.url : '';
  let domain = typeof msg.domain === 'string' ? msg.domain.trim().toLowerCase() : '';
  if (!domain && url) {
    try {
      domain = new URL(url).hostname.toLowerCase();
    } catch {
      // Unparseable URL: nothing to group it under.
    }
  }
  domain = domain.replace(/^www\./, '');
  if (!category || !domain) return;

  const now = typeof msg.timestamp === 'number' && msg.timestamp > 0 ? msg.timestamp : Date.now();
  const key = `${category}|${domain}`;
  const existing = shieldHits.get(key);
  if (existing) {
    existing.count += 1;
    existing.lastAt = now;
  } else {
    shieldHits.set(key, { domain, category, count: 1, sampleUrl: url || domain, firstAt: now, lastAt: now });
  }

  addToTotalBlockedCount(1);
  scheduleShieldRender();
}

btnShield.addEventListener('click', () => {
  if (shieldPopover.hidden) openShieldPopover();
  else closeShieldPopover();
});

// Click outside closes it. Clicks inside the (cross-origin) iframe never reach this document, but they do blur the window.
document.addEventListener('mousedown', (e) => {
  if (!shieldPopover.hidden && !shieldWrap.contains(e.target as Node)) closeShieldPopover();
});
window.addEventListener('blur', closeShieldPopover);
// Capture phase, so Escape closes the popover first instead of also leaving fullscreen / the player.
window.addEventListener(
  'keydown',
  (e) => {
    if (e.key === 'Escape' && !shieldPopover.hidden) {
      closeShieldPopover();
      e.stopPropagation();
    }
  },
  true
);

/** Stops any active LibVLC/torrent stream before an embed is shown. */
function stopNativeStreamForEmbed(): void {
  activePlaybackGeneration += 1;
  clearPlaybackUiFallbackTimer();
  sendToHost({ action: 'STOP_STREAM' });
  setBuffering(false);
}

function loadEmbedStream(stream: StreamingSource): void {
  embedIframe.removeAttribute('srcdoc');
  // Switching source: an element fullscreen left by the previous embed must not carry over to this one.
  releaseEmbedFullscreen('source-switch', { leaveApp: false });

  configureEmbedIframe(embedIframe, {
    // Vidrift / VidSrc.sh are never sandboxed; other sources keep their saved setting.
    sandbox: resolveEmbedSandboxForStream(stream),
    isEmbedUrl: true,
  });

  const resumeSeconds = embedResumeSeconds();
  let src = stream.magnetOrURL;
  let resumeApplied: boolean;
  if (isVidriftStream(stream)) {
    // Message, not URL: delivered by the iframe's load handler (sendResumeToVidrift).
    pendingVidriftResume = resumeSeconds > RESUME_MIN_SECONDS ? { stream, seconds: resumeSeconds } : null;
    resumeApplied = pendingVidriftResume !== null;
  } else {
    pendingVidriftResume = null;
    src = appendResumeParam(sourceProviderName(stream), stream.magnetOrURL, resumeSeconds);
    resumeApplied = src !== stream.magnetOrURL;
  }
  embedIframe.src = src;
  showResumeHint(resumeSeconds, resumeApplied, resumeApplied && !isVidlinkStream(stream));
  embedIframe.style.display = 'block';
  armEmbedLoadTimer();
}

function reloadEmbed(): void {
  const stream = currentPlayStream;
  if (playerMode !== 'iframe' || !isEmbedPageStream(stream)) return;

  const token = ++embedActionToken;
  clearEmbedLoadTimer();
  hudStats.textContent = 'Reloading embed...';
  embedIframe.removeAttribute('srcdoc');
  embedIframe.src = 'about:blank';

  window.setTimeout(() => {
    if (token !== embedActionToken || currentPlayStream !== stream) return;
    if (playerMode !== 'iframe' || !document.body.classList.contains('iframe-mode')) return;
    loadEmbedStream(stream);
    hudStats.textContent = ''; // the pill hides itself when empty
  }, 50);
}

async function switchToNextEmbedSource(): Promise<void> {
  const item = currentPlayItem;
  const stream = currentPlayStream;
  const base = currentBaseItem ?? currentPlayItem;
  if (playerMode !== 'iframe' || !item || !base || !isEmbedPageStream(stream)) return;

  const token = ++embedActionToken;
  const season = currentPlaySeason;
  const episode = currentPlayEpisode;
  hudStats.textContent = 'Finding next source...';

  let sources: StreamingSource[] = [];
  try {
    sources = await getEmbedStreamsWithVidrift(base, season, episode);
  } catch (err) {
    console.error('Next Source lookup failed:', err);
  }
  if (token !== embedActionToken || currentPlayStream !== stream) return;

  const candidates = sources.filter(isEmbedPageStream);
  // Compare without the query string: VidSrc URLs carry a startAt that changes as progress is saved, so an exact
  // match would miss the current source and "Next Source" could land on the same one again.
  const bareUrl = (u: string) => u.split('?')[0];
  const currentIndex = candidates.findIndex((s) => bareUrl(s.magnetOrURL) === bareUrl(stream.magnetOrURL));
  const hasAlternative = candidates.length > 1 || (candidates.length === 1 && currentIndex === -1);
  if (!hasAlternative) {
    hudStats.textContent = 'No other embed sources available.';
    return;
  }

  const next = candidates[(currentIndex + 1) % candidates.length];
  startPlayback(item, next, currentBackupMagnets, season, episode, {
    baseItem: base,
    seasonEpisodesMap,
    availableSeasons
  });
}

btnEmbedReload.addEventListener('click', () => reloadEmbed());
btnEmbedNextSource.addEventListener('click', () => {
  void switchToNextEmbedSource();
});

type PlaybackStatusMessage = {
  type: 'PLAYBACK_LOADING' | 'PLAYBACK_ERROR' | 'PLAYBACK_STOPPED';
  generation?: number;
  message?: string;
};

let activePlaybackGeneration = 0;
let playbackUiFallbackTimer: number | undefined;

function clearPlaybackUiFallbackTimer(): void {
  if (playbackUiFallbackTimer !== undefined) {
    window.clearTimeout(playbackUiFallbackTimer);
    playbackUiFallbackTimer = undefined;
  }
}

function isStalePlaybackGeneration(generation?: number): boolean {
  return typeof generation === 'number' && generation < activePlaybackGeneration;
}

function handlePlaybackStatusMessage(msg: PlaybackStatusMessage): void {
  // A late LibVLC/torrent status message must not overwrite the HUD while an embed is showing.
  if (playerMode === 'iframe') {
    return;
  }

  if (isStalePlaybackGeneration(msg.generation)) {
    return;
  }

  if (typeof msg.generation === 'number') {
    activePlaybackGeneration = msg.generation;
  }

  switch (msg.type) {
    case 'PLAYBACK_LOADING': {
      clearPlaybackUiFallbackTimer();
      setBuffering(true, msg.message || 'Finding peers & metadata...');
      hudStats.textContent = msg.message || 'Connecting to stream...';

      break;
    }

    case 'PLAYBACK_ERROR': {
      clearPlaybackUiFallbackTimer();
      setBuffering(true, msg.message || 'Could not start stream.', "Couldn't play this stream");
      isPlaying = false;
      btnPlayPause.textContent = '▶';
      hudStats.textContent = msg.message || 'Could not start stream.';
      break;
    }

    case 'PLAYBACK_STOPPED': {
      clearPlaybackUiFallbackTimer();
      setBuffering(false);
      break;
    }
  }
}

function getSeasonEpisodesList(seasonNum: number): EpisodeInfo[] {
  const cached = seasonEpisodesMap.get(seasonNum);
  if (cached && cached.length > 0) {
    return [...cached].sort((a, b) => a.episode - b.episode);
  }
  return [];
}

function getAdjacentEpisode(
  direction: 'prev' | 'next'
): { season: number; episode: number; title?: string } | null {
  const base = currentBaseItem ?? currentPlayItem;
  if (!base || (base.category !== 'tv' && base.category !== 'anime')) return null;

  const seasons =
    availableSeasons.length > 0
      ? [...availableSeasons].sort((a, b) => a - b)
      : Array.from(new Set([currentPlaySeason, ...Array.from(seasonEpisodesMap.keys())])).sort(
          (a, b) => a - b
        );

  const curSeasonIdx = seasons.indexOf(currentPlaySeason);
  const currentEps = getSeasonEpisodesList(currentPlaySeason);
  const curEpIdx = currentEps.findIndex((e) => e.episode === currentPlayEpisode);

  if (direction === 'next') {
    if (curEpIdx !== -1 && curEpIdx + 1 < currentEps.length) {
      const nextEp = currentEps[curEpIdx + 1];
      return { season: nextEp.season, episode: nextEp.episode, title: nextEp.title };
    }
    if (curEpIdx === -1 && currentEps.length > 0) {
      const higher = currentEps.find((e) => e.episode > currentPlayEpisode);
      if (higher) return { season: higher.season, episode: higher.episode, title: higher.title };
    }
    if (curSeasonIdx !== -1 && curSeasonIdx + 1 < seasons.length) {
      const nextSeasonNum = seasons[curSeasonIdx + 1];
      const nextSeasonEps = getSeasonEpisodesList(nextSeasonNum);
      if (nextSeasonEps.length > 0) {
        return {
          season: nextSeasonNum,
          episode: nextSeasonEps[0].episode,
          title: nextSeasonEps[0].title
        };
      }
      return { season: nextSeasonNum, episode: 1 };
    }
    if (currentEps.length === 0 && base.category === 'anime') {
      return { season: currentPlaySeason, episode: currentPlayEpisode + 1 };
    }
    return null;
  }

  if (curEpIdx > 0) {
    const prevEp = currentEps[curEpIdx - 1];
    return { season: prevEp.season, episode: prevEp.episode, title: prevEp.title };
  }
  if (curEpIdx === -1 && currentEps.length > 0) {
    const lower = [...currentEps].reverse().find((e) => e.episode < currentPlayEpisode);
    if (lower) return { season: lower.season, episode: lower.episode, title: lower.title };
  }
  if (curSeasonIdx > 0) {
    const prevSeasonNum = seasons[curSeasonIdx - 1];
    const prevSeasonEps = getSeasonEpisodesList(prevSeasonNum);
    if (prevSeasonEps.length > 0) {
      const lastEp = prevSeasonEps[prevSeasonEps.length - 1];
      return { season: prevSeasonNum, episode: lastEp.episode, title: lastEp.title };
    }
    return { season: prevSeasonNum, episode: 1 };
  }
  if (currentPlayEpisode > 1) {
    return { season: currentPlaySeason, episode: currentPlayEpisode - 1 };
  }
  if (currentPlaySeason > 1) {
    return { season: currentPlaySeason - 1, episode: 1 };
  }
  return null;
}

function updateEpisodeNavButtons() {
  const base = currentBaseItem ?? currentPlayItem;
  const isSeries = Boolean(base && (base.category === 'tv' || base.category === 'anime'));

  if (btnReturnEpisodes) {
    btnReturnEpisodes.style.display = isSeries && currentPlayItem ? '' : 'none';
  }

  if (!btnPrevEp || !btnNextEp) return;

  if (!isSeries || !currentPlayItem) {
    btnPrevEp.style.display = 'none';
    btnNextEp.style.display = 'none';
    return;
  }

  const isSeason1Ep1 = currentPlaySeason === 1 && currentPlayEpisode === 1;
  const prevTarget = getAdjacentEpisode('prev');
  const nextTarget = getAdjacentEpisode('next');

  if (isSeason1Ep1 && !prevTarget && currentPlaybackSeconds <= 5) {
    btnPrevEp.style.display = 'none';
    btnPrevEp.disabled = true;
  } else {
    btnPrevEp.style.display = '';
    btnPrevEp.disabled = !prevTarget && currentPlaybackSeconds <= 5;
  }

  if (!nextTarget) {
    btnNextEp.style.display = 'none';
    btnNextEp.disabled = true;
  } else {
    btnNextEp.style.display = '';
    btnNextEp.disabled = false;
  }
}

btnReturnEpisodes?.addEventListener('click', () => {
  const targetItem = currentBaseItem ?? currentPlayItem;
  if (!targetItem) {
    stopPlayback();
    return;
  }
  const shouldUseHistoryMode = lastDetailHistoryMode || activeCategory === 'history';
  stopPlayback();
  openDetailModal(targetItem, { historyMode: shouldUseHistoryMode });
});

async function navigateToEpisode(targetSeason: number, targetEpisode: number, autoplayed = false) {
  const base = currentBaseItem ?? currentPlayItem;
  if (!base || !currentPlayStream) return;

  const isSeries = base.category === 'tv' || base.category === 'anime';
  const nextDisplayItem: MediaItem = isSeries
    ? {
        ...base,
        title:
          base.category === 'tv'
            ? `${base.title} • S${String(targetSeason).padStart(2, '0')}E${String(targetEpisode).padStart(2, '0')}`
            : `${base.title} • Ep ${targetEpisode}`
      }
    : base;

  let nextStream = currentPlayStream;
  if (/^https?:\/\//i.test(currentPlayStream.magnetOrURL) && !/\.(m3u8|mp4|webm)(\?|#|$)/i.test(currentPlayStream.magnetOrURL)) {
    const embeds = await getEmbedStreamsWithVidrift(base, targetSeason, targetEpisode);
    if (embeds.length > 0) {
      const matchedName = currentPlayStream.label.split(' • ')[0];
      nextStream = embeds.find((s) => s.label.startsWith(`${matchedName} •`)) ?? embeds[0];
    }
  }

  startPlayback(nextDisplayItem, nextStream, [], targetSeason, targetEpisode, {
    baseItem: base,
    seasonEpisodesMap,
    availableSeasons,
    autoplayed
  });
}

btnNextEp?.addEventListener('click', async () => {
  const nextTarget = getAdjacentEpisode('next');
  if (!nextTarget) return;

  markLeftEpisodeWatched(); // before stopPlayback() resets the playback position

  stopPlayback({ keepItemContext: true });
  await navigateToEpisode(nextTarget.season, nextTarget.episode);
});

// Explicit "start over" for the episode being played (native or embed). Progress may move backwards from here, and any
// resume that has not been applied yet is cancelled (the host drops it on SEEK_STREAM).
function restartCurrentFromBeginning(): void {
  if (!currentPlayItem || !currentPlayStream) return;

  const positionBeforeRestart = Math.max(currentPlaybackSeconds, lastKnownPlaybackSeconds);
  currentPlaybackSeconds = 0;
  lastKnownPlaybackSeconds = 0;
  allowProgressReset = true; // explicit restart: let progress start over from 0
  resetCreditsTracking(); // the episode may reach its credits (and complete) again
  embedFallbackBaseSeconds = 0;
  embedFallbackElapsedMs = 0;
  currentResumeSeconds = 0;
  hideResumeHint();
  timelineProgress.style.width = '0%';
  const vidriftOrigin = getVidriftOrigin(currentPlayStream);
  if (playerMode === 'iframe' && vidriftOrigin) {
    // Vidrift has no start-time parameter; vidrift:skip goes back by that many seconds and stops at the start.
    pendingVidriftResume = null;
    embedIframe.contentWindow?.postMessage(
      { type: 'vidrift:skip', seconds: -(Math.ceil(positionBeforeRestart) + 60) },
      vidriftOrigin
    );
  } else if (playerMode === 'iframe' && /^https?:\/\//i.test(currentPlayStream.magnetOrURL)) {
    const urlObj = new URL(currentPlayStream.magnetOrURL);
    urlObj.searchParams.set('startAt', '0');

    // Configure before navigating: sandbox / allow / referrerPolicy are read when the navigation starts.
    configureEmbedIframe(embedIframe, {
      sandbox: resolveEmbedSandboxForStream(currentPlayStream),
      isEmbedUrl: true,
    });
    embedIframe.src = urlObj.toString();
  } else {
    sendToHost({ action: 'SEEK_STREAM', position: 0 });
  }
  updateEpisodeNavButtons();
}

btnPrevEp?.addEventListener('click', async () => {
  if (!currentPlayItem || !currentPlayStream) return;

  if (currentPlaybackSeconds > 5) {
    restartCurrentFromBeginning();
    return;
  }

  const prevTarget = getAdjacentEpisode('prev');
  if (!prevTarget) return;

  stopPlayback({ keepItemContext: true });
  await navigateToEpisode(prevTarget.season, prevTarget.episode);
});

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatInlineMarkdown(text: string): string {
  // Escape HTML first to prevent XSS, then apply inline formatting
  let out = escapeHtml(text);
  out = out.replace(/`([^`]+)`/g, '<code>$1</code>');
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/(?<!\*)\*([^*]+)\*(?!\*)/g, '<em>$1</em>');
  return out;
}

function formatReleaseNotesHtml(rawNotes: string): string {
  if (!rawNotes || !rawNotes.trim()) {
    return '<p class="rn-empty">No release notes provided.</p>';
  }

  // Strip trailing "## 📦 Installation" section (and anything after it)
  let cleaned = rawNotes.replace(/\r\n/g, '\n');
  const installIdx = cleaned.search(/^#{1,3}\s*📦\s*Installation\b/im);
  if (installIdx !== -1) {
    cleaned = cleaned.slice(0, installIdx).trimEnd();
  }

  const lines = cleaned.split('\n');
  const html: string[] = [];
  let inList = false;
  let inSubList = false;
  let calloutType: 'important' | 'caution' | null = null;
  let calloutLines: string[] = [];

  const closeLists = () => {
    if (inSubList) {
      html.push('</ul></li>');
      inSubList = false;
    } else if (inList) {
      html.push('</li>');
    }
    if (inList) {
      html.push('</ul>');
      inList = false;
    }
  };

  const flushCallout = () => {
    if (!calloutType) return;
    const label = calloutType === 'caution' ? 'Caution' : 'Important';
    const body = calloutLines
      .map((l) => formatInlineMarkdown(l))
      .filter(Boolean)
      .join('<br>');
    html.push(
      `<div class="rn-callout rn-callout-${calloutType}">` +
        `<div class="rn-callout-title">${label}</div>` +
        `<div class="rn-callout-body">${body}</div>` +
      `</div>`
    );
    calloutType = null;
    calloutLines = [];
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();

    // Handle blockquote callouts (> [!IMPORTANT] / > [!CAUTION])
    if (trimmed.startsWith('>')) {
      closeLists();
      const content = trimmed.replace(/^>\s?/, '');
      if (/^\[!IMPORTANT\]/i.test(content)) {
        flushCallout();
        calloutType = 'important';
        const rest = content.replace(/^\[!IMPORTANT\]\s*/i, '');
        if (rest) calloutLines.push(rest);
        continue;
      }
      if (/^\[!CAUTION\]/i.test(content)) {
        flushCallout();
        calloutType = 'caution';
        const rest = content.replace(/^\[!CAUTION\]\s*/i, '');
        if (rest) calloutLines.push(rest);
        continue;
      }
      if (calloutType) {
        if (content) calloutLines.push(content);
        continue;
      }
      // Plain blockquote fallback
      html.push(`<blockquote class="rn-quote">${formatInlineMarkdown(content)}</blockquote>`);
      continue;
    }

    flushCallout();

    // Blank line
    if (!trimmed) {
      closeLists();
      continue;
    }

    // Horizontal rule
    if (/^---+$/.test(trimmed)) {
      closeLists();
      html.push('<hr class="rn-divider">');
      continue;
    }

    // Headings (# and ##)
    const hMatch = trimmed.match(/^(#{1,3})\s+(.*)$/);
    if (hMatch) {
      closeLists();
      const level = hMatch[1].length;
      const cls = level === 1 ? 'rn-h1' : 'rn-h2';
      html.push(`<h${Math.min(level + 2, 4)} class="${cls}">${formatInlineMarkdown(hMatch[2])}</h${Math.min(level + 2, 4)}>`);
      continue;
    }

    // Bullet / nested bullet (* or -)
    const bulletMatch = rawLine.match(/^(\s*)[*-]\s+(.*)$/);
    if (bulletMatch) {
      const indent = bulletMatch[1].length;
      const itemHtml = formatInlineMarkdown(bulletMatch[2]);

      if (indent >= 2) {
        if (!inList) {
          html.push('<ul class="rn-list"><li>');
          inList = true;
        }
        if (!inSubList) {
          html.push('<ul class="rn-sublist">');
          inSubList = true;
        }
        html.push(`<li>${itemHtml}</li>`);
      } else {
        if (inSubList) {
          html.push('</ul></li>');
          inSubList = false;
        } else if (inList) {
          html.push('</li>');
        }
        if (!inList) {
          html.push('<ul class="rn-list">');
          inList = true;
        }
        html.push(`<li>${itemHtml}`);
      }
      continue;
    }

    // Regular paragraph
    closeLists();
    html.push(`<p class="rn-p">${formatInlineMarkdown(trimmed)}</p>`);
  }

  flushCallout();
  closeLists();

  return html.join('\n');
}



// Opening a stream records nothing: history is written only once it is really playing. Saved values this small
// (older versions wrote a 2s "started" mark) are not treated as progress.
const HISTORY_START_MARK_SECONDS = 2;
/** A position must be past this before it is saved at all. */
const MIN_RECORD_SECONDS = 5;
/** Embeds that report no position: how long audio must have played before the time counts. */
const MIN_FALLBACK_PLAY_MS = 15000;

function startPlayback(
  item: MediaItem,
  stream: StreamingSource,
  backupMagnets: string[] = [],
  season = 1,
  episode = 1,
  context?: {
    baseItem?: MediaItem;
    seasonEpisodesMap?: Map<number, EpisodeInfo[]>;
    availableSeasons?: number[];
    /** Started by Pearl's own auto-advance (no user input). Anything else starts the "still watching" count over. */
    autoplayed?: boolean;
  }
) {
  hideStillWatchingPrompt();
  autoPlayedCount = context?.autoplayed ? autoPlayedCount + 1 : 0;
  currentPlayItem = item;
  currentBaseItem = context?.baseItem ?? currentBaseItem ?? item;
  rememberLastSource((currentBaseItem ?? item).id, { provider: sourceProviderName(stream), kind: classifyStreamKind(stream) });
  currentPlayStream = stream;
  currentBackupMagnets = backupMagnets;
  currentPlaySeason = season;
  currentPlayEpisode = episode;
  currentPlaybackSeconds = 0;
  currentDurationSeconds = undefined;
  lastKnownPlaybackSeconds = 0;
  lastProgressSaveAt = 0;
  allowProgressReset = false;
  autoWatchedKey = ''; // new play session: the episode may be auto-marked again
  resetCreditsTracking();
  embedFallbackElapsedMs = 0;
  embedFallbackBaseSeconds = 0;
  embedReportedPosition = false;
  vidsrcAdvanceKey = '';
  embedEpisodeConfirmed = false;

  if (context?.seasonEpisodesMap) {
    seasonEpisodesMap = context.seasonEpisodesMap;
  }
  if (context?.availableSeasons) {
    availableSeasons = context.availableSeasons;
  }

  {
    const saved = Number(
      getWatchHistoryEntry((currentBaseItem ?? item).id)?.episodes?.[episodeProgressKey(season, episode)]
        ?.secondsWatched ?? 0
    );
    // The 2s "started" mark is not real progress.
    embedFallbackBaseSeconds = saved > HISTORY_START_MARK_SECONDS ? saved : 0;
  }
  // Where this session starts: 0 unless there is real, unfinished progress (see getResumePositionSeconds).
  currentResumeSeconds = getResumePositionSeconds((currentBaseItem ?? item).id, season, episode);
  hideResumeHint(); // an embed shows its own hint when it loads; native shows it below

  timelineProgress.style.width = '0%';
  timeDisplay.textContent = '00:00 / 00:00';
  updateEpisodeNavButtons();

  const isHttp = /^https?:\/\//i.test(stream.magnetOrURL);
  const isDirectMedia = /\.(m3u8|mp4|webm)(\?|#|$)/i.test(stream.magnetOrURL);

  if (!isHttp || isDirectMedia) {
    playerMode = 'native';
  } else {
    playerMode = 'iframe';
  }
  updateEmbedRecoveryControls();

  detailModal.close();
  closeDetailView();
  document.body.classList.add('playing-mode');
  playerOverlay.classList.remove('hidden');
  hudTitle.textContent = `${item.title} (${stream.quality})`;
  isPlaying = true;
  btnPlayPause.textContent = '❚❚';
  showHudTemporarily();

  // Before the player branches below, so it covers embeds, direct media and torrents alike.
  if (pearlSettings.autoFullscreen && !isFullscreen) {
    enteredAutoFullscreen = true;
    setFullscreen(true);
  }

  if (playerMode === 'iframe' && isHttp) {
    embedActionToken += 1;
    clearEmbedLoadTimer();
    stopNativeStreamForEmbed();
    document.body.classList.add('iframe-mode');
    hudStats.textContent = ''; // the pill hides itself when empty

    // Only real embed pages get the shield; a local hls.js player has no third parties to block.
    if (isEmbedPageStream(stream)) beginShieldSession();
    else endShieldSession();

    if (isDirectMedia) {
      const hlsCdn = 'https://cdn.jsdelivr.net' + '/npm/hls.js@latest';
      embedIframe.removeAttribute('src');

      configureEmbedIframe(embedIframe, {
        sandbox: resolveEmbedSandboxForStream(currentPlayStream),
        isEmbedUrl: true,
      });

      embedIframe.srcdoc = `<!doctype html>
<html><body style="margin:0;background:#000;display:flex;align-items:center;justify-content:center;height:100vh;overflow:hidden;">
<video id="v" controls autoplay muted playsinline style="width:100%;height:100%;object-fit:contain;"></video>
<script src="${hlsCdn}"></script>
<script>
  const url = ${JSON.stringify(stream.magnetOrURL)};
  const v = document.getElementById('v');
  const postEvent = (payload) => {
    try {
      window.parent.postMessage(JSON.stringify(Object.assign({ type: 'PLAYER_EVENT' }, payload)), '*');
    } catch {}
  };
  v.addEventListener('timeupdate', () => {
    postEvent({
      event: 'timeupdate',
      currentTime: v.currentTime || 0,
      duration: Number.isFinite(v.duration) ? v.duration : 0
    });
  });
  if (url.includes('.m3u8') && window.Hls && Hls.isSupported()) {
    const hls = new Hls();
    hls.loadSource(url);
    hls.attachMedia(v);
    hls.on(Hls.Events.MANIFEST_PARSED, () => {
      v.muted = false;
      v.play().catch(() => { v.muted = true; v.play(); });
    });
  } else {
    v.src = url;
    v.play().catch(() => { v.muted = true; v.play(); });
  }
</script></body></html>`;
    } else {
      loadEmbedStream(stream);
    }

    embedIframe.style.display = 'block';
    return;
  }

  embedActionToken += 1;
  clearEmbedLoadTimer();
  document.body.classList.remove('iframe-mode');
  endShieldSession(); // native LibVLC / torrent playback: no shield, nothing counted
  embedIframe.removeAttribute('srcdoc');
  embedIframe.src = 'about:blank';
  embedIframe.style.display = 'none';
  if (hudBottom) hudBottom.style.display = '';

  const isMagnet = stream.magnetOrURL.toLowerCase().startsWith('magnet:?');
  activePlaybackGeneration += 1;
  clearPlaybackUiFallbackTimer();
  hudStats.textContent = `Buffering • ${stream.seeders} seeders`;
  startNativeWait(isMagnet ? 'Finding peers & metadata...' : 'Loading stream...');

  const raceUris = isMagnet
    ? Array.from(new Set([stream.magnetOrURL, ...backupMagnets])).slice(0, pearlSettings.lowResourceMode ? 1 : 3)
    : [stream.magnetOrURL];

  // resumeMs: the host seeks there once, as soon as LibVLC can (0 = play from the start).
  lastPlayPayload = {
    action: 'PLAY_STREAM',
    title: item.title,
    uri: stream.magnetOrURL,
    uris: raceUris,
    season,
    episode,
    resumeMs: currentResumeSeconds > RESUME_MIN_SECONDS ? Math.round(currentResumeSeconds * 1000) : 0
  };
  sendToHost(lastPlayPayload);
  showResumeHint(currentResumeSeconds, true);

  applyVolumeUI(true);
}

function stopPlayback(options?: { keepItemContext?: boolean }) {
  hideStillWatchingPrompt();
  // Flush the last known position BEFORE teardown clears the item context.
  saveWatchProgress(true);
  hideResumeHint();
  pendingVidriftResume = null;

  // Closing a Vidrift player must not leave the app stuck in fullscreen: tell the iframe it is off (while it is
  // still loaded) and leave fullscreen with an explicit target. An episode switch keeps the window fullscreen, but an
  // element fullscreen of the old embed is always ended, so a stuck embed never carries over to the next one.
  releaseEmbedFullscreen(options?.keepItemContext ? 'episode-change' : 'stop', {
    leaveApp: !options?.keepItemContext && isVidriftStream(currentPlayStream)
  });
  lastKnownPlaybackSeconds = 0;
  documentPlayingAudio = false;

  // Closing the player undoes an automatic fullscreen. A window that was already fullscreen stays that way.
  if (!options?.keepItemContext && enteredAutoFullscreen) {
    enteredAutoFullscreen = false;
    setFullscreen(false);
  }

  activePlaybackGeneration += 1;
  clearPlaybackUiFallbackTimer();
  embedActionToken += 1;
  clearEmbedLoadTimer();
  setEmbedRecoveryVisible(false);
  endShieldSession();

  embedIframe.removeAttribute('srcdoc');
  embedIframe.src = 'about:blank';
  embedIframe.style.display = 'none';

  if (hudBottom) hudBottom.style.display = '';
  if (!options?.keepItemContext) {
    currentPlayItem = null;
    currentBaseItem = null;
    currentPlayStream = null;
    seasonEpisodesMap = new Map();
    availableSeasons = [];
  }

  document.body.classList.remove('playing-mode', 'iframe-mode');
  playerOverlay.style.display = '';
  playerOverlay.classList.add('hidden');
  document.body.style.cursor = 'default';
  setBuffering(false);
  isPlaying = false;
  sendToHost({ action: 'STOP_STREAM' });

  if (activeCategory === 'history' || activeCategory === 'home') {
    refreshCatalogView();
  }
}

// A fullscreen Vidrift embed has its own title bar and controls (and its own fullscreen/exit button), so Pearl's HUD
// (title, back, episode/source buttons) must not sit on top of it, whichever side started fullscreen.
function isHudSuppressedByFullscreen(): boolean {
  return (
    isFullscreen &&
    playerMode === 'iframe' &&
    document.body.classList.contains('iframe-mode') &&
    isVidriftStream(currentPlayStream)
  );
}

function syncHudWithFullscreen(): void {
  syncEmbedFullscreenUi();
  if (isHudSuppressedByFullscreen()) {
    closeShieldPopover();
    playerOverlay.classList.remove('visible');
    playerOverlay.style.display = 'none';
    return;
  }
  const wasHidden = playerOverlay.style.display === 'none';
  playerOverlay.style.display = '';
  // Iframe-mode HUD never auto-hides, so bring it back when leaving fullscreen.
  if (wasHidden && playerMode === 'iframe' && document.body.classList.contains('iframe-mode')) {
    playerOverlay.classList.add('visible');
  }
}

const HUD_IDLE_MS = 2800;
let hudIdleTimer: number | undefined;

/** A menu is open, the pointer is on the bar, or the keyboard / D-pad focus is on one of the controls. */
function hudInUse(): boolean {
  return (
    !document.getElementById('shield-popover')!.hidden ||
    playerOverlay.querySelector('.hud-top:hover, :focus-visible') !== null
  );
}

/** Embed playback: show the top bar, then slide it away once idle. */
function wakeHud(): void {
  playerOverlay.classList.remove('hud-idle');
  playerOverlay.classList.toggle('no-blur', pearlSettings.lowResourceMode);
  clearTimeout(hudIdleTimer);
  hudIdleTimer = window.setTimeout(() => {
    if (!document.body.classList.contains('iframe-mode')) return;
    if (hudInUse()) wakeHud();
    else playerOverlay.classList.add('hud-idle');
  }, HUD_IDLE_MS);
}

// Keys and D-pad presses reveal the bar; so does a window resize (leaving fullscreen).
window.addEventListener('keydown', () => { if (!playerOverlay.classList.contains('hidden')) showHudTemporarily(); }, true);
window.addEventListener('resize', () => { if (!playerOverlay.classList.contains('hidden')) showHudTemporarily(); });
// Mouse events inside the embed never reach Pearl, so a thin strip along the top edge brings the bar back.
document.getElementById('hud-reveal')!.addEventListener('pointerdown', showHudTemporarily);

function showHudTemporarily() {
  syncHudWithFullscreen();
  if (isHudSuppressedByFullscreen()) return;
  if (playerMode === 'iframe') {
    playerOverlay.classList.add('visible');
    document.body.style.cursor = 'default';
    wakeHud();
    return;
  }
  playerOverlay.classList.remove('hud-idle');
  if (!document.body.classList.contains('playing-mode')) return;
  playerOverlay.classList.add('visible');
  document.body.style.cursor = 'default';
  clearTimeout(hudTimeout);

  hudTimeout = window.setTimeout(() => {
    if (hudInUse()) showHudTemporarily();
    else if (isPlaying) {
      playerOverlay.classList.remove('visible');
      document.body.style.cursor = 'none';
    }
  }, 2500);
}

function formatTime(ms: number): string {
  if (!ms || ms < 0) return '00:00';
  const totalSec = Math.floor(ms / 1000);
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

timeline.addEventListener('click', (e) => {
  const rect = timeline.getBoundingClientRect();
  const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
  timelineProgress.style.width = `${ratio * 100}%`;
  if (btnPlayPause.textContent !== '▶') setBuffering(true, 'Seeking...');
  sendToHost({ action: 'SEEK_STREAM', position: ratio });
});

audioSelect.addEventListener('change', () => {
  sendToHost({ action: 'SET_AUDIO_TRACK', trackId: Number(audioSelect.value) });
});

subSelect.addEventListener('change', () => {
  sendToHost({ action: 'SET_SUB_TRACK', trackId: Number(subSelect.value) });
});

ensureSettingsTab();
syncAdultTab(isAdultEnabled(), false);

document.getElementById('category-tabs')?.addEventListener('click', (e) => {
  const target = e.target as HTMLElement;
  if (!target.classList.contains('tab')) return;

  document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
  target.classList.add('active');
  activeCategory = (target.dataset.category as NavCategory) || 'all';
  if (activeCategory === 'adult') playAdultIntro();
  else stopAdultIntro();
  clearTimeout(searchDebounce);
  refreshCatalogView();
});

const searchInputEl = document.getElementById('search-input') as HTMLInputElement | null;

searchInputEl?.addEventListener('input', (e) => {
  searchQuery = (e.target as HTMLInputElement).value;
  clearTimeout(searchDebounce);
  // Local History/Favorites filtering is instant; catalog search stays debounced.
  const delay = isLocalFilterTab(activeCategory) ? 0 : 350;
  searchDebounce = window.setTimeout(() => refreshCatalogView(), delay);
});

// Clearing via the native "x" on type=search inputs fires `search`, not always `input`.
searchInputEl?.addEventListener('search', (e) => {
  searchQuery = (e.target as HTMLInputElement).value;
  clearTimeout(searchDebounce);
  refreshCatalogView();
});

// Enter runs the current tab's search immediately and never submits an enclosing form.
searchInputEl?.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  searchQuery = searchInputEl.value;
  clearTimeout(searchDebounce);
  refreshCatalogView();
});

document.addEventListener('mousemove', showHudTemporarily);
document.getElementById('btn-back')?.addEventListener('click', () => stopPlayback());

btnPlayPause.addEventListener('click', () => {
  isPlaying = !isPlaying;
  btnPlayPause.textContent = isPlaying ? '❚❚' : '▶';
  sendToHost({ action: isPlaying ? 'RESUME_STREAM' : 'PAUSE_STREAM' });
  lastAdvanceAt = performance.now();
  if (!isPlaying && nativeStarted) setBuffering(false);
  if (!isPlaying) saveWatchProgress(true);
});

// --- Watch progress tracking -------------------------------------------------------------------
// Native LibVLC ticks arrive every ~500ms and iframe ticks several times a second, so history is
// written at most every PROGRESS_SAVE_INTERVAL_MS during playback, and immediately on pause / end /
// stop / back-to-browse (force = true).

function saveWatchProgress(force = false): void {
  const targetItem = currentBaseItem ?? currentPlayItem;
  const seconds = lastKnownPlaybackSeconds;
  if (!targetItem || seconds <= MIN_RECORD_SECONDS) return;
  if (!pearlSettings.recordWatchHistory) return;

  const now = Date.now();
  if (!force && now - lastProgressSaveAt < PROGRESS_SAVE_INTERVAL_MS) return;

  const epTitle = getSeasonEpisodesList(currentPlaySeason).find(
    (e) => e.episode === currentPlayEpisode
  )?.title;

  lastProgressSaveAt = now;
  recordWatchProgress(
    targetItem,
    currentPlaySeason,
    currentPlayEpisode,
    seconds,
    currentDurationSeconds,
    epTitle,
    // storage.ts ignores <=2s reset ticks and never moves progress backwards unless allowReset is set
    { allowReset: allowProgressReset }
  );
}

// Marks the episode being played as watched. Respects "record watch history"; once per play session per episode, so
// un-marking it by hand afterwards is not undone by the next progress tick.
function autoMarkEpisodeWatched(): void {
  const target = currentBaseItem ?? currentPlayItem;
  if (!target || (target.category !== 'tv' && target.category !== 'anime')) return;
  if (!pearlSettings.recordWatchHistory) return;

  const key = `${target.category}:${target.id}:S${currentPlaySeason}:E${currentPlayEpisode}`;
  if (autoWatchedKey === key) return;
  autoWatchedKey = key;

  if (isEpisodeWatched(target.category, target.id, currentPlaySeason, currentPlayEpisode)) return;
  markEpisodeWatched(target.category, target.id, currentPlaySeason, currentPlayEpisode);
  syncEpisodeWatchedUi(target.category, target.id, currentPlaySeason, currentPlayEpisode);
}

// Moving on to the next episode counts the one being left as watched, but only if something really played
// (same guard as a player "completed" event).
function markLeftEpisodeWatched(): void {
  if (lastKnownPlaybackSeconds <= VIDSRC_MIN_PROGRESS_SECONDS) return;
  autoMarkEpisodeWatched();
}

function resetCreditsTracking(): void {
  creditsCompletedKey = '';
  creditsTailPos = null;
  creditsTailAt = 0;
  playedInTailSec = 0;
}

// Runtime from the catalog (TMDB / AniList), in seconds. Used only when the player reports no duration; it is an
// estimate, so it is never stored as the episode's durationSeconds. Per-episode runtime wins over the show's.
function catalogRuntimeSeconds(): number | undefined {
  const sources: unknown[] = [
    getSeasonEpisodesList(currentPlaySeason).find((e) => e.episode === currentPlayEpisode),
    currentBaseItem ?? currentPlayItem
  ];
  for (const src of sources) {
    if (!src || typeof src !== 'object') continue;
    const r = src as { runtimeMinutes?: unknown; runtime?: unknown; duration?: unknown }; // all in minutes
    for (const v of [r.runtimeMinutes, r.runtime, r.duration]) {
      const minutes = Number(v);
      if (Number.isFinite(minutes) && minutes >= 1 && minutes <= 600) return Math.round(minutes * 60);
    }
  }
  return undefined;
}

// Adds to playedInTailSec only for real playback: the position must advance about as fast as the wall clock, so a
// seek (forward jump, or resuming right at the end) counts for nothing. Leaving the window resets the count.
function trackCreditsTail(positionSec: number, durationSec: number, kind: CreditsKind): void {
  const now = Date.now();
  const tailStart = creditsWindowStartSec(durationSec, kind);
  // Half-way floor: a bogus or tiny reported duration must never put the whole video inside the "credits".
  const windowStart = Math.max(tailStart, durationSec / 2);
  if (positionSec < windowStart) {
    playedInTailSec = 0;
  } else if (creditsTailPos !== null) {
    const advanced = positionSec - creditsTailPos;
    const wallSec = (now - creditsTailAt) / 1000;
    if (advanced > 0 && advanced <= wallSec * 1.5 + 1) {
      playedInTailSec += Math.min(advanced, positionSec - windowStart);
    }
  }
  creditsTailPos = positionSec;
  creditsTailAt = now;
}

// Credits reached: episode complete. Storing the `completed` flag is what clears the resume point
// (getResumePositionSeconds ignores completed episodes); marking it watched is what moves Continue Watching on to
// the next episode (resolveResumeTarget).
function completeCurrentEpisode(base: MediaItem): void {
  if (pearlSettings.recordWatchHistory) {
    const seconds = Math.max(lastKnownPlaybackSeconds, currentDurationSeconds ?? 0);
    const epTitle = getSeasonEpisodesList(currentPlaySeason).find((e) => e.episode === currentPlayEpisode)?.title;
    lastProgressSaveAt = Date.now();
    recordWatchProgress(base, currentPlaySeason, currentPlayEpisode, seconds, currentDurationSeconds, epTitle, {
      completed: true
    });
    // After an explicit restart, later ticks would otherwise save with allowReset and wipe the completed flag.
    allowProgressReset = false;
  }
  autoMarkEpisodeWatched();
}

function evaluateEpisodeAutoComplete(positionSec: number, durationSec: number | undefined): void {
  const base = currentBaseItem ?? currentPlayItem;
  if (!base || !durationSec || durationSec <= 0) return;
  const kind = resolveCreditsKind(base.category, durationSec);
  if (!kind) return;

  trackCreditsTail(positionSec, durationSec, kind);
  const key = `${base.category}:${base.id}:S${currentPlaySeason}:E${currentPlayEpisode}`;
  if (
    !shouldAutoCompleteEpisode({
      currentTimeSec: positionSec,
      durationSec,
      playedInTailSec,
      kind,
      alreadyCompleted: creditsCompletedKey === key
    })
  ) {
    return;
  }
  creditsCompletedKey = key;
  completeCurrentEpisode(base);
}

function handlePlayerProgressUpdate(currentSeconds: number, durationSeconds?: number, force = false) {
  currentPlaybackSeconds = Math.max(0, currentSeconds);
  lastKnownPlaybackSeconds = currentPlaybackSeconds;
  if (typeof durationSeconds === 'number' && durationSeconds > 0) {
    currentDurationSeconds = durationSeconds;
  }
  updateEpisodeNavButtons();
  saveWatchProgress(force);
  // Credits-based auto-complete (credits.ts). Embeds that report a position but no duration use the catalog runtime.
  evaluateEpisodeAutoComplete(currentPlaybackSeconds, currentDurationSeconds ?? catalogRuntimeSeconds());
}

// Embeds that don't report a position: count the time the embed is actually playing audio. The host reports
// that through AUDIO_STATE (WebView2 IsDocumentPlayingAudio), so loading screens, server pickers and pauses
// don't count. This is "time spent watching", not a video position: it can't see seeks, and it keeps adding
// to the total saved on earlier visits to the same episode.
function embedFallbackTick(): void {
  const now = Date.now();
  const delta = Math.min(now - embedFallbackLastTick, 2000); // clamp so sleep/resume gaps aren't counted
  embedFallbackLastTick = now;

  if (playerMode !== 'iframe' || !document.body.classList.contains('iframe-mode')) return;
  // Hidden tab or unfocused window: the wall clock keeps running but the viewer may have walked away, so pause.
  if (document.hidden || !document.hasFocus() || embedReportedPosition || !currentPlayItem) return;
  // Inside the desktop app only time with audio counts, so a dead stream sitting on an error screen adds nothing.
  // A plain browser (dev) has no audio report and counts the time the embed is open.
  if (Boolean((window as any).chrome?.webview) && !documentPlayingAudio) return;

  embedFallbackElapsedMs += delta;
  if (embedFallbackElapsedMs < MIN_FALLBACK_PLAY_MS) return; // too short to tell a stream from a stray sound
  lastKnownPlaybackSeconds = embedFallbackBaseSeconds + embedFallbackElapsedMs / 1000;
  saveWatchProgress(false);
  // No duration from the embed: scale the elapsed-time position against the catalog runtime.
  evaluateEpisodeAutoComplete(lastKnownPlaybackSeconds, currentDurationSeconds ?? catalogRuntimeSeconds());
}
embedFallbackLastTick = Date.now();
window.setInterval(embedFallbackTick, 1000);

/**
 * Pulls { eventName, seconds, duration } out of the different shapes embeds use for player events:
 *   flat:    { type: 'PLAYER_EVENT', event, currentTime, duration }          (built-in HLS bridge)
 *   nested:  { type: 'PLAYER_EVENT', data: { event, currentTime, duration } }
 *   info:    { event: 'time_update', info: { currentTime, duration } }
 */
function parsePlayerEventMessage(msg: any): { eventName: string; seconds: number; duration?: number } | null {
  if (!msg || typeof msg !== 'object') return null;

  const inner = msg.data && typeof msg.data === 'object' ? msg.data : null;
  const payload = inner ?? msg;
  const info = (payload.info && typeof payload.info === 'object' ? payload.info : null) ?? payload;

  const rawName = payload.event ?? msg.event ?? (typeof msg.type === 'string' && msg.type !== 'PLAYER_EVENT' ? msg.type : '');
  const looksLikePlayerEvent =
    msg.type === 'PLAYER_EVENT' || (typeof rawName === 'string' && rawName !== '' && info.currentTime !== undefined);
  if (!looksLikePlayerEvent) return null;

  // 'time_update' / 'timeupdate' / 'video_pause' -> 'timeupdate' / 'videopause'
  const eventName = String(rawName).toLowerCase().replace(/[^a-z]/g, '');
  const seconds = Number(info.currentTime ?? info.time ?? info.seconds ?? payload.currentTime ?? payload.time);
  const dur = Number(info.duration ?? payload.duration);
  if (!Number.isFinite(seconds) || seconds < 0) return null;

  return { eventName, seconds, duration: Number.isFinite(dur) && dur > 0 ? dur : undefined };
}

// Tells Vidrift where to start: { type: 'vidrift:resume', currentTime } (https://vidrift.net/docs#resume-docs). One-shot,
// and only for the stream it was queued for, so a stale queue can never seek a different episode.
function sendResumeToVidrift(): void {
  const pending = pendingVidriftResume;
  if (!pending) return;
  pendingVidriftResume = null;
  const origin = getVidriftOrigin(currentPlayStream);
  if (playerMode !== 'iframe' || !origin || currentPlayStream !== pending.stream) return;
  try {
    embedIframe.contentWindow?.postMessage({ type: 'vidrift:resume', currentTime: pending.seconds }, origin);
  } catch {
    // iframe not reachable: the embed simply starts from its own default
  }
}

// Vidrift (fs=parent) asks Pearl to enter/leave fullscreen. Pearl owns fullscreen: in the desktop app that is the
// host window (TOGGLE_FULLSCREEN, same as the built-in player); in a plain browser it is the document.
function sendFullscreenStateToVidrift(on: boolean = isFullscreen): void {
  const origin = getVidriftOrigin(currentPlayStream);
  if (playerMode !== 'iframe' || !origin) return;
  try {
    embedIframe.contentWindow?.postMessage({ type: 'vidrift:fullscreen-state', on }, origin);
  } catch {
    // iframe not ready: it is told again on load
  }
}

// Returns true when the message was a vidrift:fullscreen request (handled or deliberately ignored).
function handleVidriftFullscreenMessage(event: MessageEvent, msg: any): boolean {
  if (!msg || typeof msg !== 'object' || msg.type !== 'vidrift:fullscreen') return false;

  // This changes the app window, so only honour it from the Vidrift frame Pearl is currently showing.
  if (
    !VIDRIFT_ORIGINS.includes(event.origin) ||
    event.origin !== getVidriftOrigin(currentPlayStream) ||
    event.source !== embedIframe.contentWindow ||
    playerMode !== 'iframe' ||
    !isVidriftStream(currentPlayStream)
  ) {
    return true;
  }

  // `on` is optional: a bare vidrift:fullscreen message means "toggle".
  const wantOn = typeof msg.on === 'boolean' ? msg.on : !(fullscreenPendingTarget ?? isFullscreen);
  if ((window as any).chrome?.webview) {
    // Ignore repeats: the host answers asynchronously (FULLSCREEN_STATE), so isFullscreen lags a request.
    if (wantOn === fullscreenPendingTarget) return true;
    // No "already there" shortcut: isFullscreen can lag or be stale, and the host answers a request for the state it
    // is already in with a FULLSCREEN_STATE anyway, which re-syncs the iframe.
    fullscreenPendingTarget = wantOn;
    window.setTimeout(() => {
      if (fullscreenPendingTarget === wantOn) {
        fullscreenPendingTarget = null; // host never answered: ask for the real state instead of trusting a flag
        requestHostFullscreenState();
      }
    }, 2000);
    setFullscreen(wantOn);
  } else if (wantOn) {
    // Plain browser: must run inside this handler so the viewer's click still counts as the gesture.
    void document.documentElement.requestFullscreen?.().catch(() => {});
  } else if (document.fullscreenElement) {
    void document.exitFullscreen().catch(() => {});
  }
  return true;
}

// Plain browser: document fullscreen IS the app's fullscreen. Desktop app: the host's FULLSCREEN_STATE is the source of
// truth, and this event is only a fallback that keeps the overlays and focus right if that message is late or missing.
document.addEventListener('fullscreenchange', () => {
  const active = Boolean(document.fullscreenElement);
  logFullscreen('document.fullscreenchange', { documentFullscreen: active });
  if (!(window as any).chrome?.webview) {
    applyFullscreenState(active, { source: 'document' });
    lastDocumentFullscreen = active;
    return;
  }
  const exited = lastDocumentFullscreen && !active;
  lastDocumentFullscreen = active;
  syncEmbedFullscreenUi(isFullscreen || active);
  if (exited) releaseFullscreenFocus('document.fullscreenchange');
  requestHostFullscreenState(); // the host may have deduped / missed its own event: take its real state, not a flag
});

// Focus shifts (alt-tab, a click into the embed, the window re-activating) are where a stale flag used to survive:
// re-read the real state shortly after, once the window has settled.
let fullscreenResyncTimer = 0;
const scheduleFullscreenResync = (): void => {
  if (!isDesktopHost()) return;
  window.clearTimeout(fullscreenResyncTimer);
  fullscreenResyncTimer = window.setTimeout(requestHostFullscreenState, 150);
};
window.addEventListener('focus', scheduleFullscreenResync);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) scheduleFullscreenResync();
});

// Season/episode an embed says it is playing. VidSrc sends data.player_info.{season,episode}; the other fields are a
// lenient fallback for embeds (VidLink / VidRift) that put season/episode beside their event data instead.
function readEmbedReportedEpisode(msg: any): { season: number; episode: number } | null {
  if (!msg || typeof msg !== 'object') return null;
  const inner = msg.data && typeof msg.data === 'object' ? msg.data : null;
  const payload = inner ?? msg;
  const info = payload.player_info ?? payload.info ?? payload;
  const season = Math.floor(Number(info?.season));
  const episode = Math.floor(Number(info?.episode));
  return season > 0 && episode > 0 ? { season, episode } : null;
}

// An embed can advance to the next episode on its own, without Pearl navigating. When that happens, move Pearl's
// active season/episode, top bar and watch-history target to the new episode, so later progress ticks are saved
// against it. Returns true only when the message is a stale event that must be dropped; false lets it continue
// through the normal handlers (which, after a switch, now save it against the new episode).
function syncInPlayerEpisode(event: MessageEvent, msg: any): boolean {
  if (playerMode !== 'iframe' || !currentPlayItem || event.source !== embedIframe.contentWindow) return false;
  const base = currentBaseItem ?? currentPlayItem;
  if (base.category !== 'tv' && base.category !== 'anime') return false;

  const reported = readEmbedReportedEpisode(msg);
  if (!reported) return false;

  if (reported.season === currentPlaySeason && reported.episode === currentPlayEpisode) {
    embedEpisodeConfirmed = true;
    return false;
  }

  // The iframe window survives a Pearl-driven episode switch, so until the embed has reported the episode Pearl
  // opened, a different S/E is a late event from the episode that was just replaced, not an internal advance.
  if (!embedEpisodeConfirmed) return true;

  // Flush the episode being left while the active S/E still point at it.
  saveWatchProgress(true);
  // The player moved on to a later episode by itself: the one being left counts as watched.
  if (reported.season > currentPlaySeason || (reported.season === currentPlaySeason && reported.episode > currentPlayEpisode)) {
    markLeftEpisodeWatched();
  }

  const { season, episode } = reported;
  currentPlaySeason = season;
  currentPlayEpisode = episode;
  currentPlaybackSeconds = 0;
  lastKnownPlaybackSeconds = 0;
  lastProgressSaveAt = 0;
  allowProgressReset = false;
  currentDurationSeconds = undefined;
  embedFallbackElapsedMs = 0;
  resetCreditsTracking();
  vidsrcAdvanceKey = '';
  {
    const saved = Number(
      getWatchHistoryEntry(base.id)?.episodes?.[episodeProgressKey(season, episode)]?.secondsWatched ?? 0
    );
    embedFallbackBaseSeconds = saved > HISTORY_START_MARK_SECONDS ? saved : 0;
  }

  // Top player bar: same title format navigateToEpisode / the stream list use.
  currentPlayItem = {
    ...base,
    title:
      base.category === 'tv'
        ? `${base.title} • S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}`
        : `${base.title} • Ep ${episode}`
  };
  if (currentPlayStream) hudTitle.textContent = `${currentPlayItem.title} (${currentPlayStream.quality})`;
  timelineProgress.style.width = '0%';
  timeDisplay.textContent = '00:00 / 00:00';

  updateEpisodeNavButtons();
  return false;
}

// VidSrc PLAYER_EVENT: { type: 'PLAYER_EVENT', data: { player_info, player_status, player_progress, player_duration } }.
// Returns true when the message has that shape (handled or deliberately ignored), so the generic parser never sees it.
function handleVidsrcPlayerEvent(event: MessageEvent, msg: any): boolean {
  if (!msg || typeof msg !== 'object' || msg.type !== 'PLAYER_EVENT') return false;
  const data = msg.data;
  if (!data || typeof data !== 'object' || typeof data.player_status !== 'string') return false;

  // Only the iframe Pearl is showing may write watch history.
  if (playerMode !== 'iframe' || !currentPlayItem || event.source !== embedIframe.contentWindow) return true;

  // The iframe window object survives an episode switch, so a late event from the episode that was just replaced
  // must not be saved against the new one. Movies carry no season/episode and skip this check.
  const evSeason = Number(data.player_info?.season);
  const evEpisode = Number(data.player_info?.episode);
  if (
    evSeason > 0 && evEpisode > 0 &&
    (evSeason !== currentPlaySeason || evEpisode !== currentPlayEpisode)
  ) {
    return true;
  }

  const status = data.player_status.toLowerCase();
  const progress = Number(data.player_progress);
  const duration = Number(data.player_duration);
  const durationSeconds = Number.isFinite(duration) && duration > 0 ? duration : undefined;

  if (status === 'completed') {
    handleVidsrcCompleted(Number.isFinite(progress) ? progress : 0, durationSeconds);
    return true;
  }

  if (status !== 'playing' && status !== 'paused' && status !== 'seeked') return true;
  // Short-open / restart ticks (<= 2s) are never saved, so they cannot overwrite real progress.
  if (!Number.isFinite(progress) || progress <= VIDSRC_MIN_PROGRESS_SECONDS) return true;

  // A pause well before the end is the viewer, not the player finishing: it counts as someone being there.
  if (status === 'paused' && durationSeconds && durationSeconds - progress > STILL_WATCHING_PAUSE_MARGIN_SEC) {
    noteUserInteraction();
  }

  embedReportedPosition = true; // real positions now arrive: the time-open fallback turns off
  // 'playing' also fires every ~5s as the periodic tick; pause / seek are saved immediately.
  handlePlayerProgressUpdate(progress, durationSeconds, status !== 'playing');
  return true;
}

function handleVidsrcCompleted(progressSeconds: number, durationSeconds?: number): void {
  const target = currentBaseItem ?? currentPlayItem;
  if (!target) return;

  // A "completed" that arrives with no real playback behind it (a player erroring out right after opening) is not
  // a finished episode: marking it would also auto-advance past episodes that were never watched.
  if (Math.max(progressSeconds, lastKnownPlaybackSeconds) <= VIDSRC_MIN_PROGRESS_SECONDS) return;

  embedReportedPosition = true;
  if (durationSeconds) currentDurationSeconds = durationSeconds;
  const seconds = Math.max(currentDurationSeconds ?? 0, progressSeconds, lastKnownPlaybackSeconds);

  currentPlaybackSeconds = seconds;
  lastKnownPlaybackSeconds = seconds;
  if (pearlSettings.recordWatchHistory) {
    const epTitle = getSeasonEpisodesList(currentPlaySeason).find((e) => e.episode === currentPlayEpisode)?.title;
    lastProgressSaveAt = Date.now();
    recordWatchProgress(target, currentPlaySeason, currentPlayEpisode, seconds, currentDurationSeconds, epTitle, {
      completed: true
    });
  }
  autoMarkEpisodeWatched();
  updateEpisodeNavButtons();
  advanceAfterVidsrcCompleted(target);
}

// --- "Are you still watching?" -------------------------------------------------------------------
// Optional (Settings > Playback, off by default). Counts the episodes Pearl started by itself in a row; any sign of a
// viewer resets it. When it reaches the limit, the episode that just finished stays saved as completed, but the next
// one is neither started nor marked: playback is parked behind a prompt until the viewer answers.
const STILL_WATCHING_PAUSE_MARGIN_SEC = 30; // a pause this far from the end is the viewer, not the episode finishing

let autoPlayedCount = 0; // consecutive episodes started by auto-advance; startPlayback() counts / resets it
let stillWatchingNext: { season: number; episode: number } | null = null;
let stillWatchingOverlay: HTMLElement | null = null;

function noteUserInteraction(): void {
  autoPlayedCount = 0;
}

// Controls, taps, keys (a D-pad arrives as keys), and a click into the embed (it takes focus from this window, and
// its own clicks never reach us). Picking an episode / source or seeking goes through startPlayback() or these.
playerOverlay.addEventListener('pointerdown', noteUserInteraction, true);
document.addEventListener(
  'keydown',
  () => {
    if (document.body.classList.contains('playing-mode')) noteUserInteraction();
  },
  true
);
window.addEventListener('blur', () => {
  if (document.body.classList.contains('playing-mode') && document.activeElement === embedIframe) noteUserInteraction();
});

function shouldAskStillWatching(): boolean {
  return pearlSettings.stillWatchingPromptEnabled && autoPlayedCount >= pearlSettings.stillWatchingEpisodeLimit;
}

function ensureStillWatchingOverlay(): HTMLElement {
  if (stillWatchingOverlay) return stillWatchingOverlay;
  const overlay = document.createElement('div');
  overlay.id = 'still-watching-overlay';
  overlay.className = 'still-watching-overlay';
  overlay.setAttribute('role', 'alertdialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-labelledby', 'still-watching-title');
  overlay.hidden = true;
  overlay.innerHTML = `
    <div class="still-watching-card">
      <h2 id="still-watching-title" class="still-watching-title">Are you still watching?</h2>
      <p class="still-watching-sub"></p>
      <div class="still-watching-actions">
        <button type="button" class="hud-btn still-watching-continue">Continue Watching</button>
        <button type="button" class="hud-btn still-watching-exit">Exit to Home</button>
      </div>
    </div>`;
  // While the prompt is up, keys belong to it: they must not reach the player's shortcuts (space = play / pause...).
  overlay.addEventListener('keydown', (e) => e.stopPropagation());
  overlay.querySelector('.still-watching-continue')?.addEventListener('click', continueAfterStillWatching);
  overlay.querySelector('.still-watching-exit')?.addEventListener('click', exitStillWatchingToHome);
  document.body.appendChild(overlay);
  stillWatchingOverlay = overlay;
  return overlay;
}

function hideStillWatchingPrompt(): void {
  stillWatchingNext = null;
  if (stillWatchingOverlay) stillWatchingOverlay.hidden = true;
}

function showStillWatchingPrompt(next: { season: number; episode: number }): void {
  // Park playback. The finished episode was already saved + marked watched; nothing about the next one is touched.
  isPlaying = false;
  btnPlayPause.textContent = '▶';
  sendToHost({ action: 'PAUSE_STREAM' });

  stillWatchingNext = next;
  const overlay = ensureStillWatchingOverlay();
  const sub = overlay.querySelector('.still-watching-sub');
  if (sub) sub.textContent = `Paused after ${autoPlayedCount} episodes in a row.`;
  overlay.hidden = false;
  overlay.querySelector<HTMLButtonElement>('.still-watching-continue')?.focus();
}

function continueAfterStillWatching(): void {
  const next = stillWatchingNext;
  hideStillWatchingPrompt();
  autoPlayedCount = 0; // the viewer answered
  if (!next) return;
  // Same hand-off as the automatic advance (no stopPlayback: see advanceAfterVidsrcCompleted), but not "autoplayed",
  // so the count starts again from 0.
  navigateToEpisode(next.season, next.episode).catch((err) => {
    console.error('Continue after still-watching prompt failed:', err);
  });
}

function exitStillWatchingToHome(): void {
  hideStillWatchingPrompt();
  autoPlayedCount = 0;
  stopPlayback();
  document.querySelector<HTMLElement>('#category-tabs .tab[data-category="home"]')?.click();
}

function advanceAfterVidsrcCompleted(base: MediaItem): void {
  if (base.category !== 'tv' || !isVidsrcStream(currentPlayStream)) return;
  const next = getAdjacentEpisode('next');
  if (!next) return;

  const key = `${base.id}:${currentPlaySeason}:${currentPlayEpisode}`;
  if (vidsrcAdvanceKey === key) return;
  vidsrcAdvanceKey = key;

  if (shouldAskStillWatching()) {
    showStillWatchingPrompt(next);
    return;
  }

  // Deliberately no stopPlayback(): it ends the Green Shield session (wiping its log) while the next stream is still
  // being looked up. startPlayback() begins a fresh shield session once the new stream actually starts.
  navigateToEpisode(next.season, next.episode, true).catch((err) => {
    vidsrcAdvanceKey = '';
    console.error('VidSrc auto-advance failed:', err);
  });
}

// 'pause' = save now (pause / ended / unpaused), 'tick' = periodic position, 'other' = ignore.
// Vidrift's periodic tick is 'vidrift:progress' (-> 'vidriftprogress'), so it must be recognised by name:
// it is not called 'timeupdate'.
function classifyPlayerEvent(eventName: string): 'pause' | 'tick' | 'other' {
  if (eventName.includes('pause') || eventName.includes('end')) return 'pause';
  if (eventName.includes('timeupdate') || eventName.includes('seeked') || eventName.includes('progress')) return 'tick';
  return 'other';
}

window.addEventListener('message', (event: MessageEvent) => {
  const raw = event.data;
  if (!raw) return;
  const msg = typeof raw === 'string' ? (() => { try { return JSON.parse(raw); } catch { return null; } })() : raw;

  // Debug aid: in DevTools run  localStorage.setItem('pearl_debug_player_events', '1')  and reload.
  try {
    if (msg && localStorage.getItem('pearl_debug_player_events') === '1') {
      console.log('[Pearl] iframe message from', event.origin, msg);
    }
  } catch { /* ignore */ }

  if (handleVidriftFullscreenMessage(event, msg)) return;
  if (syncInPlayerEpisode(event, msg)) return;
  if (handleVidsrcPlayerEvent(event, msg)) return;

  const parsed = parsePlayerEventMessage(msg);
  if (!parsed) return;
  const { eventName, seconds, duration } = parsed;
  const kind = classifyPlayerEvent(eventName);

  if (kind === 'pause') {
    handlePlayerProgressUpdate(seconds, duration, true);
  } else if (kind === 'tick') {
    // Only a real position tick turns the time-open fallback off. Other messages that merely carry a
    // currentTime (unpaused, ui-visible, state, ...) must not: they never get saved, so switching the
    // fallback off on them left progress stuck at the 2s start mark.
    if (seconds > 1) embedReportedPosition = true;
    handlePlayerProgressUpdate(seconds, duration);
  }
});

// Flush the last known position when the window is hidden or closed mid-playback, not only on in-app stop.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) saveWatchProgress(true);
});
window.addEventListener('pagehide', () => saveWatchProgress(true));

(window as any).chrome?.webview?.addEventListener('message', (event: any) => {
  const data = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
  if (!data) return;

  if (
    data.type === 'PLAYBACK_LOADING' ||
    data.type === 'PLAYBACK_ERROR' ||
    data.type === 'PLAYBACK_STOPPED'
  ) {
    handlePlaybackStatusMessage(data as PlaybackStatusMessage);
    return;
  }

  if (data.type === 'AD_BLOCKED') {
    recordAdBlocked(data as AdBlockedMessage);
    return;
  }

  if (data.type === 'AUDIO_STATE') {
    documentPlayingAudio = Boolean(data.playing);
    return;
  }

  if (data.type === 'UPDATE_ERROR') {
    installFailed = true;
    updateState = { ...updateState, downloading: false, progress: 0, error: data.error || 'Unknown error' };
    localStorage.removeItem(AUTO_UPDATE_TRIED_KEY); // nothing was installed, so auto-update may try again next start
    renderUpdatesModalContent(); // "Download & Install" is enabled again for a retry
    return;
  }

  if (data.type === 'UPDATE_STATUS') {
    installFailed = false;
    updateState = {
      ...updateState,
      checking: false,
      downloading: false,
      available: Boolean(data.available),
      currentVersion: data.currentVersion || updateState.currentVersion,
      latestVersion: data.latestVersion || updateState.latestVersion,
      releaseNotes: data.releaseNotes || '',
      downloadUrl: data.downloadUrl || '',
      error: data.error || null
    };
    renderUpdateIndicator();
    renderUpdatesModalContent();
    startupCheckReturned = true;
    maybeHandleStartupUpdate();
    return;
  }

  if (data.type === 'UPDATE_PROGRESS') {
    updateState.downloading = true;
    updateState.progress = Math.max(0, Math.min(100, Number(data.percent ?? 0)));
    const fillEl = document.getElementById('update-progress-fill') as HTMLElement | null;
    if (fillEl) fillEl.style.width = `${updateState.progress}%`;
    renderUpdatesModalContent();
    return;
  }

  if (data.type === 'STREAM_STATS') {
    if (bufferingLabel && !playerBuffering?.classList.contains('hidden')) {
      if (!playerBuffering?.classList.contains('timed-out')) {
        bufferingLabel.textContent = `${data.speed} • ${data.peers} peers • ${data.progress}%`;
      }
    }
    hudStats.textContent = `${data.speed} • ${data.peers} peers • ${data.progress}%`;
  }

  if (data.type === 'INIT_HUD') {
    clearPlaybackUiFallbackTimer();
    hudTitle.textContent = data.title || 'Playing';
    hudStats.textContent = data.stats || 'Streaming';
    isPlaying = true;
    btnPlayPause.textContent = '❚❚';
    showHudTemporarily();
  }

  if (data.type === 'TIME_UPDATE') {
    clearPlaybackUiFallbackTimer();
    const currentMs = Number(data.currentMs ?? 0);
    if (currentMs > 0 && currentMs !== lastNativeMs) {
      lastNativeMs = currentMs;
      lastAdvanceAt = performance.now();
      nativeStarted = true;
      setBuffering(false);
    }
    const totalMs = Number(data.totalMs ?? 0);
    const pct = totalMs > 0 ? (currentMs / totalMs) * 100 : 0;
    timelineProgress.style.width = `${pct}%`;
    timeDisplay.textContent = `${formatTime(currentMs)} / ${formatTime(totalMs)}`;

    if (currentMs > 1000) {
      handlePlayerProgressUpdate(
        currentMs / 1000,
        totalMs > 0 ? totalMs / 1000 : undefined
      );
    }
  }

  if (data.action === 'FULLSCREEN_STATE' || data.type === 'FULLSCREEN_STATE') {
    applyFullscreenState(Boolean(data.isFullscreen), {
      source: 'host',
      elementFullscreen:
        typeof data.containsFullScreenElement === 'boolean' ? data.containsFullScreenElement : undefined
    });
  }

  if (data.type === 'TRACKS_LOADED') {
    clearPlaybackUiFallbackTimer();
    audioSelect.innerHTML = (data.audioTracks || [])
      .map((t: any) => `<option value="${t.id}" ${t.id === data.currentAudio ? 'selected' : ''}>Audio: ${t.name}</option>`)
      .join('');

    subSelect.innerHTML = (data.subTracks || [])
      .map((t: any) => `<option value="${t.id}" ${t.id === data.currentSub ? 'selected' : ''}>Sub: ${t.name}</option>`)
      .join('');

    // Auto-pick the preferred subtitle language when this stream offers it (native player only;
    // embedded players have their own subtitle menus). No match leaves the player's choice alone.
    const preferredSubLanguage = pearlSettings.subtitleLanguage;
    if (preferredSubLanguage !== 'any') {
      const match = (data.subTracks || []).find((t: any) =>
        subtitleTrackMatchesLanguage(String(t?.name ?? ''), preferredSubLanguage)
      );
      if (match && match.id !== data.currentSub) {
        subSelect.value = String(match.id);
        sendToHost({ action: 'SET_SUB_TRACK', trackId: Number(match.id) });
      }
    }

    applyVolumeUI(true);
  }
});

document.getElementById('btn-test-stream')?.addEventListener('click', () => {
  const appleHost = ['devstreaming-cdn', 'apple', 'com'].join('.');
  const testUrl = 'https://' + [appleHost, 'videos', 'streaming', 'examples', 'img_bipbop_adv_example_fmp4', 'master.m3u8'].join('/');

  startPlayback(
    {
      id: 'test-1',
      title: 'Big Buck Bunny (Player Test)',
      category: 'movie',
      year: 2008,
      rating: '10.0',
      backdrop: '',
      poster: '',
      overview: '',
      streams: []
    },
    {
      id: 'ts-1',
      label: 'BigBuckBunny.1080p.mp4',
      quality: '1080p',
      size: '158 MB',
      seeders: 999,
      magnetOrURL: testUrl
    }
  );
});

function resolveEmbedSandboxForStream(stream: StreamingSource): string | false | undefined {
  // Vidrift and vidsrc.sh are never sandboxed, whatever the entry is called (a saved "VidRift" entry is not "Vidrift")
  // or whatever a saved entry says: Vidrift's docs say a sandboxed iframe cannot play and its player checks for one.
  // Every call site goes through here, so loading, restarting and starting an episode can never disagree.
  if (isVidriftStream(stream) || isVidsrcStream(stream)) return false;
  const sourceName = stream.label.split(' • ')[0]?.trim();
  if (!sourceName) return undefined;
  if (sourceName === VIDSRC_SOURCE_NAME) return false;
  // VidNest refuses to play in a sandboxed iframe, whatever a saved entry says.
  if (/^https:\/\/vidnest\.fun\//i.test(stream.magnetOrURL)) return false;
  const matched = getSavedSources().find((s: any) => s?.name === sourceName) as
    | { sandbox?: string | false }
    | undefined;
  return matched?.sandbox;
}

function applyEmbedIframeSandbox(
  iframe: HTMLIFrameElement,
  sandbox?: string | false
): void {
  // Only touch the attribute when it actually changes, so a re-configure during a fullscreen toggle is a no-op.
  if (typeof sandbox === 'string' && sandbox.trim().length > 0) {
    if (iframe.getAttribute('sandbox') !== sandbox.trim()) iframe.setAttribute('sandbox', sandbox.trim());
  } else if (iframe.hasAttribute('sandbox')) {
    iframe.removeAttribute('sandbox');
  }
}

// Embed permissions. VidRift (and most embeds) need fullscreen + autoplay; picture-in-picture and encrypted-media
// are kept so no player feature is lost.
const EMBED_IFRAME_ALLOW = 'autoplay; fullscreen; picture-in-picture; encrypted-media';

function configureEmbedIframe(
  iframe: HTMLIFrameElement,
  options: { sandbox?: string | false; isEmbedUrl: boolean }
): void {
  applyEmbedIframeSandbox(iframe, options.sandbox);

  if (options.isEmbedUrl) {
    iframe.referrerPolicy = 'strict-origin-when-cross-origin';
    if (iframe.getAttribute('allow') !== EMBED_IFRAME_ALLOW) iframe.setAttribute('allow', EMBED_IFRAME_ALLOW);
    if (!iframe.allowFullscreen) iframe.allowFullscreen = true; // legacy allowfullscreen attribute, alongside allow=fullscreen
  } else {
    iframe.removeAttribute('allow');
  }
}

// One line per app start in the host's embed-diag.log (%LocalAppData%\\Pearl), so a packaged build can be compared with
// a dev run. localStorage is per origin: the .exe is served from https://pearl.local, a dev run from 127.0.0.1:5173, so
// the two hold different saved sources. This reports the origin the embed sees as its parent and what is stored for
// Vidrift (a saved entry with a sandbox is what makes its player report a sandboxed iframe).
function reportEmbedEnvironment(): void {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem('pearl_sources') || '[]');
    const saved = (Array.isArray(raw) ? raw : []) as Array<{ name?: string; movieTemplate?: string; tvTemplate?: string; sandbox?: unknown }>;
    const vidrift = saved
      .filter((s) => /vidrift/i.test(`${s.name} ${s.movieTemplate} ${s.tvTemplate}`))
      .map((s) => `${s.name}:sandbox=${s.sandbox === undefined ? 'unset' : s.sandbox === false ? 'false' : 'SET'}`);
    sendToHost({
      action: 'EMBED_DIAG',
      message:
        `web origin=${location.origin} iframeReferrerPolicy=${embedIframe.referrerPolicy || '(default)'} ` +
        `savedVidrift=[${vidrift.join(', ')}] sandboxClearedThisStart=${wasVidriftSandboxCleared()}`
    });
  } catch {
    // Diagnostics only: never let them affect startup.
  }
}
reportEmbedEnvironment();

function openSourcesModal() {
  modalSession++;
  isUpdatesModalOpen = false;
  const render = () => {
    const list = getSavedSources();
    modalBody.innerHTML = `
      <div class="modal-body-inner" style="padding-top: 28px;">
        <button class="modal-close" id="close-modal-btn">✕</button>
        <h2 style="font-size: 1.4rem; margin-bottom: 6px;">Stream Sources</h2>
        <p style="color: var(--text-muted); font-size: 0.85rem; margin-bottom: 14px;">
          Use placeholders <code>{id}</code>, <code>{s}</code> (season), and <code>{e}</code> (episode).
        </p>
        <div style="display: flex; flex-direction: column; gap: 8px; margin-bottom: 16px;">
          <input id="src-name" placeholder="Source Name (e.g. Server 1)" class="hud-select" />
          <input id="src-movie" placeholder="Movie URL template (e.g. https://.../movie/{id})" class="hud-select" />
          <input id="src-tv" placeholder="TV URL template (e.g. https://.../tv/{id}/{s}/{e})" class="hud-select" />
          <button id="btn-add-src" class="btn-primary">Save Source</button>
        </div>
        <div class="stream-list">
          ${list
            .map(
              (s: any) => `
            <div class="stream-item" style="cursor: default;">
              <div>
                <div style="font-weight: 600;">${s.name}</div>
                <div style="font-size: 0.75rem; color: var(--text-muted);">${s.movieTemplate}</div>
              </div>
              <button class="hud-btn" data-del="${s.name}">Remove</button>
            </div>
          `
            )
            .join('')}
        </div>
      </div>
    `;

    document.getElementById('close-modal-btn')?.addEventListener('click', () => detailModal.close());
    document.getElementById('btn-add-src')?.addEventListener('click', () => {
      const name = (document.getElementById('src-name') as HTMLInputElement).value.trim();
      const movieTemplate = (document.getElementById('src-movie') as HTMLInputElement).value.trim();
      const tvTemplate = (document.getElementById('src-tv') as HTMLInputElement).value.trim();
      if (!name || !movieTemplate) return;
      saveSource({ name, movieTemplate, tvTemplate: tvTemplate || movieTemplate });
      render();
    });

    document.querySelectorAll('[data-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        deleteSource((btn as HTMLElement).dataset.del!);
        render();
      });
    });
  };

  render();
  detailModal.showModal();
}

document.getElementById('btn-clear-search')?.addEventListener('click', () => {
  if (!searchInputEl) return;
  searchInputEl.value = '';
  searchQuery = '';
  clearTimeout(searchDebounce);
  refreshCatalogView();
  searchInputEl.focus();
});

const btnFullscreen = document.getElementById('btn-fullscreen')!;
// The bottom bar is hidden for embeds, so the top bar has its own button that runs the same handler.
document.getElementById('btn-hud-fullscreen')!.addEventListener('click', () => btnFullscreen.click());
let isFullscreen = false;
let enteredAutoFullscreen = false; // true while the current fullscreen came from the Auto fullscreen setting

function toggleFullscreen() {
  sendToHost({ action: 'TOGGLE_FULLSCREEN' });
}

const isDesktopHost = (): boolean => Boolean((window as any).chrome?.webview);

function exitDocumentFullscreenSafely(): void {
  try {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
  } catch {
    // Nothing fullscreen, or the document is going away: nothing to exit.
  }
}

/**
 * Fullscreen with an explicit target. The host (or the browser) ends up in `on` whatever this page last believed,
 * unlike toggleFullscreen(), which flips whatever state the host really has and so can do the opposite of what an
 * embed asked for when this page's isFullscreen is stale.
 */
function setFullscreen(on: boolean): void {
  if (isDesktopHost()) {
    sendToHost({ action: 'SET_FULLSCREEN', on });
  } else if (on) {
    void document.documentElement.requestFullscreen?.().catch(() => {}); // runs inside the click's handler
  } else {
    exitDocumentFullscreenSafely();
  }
}

/** Asks the host for the real window / element fullscreen state; it answers with FULLSCREEN_STATE. */
function requestHostFullscreenState(): void {
  if (isDesktopHost()) sendToHost({ action: 'GET_FULLSCREEN_STATE' });
}

/**
 * Teardown that can never throw or leave an embed stuck fullscreen: Escape, closing a page or dialog, switching source
 * and changing episode all end here. `leaveApp` also leaves the app window's fullscreen (Escape, closing a Vidrift
 * player); without it only an element fullscreen of the embed itself is ended, so an episode / source change keeps the
 * window fullscreen.
 */
function releaseEmbedFullscreen(reason: string, options: { leaveApp: boolean }): void {
  try {
    exitDocumentFullscreenSafely();
    if (options.leaveApp && (isFullscreen || lastHostElementFullscreen)) setFullscreen(false);
    sendFullscreenStateToVidrift(options.leaveApp ? false : isFullscreen);
  } catch (err) {
    console.warn('[Pearl] fullscreen release failed:', reason, err);
  }
  logFullscreen(`release:${reason}`, { leaveApp: options.leaveApp });
}

// --- Fullscreen diagnostics ---------------------------------------------------------------------------------------
// Verify repeat toggles with:  localStorage.setItem('pearl_debug_fullscreen', '1')  and reload. (Host side:
// PEARL_DEBUG_FULLSCREEN=1 logs core.ContainsFullScreenElement; it is also sent here as `containsFullScreenElement`.)
function isFullscreenDebug(): boolean {
  try {
    return localStorage.getItem('pearl_debug_fullscreen') === '1';
  } catch {
    return false;
  }
}

function describeElement(el: Element | null | undefined): string {
  return el ? `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}` : 'none';
}

function logFullscreen(source: string, extra: Record<string, unknown> = {}): void {
  if (!isFullscreenDebug()) return;
  console.log('[Pearl][fullscreen]', source, {
    isFullscreen,
    hostContainsFullScreenElement: lastHostElementFullscreen,
    fullscreenElement: describeElement(document.fullscreenElement),
    activeElement: describeElement(document.activeElement),
    embedFullscreen: embedFullscreenActive,
    ...extra
  });
}

// While an iframe embed is fullscreen, nothing of Pearl's (HUD, buttons, click catchers) may sit over it and swallow
// its clicks. The class drives CSS (`body.embed-fullscreen #player-overlay ...`); removing it re-enables everything.
function syncEmbedFullscreenUi(fullscreen: boolean = isFullscreen || Boolean(document.fullscreenElement)): void {
  // Auto fullscreen only enlarges Pearl's window, so its bar (Back, Episodes) has to stay clickable. The lock still
  // applies when the embed puts itself in fullscreen.
  const autoOnly = enteredAutoFullscreen && !lastHostElementFullscreen && !document.fullscreenElement;
  const on = fullscreen && !autoOnly && playerMode === 'iframe' && document.body.classList.contains('iframe-mode');
  if (on === embedFullscreenActive && document.body.classList.contains('embed-fullscreen') === on) return;
  embedFullscreenActive = on;
  document.body.classList.toggle('embed-fullscreen', on);
}

// After leaving fullscreen: drop focus that is stuck on a now-hidden control, then give it to the embed (or the page).
function releaseFullscreenFocus(reason: string): void {
  (document.activeElement as HTMLElement | null)?.blur?.();
  window.requestAnimationFrame(() => {
    if (detailModal.open) return; // a dialog owns focus
    const embedShown =
      playerMode === 'iframe' &&
      document.body.classList.contains('iframe-mode') &&
      embedIframe.style.display !== 'none';
    if (embedShown) {
      embedIframe.focus({ preventScroll: true });
      try {
        embedIframe.contentWindow?.focus(); // cross-origin: allowed, best effort
      } catch {
        // ignore
      }
    } else {
      window.focus();
    }
    logFullscreen(`focus-restored:${reason}`);
  });
}

// Single place where a confirmed fullscreen change lands (host FULLSCREEN_STATE or browser fullscreenchange):
// updates the button, flags <body> so the player container can fill the viewport, and tells the Vidrift iframe.
function applyFullscreenState(
  on: boolean,
  meta: { source?: string; elementFullscreen?: boolean } = {}
): void {
  const wasOn = isFullscreen;
  const wasElement = lastHostElementFullscreen;
  isFullscreen = on;
  fullscreenPendingTarget = null;
  if (wasOn && !on) enteredAutoFullscreen = false;
  if (typeof meta.elementFullscreen === 'boolean') lastHostElementFullscreen = meta.elementFullscreen;

  // The host is the authority for the window: when it says "not fullscreen", an element fullscreen that is still
  // lingering in the document is stuck and is ended here.
  if (!on && isDesktopHost()) exitDocumentFullscreenSafely();

  document.body.classList.toggle('app-fullscreen', on);
  btnFullscreen.textContent = on ? '🗗' : '⛶';
  btnFullscreen.title = on ? 'Exit Fullscreen (Esc)' : 'Fullscreen (F)';
  syncHudWithFullscreen(); // also refreshes body.embed-fullscreen
  sendFullscreenStateToVidrift();

  // Left fullscreen, or just the embed's own fullscreen ended inside an app that stays fullscreen.
  const exited = (wasOn && !on) || (wasElement && meta.elementFullscreen === false);
  if (exited) releaseFullscreenFocus(meta.source ?? 'state');
  logFullscreen(`applyFullscreenState(${on}) from ${meta.source ?? 'unknown'}`, { wasOn, exited });
}

btnFullscreen?.addEventListener('click', toggleFullscreen);

window.addEventListener('keydown', (e) => {
  // Escape leaves fullscreen with an explicit exit (never a toggle, so a stale flag cannot turn it into "enter"), and
  // works while paused too.
  if (e.key === 'Escape' && (isFullscreen || lastHostElementFullscreen || document.fullscreenElement)) {
    releaseEmbedFullscreen('escape', { leaveApp: true });
    return;
  }
  if (!isPlaying) return;
  if (e.key.toLowerCase() === 'f') toggleFullscreen();
});

const btnMute = document.getElementById('btn-mute') as HTMLButtonElement | null;
const volumeSlider = document.getElementById('volume-slider') as HTMLInputElement | null;

let currentVolume = Math.min(100, Math.max(0, Number(localStorage.getItem('pearl_volume') ?? 100)));
let isMuted = localStorage.getItem('pearl_muted') === 'true';
let volumeBeforeMute = currentVolume > 0 ? currentVolume : 100;

function applyVolumeUI(send = true) {
  const effectiveVol = isMuted ? 0 : currentVolume;
  if (volumeSlider) volumeSlider.value = String(effectiveVol);
  if (btnMute) {
    btnMute.textContent = effectiveVol === 0 ? '🔇' : effectiveVol < 50 ? '🔉' : '🔊';
    btnMute.title = effectiveVol === 0 ? 'Unmute (M)' : 'Mute (M)';
  }
  localStorage.setItem('pearl_volume', String(currentVolume));
  localStorage.setItem('pearl_muted', String(isMuted));

  if (send) {
    sendToHost({ action: 'SET_VOLUME', volume: effectiveVol });
  }
}

volumeSlider?.addEventListener('input', () => {
  const val = Number(volumeSlider.value);
  currentVolume = val;
  isMuted = val === 0;
  if (val > 0) volumeBeforeMute = val;
  applyVolumeUI(true);
});

btnMute?.addEventListener('click', () => {
  if (isMuted || currentVolume === 0) {
    isMuted = false;
    currentVolume = volumeBeforeMute > 0 ? volumeBeforeMute : 100;
  } else {
    volumeBeforeMute = currentVolume;
    isMuted = true;
  }
  applyVolumeUI(true);
});

applyVolumeUI(false);
renderUpdateIndicator();

const playerBuffering = document.getElementById('player-buffering');
const bufferingLabel = document.getElementById('buffering-label');

// Native / torrent waiting card: connecting (nothing has played yet), buffering (playback stopped advancing) or timed out.
const WAIT_TIMEOUT_MS = 30000;
let nativeStarted = false;
let lastNativeMs = -1;
let lastAdvanceAt = 0;
let waitingSince = 0; // 0 = not waiting
let lastPlayPayload: Record<string, unknown> | null = null;

function setBuffering(active: boolean, text = 'Buffering stream...', failure = '') {
  if (!playerBuffering) return;
  if (active && !waitingSince) waitingSince = performance.now();
  if (!active) waitingSince = 0;
  if (bufferingLabel) bufferingLabel.textContent = text;
  const heading = document.getElementById('buffering-heading')!;
  heading.textContent = failure || (nativeStarted ? 'Buffering' : 'Connecting to stream');
  playerBuffering.classList.toggle('timed-out', failure !== '');
  playerBuffering.classList.toggle('hidden', !active);
  document.getElementById('wait-actions')!.hidden = failure === '';
  document.getElementById('wait-keep')!.hidden = failure !== 'Stream timed out';
  playerOverlay.classList.toggle('is-waiting', active); // the card stays up even after the controls auto-hide
}

/** A new load: forget the last stream's progress and show the connecting card. */
function startNativeWait(text: string): void {
  nativeStarted = false;
  lastNativeMs = -1;
  waitingSince = 0;
  setBuffering(true, text);
}

// The host only reports time while LibVLC plays, so a stall shows up as time that stops advancing.
window.setInterval(() => {
  if (!document.body.classList.contains('playing-mode') || document.body.classList.contains('iframe-mode')) return;
  if (playerBuffering?.classList.contains('timed-out')) return;
  const now = performance.now();
  if (waitingSince) {
    if (now - waitingSince > WAIT_TIMEOUT_MS) {
      setBuffering(true, 'No data is arriving. Try again or pick a different source.', 'Stream timed out');
    }
  } else if (nativeStarted && btnPlayPause.textContent !== '▶' && now - lastAdvanceAt > 1500) {
    setBuffering(true, 'Waiting for more data…');
  }
}, 500);

document.getElementById('wait-keep')!.addEventListener('click', () => {
  waitingSince = 0;
  setBuffering(true, 'Still trying…');
});
document.getElementById('wait-retry')!.addEventListener('click', () => {
  if (!lastPlayPayload) return;
  const resumeMs = lastNativeMs > 0 ? lastNativeMs : lastPlayPayload.resumeMs;
  activePlaybackGeneration += 1;
  startNativeWait('Reconnecting…');
  btnPlayPause.textContent = '❚❚';
  sendToHost({ ...lastPlayPayload, resumeMs });
});
document.getElementById('wait-source')!.addEventListener('click', () => {
  const episodes = document.getElementById('btn-return-episodes')!;
  (episodes.style.display === 'none' ? document.getElementById('btn-back')! : episodes).click();
});

const VPN_NOTICE_SESSION_KEY = 'pearl_vpn_notice_shown_session';
const VPN_NOTICE_DISMISSED_FOREVER_KEY = 'pearl_vpn_notice_do_not_show';

function showVpnNoticeIfNeeded() {
  if (isHudWindow) return;
  if (localStorage.getItem(VPN_NOTICE_DISMISSED_FOREVER_KEY) === 'true') return;
  if (sessionStorage.getItem(VPN_NOTICE_SESSION_KEY) === 'true') return;
  if (detailModal.open) return;

  sessionStorage.setItem(VPN_NOTICE_SESSION_KEY, 'true');
  modalSession++;
  isUpdatesModalOpen = false;

  modalBody.innerHTML = `
    <div class="modal-body-inner" style="padding-top: 28px;">
      <button class="modal-close" id="close-modal-btn">✕</button>
      <h2 style="font-size: 1.35rem; margin-bottom: 8px;">VPN Notice</h2>
      <p style="color: var(--text-muted); font-size: 0.92rem; line-height: 1.55; margin-bottom: 20px;">
        Using a VPN can restrict peer-to-peer (P2P) connections and leave you with few or no available streams.
        For best results, it is recommended to turn off your VPN while using Pearl.
      </p>
      <div style="display: flex; justify-content: flex-end; align-items: center; gap: 10px; flex-wrap: wrap;">
        <button
          type="button"
          id="btn-dont-show-vpn-notice"
          style="background: rgba(255, 255, 255, 0.06); color: var(--text-muted); border: 1px solid rgba(255, 255, 255, 0.14); border-radius: 8px; padding: 9px 14px; font-size: 0.88rem; cursor: pointer;"
        >Do Not Show Again</button>
        <button type="button" class="btn-primary" id="btn-dismiss-vpn-notice">Got It</button>
      </div>
    </div>
  `;

  const closeVpnModal = () => detailModal.close();
  const dismissForever = () => {
    localStorage.setItem(VPN_NOTICE_DISMISSED_FOREVER_KEY, 'true');
    detailModal.close();
  };

  document.getElementById('close-modal-btn')?.addEventListener('click', closeVpnModal);
  document.getElementById('btn-dismiss-vpn-notice')?.addEventListener('click', closeVpnModal);
  document.getElementById('btn-dont-show-vpn-notice')?.addEventListener('click', dismissForever);

  detailModal.showModal();
}

// Fetches the trending lists, keeps whatever succeeded in memory, and rewrites the saved cache.
// Used by init() and by Settings > "Clear cache & reload". Returns true if any list was updated.
async function loadTrendingCatalogs(): Promise<boolean> {
  const [moviesRes, animeRes, tvRes] = await Promise.allSettled([
    fetchTrendingMovies(),
    fetchTrendingAnime(),
    fetchTrendingTV(),
  ]);

  let updatedAny = false;

  if (moviesRes.status === 'fulfilled' && moviesRes.value.length > 0) {
    moviesCache = moviesRes.value;
    updatedAny = true;
  }
  if (animeRes.status === 'fulfilled' && animeRes.value.length > 0) {
    animeCache = animeRes.value;
    updatedAny = true;
  }
  if (tvRes.status === 'fulfilled' && tvRes.value.length > 0) {
    tvCache = tvRes.value;
    updatedAny = true;
  }

  if (updatedAny) {
    writeCatalogCache({
      movies: moviesCache,
      anime: animeCache,
      tv: tvCache,
    });
  }

  return updatedAny;
}

// Placeholder shown while the first catalogs load. Uses the real grid markup (`.carousel-section.grid-mode` >
// `.carousel-row`), so it has exactly the columns and gaps of the catalog it stands in for. Cards are the size of a real
// poster card, with the title / year bars where the real overlay text sits, so nothing shifts when content arrives.
// `--skeleton-index` staggers the pulse into a wave down the page (see the .skeleton-* rules in style.css).
function renderCatalogSkeletonGrid(count = 12): string {
  const cards = Array.from(
    { length: count },
    (_, i) =>
      `<div class="skeleton-card" style="--skeleton-index:${i}" aria-hidden="true">` +
      `<div class="skeleton-poster"></div>` +
      `<div class="skeleton-lines"><span class="skeleton-line skeleton-line-title"></span><span class="skeleton-line skeleton-line-meta"></span></div>` +
      `</div>`
  ).join('');
  return (
    `<section class="carousel-section grid-mode skeleton-grid" role="status" aria-busy="true" aria-label="Loading catalog">` +
    `<div class="skeleton-heading" style="--skeleton-index:0" aria-hidden="true"></div>` +
    `<div class="carousel-row">${cards}</div>` +
    `</section>`
  );
}

// Design preview for the loading skeleton, which is normally on screen for a split second. Open the UI with
// `?skeleton=1` (6 s) or `?skeleton=<milliseconds>`, or set localStorage `pearl_debug_skeleton` to `1`: the skeleton is
// held that long on startup, then the app loads as usual.
function skeletonPreviewMs(): number {
  const q = new URLSearchParams(window.location.search).get('skeleton');
  if (q) {
    const n = Number(q);
    return Number.isFinite(n) && n > 1 ? Math.min(n, 60000) : 6000;
  }
  try {
    return localStorage.getItem('pearl_debug_skeleton') === '1' ? 6000 : 0;
  } catch {
    return 0;
  }
}

async function init() {
  syncAdShieldToHost(); // the host starts with the shield off until it hears the saved setting
  sendToHost({ action: 'CHECK_UPDATE' });

  const previewMs = skeletonPreviewMs();
  if (previewMs > 0) {
    carouselsContainer.innerHTML = renderCatalogSkeletonGrid();
    await new Promise<void>((resolve) => window.setTimeout(resolve, previewMs));
  }

  const cached = readCatalogCache();
  const hasCache = Boolean(cached);

  if (cached) {
    moviesCache = cached.movies;
    animeCache = cached.anime;
    tvCache = cached.tv;
    refreshCatalogView();
  } else {
    carouselsContainer.innerHTML = renderCatalogSkeletonGrid();
  }

  const updatedAny = await loadTrendingCatalogs();

  if (!hasCache || updatedAny) {
    refreshCatalogView();
  }

  showVpnNoticeIfNeeded();
  startupNoticesShown = true;
  maybeHandleStartupUpdate();
}

const isHudWindow = new URLSearchParams(window.location.search).get('hud') === '1';
if (isHudWindow) {
  document.body.classList.add('playing-mode');
  playerOverlay.classList.remove('hidden');
}

removeStartMarkHistory(); // before anything reads history
initTranslations(pearlSettings.language);
initUiAudio(
  () => pearlSettings.uiSounds,
  () => pearlSettings.soundStyle
);
init();

// Once per launch: a page reload (such as a language change) must not undo the person leaving fullscreen.
if (!isHudWindow && !sessionStorage.getItem('pearl_started')) {
  sessionStorage.setItem('pearl_started', '1');
  if (pearlSettings.autoFullscreenOnStart) {
    setFullscreen(true);
    requestHostFullscreenState();
  }
}

// The tab track scrolls sideways in a narrow window and its scrollbar is hidden, so let the mouse wheel move it.
document.getElementById('category-tabs')?.addEventListener('wheel', (e) => {
  const tabs = e.currentTarget as HTMLElement;
  if (tabs.scrollWidth <= tabs.clientWidth || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
  tabs.scrollLeft += e.deltaY;
  e.preventDefault();
}, { passive: false });

// The PEARL wordmark goes back to Home. It drops any search first, or Home would still be showing the results.
function goHomeFromBrand(): void {
  searchQuery = '';
  if (searchInputEl) searchInputEl.value = '';
  document.querySelector<HTMLElement>('#category-tabs .tab[data-category="home"]')?.click();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

const brandHome = document.getElementById('brand-home');
brandHome?.addEventListener('click', goHomeFromBrand);
brandHome?.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  e.preventDefault(); // Space would otherwise scroll the page
  goHomeFromBrand();
});