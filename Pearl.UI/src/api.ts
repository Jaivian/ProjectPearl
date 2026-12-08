import { catalogData, type MediaCategory, type MediaItem } from './data';

const TMDB_API_KEY = '63f16b494b9c234af1a87fa7c0e488ac';
const TMDB_BASE = ['https:/', 'api.themoviedb.org', '3'].join('/');
const TMDB_IMG = ['https:/', 'image.tmdb.org', 't', 'p'].join('/');
const ANILIST_URL = ['https:/', 'graphql.anilist.co'].join('/');
const SPORTS_BASE = 'https://' + ['thesportsdb.com', 'api', 'v1', 'json', '123'].join('/');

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

function nativePostJson(url: string, bodyObj: unknown): Promise<any> {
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

export async function fetchTrendingMovies(): Promise<MediaItem[]> {
  if (!TMDB_API_KEY.trim()) return catalogData.filter((i) => i.category === 'movie');

  try {
    const key = TMDB_API_KEY.trim();
    const [p1, p2, p3] = await Promise.all([
      nativeFetchJson(`${TMDB_BASE}/trending/movie/week?api_key=${key}&page=1`),
      nativeFetchJson(`${TMDB_BASE}/trending/movie/week?api_key=${key}&page=2`),
      nativeFetchJson(`${TMDB_BASE}/trending/movie/week?api_key=${key}&page=3`)
    ]);

    const raw = [...(p1.results || []), ...(p2.results || []), ...(p3.results || [])];
    const seen = new Set<number>();

    return raw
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
        streams: []
      }));
  } catch (err) {
    console.error('TMDB Movies failed:', err);
    return catalogData.filter((i) => i.category === 'movie');
  }
}

export async function fetchTrendingTV(): Promise<MediaItem[]> {
  if (!TMDB_API_KEY.trim()) return catalogData.filter((i) => i.category === 'tv');

  try {
    const key = TMDB_API_KEY.trim();
    const [p1, p2, p3] = await Promise.all([
      nativeFetchJson(`${TMDB_BASE}/trending/tv/week?api_key=${key}&page=1`),
      nativeFetchJson(`${TMDB_BASE}/trending/tv/week?api_key=${key}&page=2`),
      nativeFetchJson(`${TMDB_BASE}/trending/tv/week?api_key=${key}&page=3`)
    ]);

    const raw = [...(p1.results || []), ...(p2.results || []), ...(p3.results || [])];
    const seen = new Set<number>();

    return raw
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
        streams: []
      }));
  } catch (err) {
    console.error('TMDB TV failed:', err);
    return catalogData.filter((i) => i.category === 'tv');
  }
}

export async function fetchSportsEvents(): Promise<MediaItem[]> {
  try {
    // Fetches recent/upcoming events across major leagues (e.g. NBA 4387, NFL 4391, F1 4370, EPL 4328)
    const leagues = ['4387', '4391', '4370', '4328'];
    const responses = await Promise.all(
      leagues.map((id) => nativeFetchJson(`${SPORTS_BASE}/eventspastleague.php?id=${id}`))
    );

    const events = responses.flatMap((r) => (r.events || []).slice(0, 4));
    if (events.length === 0) return catalogData.filter((i) => i.category === 'sports');

    return events.map((ev: any) => ({
      id: `sports-${ev.idEvent}`,
      title: ev.strEvent || 'Sports Event',
      category: 'sports' as MediaCategory,
      year: ev.dateEvent ? Number(ev.dateEvent.slice(0, 4)) : 2026,
      rating: ev.strLeague || 'SPORTS',
      backdrop: ev.strThumb || ev.strBanner || 'https://unsplash.com',
      poster: ev.strThumb || ev.strSquare || 'https://unsplash.com',
      overview: ev.strDescriptionEN || `${ev.strLeague} • ${ev.dateEvent || ''} ${ev.strVenue ? `at ${ev.strVenue}` : ''}`,
      streams: []
    }));
  } catch (err) {
    console.error('Sports fetch failed:', err);
    return catalogData.filter((i) => i.category === 'sports');
  }
}

export async function fetchTrendingAnime(): Promise<MediaItem[]> {
  const query = `
    query {
      Page(page: 1, perPage: 50) {
        media(type: ANIME, sort: TRENDING_DESC) {
          id
          title { english romaji }
          seasonYear
          averageScore
          bannerImage
          coverImage { extraLarge }
          description(asHtml: false)
        }
      }
    }
  `;

  try {
    const json = await nativePostJson(ANILIST_URL, { query });
    const list = json?.data?.Page?.media || [];

    return list.map((a: any) => ({
      id: `anilist-${a.id}`,
      title: a.title.english || a.title.romaji,
      category: 'anime' as MediaCategory,
      year: a.seasonYear || 2026,
      rating: a.averageScore ? (a.averageScore / 10).toFixed(1) : 'N/A',
      backdrop: a.bannerImage || a.coverImage.extraLarge,
      poster: a.coverImage.extraLarge,
      overview: (a.description || '').replace(/<[^>]*>?/gm, ''),
      streams: []
    }));
  } catch (err) {
    console.error('AniList trending failed:', err);
    return catalogData.filter((i) => i.category === 'anime');
  }
}

const categoryCache = new Map<string, MediaItem[]>();

export async function fetchCategoryMovies(): Promise<MediaItem[]> {
  if (categoryCache.has('movie')) return categoryCache.get('movie')!;
  if (!TMDB_API_KEY.trim()) return catalogData.filter((i) => i.category === 'movie');

  try {
    const key = TMDB_API_KEY.trim();
    const pages = await Promise.all(
      [1, 2, 3, 4, 5, 6].map((p) =>
        nativeFetchJson(`${TMDB_BASE}/movie/popular?api_key=${key}&page=${p}`)
      )
    );
    const seen = new Set<number>();
    const items: MediaItem[] = [];

    for (const page of pages) {
      for (const m of page.results || []) {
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
          streams: []
        });
      }
    }

    if (items.length > 0) categoryCache.set('movie', items);
    return items;
  } catch (err) {
    console.error('Category movies failed:', err);
    return catalogData.filter((i) => i.category === 'movie');
  }
}

export async function fetchCategoryTV(): Promise<MediaItem[]> {
  if (categoryCache.has('tv')) return categoryCache.get('tv')!;
  if (!TMDB_API_KEY.trim()) return catalogData.filter((i) => i.category === 'tv');

  try {
    const key = TMDB_API_KEY.trim();
    const pages = await Promise.all(
      [1, 2, 3, 4, 5, 6].map((p) =>
        nativeFetchJson(`${TMDB_BASE}/tv/popular?api_key=${key}&page=${p}`)
      )
    );
    const seen = new Set<number>();
    const items: MediaItem[] = [];

    for (const page of pages) {
      for (const t of page.results || []) {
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
          streams: []
        });
      }
    }

    if (items.length > 0) categoryCache.set('tv', items);
    return items;
  } catch (err) {
    console.error('Category TV failed:', err);
    return catalogData.filter((i) => i.category === 'tv');
  }
}

export async function fetchCategoryAnime(): Promise<MediaItem[]> {
  if (categoryCache.has('anime')) return categoryCache.get('anime')!;

  const query = `
    query ($page: Int) {
      Page(page: $page, perPage: 50) {
        media(type: ANIME, sort: [TRENDING_DESC, POPULARITY_DESC]) {
          id
          title { english romaji }
          seasonYear
          averageScore
          bannerImage
          coverImage { extraLarge }
          description(asHtml: false)
        }
      }
    }
  `;

  try {
    const pages = await Promise.all(
      [1, 2, 3, 4].map((page) => nativePostJson(ANILIST_URL, { query, variables: { page } }))
    );
    const seen = new Set<number>();
    const items: MediaItem[] = [];

    for (const json of pages) {
      for (const a of json?.data?.Page?.media || []) {
        if (!a?.id || seen.has(a.id)) continue;
        seen.add(a.id);
        items.push({
          id: `anilist-${a.id}`,
          title: a.title.english || a.title.romaji,
          category: 'anime',
          year: a.seasonYear || 2026,
          rating: a.averageScore ? (a.averageScore / 10).toFixed(1) : 'N/A',
          backdrop: a.bannerImage || a.coverImage.extraLarge,
          poster: a.coverImage.extraLarge,
          overview: (a.description || '').replace(/<[^>]*>?/gm, ''),
          streams: []
        });
      }
    }

    if (items.length > 0) categoryCache.set('anime', items);
    return items;
  } catch (err) {
    console.error('Category anime failed:', err);
    return catalogData.filter((i) => i.category === 'anime');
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

  const animeQuery = `
    query ($search: String) {
      Page(page: 1, perPage: 25) {
        media(type: ANIME, search: $search) {
          id
          title { english romaji }
          seasonYear
          averageScore
          bannerImage
          coverImage { extraLarge }
          description(asHtml: false)
        }
      }
    }
  `;

  try {
    const aniJson = await nativePostJson(ANILIST_URL, { query: animeQuery, variables: { search: query } });
    const aniItems = aniJson?.data?.Page?.media || [];

    for (const a of aniItems) {
      results.push({
        id: `anilist-${a.id}`,
        title: a.title.english || a.title.romaji,
        category: 'anime',
        year: a.seasonYear || 2026,
        rating: a.averageScore ? (a.averageScore / 10).toFixed(1) : 'N/A',
        backdrop: a.bannerImage || a.coverImage.extraLarge,
        poster: a.coverImage.extraLarge,
        overview: (a.description || '').replace(/<[^>]*>?/gm, ''),
        streams: []
      });
    }
  } catch (err) {
    console.error('AniList search failed:', err);
  }

  if (TMDB_API_KEY.trim()) {
    try {
      const tmdbJson = await nativeFetchJson(`${TMDB_BASE}/search/multi?api_key=${TMDB_API_KEY.trim()}&query=${encodeURIComponent(query)}`);
      for (const m of (tmdbJson.results || []).slice(0, 20)) {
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
          streams: []
        });
      }
    } catch (err) {
      console.error('TMDB search failed:', err);
    }
  }

  return results;
}

// ---------------------------------------------------------------------------
// Append this block to the bottom of src/api.ts.
// It uses TMDB_API_KEY, TMDB_BASE, TMDB_IMG, ANILIST_URL, nativeFetchJson and
// MediaItem, which already exist in that file.
// ---------------------------------------------------------------------------

export interface EpisodeInfo {
  season: number;
  episode: number;
  title: string;
  overview: string;
  thumbnail: string; // '' when the source has no still/thumbnail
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

      // Continuous numbering on a sequel/part (e.g., Eps 13..25 or 26..37)
      if (isSequelOrSplit && minEp > 1 && maxEp - minEp + 1 <= count + 2) {
        const offset = minEp - 1;
        for (const entry of parsedFeed) {
          const localEp = entry.num - offset;
          if (localEp >= 1 && localEp <= count && !byNumber.has(localEp)) {
            byNumber.set(localEp, { title: entry.title, thumbnail: entry.thumbnail });
          }
        }
      }
      // Season 1 Part 1 only (blocks Season 1 feeds from leaking onto Season 2/3 or Part 2)
      else if (!isSequelOrSplit && maxEp <= count + 2) {
        for (const entry of parsedFeed) {
          if (entry.num >= 1 && entry.num <= count && !byNumber.has(entry.num)) {
            byNumber.set(entry.num, { title: entry.title, thumbnail: entry.thumbnail });
          }
        }
      }
    }

    // Fill missing episode metadata from TMDB using exact season + Part 2 episode offset
    if (byNumber.size < count && TMDB_API_KEY.trim()) {
      const baseTitle = rawTitle
        .replace(/\b(?:Season|S)\s*\d+\b/gi, '')
        .replace(/\b\d+(?:nd|rd|th)\s+Season\b/gi, '')
        .replace(/\b(?:Part|Cour)\s*\d+\b/gi, '')
        .replace(/[:\-–]\s*$/, '')
        .trim();

      // If this is Part 2+ of a season, TMDB stores its episodes after the prequel's episodes in the same season
      const tmdbEpOffset = partNum > 1 ? prequelEpisodes : 0;

      try {
        const key = TMDB_API_KEY.trim();
        const searchJson = await nativeFetchJson(
          `${TMDB_BASE}/search/tv?api_key=${key}&query=${encodeURIComponent(baseTitle)}`
        );
        const match = (searchJson.results || [])[0];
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
      return numberedEpisodes(season, 12); // not cached, so a retry can succeed
    }
  }

  if (episodes.length > 0) episodesCache.set(key, episodes);
  return episodes;
}


