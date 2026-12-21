import { type MediaItem } from './data';
import { fetchSeedRecommendations, fetchTrendingMovies, fetchTrendingTV, isAdultEnabled } from './api';
import { getFavorites, getWatchHistorySorted } from './storage';
import { isAdultItem } from './adultFilter';

// Home > "Recommended For You": weighted seeds (watch history + favorites) -> per-seed recommendations -> one scored,
// de-duplicated list, cached in localStorage by seed signature.

export const HOME_RECS_CACHE_KEY = 'pearl_home_recs_v1';
const HOME_RECS_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_SEEDS = 5;
const MAX_ITEMS = 20;
const DAY_MS = 24 * 60 * 60 * 1000;
const FAVORITE_WEIGHT = 1.3;
const BOTH_BONUS = 0.4;
const OVERLAP_BONUS = 0.75;

interface Seed {
  key: string;
  item: MediaItem;
  weight: number;
}

interface ScoredRec {
  item: MediaItem;
  score: number;
}

interface HomeRecsCache {
  signature: string;
  /** The "Include 18+ Content" setting the list was built under. Caches without it (older builds) are ignored. */
  adult: boolean;
  updatedAt: number;
  items: ScoredRec[];
}

/** `${mediaType}:${id}`, so a movie and a show that share a TMDB number never collide. null = not recommendable. */
export function mediaKey(item: MediaItem): string | null {
  const tmdb = item.id.match(/^tmdb-(movie|tv)-(\d+)$/);
  if (tmdb) return `${tmdb[1]}:${tmdb[2]}`;
  const anime = item.id.match(/^anilist-(\d+)$/);
  return anime ? `anime:${anime[1]}` : null;
}

/** Seed signature plus the 18+ setting, so a toggle never reuses a list (or in-flight load) built under the other value. */
function signatureOf(seeds: Seed[]): string {
  return `${isAdultEnabled() ? '18' : 'sfw'}:${seeds.map((s) => s.key).join('|')}`;
}

/** With 18+ OFF, adult-flagged titles never appear, even if a seed or fallback list carries one. */
function allowed(item: MediaItem): boolean {
  return isAdultEnabled() || !isAdultItem(item);
}

function ageWeight(lastWatchedAt: number, now: number): number {
  const days = (now - lastWatchedAt) / DAY_MS;
  if (days <= 3) return 1.5;
  if (days <= 14) return 1.2;
  return 0.8;
}

function pickSeeds(now: number): Seed[] {
  const seeds = new Map<string, Seed>();

  for (const entry of getWatchHistorySorted()) {
    const key = mediaKey(entry.item);
    if (!key || !allowed(entry.item)) continue; // hidden 18+ titles must not steer the recommendations
    seeds.set(key, { key, item: entry.item, weight: ageWeight(entry.lastWatchedAt ?? 0, now) });
  }

  for (const item of getFavorites()) {
    const key = mediaKey(item);
    if (!key || !allowed(item)) continue;
    const prev = seeds.get(key);
    seeds.set(key, {
      key,
      item: prev?.item ?? item,
      weight: prev ? Math.max(prev.weight, FAVORITE_WEIGHT) + BOTH_BONUS : FAVORITE_WEIGHT
    });
  }

  return [...seeds.values()]
    .sort((a, b) => b.weight - a.weight || a.key.localeCompare(b.key))
    .slice(0, MAX_SEEDS);
}

/**
 * Never recommend what the user already has: every title in watch history (in progress = Continue Watching, or
 * finished) plus the seeds themselves.
 */
function excludedKeys(seeds: Seed[]): Set<string> {
  const keys = new Set<string>(seeds.map((s) => s.key));
  for (const entry of getWatchHistorySorted()) {
    const key = mediaKey(entry.item);
    if (key) keys.add(key);
  }
  return keys;
}

function ratingBoost(item: MediaItem): number {
  const voteAverage = Number(item.rating);
  return ((Number.isFinite(voteAverage) ? voteAverage : 0) / 10) * 0.25;
}

async function scoreFromSeeds(seeds: Seed[], excluded: Set<string>): Promise<ScoredRec[]> {
  const lists = await Promise.all(seeds.map((seed) => fetchSeedRecommendations(seed.item).catch(() => [] as MediaItem[])));

  const candidates = new Map<string, { item: MediaItem; best: number; seedCount: number }>();
  lists.forEach((list, seedIndex) => {
    const seed = seeds[seedIndex];
    const seenForSeed = new Set<string>();
    list.forEach((item, index) => {
      const key = mediaKey(item);
      if (!key || excluded.has(key) || seenForSeed.has(key) || !allowed(item)) return;
      seenForSeed.add(key);

      const rankDecay = Math.max(0.5, 1 - index * 0.04);
      const base = seed.weight * rankDecay + ratingBoost(item);
      const existing = candidates.get(key);
      if (!existing) {
        candidates.set(key, { item, best: base, seedCount: 1 });
      } else {
        existing.best = Math.max(existing.best, base);
        existing.seedCount += 1; // another seed recommends it too
      }
    });
  });

  return [...candidates.values()]
    .map((c) => ({ item: c.item, score: c.best + OVERLAP_BONUS * (c.seedCount - 1) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_ITEMS);
}

/** No seeds yet (or none could be fetched): the existing trending movie + TV lists, best rated first. */
async function trendingFallback(excluded: Set<string>): Promise<ScoredRec[]> {
  const [movies, shows] = await Promise.all([fetchTrendingMovies(), fetchTrendingTV()]);
  return [...movies, ...shows]
    .filter((item) => {
      const key = mediaKey(item);
      return key !== null && !excluded.has(key) && allowed(item);
    })
    .map((item) => ({ item, score: ratingBoost(item) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_ITEMS);
}

function readCache(): HomeRecsCache | null {
  try {
    const parsed = JSON.parse(localStorage.getItem(HOME_RECS_CACHE_KEY) || 'null');
    if (
      parsed &&
      typeof parsed.signature === 'string' &&
      typeof parsed.updatedAt === 'number' &&
      typeof parsed.adult === 'boolean' &&
      Array.isArray(parsed.items)
    ) {
      return parsed as HomeRecsCache;
    }
  } catch {
    // corrupt cache: treat as missing
  }
  return null;
}

function writeCache(cache: HomeRecsCache): void {
  try {
    localStorage.setItem(HOME_RECS_CACHE_KEY, JSON.stringify(cache));
  } catch {
    // Ignore storage quota errors
  }
}

/**
 * Instant, no network. `fresh` = same seed signature and under 6 hours old, so it can be shown as-is. A stale entry
 * (new seeds or expired) is still returned so the row can stay on screen while loadHomeRecommendations() refreshes it.
 */
export function peekHomeRecommendations(): { items: MediaItem[]; fresh: boolean } | null {
  const cache = readCache();
  if (!cache || cache.adult !== isAdultEnabled()) return null;

  const now = Date.now();
  const seeds = pickSeeds(now);
  const excluded = excludedKeys(seeds);
  const fresh =
    cache.signature === signatureOf(seeds) &&
    now >= cache.updatedAt &&
    now - cache.updatedAt < HOME_RECS_TTL_MS;

  // A title watched since the cache was built must not linger in the row.
  const items = cache.items
    .map((rec) => rec.item)
    .filter((item) => {
      const key = mediaKey(item);
      return key !== null && !excluded.has(key) && allowed(item);
    });
  return { items, fresh };
}

let inflight: { signature: string; promise: Promise<MediaItem[]> } | null = null;

export function loadHomeRecommendations(): Promise<MediaItem[]> {
  const now = Date.now();
  const seeds = pickSeeds(now);
  const signature = signatureOf(seeds);
  if (inflight?.signature === signature) return inflight.promise;

  const promise = (async () => {
    const excluded = excludedKeys(seeds);
    const scored = seeds.length > 0 ? await scoreFromSeeds(seeds, excluded) : [];
    if (scored.length > 0 || seeds.length === 0) {
      const recs = seeds.length === 0 ? await trendingFallback(excluded) : scored;
      if (recs.length > 0) writeCache({ signature, adult: isAdultEnabled(), updatedAt: Date.now(), items: recs });
      return recs.map((rec) => rec.item);
    }
    // Seeds exist but nothing usable came back (offline / all excluded): show trending, but don't cache it.
    return (await trendingFallback(excluded)).map((rec) => rec.item);
  })().finally(() => {
    if (inflight?.signature === signature) inflight = null;
  });

  inflight = { signature, promise };
  return promise;
}