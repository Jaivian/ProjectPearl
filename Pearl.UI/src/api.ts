import { catalogData, type MediaCategory, type MediaItem } from './data';
import { getMediaFusionBase } from './stream';
import { setHanimeIndex, clearHanimeIndex, type HanimeEntry } from './hanime'
import { ADULT_CONTENT_STORAGE_KEY } from './storage';
import { learnAnime, learnContent } from './Translations';

const TMDB_API_KEY = '63f16b494b9c234af1a87fa7c0e488ac';
const TMDB_BASE = ['https:/', 'api.themoviedb.org', '3'].join('/');
const TMDB_IMG = ['https:/', 'image.tmdb.org', 't', 'p'].join('/');
const ANILIST_URL = ['https:/', 'graphql.anilist.co'].join('/');

const CATALOG_TIMEOUT = 6000;
const CARD_CACHE_TTL = 5 * 60 * 1000; // 5 minutes
const LIVETV_CHANNELS_TTL = 30 * 60 * 1000;
const LIVETV_MAX_PAGES = 4;

const pendingRequests = new Map<string, { resolve: (text: string) => void; reject: (err: Error) => void }>();

(window as any).chrome?.webview?.addEventListener('message', (event: any) => {
  const data = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
  if (data.type === 'FETCH_RESULT' && pendingRequests.has(data.requestId)) {
    const req = pendingRequests.get(data.requestId)!;
    pendingRequests.delete(data.requestId);
    if (data.ok) {
      req.resolve(data.body);
    } else {
      req.reject(new Error(data.error || 'Native fetch failed'));
    }
  }
});

export async function nativeFetchJson(url: string): Promise<any> {
  const data = await fetchJson(url);
  // Also fetch TMDB text in the UI language, for display only. The data stays English so source matching still works.
  if (/themoviedb\.org\/3\/(trending|movie|tv|discover|search\/multi)/.test(url)) {
    void learnContent(url, data, fetchJson, url.includes('include_adult=true'));
  }
  return data;
}

async function fetchJson(url: string): Promise<any> {
  const webview = (window as any).chrome?.webview;
  if (!webview) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  const requestId = crypto.randomUUID();
  const rawText = await new Promise<string>((resolve, reject) => {
    pendingRequests.set(requestId, { resolve, reject });
    webview.postMessage(JSON.stringify({ action: 'FETCH_URL', requestId, url }));
  });

  return JSON.parse(rawText);
}

async function nativePostJson(url: string, bodyObj: unknown): Promise<any> {
  const data = await postJson(url, bodyObj);
  // AniList has no translated text, so each anime is looked up on TMDB (display only).
  if (url === ANILIST_URL) {
    void learnAnime(data?.data?.Page?.media ?? [], `${TMDB_BASE}`, TMDB_API_KEY.trim(), fetchJson, pickAnimeHit);
  }
  return data;
}

function postJson(url: string, bodyObj: unknown): Promise<any> {
  const webview = (window as any).chrome?.webview;
  if (!webview) {
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(bodyObj)
    }).then((r) => r.json());
  }

  return new Promise((resolve, reject) => {
    const requestId = `post_${Date.now()}_${Math.random().toString(36).slice(2)}`;
    const handler = (event: MessageEvent) => {
      const msg = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
      if (msg?.type === 'FETCH_RESULT' && msg.requestId === requestId) {
        webview.removeEventListener('message', handler);
        if (msg.ok) {
          try {
            resolve(JSON.parse(msg.body));
          } catch (e) {
            reject(e);
          }
        } else {
          reject(new Error(msg.error || 'POST_URL failed'));
        }
      }
    };
    webview.addEventListener('message', handler);
    webview.postMessage(
      JSON.stringify({
        action: 'POST_URL',
        requestId,
        url,
        body: JSON.stringify(bodyObj)
      })
    );
  });
}

function withDeadline<T>(p: Promise<T>, ms: number): Promise<T> {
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

// ---------- 18+ content toggle ----------
/** True only when the user turned on "Include 18+ Content" in Settings. Default (nothing stored) is OFF. */
export function isAdultEnabled(): boolean {
  try {
    return localStorage.getItem(ADULT_CONTENT_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

/** Cache-key suffix so toggling never serves a list fetched under the other setting. */
const adultKey = (adult: boolean = isAdultEnabled()) => (adult ? '18' : 'sfw');

/** AniList `$isAdult`: false when OFF; omitted when ON so SFW and 18+ titles are both returned. */
const anilistAdultVars = (adult: boolean = isAdultEnabled()): { isAdult?: boolean } => (adult ? {} : { isAdult: false });

// AniList entries are anime, so only a TMDB hit that is plausibly the same anime may be used. Taking `results[0]`
// blindly let a live-action show or film with the same name (e.g. "Overflow") supply the anime's embeds or episode art, and vice versa.
const ANIME_ORIGIN_LANGS = new Set(['ja', 'zh', 'ko']);

function comparableTitle(raw: unknown): string {
  return typeof raw === 'string' ? raw.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() : '';
}

/** Exact title + anime origin first, then exact title + Animation genre, then the first anime-origin hit; else null. */
export function pickAnimeHit(results: any[] | undefined, title: string): any | null {
  const hits = (results || []).filter((r) => r?.id);
  const want = comparableTitle(title);
  const sameTitle = (r: any) =>
    want !== '' && [r.name, r.title, r.original_name, r.original_title].some((t) => comparableTitle(t) === want);
  const animeOrigin = (r: any) => ANIME_ORIGIN_LANGS.has(r.original_language);
  return (
    hits.find((r) => animeOrigin(r) && sameTitle(r)) ??
    hits.find((r) => Array.isArray(r.genre_ids) && r.genre_ids.includes(16) && sameTitle(r)) ??
    hits.find(animeOrigin) ??
    null
  );
}

// ---------- Card cache + in-flight deduplication ----------
const cardCache = new Map<string, { at: number; data: MediaItem[] }>();
const inflightCards = new Map<string, Promise<MediaItem[]>>();

function getCachedCards(key: string, ttl = CARD_CACHE_TTL): MediaItem[] | null {
  const hit = cardCache.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.data;
  return null;
}

function setCachedCards(key: string, data: MediaItem[]): void {
  if (data.length > 0) {
    cardCache.set(key, { at: Date.now(), data });
  }
}

function runDeduped(key: string, fn: () => Promise<MediaItem[]>): Promise<MediaItem[]> {
  const existing = inflightCards.get(key);
  if (existing) return existing;
  const promise = fn().finally(() => {
    inflightCards.delete(key);
  });
  inflightCards.set(key, promise);
  return promise;
}

export function clearCardCaches(): void {
  cardCache.clear();
  inflightCards.clear();
  liveChannelsCache.clear();
}

export async function fetchTrendingMovies(): Promise<MediaItem[]> {
  const cacheKey = `trending:movie:${adultKey()}`;
  if (!TMDB_API_KEY.trim()) return catalogData.filter((i) => i.category === 'movie');
  const cached = getCachedCards(cacheKey);
  if (cached) return cached;

  return runDeduped(cacheKey, async () => {
    try {
      const key = TMDB_API_KEY.trim();
      const settled = await Promise.allSettled([1, 2].map((p) =>
        withDeadline(nativeFetchJson(`${TMDB_BASE}/trending/movie/week?api_key=${key}&page=${p}`), CATALOG_TIMEOUT)
      ));

      const raw = settled.flatMap((r) => (r.status === 'fulfilled' ? r.value?.results || [] : []));
      const seen = new Set<number>();

      const items = raw
        .filter((m: any) => m?.id && !seen.has(m.id) && seen.add(m.id))
        .map((m: any) => ({
          id: `tmdb-movie-${m.id}`,
          title: m.title,
          category: 'movie' as MediaCategory,
          year: m.release_date ? Number(m.release_date.slice(0, 4)) : 2026,
          rating: m.vote_average ? m.vote_average.toFixed(1) : 'N/A',
          backdrop: m.backdrop_path ? `${TMDB_IMG}/w1280${m.backdrop_path}` : '',
          poster: m.poster_path ? `${TMDB_IMG}/w500${m.poster_path}` : '',
          overview: m.overview || 'No description available.',
          isAdult: Boolean(m.adult),
          streams: []
        }));

      if (items.length === 0) return catalogData.filter((i) => i.category === 'movie');
      setCachedCards(cacheKey, items);
      return items;
    } catch (err) {
      console.error('TMDB Movies failed:', err);
      return catalogData.filter((i) => i.category === 'movie');
    }
  });
}

export async function fetchTrendingTV(): Promise<MediaItem[]> {
  const cacheKey = `trending:tv:${adultKey()}`;
  if (!TMDB_API_KEY.trim()) return catalogData.filter((i) => i.category === 'tv');
  const cached = getCachedCards(cacheKey);
  if (cached) return cached;

  return runDeduped(cacheKey, async () => {
    try {
      const key = TMDB_API_KEY.trim();
      const settled = await Promise.allSettled([1, 2].map((p) =>
        withDeadline(nativeFetchJson(`${TMDB_BASE}/trending/tv/week?api_key=${key}&page=${p}`), CATALOG_TIMEOUT)
      ));

      const raw = settled.flatMap((r) => (r.status === 'fulfilled' ? r.value?.results || [] : []));
      const seen = new Set<number>();

      const items = raw
        .filter((t: any) => t?.id && !seen.has(t.id) && seen.add(t.id))
        .map((t: any) => ({
          id: `tmdb-tv-${t.id}`,
          title: t.name,
          category: 'tv' as MediaCategory,
          year: t.first_air_date ? Number(t.first_air_date.slice(0, 4)) : 2026,
          rating: t.vote_average ? t.vote_average.toFixed(1) : 'N/A',
          backdrop: t.backdrop_path ? `${TMDB_IMG}/w1280${t.backdrop_path}` : '',
          poster: t.poster_path ? `${TMDB_IMG}/w500${t.poster_path}` : '',
          overview: t.overview || 'No description available.',
          isAdult: Boolean(t.adult),
          streams: []
        }));

      if (items.length === 0) return catalogData.filter((i) => i.category === 'tv');
      setCachedCards(cacheKey, items);
      return items;
    } catch (err) {
      console.error('TMDB TV failed:', err);
      return catalogData.filter((i) => i.category === 'tv');
    }
  });
}

export const SPORTS_MF_PREFIX = 'mfsports-';

export async function fetchSportsEvents(): Promise<MediaItem[]> {
  const base = getMediaFusionBase();
  if (!base) return catalogData.filter((i) => i.category === 'sports');

  const cacheKey = `sports:${base}`;
  const cached = getCachedCards(cacheKey);
  if (cached) return cached;

  return runDeduped(cacheKey, async () => {
    try {
      const manifest = await withDeadline(nativeFetchJson(`${base}/manifest.json`), CATALOG_TIMEOUT);

      const sportsCatalogs = (manifest?.catalogs || []).filter((c: any) => {
        if (!c?.id || (Array.isArray(c.extra) && c.extra.some((x: any) => x?.isRequired))) return false;
        if (c.type === 'events') return true;
        return /(sport|football|soccer|basketball|nba|nfl|formula|f1|motogp|ufc|mma|boxing|cricket|tennis|rugby|hockey|nhl|mlb|wwe)/i.test(
          `${c.id} ${c.name || ''}`
        );
      });

      const settled = await Promise.allSettled(
        sportsCatalogs.map(async (cat: any) => {
          const url = `${base}/catalog/${encodeURIComponent(cat.type)}/${encodeURIComponent(cat.id)}.json`;
          const data = await withDeadline(nativeFetchJson(url), CATALOG_TIMEOUT);
          return { cat, metas: Array.isArray(data?.metas) ? data.metas : [] };
        })
      );

      const seen = new Set<string>();
      const items: MediaItem[] = [];

      for (const res of settled) {
        if (res.status !== 'fulfilled') continue;
        const { cat, metas } = res.value;
        for (const m of metas) {
          if (!m?.id || seen.has(m.id)) continue;
          seen.add(m.id);
          items.push({
            id: `${SPORTS_MF_PREFIX}${cat.type}:${m.id}`,
            title: m.name || 'Sports Event',
            category: 'sports',
            year: m.releaseInfo ? Number(String(m.releaseInfo).slice(0, 4)) || 2026 : 2026,
            rating: cat.name || 'SPORTS',
            backdrop: m.background || m.poster || '',
            poster: m.poster || m.background || '',
            overview: m.description || cat.name || 'Live & Replay Sports',
            streams: []
          });
        }
      }

      if (items.length === 0) return catalogData.filter((i) => i.category === 'sports');
      setCachedCards(cacheKey, items);
      return items;
    } catch (err) {
      console.error('Sports fetch failed:', err);
      return catalogData.filter((i) => i.category === 'sports');
    }
  });
}

export async function fetchTrendingAnime(): Promise<MediaItem[]> {
  const adult = isAdultEnabled();
  const cacheKey = `trending:anime:${adultKey(adult)}`;
  const cached = getCachedCards(cacheKey);
  if (cached) return cached;

  return runDeduped(cacheKey, async () => {
    const query = `
      query ($isAdult: Boolean) {
        Page(page: 1, perPage: 40) {
          media(type: ANIME, sort: TRENDING_DESC, isAdult: $isAdult) {
            id
            idMal
            title { english romaji }
            seasonYear
            averageScore
            bannerImage
            coverImage { extraLarge }
            description(asHtml: false)
            isAdult
          }
        }
      }
    `;

    try {
      const json = await withDeadline(nativePostJson(ANILIST_URL, { query, variables: anilistAdultVars(adult) }), CATALOG_TIMEOUT);
      const list = json?.data?.Page?.media || [];

      const items = list.map((a: any) => ({
        id: `anilist-${a.id}`,
        malId: a.idMal || undefined,
        title: a.title?.english || a.title?.romaji || 'Untitled',
        category: 'anime' as MediaCategory,
        year: a.seasonYear || 2026,
        rating: a.averageScore ? (a.averageScore / 10).toFixed(1) : 'N/A',
        backdrop: a.bannerImage || a.coverImage?.extraLarge || '',
        poster: a.coverImage?.extraLarge || '',
        overview: (a.description || '').replace(/<[^>]*>?/gm, ''),
        isAdult: Boolean(a.isAdult),
        streams: []
      }));

      if (items.length === 0) return catalogData.filter((i) => i.category === 'anime');
      setCachedCards(cacheKey, items);
      return items;
    } catch (err) {
      console.error('AniList trending failed:', err);
      return catalogData.filter((i) => i.category === 'anime');
    }
  });
}

export async function fetchCategoryMovies(): Promise<MediaItem[]> {
  const cacheKey = `cat:movie:${adultKey()}`;
  const cached = getCachedCards(cacheKey);
  if (cached) return cached;
  if (!TMDB_API_KEY.trim()) return catalogData.filter((i) => i.category === 'movie');

  return runDeduped(cacheKey, async () => {
    try {
      const key = TMDB_API_KEY.trim();
      const settled = await Promise.allSettled(
        [1, 2, 3].map((p) =>
          withDeadline(nativeFetchJson(`${TMDB_BASE}/movie/popular?api_key=${key}&page=${p}`), CATALOG_TIMEOUT)
        )
      );
      const seen = new Set<number>();
      const items: MediaItem[] = [];

      for (const res of settled) {
        if (res.status !== 'fulfilled') continue;
        for (const m of res.value?.results || []) {
          if (!m?.id || seen.has(m.id)) continue;
          seen.add(m.id);
          items.push({
            id: `tmdb-movie-${m.id}`,
            title: m.title,
            category: 'movie',
            year: m.release_date ? Number(m.release_date.slice(0, 4)) : 2026,
            rating: m.vote_average ? m.vote_average.toFixed(1) : 'N/A',
            backdrop: m.backdrop_path ? `${TMDB_IMG}/w1280${m.backdrop_path}` : '',
            poster: m.poster_path ? `${TMDB_IMG}/w500${m.poster_path}` : '',
            overview: m.overview || 'No description available.',
            isAdult: Boolean(m.adult),
            streams: []
          });
        }
      }

      if (items.length === 0) return catalogData.filter((i) => i.category === 'movie');
      setCachedCards(cacheKey, items);
      return items;
    } catch (err) {
      console.error('Category movies failed:', err);
      return catalogData.filter((i) => i.category === 'movie');
    }
  });
}

export async function fetchCategoryTV(): Promise<MediaItem[]> {
  const cacheKey = `cat:tv:${adultKey()}`;
  const cached = getCachedCards(cacheKey);
  if (cached) return cached;
  if (!TMDB_API_KEY.trim()) return catalogData.filter((i) => i.category === 'tv');

  return runDeduped(cacheKey, async () => {
    try {
      const key = TMDB_API_KEY.trim();
      const settled = await Promise.allSettled(
        [1, 2, 3].map((p) =>
          withDeadline(nativeFetchJson(`${TMDB_BASE}/tv/popular?api_key=${key}&page=${p}`), CATALOG_TIMEOUT)
        )
      );
      const seen = new Set<number>();
      const items: MediaItem[] = [];

      for (const res of settled) {
        if (res.status !== 'fulfilled') continue;
        for (const t of res.value?.results || []) {
          if (!t?.id || seen.has(t.id)) continue;
          seen.add(t.id);
          items.push({
            id: `tmdb-tv-${t.id}`,
            title: t.name,
            category: 'tv',
            year: t.first_air_date ? Number(t.first_air_date.slice(0, 4)) : 2026,
            rating: t.vote_average ? t.vote_average.toFixed(1) : 'N/A',
            backdrop: t.backdrop_path ? `${TMDB_IMG}/w1280${t.backdrop_path}` : '',
            poster: t.poster_path ? `${TMDB_IMG}/w500${t.poster_path}` : '',
            overview: t.overview || 'No description available.',
            isAdult: Boolean(t.adult),
            streams: []
          });
        }
      }

      if (items.length === 0) return catalogData.filter((i) => i.category === 'tv');
      setCachedCards(cacheKey, items);
      return items;
    } catch (err) {
      console.error('Category TV failed:', err);
      return catalogData.filter((i) => i.category === 'tv');
    }
  });
}

export async function fetchCategoryAnime(): Promise<MediaItem[]> {
  const adult = isAdultEnabled();
  const cacheKey = `cat:anime:${adultKey(adult)}`;
  const cached = getCachedCards(cacheKey);
  if (cached) return cached;

  return runDeduped(cacheKey, async () => {
    const query = `
      query ($page: Int, $isAdult: Boolean) {
        Page(page: $page, perPage: 50) {
          media(type: ANIME, sort: [TRENDING_DESC, POPULARITY_DESC], isAdult: $isAdult) {
            id
            idMal
            title { english romaji }
            seasonYear
            averageScore
            bannerImage
            coverImage { extraLarge }
            description(asHtml: false)
            isAdult
          }
        }
      }
    `;

    try {
      const settled = await Promise.allSettled(
        [1, 2].map((page) =>
          withDeadline(nativePostJson(ANILIST_URL, { query, variables: { page, ...anilistAdultVars(adult) } }), CATALOG_TIMEOUT)
        )
      );
      const seen = new Set<number>();
      const items: MediaItem[] = [];

      for (const res of settled) {
        if (res.status !== 'fulfilled') continue;
        for (const a of res.value?.data?.Page?.media || []) {
          if (!a?.id || seen.has(a.id)) continue;
          seen.add(a.id);
          items.push({
            id: `anilist-${a.id}`,
            malId: a.idMal || undefined,
            title: a.title?.english || a.title?.romaji || 'Untitled',
            category: 'anime',
            year: a.seasonYear || 2026,
            rating: a.averageScore ? (a.averageScore / 10).toFixed(1) : 'N/A',
            backdrop: a.bannerImage || a.coverImage?.extraLarge || '',
            poster: a.coverImage?.extraLarge || '',
            overview: (a.description || '').replace(/<[^>]*>?/gm, ''),
            isAdult: Boolean(a.isAdult),
            streams: []
          });
        }
      }

      if (items.length === 0) return catalogData.filter((i) => i.category === 'anime');
      setCachedCards(cacheKey, items);
      return items;
    } catch (err) {
      console.error('Category anime failed:', err);
      return catalogData.filter((i) => i.category === 'anime');
    }
  });
}

// ---------- 18+ tab ----------
const ADULT_ANILIST_PAGES = 6; // 50 titles per page, all adult
const ADULT_TMDB_PAGES = 15; // 20 results per page, of which only the adult-flagged ones are kept

/**
 * Titles for the 18+ tab: adult-flagged only, never the SFW lists and never the sample catalog.
 *  - AniList: `isAdult: true` is a real server-side filter, so it returns only 18+ anime.
 *  - TMDB: there is no adult-only filter. Discover with `include_adult=true` still mixes in ordinary titles, so the
 *    results are cut down to entries whose `adult` flag is true.
 * Returns [] while the 18+ setting is off. Cached under its own key (`cat:adult:18`), so it can never be served to, or
 * collide with, the normal category lists; clearCardCaches() drops it with the rest.
 */
export async function fetchAdultCatalog(): Promise<MediaItem[]> {
  if (!isAdultEnabled()) return [];
  const cacheKey = 'cat:adult:18:v5';
  const cached = getCachedCards(cacheKey);
  if (cached) return cached;

  return runDeduped(cacheKey, async () => {
    const animeQuery = `
      query ($page: Int, $isAdult: Boolean) {
        Page(page: $page, perPage: 50) {
          media(type: ANIME, sort: [TRENDING_DESC, POPULARITY_DESC], isAdult: $isAdult) {
            id
            idMal
            format
            title { english romaji }
            seasonYear
            averageScore
            bannerImage
            coverImage { extraLarge }
            description(asHtml: false)
            isAdult
          }
        }
      }
    `;
    const tmdbKey = TMDB_API_KEY.trim();

    const [animeSettled, movieSettled, tvSettled, taggedTvSettled] = await Promise.all([
      Promise.allSettled(
        Array.from({ length: ADULT_ANILIST_PAGES }, (_, i) =>
          withDeadline(
            nativePostJson(ANILIST_URL, { query: animeQuery, variables: { page: i + 1, isAdult: true } }),
            CATALOG_TIMEOUT
          )
        )
      ),
      Promise.allSettled(
        tmdbKey
          ? Array.from({ length: ADULT_TMDB_PAGES }, (_, i) =>
              withDeadline(
                nativeFetchJson(
                  `${TMDB_BASE}/discover/movie?api_key=${tmdbKey}&include_adult=true&sort_by=popularity.desc&page=${i + 1}`
                ),
                CATALOG_TIMEOUT
              )
            )
          : []
      ),
      Promise.allSettled(
        tmdbKey
          ? Array.from({ length: ADULT_TMDB_PAGES }, (_, i) =>
              withDeadline(
                nativeFetchJson(
                  `${TMDB_BASE}/discover/tv?api_key=${tmdbKey}&include_adult=true&sort_by=popularity.desc&page=${i + 1}`
                ),
                CATALOG_TIMEOUT
              )
            )
          : []
      ),
      fetchTaggedAdultShows(tmdbKey)
    ]);

    const items: MediaItem[] = [];

    const seenAnime = new Set<number>();
    for (const res of animeSettled) {
      if (res.status !== 'fulfilled') continue;
      for (const a of res.value?.data?.Page?.media || []) {
        if (!a?.id || a.isAdult !== true || seenAnime.has(a.id)) continue;
        seenAnime.add(a.id);
        items.push({
          id: `anilist-${a.id}`,
          malId: a.idMal || undefined,
          isTvAnime: a.format === 'TV',
          title: a.title?.english || a.title?.romaji || 'Untitled',
          category: 'anime',
          year: a.seasonYear || 2026,
          rating: a.averageScore ? (a.averageScore / 10).toFixed(1) : 'N/A',
          backdrop: a.bannerImage || a.coverImage?.extraLarge || '',
          poster: a.coverImage?.extraLarge || '',
          overview: (a.description || '').replace(/<[^>]*>?/gm, ''),
          isAdult: true,
          streams: []
        });
      }
    }

    const seenMovies = new Set<number>();
    for (const res of movieSettled) {
      if (res.status !== 'fulfilled') continue;
      for (const m of res.value?.results || []) {
        if (!m?.id || m.adult !== true || seenMovies.has(m.id)) continue;
        seenMovies.add(m.id);
        items.push({
          id: `tmdb-movie-${m.id}`,
          title: m.title,
          category: 'movie',
          year: m.release_date ? Number(m.release_date.slice(0, 4)) : 2026,
          rating: m.vote_average ? m.vote_average.toFixed(1) : 'N/A',
          backdrop: m.backdrop_path ? `${TMDB_IMG}/w1280${m.backdrop_path}` : '',
          poster: m.poster_path ? `${TMDB_IMG}/w500${m.poster_path}` : '',
          overview: m.overview || 'No description available.',
          isAdult: true,
          streams: []
        });
      }
    }

    const seenShows = new Set<number>();
    for (const res of [...tvSettled, ...taggedTvSettled]) {
      if (res.status !== 'fulfilled') continue;
      for (const t of res.value?.results || []) {
        if (!t?.id || t.adult !== true || seenShows.has(t.id)) continue;
        seenShows.add(t.id);
        items.push({
          id: `tmdb-tv-${t.id}`,
          title: t.name,
          category: 'tv',
          year: t.first_air_date ? Number(t.first_air_date.slice(0, 4)) : 2026,
          rating: t.vote_average ? t.vote_average.toFixed(1) : 'N/A',
          backdrop: t.backdrop_path ? `${TMDB_IMG}/w1280${t.backdrop_path}` : '',
          poster: t.poster_path ? `${TMDB_IMG}/w500${t.poster_path}` : '',
          overview: t.overview || 'No description available.',
          isAdult: true,
          streams: []
        });
      }
    }

    // Unlike the category lists there is no sample-catalog fallback: an empty result stays empty.
    setCachedCards(cacheKey, items);
    return items;
  });
}

/**
 * Most adult shows are too far down TMDB's popularity list to turn up in the general discover pages, so they are also
 * asked for by keyword. The keyword's id is looked up by name. Any failure just leaves these out.
 */
async function fetchTaggedAdultShows(tmdbKey: string): Promise<PromiseSettledResult<any>[]> {
  if (!tmdbKey) return [];
  try {
    const found: any = await withDeadline(
      nativeFetchJson(`${TMDB_BASE}/search/keyword?api_key=${tmdbKey}&query=hentai`),
      CATALOG_TIMEOUT
    );
    const keyword = (found?.results || []).find((k: any) => String(k?.name).toLowerCase() === 'hentai');
    if (!keyword) return [];
    return await Promise.allSettled(
      Array.from({ length: ADULT_TMDB_PAGES }, (_, i) =>
        withDeadline(
          nativeFetchJson(
            `${TMDB_BASE}/discover/tv?api_key=${tmdbKey}&include_adult=true&with_keywords=${keyword.id}` +
              `&sort_by=popularity.desc&page=${i + 1}`
          ),
          CATALOG_TIMEOUT
        )
      )
    );
  } catch (err) {
    console.error('18+ tagged shows failed:', err);
    return [];
  }
}

export async function fetchImdbId(item: MediaItem): Promise<string | null> {
  if (!TMDB_API_KEY.trim()) return null;

  if (item.id.startsWith('tmdb-movie-')) {
    const id = item.id.replace('tmdb-movie-', '');
    const data = await nativeFetchJson(`${TMDB_BASE}/movie/${id}/external_ids?api_key=${TMDB_API_KEY.trim()}`);
    return data.imdb_id || null;
  }

  if (item.id.startsWith('tmdb-tv-')) {
    const id = item.id.replace('tmdb-tv-', '');
    const data = await nativeFetchJson(`${TMDB_BASE}/tv/${id}/external_ids?api_key=${TMDB_API_KEY.trim()}`);
    return data.imdb_id || null;
  }

  return null;
}

export async function searchAllCatalog(query: string): Promise<MediaItem[]> {
  if (!query.trim()) return [];
  const results: MediaItem[] = [];
  const adult = isAdultEnabled();

  const animeQuery = `
    query ($search: String, $isAdult: Boolean) {
      Page(page: 1, perPage: 25) {
        media(type: ANIME, search: $search, isAdult: $isAdult) {
          id
          idMal
          format
          title { english romaji }
          seasonYear
          averageScore
          bannerImage
          coverImage { extraLarge }
          description(asHtml: false)
          isAdult
        }
      }
    }
  `;

  const [aniRes, tmdbRes] = await Promise.allSettled([
    withDeadline(nativePostJson(ANILIST_URL, { query: animeQuery, variables: { search: query, ...anilistAdultVars(adult) } }), CATALOG_TIMEOUT),
    TMDB_API_KEY.trim()
      ? withDeadline(
          nativeFetchJson(`${TMDB_BASE}/search/multi?api_key=${TMDB_API_KEY.trim()}&query=${encodeURIComponent(query)}&include_adult=${adult}`),
          CATALOG_TIMEOUT
        )
      : Promise.resolve(null)
  ]);

  if (aniRes.status === 'fulfilled') {
    const aniItems = aniRes.value?.data?.Page?.media || [];
    for (const a of aniItems) {
      results.push({
        id: `anilist-${a.id}`,
        malId: a.idMal || undefined,
        isTvAnime: a.format === 'TV',
        title: a.title?.english || a.title?.romaji || 'Untitled',
        category: 'anime',
        year: a.seasonYear || 2026,
        rating: a.averageScore ? (a.averageScore / 10).toFixed(1) : 'N/A',
        backdrop: a.bannerImage || a.coverImage?.extraLarge || '',
        poster: a.coverImage?.extraLarge || '',
        overview: (a.description || '').replace(/<[^>]*>?/gm, ''),
        isAdult: Boolean(a.isAdult),
        streams: []
      });
    }
  } else {
    console.error('AniList search failed:', aniRes.reason);
  }

  if (tmdbRes.status === 'fulfilled' && tmdbRes.value) {
    for (const m of (tmdbRes.value.results || []).slice(0, 20)) {
      if (m.media_type !== 'movie' && m.media_type !== 'tv') continue;
      results.push({
        id: `tmdb-${m.media_type}-${m.id}`,
        title: m.title || m.name,
        category: m.media_type,
        year: Number((m.release_date || m.first_air_date || '2026').slice(0, 4)),
        rating: m.vote_average ? m.vote_average.toFixed(1) : 'N/A',
        backdrop: m.backdrop_path ? `${TMDB_IMG}/w1280${m.backdrop_path}` : '',
        poster: m.poster_path ? `${TMDB_IMG}/w500${m.poster_path}` : '',
        overview: m.overview || '',
        isAdult: Boolean(m.adult),
        streams: []
      });
    }
  } else if (tmdbRes.status === 'rejected') {
    console.error('TMDB search failed:', tmdbRes.reason);
  }

  return results;
}

export interface EpisodeInfo {
  season: number;
  episode: number;
  title: string;
  overview: string;
  thumbnail: string;
}

export interface SeasonInfo {
  number: number;
  name: string;
  episodeCount: number;
}

const seasonsCache = new Map<string, SeasonInfo[]>();
const episodesCache = new Map<string, EpisodeInfo[]>();

function numberedEpisodes(season: number, count: number): EpisodeInfo[] {
  return Array.from({ length: count }, (_, i) => ({
    season,
    episode: i + 1,
    title: `Episode ${i + 1}`,
    overview: '',
    thumbnail: ''
  }));
}

/** Season list for a tmdb-tv-* item (season 0 / "Specials" is excluded). */
export async function fetchTvSeasons(item: MediaItem): Promise<SeasonInfo[]> {
  const fallback: SeasonInfo[] = [{ number: 1, name: 'Season 1', episodeCount: 0 }];
  const m = item.id.match(/^tmdb-tv-(\d+)$/);
  if (!m || !TMDB_API_KEY.trim()) return fallback;

  const cached = seasonsCache.get(item.id);
  if (cached) return cached;

  try {
    const data = await nativeFetchJson(`${TMDB_BASE}/tv/${m[1]}?api_key=${TMDB_API_KEY.trim()}`);
    const seasons: SeasonInfo[] = (data.seasons || [])
      .filter((s: any) => s.season_number >= 1)
      .map((s: any) => ({
        number: s.season_number,
        name: s.name || `Season ${s.season_number}`,
        episodeCount: s.episode_count || 0
      }));

    const result = seasons.length > 0 ? seasons : fallback;
    seasonsCache.set(item.id, result);
    return result;
  } catch (err) {
    console.error('TMDB seasons failed:', err);
    return fallback;
  }
}

async function fetchAnimeEpisodes(item: MediaItem): Promise<EpisodeInfo[]> {
  const anilistId = Number(item.id.replace(/^anilist-/, ''));
  if (!Number.isFinite(anilistId)) return numberedEpisodes(1, 12);

  const query = `
    query ($id: Int) {
      Media(id: $id, type: ANIME) {
        title { english romaji }
        episodes
        nextAiringEpisode { episode }
        streamingEpisodes { title thumbnail }
        relations {
          edges {
            relationType
            node { episodes type format }
          }
        }
      }
    }
  `;

  const isSeasonFormat = (fmt?: string) => fmt === 'TV' || fmt === 'ONA' || fmt === 'TV_SHORT';

  try {
    const json = await nativePostJson(ANILIST_URL, { query, variables: { id: anilistId } });
    const media = json?.data?.Media;
    if (!media) return numberedEpisodes(1, 12);

    const rawTitle = media.title?.english || media.title?.romaji || item.title;
    let count: number = media.episodes || 0;
    if (!count && media.nextAiringEpisode?.episode) count = media.nextAiringEpisode.episode - 1;

    const prequelEdge = (media.relations?.edges || []).find(
      (e: any) => e.relationType === 'PREQUEL' && e.node?.type === 'ANIME' && isSeasonFormat(e.node?.format)
    );
    const hasPrequel = !!prequelEdge;
    const prequelEpisodes: number = prequelEdge?.node?.episodes || 0;

    const partMatch = rawTitle.match(/\b(?:Part|Cour)\s*(\d+)\b/i);
    const partNum = partMatch ? Number(partMatch[1]) : 1;
    const seasonMatch = rawTitle.match(/\b(?:Season|S)\s*(\d+)\b|\b(\d+)(?:nd|rd|th)\s+Season\b/i);
    const detectedSeason = seasonMatch ? Number(seasonMatch[1] || seasonMatch[2]) : 1;
    const isSequelOrSplit = hasPrequel || detectedSeason > 1 || partNum > 1;

    const parsedFeed: { num: number; title: string; thumbnail: string }[] = [];
    for (const se of media.streamingEpisodes || []) {
      const m = String(se.title || '').match(/^\s*(?:Episode|Ep\.?)\s*(\d+)\s*[-:\u2013]?\s*(.*)$/i);
      if (!m) continue;
      parsedFeed.push({ num: Number(m[1]), title: m[2].trim(), thumbnail: se.thumbnail || '' });
    }

    const byNumber = new Map<number, { title: string; thumbnail: string; overview?: string }>();

    if (parsedFeed.length > 0 && count > 0) {
      const minEp = Math.min(...parsedFeed.map((x) => x.num));
      const maxEp = Math.max(...parsedFeed.map((x) => x.num));

      if (isSequelOrSplit && minEp > 1 && maxEp - minEp + 1 <= count + 2) {
        const offset = minEp - 1;
        for (const entry of parsedFeed) {
          const localEp = entry.num - offset;
          if (localEp >= 1 && localEp <= count && !byNumber.has(localEp)) {
            byNumber.set(localEp, { title: entry.title, thumbnail: entry.thumbnail });
          }
        }
      } else if (!isSequelOrSplit && maxEp <= count + 2) {
        for (const entry of parsedFeed) {
          if (entry.num >= 1 && entry.num <= count && !byNumber.has(entry.num)) {
            byNumber.set(entry.num, { title: entry.title, thumbnail: entry.thumbnail });
          }
        }
      }
    }

    if (byNumber.size < count && TMDB_API_KEY.trim()) {
      const baseTitle = rawTitle
        .replace(/\b(?:Season|S)\s*\d+\b/gi, '')
        .replace(/\b\d+(?:nd|rd|th)\s+Season\b/gi, '')
        .replace(/\b(?:Part|Cour)\s*\d+\b/gi, '')
        .replace(/[:\-–]\s*$/, '')
        .trim();

      const tmdbEpOffset = partNum > 1 ? prequelEpisodes : 0;

      try {
        const key = TMDB_API_KEY.trim();
        const searchJson = await nativeFetchJson(
          `${TMDB_BASE}/search/tv?api_key=${key}&query=${encodeURIComponent(baseTitle)}`
        );
        const match = pickAnimeHit(searchJson.results, baseTitle);
        if (match?.id) {
          const seasonJson = await nativeFetchJson(
            `${TMDB_BASE}/tv/${match.id}/season/${detectedSeason}?api_key=${key}`
          );
          for (const ep of seasonJson.episodes || []) {
            const localEp = ep.episode_number - tmdbEpOffset;
            if (localEp < 1 || (count > 0 && localEp > count)) continue;

            const existing = byNumber.get(localEp);
            byNumber.set(localEp, {
              title: existing?.title || ep.name || '',
              thumbnail: existing?.thumbnail || (ep.still_path ? `${TMDB_IMG}/w300${ep.still_path}` : ''),
              overview: existing?.overview || ep.overview || ''
            });
          }
        }
      } catch { /* fall back to numbered episodes if TMDB lookup fails */ }
    }

    if (count <= 0) count = byNumber.size > 0 ? Math.max(...byNumber.keys()) : 12;

    return Array.from({ length: count }, (_, i) => {
      const n = i + 1;
      const info = byNumber.get(n);
      return {
        season: 1,
        episode: n,
        title: info?.title ? `Episode ${n} - ${info.title}` : `Episode ${n}`,
        overview: info?.overview || '',
        thumbnail: info?.thumbnail || ''
      };
    });
  } catch (err) {
    console.error('AniList episodes failed:', err);
    return numberedEpisodes(1, 12);
  }
}

/**
 * Episode list for one season. tmdb-tv-* uses /tv/{id}/season/{n}; anilist-* ignores `season`
 * (AniList entries are single seasons). Returns numbered fallback cards when a request fails.
 */
export async function fetchSeasonEpisodes(item: MediaItem, season = 1): Promise<EpisodeInfo[]> {
  const key = `${item.id}:${season}`;
  const cached = episodesCache.get(key);
  if (cached) return cached;

  let episodes: EpisodeInfo[];

  if (item.id.startsWith('anilist-')) {
    try {
      episodes = await fetchAnimeEpisodes(item);
    } catch (err) {
      console.error('AniList episodes failed:', err);
      return numberedEpisodes(1, 24);
    }
  } else {
    const m = item.id.match(/^tmdb-tv-(\d+)$/);
    if (!m || !TMDB_API_KEY.trim()) return numberedEpisodes(season, 12);

    try {
      const data = await nativeFetchJson(
        `${TMDB_BASE}/tv/${m[1]}/season/${season}?api_key=${TMDB_API_KEY.trim()}`
      );
      episodes = (data.episodes || []).map((e: any) => ({
        season,
        episode: e.episode_number,
        title: e.name || `Episode ${e.episode_number}`,
        overview: e.overview || '',
        thumbnail: e.still_path ? `${TMDB_IMG}/w300${e.still_path}` : ''
      }));
    } catch (err) {
      console.error('TMDB season failed:', err);
      return numberedEpisodes(season, 12);
    }
  }

  if (episodes.length > 0) episodesCache.set(key, episodes);
  return episodes;
}

export const LIVETV_PREFIX = 'livetv-';
export const LIVETV_CATEGORY: MediaCategory = 'livetv';

const liveChannelsCache = new Map<string, { at: number; data: MediaItem[] }>();

/**
 * Fetches Live TV channels (/catalog/tv/...json) and Live Sport Events (/catalog/events/...json)
 * from the MediaFusion addon configured in stream.ts, returning cached MediaItem[] with category 'livetv'.
 */
export async function fetchLiveTV(): Promise<MediaItem[]> {
  const base = getMediaFusionBase();
  if (!base) return [];

  const cached = liveChannelsCache.get(base);
  if (cached && Date.now() - cached.at < LIVETV_CHANNELS_TTL) return cached.data;

  return runDeduped(`livetv:${base}`, async () => {
    try {
      const manifest = await withDeadline(nativeFetchJson(`${base}/manifest.json`), CATALOG_TIMEOUT);

      const catalogs: { type: 'tv' | 'events'; id: string }[] = (manifest?.catalogs || [])
        .filter(
          (c: any) =>
            (c?.type === 'tv' || c?.type === 'events') &&
            typeof c.id === 'string' &&
            !(Array.isArray(c.extra) && c.extra.some((x: any) => x?.isRequired))
        )
        .map((c: any) => ({ type: c.type as 'tv' | 'events', id: c.id }));

      const pageJobs = catalogs.flatMap((cat) =>
        Array.from({ length: LIVETV_MAX_PAGES }, (_, page) => ({
          cat,
          page,
          skip: page * 25
        }))
      );

      const settled = await Promise.allSettled(
        pageJobs.map(async ({ cat, page, skip }) => {
          const skipParam = page === 0 ? '' : `/skip=${skip}`;
          const url = `${base}/catalog/${cat.type}/${encodeURIComponent(cat.id)}${skipParam}.json`;
          const data = await withDeadline(nativeFetchJson(url), CATALOG_TIMEOUT);
          return {
            cat,
            page,
            metas: Array.isArray(data?.metas) ? data.metas : []
          };
        })
      );

      const seen = new Set<string>();
      const items: MediaItem[] = [];

      for (const res of settled) {
        if (res.status !== 'fulfilled') continue;
        const { cat, metas } = res.value;
        for (const m of metas) {
          if (!m?.id || seen.has(m.id)) continue;
          seen.add(m.id);
          items.push({
            id: `${LIVETV_PREFIX}${m.id}`,
            title: m.name || (cat.type === 'events' ? 'Live Event' : 'Live Channel'),
            category: LIVETV_CATEGORY,
            year: new Date().getFullYear(),
            rating: 'LIVE',
            backdrop: m.background || m.poster || m.logo || '',
            poster: m.poster || m.logo || m.background || '',
            overview: m.description || (cat.type === 'events' ? 'Live Event' : 'Live TV Channel'),
            streams: []
          });
        }
      }

      if (items.length > 0) liveChannelsCache.set(base, { at: Date.now(), data: items });
      return items;
    } catch (err) {
      console.error('Live TV / Events fetch failed:', err);
      return [];
    }
  });
}

// ---------- Per-title recommendations (Home > Recommended For You) ----------

/**
 * Titles similar to one seed, in the provider's rank order (best first), as the same card shape the trending lists use.
 * tmdb-movie-* / tmdb-tv-* use TMDB /recommendations, anilist-* uses AniList's recommendation list. Anything else,
 * and any failure, gives [] so one bad seed never breaks the row.
 */
export async function fetchSeedRecommendations(item: MediaItem): Promise<MediaItem[]> {
  const adult = isAdultEnabled();
  const tmdb = item.id.match(/^tmdb-(movie|tv)-(\d+)$/);
  if (tmdb) {
    if (!TMDB_API_KEY.trim()) return [];
    const type = tmdb[1] as 'movie' | 'tv';
    const cacheKey = `recs:${item.id}:${adultKey(adult)}`;
    const cached = getCachedCards(cacheKey);
    if (cached) return cached;

    return runDeduped(cacheKey, async () => {
      try {
        const url = `${TMDB_BASE}/${type}/${tmdb[2]}/recommendations?api_key=${TMDB_API_KEY.trim()}`;
        const json = await withDeadline(nativeFetchJson(url), CATALOG_TIMEOUT);
        const items: MediaItem[] = (json?.results || [])
          .filter((m: any) => m?.id && (adult || !m.adult))
          .map((m: any) => ({
            id: `tmdb-${type}-${m.id}`,
            title: type === 'movie' ? m.title : m.name,
            category: type as MediaCategory,
            year: Number(String((type === 'movie' ? m.release_date : m.first_air_date) || '').slice(0, 4)) || 2026,
            rating: m.vote_average ? m.vote_average.toFixed(1) : 'N/A',
            backdrop: m.backdrop_path ? `${TMDB_IMG}/w1280${m.backdrop_path}` : '',
            poster: m.poster_path ? `${TMDB_IMG}/w500${m.poster_path}` : '',
            overview: m.overview || 'No description available.',
            isAdult: Boolean(m.adult),
            streams: []
          }));
        setCachedCards(cacheKey, items);
        return items;
      } catch (err) {
        console.error('TMDB recommendations failed:', err);
        return [];
      }
    });
  }

  const anilistId = item.id.startsWith('anilist-') ? Number(item.id.replace(/^anilist-/, '')) : NaN;
  if (!Number.isFinite(anilistId)) return [];

  const cacheKey = `recs:${item.id}:${adultKey(adult)}`;
  const cached = getCachedCards(cacheKey);
  if (cached) return cached;

  return runDeduped(cacheKey, async () => {
    const query = `
      query ($id: Int) {
        Media(id: $id, type: ANIME) {
          recommendations(sort: RATING_DESC, perPage: 20) {
            nodes {
              mediaRecommendation {
                id
                idMal
                format
                title { english romaji }
                seasonYear
                averageScore
                bannerImage
                coverImage { extraLarge }
                description(asHtml: false)
                isAdult
              }
            }
          }
        }
      }
    `;

    try {
      const json = await withDeadline(nativePostJson(ANILIST_URL, { query, variables: { id: anilistId } }), CATALOG_TIMEOUT);
      const nodes = json?.data?.Media?.recommendations?.nodes || [];
      const items: MediaItem[] = nodes
        .map((n: any) => n?.mediaRecommendation)
        .filter((a: any) => a?.id && (adult || !a.isAdult))
        .map((a: any) => ({
          id: `anilist-${a.id}`,
          malId: a.idMal || undefined,
          isTvAnime: a.format === 'TV',
          title: a.title?.english || a.title?.romaji || '',
          category: 'anime' as MediaCategory,
          year: a.seasonYear || 2026,
          rating: a.averageScore ? (a.averageScore / 10).toFixed(1) : 'N/A',
          backdrop: a.bannerImage || a.coverImage?.extraLarge || '',
          poster: a.coverImage?.extraLarge || '',
          overview: (a.description || '').replace(/<[^>]*>?/gm, ''),
          isAdult: Boolean(a.isAdult),
          streams: []
        }));
      setCachedCards(cacheKey, items);
      return items;
    } catch (err) {
      console.error('AniList recommendations failed:', err);
      return [];
    }
  });
}

const HANIME_INDEX_URL = 'hanime-index.json';
const HANIME_INDEX_TTL = 6 * 60 * 60 * 1000;
let hanimeIndexAt = 0;
let hanimeInflight: Promise<boolean> | null = null;

/**
 * The index ships next to the page, so it is read by the page itself, resolved against the page URL. It must not go
 * through nativeFetchJson: that hands the string to the host's HttpClient, which rejects a relative URI ("An invalid
 * request URI was provided"). If the in-page read fails on an http(s) origin, the host is tried with the absolute URL.
 */
async function loadHanimeIndexFile(): Promise<unknown> {
  const url = new URL(HANIME_INDEX_URL, document.baseURI).href;
  let res: Response;
  try {
    res = await fetch(url);
  } catch (err) {
    if (!/^https?:/i.test(url)) throw new Error(`Could not read ${url}: ${String(err)}`);
    return nativeFetchJson(url);
  }
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    // Servers fall back to index.html for a path they do not have, so HTML here means the file is not being served.
    throw new Error(`${url} did not return JSON (got ${text.trimStart().startsWith('<') ? 'an HTML page' : 'invalid data'}). Is hanime-index.json in the served folder (e.g. public/)?`);
  }
}

/** Loads the index at most once per 6h. Never throws: a miss simply leaves hanime sources off. */
export function ensureHanimeIndex(): Promise<boolean> {
  if (hanimeIndexAt && Date.now() - hanimeIndexAt < HANIME_INDEX_TTL) return Promise.resolve(true);
  if (hanimeInflight) return hanimeInflight;

  hanimeInflight = (async () => {
    try {
      const rows = await withDeadline(loadHanimeIndexFile(), CATALOG_TIMEOUT);
      if (!Array.isArray(rows) || rows.length === 0) return false;
      setHanimeIndex(rows as HanimeEntry[]);
      hanimeIndexAt = Date.now();
      return true;
    } catch (err) {
      console.error('Hanime index failed:', err);
      return false;
    } finally {
      hanimeInflight = null;
    }
  })();

  return hanimeInflight;
}

export function clearHanimeCache(): void {
  hanimeIndexAt = 0;
  hanimeInflight = null;
  clearHanimeIndex();
}