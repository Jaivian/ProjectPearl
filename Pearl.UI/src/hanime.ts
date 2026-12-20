import type { MediaItem, StreamingSource } from './data';

export interface HanimeEntry {
  slug: string;
  franchise: string;
  ep: number;
}

let index: Map<string, Map<number, HanimeEntry>> | null = null;

/** item.malId -> franchise slug. The durable override: survives AniList id churn. */
const MAL_OVERRIDES: Record<number, string> = {};

/** MediaItem.id -> franchise slug, for entries with no MAL id. */
const ID_OVERRIDES: Record<string, string> = {};

/** MediaItem.id -> episodes to subtract. Rare: fetchAnimeEpisodes already localizes numbering. */
const EPISODE_OFFSETS: Record<string, number> = {};

function franchiseKey(title: string): string {
  return title
    .replace(/\b(?:Season|S)\s*\d+\b/gi, '')
    .replace(/\b\d+(?:nd|rd|th)\s+Season\b/gi, '')
    .replace(/\b(?:Part|Cour)\s*\d+\b/gi, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function setHanimeIndex(rows: HanimeEntry[]): void {
  const next = new Map<string, Map<number, HanimeEntry>>();
  for (const row of rows) {
    if (!row?.slug || !row.franchise) continue;
    let eps = next.get(row.franchise);
    if (!eps) next.set(row.franchise, (eps = new Map()));
    eps.set(row.ep, row);
  }
  index = next;
}

export function clearHanimeIndex(): void {
  index = null;
}

export function isHanimeStream(stream: StreamingSource | null): boolean {
  if (!stream) return false;
  try {
    return new URL(stream.magnetOrURL).hostname === 'hanime.tv';
  } catch {
    return false;
  }
}

function resolveFranchise(item: MediaItem): string | null {
  if (!index) return null;

  const mal = item.malId;
  if (mal && MAL_OVERRIDES[mal]) return MAL_OVERRIDES[mal] ?? null;

  const byId = ID_OVERRIDES[item.id];
  if (byId) return byId;

  const key = franchiseKey(item.title);
  if (index.has(key)) return key;

  // "bible-black-2nd-season" -> "bible-black": longest prefix wins.
  for (const franchise of index.keys()) {
    if (key.startsWith(`${franchise}-`)) return franchise;
  }
  return null;
}

export function getHanimeSource(
  item: MediaItem,
  season: number,
  episode: number
): StreamingSource | null {
  if (item.category !== 'anime' || season > 1) return null;

  const franchise = resolveFranchise(item);
  if (!franchise) return null;

  const ep = episode - (EPISODE_OFFSETS[item.id] ?? 0);
  if (ep < 1) return null;

  const entry = index?.get(franchise)?.get(ep);
  if (!entry) return null;

  return {
    id: `hanime:${entry.slug}`,
    label: 'Hanime • Sub',
    quality: '720p',
    size: 'Embed',
    seeders: 0,
    magnetOrURL: `https://hanime.tv/videos/hentai/${encodeURIComponent(entry.slug)}`
  };
}