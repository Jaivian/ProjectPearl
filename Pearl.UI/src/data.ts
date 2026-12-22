export type MediaCategory = "movie" | "tv" | "anime" | "sports" | "livetv"

export interface StreamingSource {
    id: string
    label: string
    quality: "4K HDR" | "1080p" | "720p" | "LIVE HLS" | "Auto"
    size: string
    seeders: number
    magnetOrURL: string
}

export interface MediaItem {
    id: string
    title: string
    category: MediaCategory
    year: number
    rating: string
    backdrop: string
    poster: string
    overview: string
    episodes?: string[]
    streams: StreamingSource[]
    malId?: number
    /** Anime only: true when AniList's format is TV. */
    isTvAnime?: boolean
    /** True for titles the source (TMDB `adult` / AniList `isAdult`) flags as 18+. Shown only when "Include 18+ Content" is on. */
    isAdult?: boolean
}

export const catalogData: MediaItem[] = [
     {
    id: 'm1',
    title: 'Dune: Part Two',
    category: 'movie',
    year: 2024,
    rating: '8.6',
    backdrop: 'https://unsplash.com',
    poster: 'https://unsplash.com',
    overview: 'Paul Atreides unites with Chani and the Fremen while on a warpath of revenge against the conspirators who destroyed his family.',
    streams: [
      { id: 's1', label: 'Dune.Part.Two.2024.2160p.WEB-DL.DDP5.1.Atmos.HEVC', quality: '4K HDR', size: '18.4 GB', seeders: 1420, magnetOrURL: 'magnet:?xt=urn:btih:sample_dune_4k' },
      { id: 's2', label: 'Dune.Part.Two.2024.1080p.BluRay.x264', quality: '1080p', size: '3.2 GB', seeders: 2890, magnetOrURL: 'magnet:?xt=urn:btih:sample_dune_1080p' }
    ]
  },
  {
    id: 'm2',
    title: 'Blade Runner 2049',
    category: 'movie',
    year: 2017,
    rating: '8.0',
    backdrop: 'https://unsplash.com',
    poster: 'https://unsplash.com',
    overview: 'Young Blade Runner K’s discovery of a long-buried secret leads him to track down former Blade Runner Rick Deckard.',
    streams: [
      { id: 's3', label: 'Blade.Runner.2049.2160p.UHD.Remux.HEVC', quality: '4K HDR', size: '24.1 GB', seeders: 640, magnetOrURL: 'magnet:?xt=urn:btih:sample_br2049' }
    ]
  },
  {
    id: 'a1',
    title: 'Cyberpunk: Edgerunners',
    category: 'anime',
    year: 2022,
    rating: '8.3',
    backdrop: 'https://unsplash.com',
    poster: 'https://unsplash.com',
    overview: 'A street kid trying to survive in a technology and body modification-obsessed city of the future becomes an edgerunner.',
    episodes: ['Ep 1: Let You Down', 'Ep 2: Like a Boy', 'Ep 3: Smooth Criminal', 'Ep 4: Lucky You'],
    streams: [
      { id: 's4', label: '[SubsPlease] Cyberpunk Edgerunners - 01 (1080p) [Dual-Audio].mkv', quality: '1080p', size: '1.4 GB', seeders: 950, magnetOrURL: 'magnet:?xt=urn:btih:sample_edgerunners' }
    ]
  },
  {
    id: 'a2',
    title: 'Frieren: Beyond Journey’s End',
    category: 'anime',
    year: 2023,
    rating: '9.1',
    backdrop: 'https://unsplash.com',
    poster: 'https://unsplash.com',
    overview: 'After a ten-year quest alongside the Hero Himmel, the elven mage Frieren embarks on a new journey to understand human life.',
    episodes: ['Ep 1: The Journey’s End', 'Ep 2: It Didn’t Have to Be Magic', 'Ep 3: Killing Magic'],
    streams: [
      { id: 's5', label: '[Erai-raws] Sousou no Frieren - 01 [1080p][Multiple Subtitle].mkv', quality: '1080p', size: '1.3 GB', seeders: 1120, magnetOrURL: 'magnet:?xt=urn:btih:sample_frieren' }
    ]
  },
  {
    id: 't1',
    title: 'Severance',
    category: 'tv',
    year: 2022,
    rating: '8.7',
    backdrop: 'https://unsplash.com',
    poster: 'https://unsplash.com',
    overview: 'Mark leads a team of office workers whose memories have been surgically divided between their work and personal lives.',
    episodes: ['S01E01: Good News About Hell', 'S01E02: Half Loop', 'S01E03: In Perpetuity'],
    streams: [
      { id: 's6', label: 'Severance.S01E01.2160p.ATVP.WEB-DL.DDP5.1.DV.HEVC', quality: '4K HDR', size: '5.8 GB', seeders: 780, magnetOrURL: 'magnet:?xt=urn:btih:sample_severance' }
    ]
  },
  {
    id: 'sp1',
    title: 'Formula 1: Grand Prix Replay & Live Feed',
    category: 'sports',
    year: 2026,
    rating: 'LIVE',
    backdrop: 'https://unsplash.com',
    poster: 'https://unsplash.com',
    overview: '60fps main race feed and full weekend qualifying replay with multi-audio commentary.',
    streams: [
      { id: 's7', label: 'F1.2026.Main.Feed.1080p60.SkyF1.HLS', quality: 'LIVE HLS', size: 'Stream', seeders: 999, magnetOrURL: 'http://127.0.0' },
      { id: 's8', label: 'Formula1.2026.Race.Replay.2160p50.HEVC.mkv', quality: '4K HDR', size: '14.2 GB', seeders: 530, magnetOrURL: 'magnet:?xt=urn:btih:sample_f1' }
    ]
  }
]