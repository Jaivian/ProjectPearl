import { type MediaItem } from './data';

export const FAVORITES_STORAGE_KEY = 'pearl_favorites';
export const WATCH_HISTORY_STORAGE_KEY = 'pearl_watch_history';

export interface WatchedEpisodeProgress {
  season: number;
  episode: number;
  title?: string;
  secondsWatched: number;
  durationSeconds?: number;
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

function safeWriteJson<T>(key: string, value: T): void {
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
    streams: []
  };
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
  /** Pass allowReset only for an explicit restart, so progress may move backwards. */
  options?: { allowReset?: boolean }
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
    streams: []
  };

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

export function formatWatchDuration(seconds: number): string {
  const sec = Math.max(0, Math.floor(seconds));
  const hrs = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const rem = sec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(rem)}` : `${pad(mins)}:${pad(rem)}`;
}

export function clearWatchHistory(): void {
  localStorage.removeItem(WATCH_HISTORY_STORAGE_KEY);
}