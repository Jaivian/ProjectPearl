import { type MediaItem } from './data';
import { isAdultItem, rememberAdultItems } from './adultFilter';

export const FAVORITES_STORAGE_KEY = 'pearl_favorites';
export const WATCH_HISTORY_STORAGE_KEY = 'pearl_watch_history';

export interface WatchedEpisodeProgress {
  season: number;
  episode: number;
  title?: string;
  secondsWatched: number;
  durationSeconds?: number;
  /** Set when the player reported the episode finished. Resume points are ignored for completed episodes. */
  completed?: boolean;
  updatedAt: number;
}

export interface WatchHistoryEntry {
  item: MediaItem;
  lastWatchedAt: number;
  lastSeason: number;
  lastEpisode: number;
  lastSecondsWatched: number;
  episodes: Record<string, WatchedEpisodeProgress>;
}

function safeReadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

// Set by eraseAllLocalData so the 'pagehide' savers cannot write anything back before the page reloads.
let erased = false;

export function eraseAllLocalData(): void {
  erased = true;
  localStorage.clear();
  sessionStorage.clear();
}

export function clearFavorites(): void {
  localStorage.removeItem(FAVORITES_STORAGE_KEY);
}

function safeWriteJson<T>(key: string, value: T): void {
  if (erased) return;
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota or serialization errors
  }
}

export function episodeProgressKey(season: number, episode: number): string {
  return `${Math.max(1, Number(season) || 1)}:${Math.max(1, Number(episode) || 1)}`;
}

export function getFavorites(): MediaItem[] {
  const list = safeReadJson<MediaItem[]>(FAVORITES_STORAGE_KEY, []);
  return Array.isArray(list) ? list : [];
}

export function isFavorite(itemId: string): boolean {
  if (!itemId) return false;
  return getFavorites().some((item) => item.id === itemId);
}

export function toggleFavorite(item: MediaItem): boolean {
  if (!item || !item.id) return false;
  const current = getFavorites();
  const exists = current.some((entry) => entry.id === item.id);
  const cleanItem: MediaItem = {
    ...item,
    streams: [],
    // Saved with the flag, so the title can still be hidden while 18+ is off, offline or before any metadata refetch.
    ...(isAdultItem(item) ? { isAdult: true } : {})
  };
  rememberAdultItems([cleanItem]);
  const next = exists
    ? current.filter((entry) => entry.id !== item.id)
    : [cleanItem, ...current];
  safeWriteJson(FAVORITES_STORAGE_KEY, next);
  return !exists;
}

export function getWatchHistoryMap(): Record<string, WatchHistoryEntry> {
  const map = safeReadJson<Record<string, WatchHistoryEntry>>(WATCH_HISTORY_STORAGE_KEY, {});
  return map && typeof map === 'object' ? map : {};
}

export function hasWatchedEpisodes(entry: WatchHistoryEntry | undefined): boolean {
  if (!entry || !entry.item || !entry.episodes) return false;
  return Object.values(entry.episodes).some((ep) => (ep?.secondsWatched ?? 0) > 0);
}

const START_MARK_CLEANUP_KEY = 'pearl_history_start_mark_cleanup_v1';

/**
 * Runs once. Older versions saved a 2s "started" mark as soon as a stream was opened, so streams that never played
 * stayed in history. Removes those marks; anything with more progress, or marked completed, is kept.
 */
export function removeStartMarkHistory(): void {
  if (localStorage.getItem(START_MARK_CLEANUP_KEY)) return;

  const map = getWatchHistoryMap();
  let changed = false;
  for (const [id, entry] of Object.entries(map)) {
    const all = Object.entries(entry?.episodes ?? {});
    const kept = all.filter(([, ep]) => ep?.completed === true || (ep?.secondsWatched ?? 0) > 2);
    if (kept.length === all.length) continue;
    changed = true;

    if (kept.length === 0) {
      delete map[id];
      continue;
    }
    // Point the entry back at the most recent episode that was really played.
    const latest = kept.map(([, ep]) => ep).sort((x, y) => (y.updatedAt ?? 0) - (x.updatedAt ?? 0))[0];
    map[id] = {
      ...entry,
      episodes: Object.fromEntries(kept),
      lastSeason: latest.season,
      lastEpisode: latest.episode,
      lastWatchedAt: latest.updatedAt ?? entry.lastWatchedAt
    };
  }

  if (changed) safeWriteJson(WATCH_HISTORY_STORAGE_KEY, map);
  try {
    localStorage.setItem(START_MARK_CLEANUP_KEY, '1');
  } catch {
    // Storage full: the cleanup simply runs again next start.
  }
}

export function getWatchHistorySorted(): WatchHistoryEntry[] {
  const map = getWatchHistoryMap();
  return Object.values(map)
    .filter((entry) => hasWatchedEpisodes(entry))
    .sort((a, b) => (b.lastWatchedAt ?? 0) - (a.lastWatchedAt ?? 0));
}

export function getWatchHistoryEntry(itemId: string): WatchHistoryEntry | undefined {
  if (!itemId) return undefined;
  const entry = getWatchHistoryMap()[itemId];
  return hasWatchedEpisodes(entry) ? entry : undefined;
}

/** A player that is (re)starting reports ~0-2s; those ticks must never overwrite real progress. */
const RESET_TICK_SECONDS = 2;

export function recordWatchProgress(
  item: MediaItem,
  season: number,
  episode: number,
  secondsWatched: number,
  durationSeconds?: number,
  episodeTitle?: string,
  /** allowReset: explicit restart, so progress may move backwards (and clears `completed`).
   *  completed: the player reported the episode finished. */
  options?: { allowReset?: boolean; completed?: boolean }
): void {
  if (!item || !item.id || !(secondsWatched > 0)) return;

  const safeSeason = Math.max(1, Number(season) || 1);
  const safeEpisode = Math.max(1, Number(episode) || 1);
  const key = episodeProgressKey(safeSeason, safeEpisode);
  const now = Date.now();

  const map = getWatchHistoryMap();
  const existing = map[item.id];
  const episodes: Record<string, WatchedEpisodeProgress> = {
    ...(existing?.episodes ?? {})
  };

  const prevEp = episodes[key];
  const prevSeconds = prevEp?.secondsWatched ?? 0;
  const allowReset = options?.allowReset === true;
  const completed = options?.completed === true || (!allowReset && prevEp?.completed === true);

  // Ignore near-zero reset ticks when real progress is already saved.
  if (!allowReset && secondsWatched <= RESET_TICK_SECONDS && prevSeconds > RESET_TICK_SECONDS) return;

  // Progress only moves forward, unless this is an explicit restart.
  const nextSeconds = allowReset ? secondsWatched : Math.max(prevSeconds, secondsWatched);

  episodes[key] = {
    season: safeSeason,
    episode: safeEpisode,
    title: episodeTitle ?? prevEp?.title,
    secondsWatched: nextSeconds,
    durationSeconds:
      typeof durationSeconds === 'number' && durationSeconds > 0
        ? durationSeconds
        : prevEp?.durationSeconds,
    ...(completed ? { completed: true } : {}),
    updatedAt: now
  };

  const hasAnyWatched = Object.values(episodes).some((ep) => (ep?.secondsWatched ?? 0) > 0);
  if (!hasAnyWatched) {
    if (map[item.id]) {
      delete map[item.id];
      safeWriteJson(WATCH_HISTORY_STORAGE_KEY, map);
    }
    return;
  }

  const cleanItem: MediaItem = {
    ...item,
    streams: [],
    // Keep the 18+ flag, and never lose one that was already saved when a later play passes an item without it.
    ...(isAdultItem(item) || isAdultItem(existing?.item) ? { isAdult: true } : {})
  };

  rememberAdultItems([cleanItem]);
  map[item.id] = {
    item: cleanItem,
    lastWatchedAt: now,
    lastSeason: safeSeason,
    lastEpisode: safeEpisode,
    lastSecondsWatched: nextSeconds,
    episodes
  };

  safeWriteJson(WATCH_HISTORY_STORAGE_KEY, map);
}

/** A saved position of this many seconds or less is "just started", not worth resuming. */
export const RESUME_MIN_SECONDS = 10;
/** At or past this fraction of a known duration the title counts as finished, so a replay starts from 0. */
export const RESUME_FINISHED_FRACTION = 0.95;

/**
 * Where playback of a title should resume, in whole seconds, or 0 to start from the beginning: nothing saved, 10s or
 * less in, or already finished (flagged completed, or at >= 95% of a known duration). Reads the same per-episode
 * record recordWatchProgress writes, so movies use season = episode = 1.
 */
export function getResumePositionSeconds(itemId: string, season = 1, episode = 1): number {
  const ep = getWatchHistoryEntry(itemId)?.episodes?.[episodeProgressKey(season, episode)];
  if (!ep || ep.completed) return 0;
  const seconds = Math.floor(Number(ep.secondsWatched) || 0);
  if (seconds <= RESUME_MIN_SECONDS) return 0;
  const duration = Number(ep.durationSeconds) || 0;
  if (duration > 0 && seconds >= duration * RESUME_FINISHED_FRACTION) return 0;
  return seconds;
}

export function formatWatchDuration(seconds: number): string {
  const sec = Math.max(0, Math.floor(seconds));
  const hrs = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const rem = sec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(rem)}` : `${pad(mins)}:${pad(rem)}`;
}

// ---------------------------------------------------------------------------------------------------------------
// Watched episodes
// ---------------------------------------------------------------------------------------------------------------

export const WATCHED_EPISODES_STORAGE_KEY = 'pearl_watched_episodes_v1';

/** An episode counts as watched once no more than this many seconds of it remain (roughly when the credits roll). */
export const EPISODE_WATCHED_REMAINING_SECONDS = 30;

/** `${mediaType}:${mediaId}:S${season}:E${episode}`, e.g. `tv:tmdb-tv-1399:S1:E3`. */
export function episodeWatchedKey(mediaType: string, mediaId: string, season: number, episode: number): string {
  const s = Math.max(1, Number(season) || 1);
  const e = Math.max(1, Number(episode) || 1);
  return `${mediaType}:${mediaId}:S${s}:E${e}`;
}

// Explicit choices only: true = marked watched (by the player or the user), false = the user un-marked it. An episode
// with no entry falls back to the `completed` flag the watch history already stores, so earlier completions show up
// without a migration.
function readWatchedChoices(): Record<string, boolean> {
  const raw = safeReadJson<unknown>(WATCHED_EPISODES_STORAGE_KEY, {});
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, boolean>) : {};
}

export function isEpisodeWatched(mediaType: string, mediaId: string, season: number, episode: number): boolean {
  if (!mediaId) return false;
  const choice = readWatchedChoices()[episodeWatchedKey(mediaType, mediaId, season, episode)];
  if (typeof choice === 'boolean') return choice;
  return getWatchHistoryMap()[mediaId]?.episodes?.[episodeProgressKey(season, episode)]?.completed === true;
}

export function setEpisodeWatched(
  mediaType: string,
  mediaId: string,
  season: number,
  episode: number,
  watched: boolean
): void {
  if (!mediaId) return;
  const key = episodeWatchedKey(mediaType, mediaId, season, episode);
  const choices = readWatchedChoices();
  if (choices[key] === watched) return;
  choices[key] = watched;
  safeWriteJson(WATCHED_EPISODES_STORAGE_KEY, choices);
}

export function markEpisodeWatched(mediaType: string, mediaId: string, season: number, episode: number): void {
  setEpisodeWatched(mediaType, mediaId, season, episode, true);
}

/** Flips the episode and returns its new state (as actually stored, so a failed write reads back unchanged). */
export function toggleEpisodeWatched(mediaType: string, mediaId: string, season: number, episode: number): boolean {
  setEpisodeWatched(mediaType, mediaId, season, episode, !isEpisodeWatched(mediaType, mediaId, season, episode));
  return isEpisodeWatched(mediaType, mediaId, season, episode);
}

// ---------------------------------------------------------------------------------------------------------------
// Last stream source used (so a card click / Play can reuse it)
// ---------------------------------------------------------------------------------------------------------------

export const LAST_SOURCE_STORAGE_KEY = 'pearl_last_source_v1';
const LAST_SOURCE_GLOBAL_KEY = '*';
const LAST_SOURCE_MAX_ENTRIES = 100;

export interface LastSource {
  /** Source name without the " • Embed" style suffix, e.g. "Vidrift", "VidSrc.sh". */
  provider: string;
  kind: 'embed' | 'http' | 'torrent';
}

interface StoredLastSource extends LastSource {
  at: number;
}

function readLastSources(): Record<string, StoredLastSource> {
  const raw = safeReadJson<unknown>(LAST_SOURCE_STORAGE_KEY, {});
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, StoredLastSource>) : {};
}

function isLastSource(v: unknown): v is StoredLastSource {
  const s = v as Partial<StoredLastSource> | null;
  return (
    !!s &&
    typeof s.provider === 'string' &&
    (s.kind === 'embed' || s.kind === 'http' || s.kind === 'torrent')
  );
}

/** The source last played for this title, else the one last played for anything. */
export function getLastSource(mediaId: string): LastSource | null {
  const all = readLastSources();
  const hit = all[mediaId] ?? all[LAST_SOURCE_GLOBAL_KEY];
  return isLastSource(hit) ? { provider: hit.provider, kind: hit.kind } : null;
}

export function rememberLastSource(mediaId: string, source: LastSource): void {
  if (!mediaId || !source.provider) return;
  const all = readLastSources();
  const entry: StoredLastSource = { provider: source.provider, kind: source.kind, at: Date.now() };
  all[mediaId] = entry;
  all[LAST_SOURCE_GLOBAL_KEY] = entry;

  const keys = Object.keys(all).filter((k) => k !== LAST_SOURCE_GLOBAL_KEY);
  if (keys.length > LAST_SOURCE_MAX_ENTRIES) {
    keys
      .sort((a, b) => (all[a]?.at ?? 0) - (all[b]?.at ?? 0))
      .slice(0, keys.length - LAST_SOURCE_MAX_ENTRIES)
      .forEach((k) => delete all[k]);
  }
  safeWriteJson(LAST_SOURCE_STORAGE_KEY, all);
}

export function clearWatchHistory(): void {
  localStorage.removeItem(WATCH_HISTORY_STORAGE_KEY);
  // The watched marks are part of the history: leaving them would show green checks for episodes that are gone.
  try {
    localStorage.removeItem(WATCHED_EPISODES_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

// ---------------------------------------------------------------------------------------------------------------
// 18+ content toggle
// ---------------------------------------------------------------------------------------------------------------

export const ADULT_CONTENT_STORAGE_KEY = 'pearl_show_adult_content';

/** Persists the "Include 18+ Content" choice ('true' / 'false'). Returns false when it could not be written. */
export function setAdultEnabled(enabled: boolean): boolean {
  try {
    localStorage.setItem(ADULT_CONTENT_STORAGE_KEY, enabled ? 'true' : 'false');
    return localStorage.getItem(ADULT_CONTENT_STORAGE_KEY) === (enabled ? 'true' : 'false');
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Ad & Tracker Shield (web/embed playback only)
// ---------------------------------------------------------------------------------------------------------------

export const AD_SHIELD_ENABLED_KEY = 'pearl_ad_shield_enabled';
export const AD_SHIELD_TOTAL_BLOCKED_KEY = 'pearl_ad_shield_total_blocked';

/** The shield is on unless the user explicitly turned it off. */
export function isAdShieldEnabled(): boolean {
  try {
    return localStorage.getItem(AD_SHIELD_ENABLED_KEY) !== 'false';
  } catch {
    return true;
  }
}

export function setAdShieldEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(AD_SHIELD_ENABLED_KEY, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage errors: the in-memory choice is still pushed to the host by the caller.
  }
}

function readStoredBlockedTotal(): number {
  try {
    const n = Number(localStorage.getItem(AD_SHIELD_TOTAL_BLOCKED_KEY));
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  } catch {
    return 0;
  }
}

// Blocked hits can arrive in bursts, so the running total lives in memory and is written back debounced.
let blockedTotalCache: number | null = null;
let blockedTotalFlushTimer: number | undefined;

/** Cumulative number of ads, trackers and popups blocked across all sessions (`totalBlockedCount`). */
export function getTotalBlockedCount(): number {
  if (blockedTotalCache === null) blockedTotalCache = readStoredBlockedTotal();
  return blockedTotalCache;
}

export function flushTotalBlockedCount(): void {
  if (blockedTotalFlushTimer !== undefined) {
    window.clearTimeout(blockedTotalFlushTimer);
    blockedTotalFlushTimer = undefined;
  }
  if (erased || blockedTotalCache === null) return;
  try {
    localStorage.setItem(AD_SHIELD_TOTAL_BLOCKED_KEY, String(blockedTotalCache));
  } catch {
    // Ignore storage quota errors
  }
}

export function addToTotalBlockedCount(amount = 1): number {
  const next = getTotalBlockedCount() + Math.max(0, Math.floor(amount));
  blockedTotalCache = next;
  if (blockedTotalFlushTimer === undefined) {
    blockedTotalFlushTimer = window.setTimeout(flushTotalBlockedCount, 500);
  }
  return next;
}

window.addEventListener('pagehide', flushTotalBlockedCount);