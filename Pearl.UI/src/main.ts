import './style.css';
import { type MediaCategory, type MediaItem, type StreamingSource } from './data';
import {
  fetchTrendingAnime,
  fetchTrendingMovies,
  fetchTrendingTV,
  fetchCategoryMovies,
  fetchCategoryTV,
  fetchCategoryAnime,
  fetchSportsEvents,
  fetchLiveTV,
  searchAllCatalog,
  fetchSeasonEpisodes,
  fetchTvSeasons,
  type EpisodeInfo
} from './api';
import { deleteSource, getEmbedStreams, getOutOfBoxStreams, getSavedSources, saveSource } from './stream';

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

let activeCategory: 'all' | MediaCategory = 'all';
let searchQuery = '';
let searchDebounce: number | undefined;
let isPlaying = false;
let hudTimeout: number | undefined;

let moviesCache: MediaItem[] = [];
let tvCache: MediaItem[] = [];
let animeCache: MediaItem[] = [];
let sportsCache: MediaItem[] = [];
let liveTvCache: MediaItem[] = [];

const heroBanner = document.getElementById('hero-banner')!;
const carouselsContainer = document.getElementById('carousels-container')!;
const detailModal = document.getElementById('detail-modal') as HTMLDialogElement;
const modalBody = document.getElementById('modal-body')!;
const playerOverlay = document.getElementById('player-overlay')!;
const hudTitle = document.getElementById('hud-title')!;
const hudStats = document.getElementById('hud-stream-stats')!;
const btnPlayPause = document.getElementById('btn-play-pause')!;
const timeline = document.getElementById('timeline')!;
const timelineProgress = document.getElementById('timeline-progress')!;
const timeDisplay = document.getElementById('time-display')!;
const audioSelect = document.getElementById('audio-track-select') as HTMLSelectElement;
const subSelect = document.getElementById('sub-track-select') as HTMLSelectElement;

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
    if (el.scrollWidth > el.clientWidth + 4) {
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

  // Smooth touchpad-like momentum glide on release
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

function renderHero(item: MediaItem) {
  if (!item) return;
  heroBanner.style.backgroundImage = `url('${item.backdrop}')`;
  heroBanner.innerHTML = `
    <div class="hero-content">
      <span class="hero-badge">FEATURED • ${item.category.toUpperCase()}</span>
      <h2 class="hero-title">${item.title}</h2>
      <p class="hero-overview">${item.overview}</p>
      <button class="btn-primary" id="hero-watch-btn">▶ Watch Now</button>
    </div>
  `;
  document.getElementById('hero-watch-btn')?.addEventListener('click', () => openDetailModal(item));
}

function createCardElement(item: MediaItem): HTMLElement {
  const card = document.createElement('div');
  card.className = 'media-card';
  card.innerHTML = `
    <img src="${item.poster}" alt="${item.title}" loading="lazy" />
    <span class="card-rating">★ ${item.rating}</span>
    <div class="card-overlay">
      <div class="card-title">${item.title}</div>
      <div class="card-meta">${item.year} • ${item.category.toUpperCase()}</div>
    </div>
  `;
  card.addEventListener('click', () => openDetailModal(item));
  return card;
}

function renderSections(sections: { title: string; items: MediaItem[] }[], gridMode = false) {
  carouselsContainer.innerHTML = '';

  // Update the Hero Banner to match the first item of the active tab/section
  const leadItem = sections.find((s) => s.items.length > 0)?.items[0];
  if (leadItem) {
    renderHero(leadItem);
  }

  for (const sec of sections) {
    if (!sec.items.length) continue;

    const section = document.createElement('section');
    section.className = `carousel-section${gridMode ? ' grid-mode' : ''}`;

    const heading = document.createElement('h2');
    heading.className = 'carousel-title';
    heading.textContent = sec.title;
    section.appendChild(heading);

    const row = document.createElement('div');
    row.className = 'carousel-row';

    for (const item of sec.items) {
      const card = createCardElement(item);
      card.addEventListener('mouseenter', () => renderHero(item));
      row.appendChild(card);
    }

    section.appendChild(row);
    carouselsContainer.appendChild(section);
  }
}

async function refreshCatalogView() {
  if (searchQuery.trim().length > 1) {
    carouselsContainer.innerHTML = `<p style="color: var(--text-muted);">Searching "${searchQuery}"...</p>`;
    const results = await searchAllCatalog(searchQuery);
    renderSections([{ title: `Search Results for "${searchQuery}" (${results.length})`, items: results }], true);
    return;
  }

  if (activeCategory === 'all') {
    renderSections(
      [
        { title: 'Trending Movies', items: moviesCache },
        { title: 'Popular Anime (Live AniList)', items: animeCache },
        { title: 'Top TV Shows', items: tvCache },
        { title: 'Live & Replay Sports', items: sportsCache }
      ],
      true
    );
  } else if (activeCategory === 'movie') {
    if (moviesCache.length > 0) renderSections([{ title: `Movies (${moviesCache.length})`, items: moviesCache }], true);
    const fullMovies = await fetchCategoryMovies();
    if (activeCategory === 'movie' && fullMovies.length > 0) {
      moviesCache = fullMovies;
      renderSections([{ title: `Movies (${fullMovies.length})`, items: fullMovies }], true);
    }
  } else if (activeCategory === 'anime') {
    if (animeCache.length > 0) renderSections([{ title: `Anime (${animeCache.length})`, items: animeCache }], true);
    const fullAnime = await fetchCategoryAnime();
    if (activeCategory === 'anime' && fullAnime.length > 0) {
      animeCache = fullAnime;
      renderSections([{ title: `Anime (${fullAnime.length})`, items: fullAnime }], true);
    }
  } else if (activeCategory === 'tv') {
    if (tvCache.length > 0) renderSections([{ title: `TV Shows (${tvCache.length})`, items: tvCache }], true);
    const fullTV = await fetchCategoryTV();
    if (activeCategory === 'tv' && fullTV.length > 0) {
      tvCache = fullTV;
      renderSections([{ title: `TV Shows (${fullTV.length})`, items: fullTV }], true);
    }
  } else if (activeCategory === 'sports') {
    renderSections([{ title: 'Live & Replay Sports', items: sportsCache }], true);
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
  }
}

// Bumped every time the modal body is rebuilt, so late async results from an old modal are dropped.
let modalSession = 0;

function createEpisodeCard(
  item: MediaItem,
  ep: EpisodeInfo,
  onSelect: (ep: EpisodeInfo) => void
): HTMLElement {
  const card = document.createElement('div');
  card.className = 'episode-card';
  card.tabIndex = 0;
  card.setAttribute('role', 'button');
  card.dataset.episode = String(ep.episode);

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

  card.append(thumb, info);

  card.addEventListener('click', () => onSelect(ep));
  card.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onSelect(ep);
    }
  });

  return card;
}

async function openDetailModal(item: MediaItem) {
  const session = ++modalSession;
  const isSeries = item.category === 'tv' || item.category === 'anime';
  let selectedSeason = 1;
  let selectedEpisode = 1;

  modalBody.innerHTML = `
    <div class="modal-header-banner" style="background-image: url('${item.backdrop}')">
      <button class="modal-close" id="close-modal-btn">✕</button>
      <div style="position: relative; z-index: 2;">
        <h2 style="font-size: 1.9rem;">${item.title}</h2>
        <span style="color: var(--text-muted); font-size: 0.9rem;">${item.year} • ★ ${item.rating}</span>
      </div>
    </div>
    <div class="modal-body-inner">
      <p style="color: var(--text-muted); line-height: 1.5; margin-top: 8px;">${item.overview}</p>
      ${
        isSeries
          ? `
        ${
          item.category === 'tv'
            ? `<div class="season-bar">
                <label>Season <select id="season-select" class="hud-select"></select></label>
              </div>`
            : ''
        }
        <div class="episode-grid" id="episode-grid"><p class="episode-status">Loading episodes...</p></div>`
          : ''
      }
      <div style="display: flex; align-items: center; justify-content: space-between; margin-top: 20px; gap: 10px; flex-wrap: wrap;">
        <h3 style="font-size: 1rem; margin: 0;">Available Streams</h3>
        <div id="stream-filter-bar" style="display: flex; gap: 6px;">
          <button type="button" class="pill active" data-stream-filter="all">All</button>
          <button type="button" class="pill" data-stream-filter="http">⚡ Direct / Embed</button>
          <button type="button" class="pill" data-stream-filter="torrent">🧲 Torrents</button>
        </div>
      </div>
      <div class="stream-list" id="modal-stream-list">
        <p style="color: var(--text-muted); font-size: 0.9rem;">Finding streams...</p>
      </div>
    </div>
  `;

  document.getElementById('close-modal-btn')?.addEventListener('click', () => detailModal.close());
  detailModal.showModal();

  const streamList = document.getElementById('modal-stream-list')!;
  const episodeGrid = document.getElementById('episode-grid');
  const seasonSelect = document.getElementById('season-select') as HTMLSelectElement | null;

  const filterBar = document.getElementById('stream-filter-bar');
  let streamFilter: 'all' | 'http' | 'torrent' = 'all';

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
    lastLoadedEpisodeKey = `${selectedSeason}:${selectedEpisode}`;
    streamList.innerHTML = `<p style="color: var(--text-muted); font-size: 0.9rem;">Finding streams...</p>`;

    const displayItem: MediaItem & { selectedSeason?: number; selectedEpisode?: number } = isSeries
      ? {
          ...item,
          title:
            item.category === 'tv'
              ? `${item.title} • S${String(selectedSeason).padStart(2, '0')}E${String(selectedEpisode).padStart(2, '0')}`
              : `${item.title} • Ep ${selectedEpisode}`,
          selectedSeason,
          selectedEpisode
        }
      : item;

    const renderStreamRows = (streams: StreamingSource[]) => {
      if (isStale(gen)) return;

      const backupMagnets = streams
        .filter((s) => s.magnetOrURL.toLowerCase().startsWith('magnet:?'))
        .sort((a, b) => (b.seeders ?? 0) - (a.seeders ?? 0))
        .map((s) => s.magnetOrURL);

      if (backupMagnets.length > 0) {
        sendToHost({ action: 'PREFETCH_STREAMS', uris: backupMagnets.slice(0, 3) });
      }

      const visibleStreams = applyStreamFilter(streams);
      streamList.innerHTML = '';

      if (visibleStreams.length === 0) {
        streamList.innerHTML = `<p style="color: var(--text-muted); font-size: 0.9rem;">No streams match this filter.</p>`;
        return;
      }

      visibleStreams.forEach((stream) => {
        const isHttp = !stream.magnetOrURL.toLowerCase().startsWith('magnet:?');
        const row = document.createElement('div');
        row.className = 'stream-item';
        row.innerHTML = `
          <div>
            <div style="font-weight: 600; font-size: 0.92rem;">${stream.label}</div>
            <div style="font-size: 0.78rem; color: var(--text-muted); margin-top: 3px;">
              ${isHttp ? 'Instant HTTP / Embed' : `Size: ${stream.size} • Seeders: ${stream.seeders}`}
            </div>
          </div>
          <div class="stream-badges">
            <span class="pill quality">${stream.quality}</span>
            <span class="pill">▶ Play</span>
          </div>
        `;
        row.addEventListener('click', () =>
          startPlayback(displayItem, stream, backupMagnets, selectedSeason, selectedEpisode)
        );
        streamList.appendChild(row);
      });
    };

    const embedStreams = await getEmbedStreams(item, selectedSeason, selectedEpisode);
    if (isStale(gen)) return;
    if (embedStreams.length > 0) {
      renderStreamRows(embedStreams);
    }

    const outOfBoxStreams = await getOutOfBoxStreams(item, selectedSeason, selectedEpisode);
    if (isStale(gen)) return;

    const allStreams = [...embedStreams, ...outOfBoxStreams];
    if (allStreams.length === 0) {
      streamList.innerHTML = `<p style="color: var(--text-muted); font-size: 0.9rem;">No streams found for this episode.</p>`;
      return;
    }

    renderStreamRows(allStreams);
  };

  filterBar?.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest('button[data-stream-filter]') as HTMLButtonElement | null;
    if (!btn) return;
    streamFilter = (btn.dataset.streamFilter as 'all' | 'http' | 'torrent') || 'all';
    filterBar.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === btn));
    loadStreamsForSelection();
  });

  // ---- episode cards (TV and anime) ----
  const markActiveEpisode = () => {
    episodeGrid?.querySelectorAll<HTMLElement>('.episode-card').forEach((card) => {
      card.classList.toggle('active', Number(card.dataset.episode) === selectedEpisode);
    });
  };

  const selectEpisode = (ep: EpisodeInfo) => {
    selectedSeason = ep.season;
    selectedEpisode = ep.episode;
    lastLoadedEpisodeKey = `${selectedSeason}:${selectedEpisode}`;
    markActiveEpisode();
    loadStreamsForSelection();
  };

  const renderEpisodes = (episodes: EpisodeInfo[]) => {
    if (!episodeGrid) return;
    episodeGrid.innerHTML = '';

    if (episodes.length === 0) {
      episodeGrid.innerHTML = `<p class="episode-status">No episodes listed for this season yet.</p>`;
      return;
    }

    if (!episodes.some((e) => e.episode === selectedEpisode)) selectedEpisode = episodes[0].episode;

    const frag = document.createDocumentFragment();
    episodes.forEach((ep) => frag.appendChild(createEpisodeCard(item, ep, selectEpisode)));
    episodeGrid.appendChild(frag);

    markActiveEpisode();
    episodeGrid.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
  };

  const loadEpisodes = async () => {
    const gen = ++episodeGeneration;
    lastLoadedEpisodeKey = '';
    if (episodeGrid) episodeGrid.innerHTML = `<p class="episode-status">Loading episodes...</p>`;

    const episodes = await fetchSeasonEpisodes(item, selectedSeason);
    if (gen !== episodeGeneration || session !== modalSession) return;

    renderEpisodes(episodes);
    if (episodes.length === 0) {
      streamList.innerHTML = '';
      return;
    }

    const key = `${selectedSeason}:${selectedEpisode}`;
    if (lastLoadedEpisodeKey !== key) {
      await loadStreamsForSelection();
    }
  };

  const initSeries = async () => {
    if (item.category === 'tv' && seasonSelect) {
      const seasons = await fetchTvSeasons(item);
      if (session !== modalSession) return;

      seasonSelect.innerHTML = '';
      seasons.forEach((s) => seasonSelect.add(new Option(s.name || `Season ${s.number}`, String(s.number))));

      selectedSeason = seasons[0].number;
      seasonSelect.value = String(selectedSeason);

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
const btnPlayerMode = document.getElementById('btn-player-mode') as HTMLButtonElement;
const hudBottom = document.querySelector('.hud-bottom') as HTMLElement;

let playerMode: 'native' | 'iframe' = 'native';
let currentPlayItem: MediaItem | null = null;
let currentPlayStream: StreamingSource | null = null;
let currentBackupMagnets: string[] = [];

function updateModeButton(stream: StreamingSource) {
  const isHttp = /^https?:\/\//i.test(stream.magnetOrURL);
  btnPlayerMode.disabled = !isHttp;
  btnPlayerMode.style.opacity = isHttp ? '1' : '0.45';
  btnPlayerMode.textContent = playerMode === 'iframe' ? 'Mode: IFrame' : 'Mode: Native';
  btnPlayerMode.title = isHttp
    ? 'Switch between Native LibVLC and IFrame Mode'
    : 'IFrame Mode is only available for HTTP embed links';
}

let currentPlaySeason = 1;
let currentPlayEpisode = 1;

btnPlayerMode?.addEventListener('click', () => {
  if (!currentPlayItem || !currentPlayStream) return;
  if (!/^https?:\/\//i.test(currentPlayStream.magnetOrURL)) return;

  playerMode = playerMode === 'native' ? 'iframe' : 'native';
  startPlayback(
    currentPlayItem,
    currentPlayStream,
    currentBackupMagnets,
    currentPlaySeason,
    currentPlayEpisode
  );
});

function startPlayback(
  item: MediaItem,
  stream: StreamingSource,
  backupMagnets: string[] = [],
  season = 1,
  episode = 1
) {
  currentPlayItem = item;
  currentPlayStream = stream;
  currentBackupMagnets = backupMagnets;
  currentPlaySeason = season;
  currentPlayEpisode = episode;

  const isHttp = /^https?:\/\//i.test(stream.magnetOrURL);
  const isDirectMedia = /\.(m3u8|mp4|webm)(\?|#|$)/i.test(stream.magnetOrURL);

  if (!isHttp || isDirectMedia) {
    playerMode = 'native';
  } else {
    playerMode = 'iframe';
  }
  updateModeButton(stream);

  detailModal.close();
  document.body.classList.add('playing-mode');
  playerOverlay.classList.remove('hidden');
  hudTitle.textContent = `${item.title} (${stream.quality})`;
  isPlaying = true;
  btnPlayPause.textContent = '❚❚';
  showHudTemporarily();

  if (playerMode === 'iframe' && isHttp) {
    sendToHost({ action: 'STOP_STREAM' });
    setBuffering(false);
    document.body.classList.add('iframe-mode');
    hudStats.textContent = 'IFrame Mode (Chromium)';

    if (isDirectMedia) {
      const hlsCdn = 'https://jsdelivr.net' + '/npm/hls.js@latest';
      embedIframe.removeAttribute('src');
      embedIframe.srcdoc = `<!doctype html>
<html><body style="margin:0;background:#000;display:flex;align-items:center;justify-content:center;height:100vh;overflow:hidden;">
<video id="v" controls autoplay muted playsinline style="width:100%;height:100%;object-fit:contain;"></video>
<script src="${hlsCdn}"></script>
<script>
  const url = ${JSON.stringify(stream.magnetOrURL)};
  const v = document.getElementById('v');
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
      embedIframe.removeAttribute('srcdoc');
      embedIframe.src = stream.magnetOrURL;
    }

    embedIframe.style.display = 'block';
    return;
  }

  // Native LibVLC Mode
  document.body.classList.remove('iframe-mode');
  embedIframe.removeAttribute('srcdoc');
  embedIframe.src = 'about:blank';
  embedIframe.style.display = 'none';
  if (hudBottom) hudBottom.style.display = '';

  const isMagnet = stream.magnetOrURL.toLowerCase().startsWith('magnet:?');
  hudStats.textContent = `Buffering • ${stream.seeders} seeders`;
  setBuffering(true, isMagnet ? 'Finding peers & metadata...' : 'Loading stream...');

  const raceUris = isMagnet
    ? Array.from(new Set([stream.magnetOrURL, ...backupMagnets])).slice(0, 3)
    : [stream.magnetOrURL];

  sendToHost({
    action: 'PLAY_STREAM',
    title: item.title,
    uri: stream.magnetOrURL,
    uris: raceUris,
    season,
    episode
  });

  applyVolumeUI(true);
}

function stopPlayback() {
  embedIframe.removeAttribute('srcdoc');
  embedIframe.src = 'about:blank';
  embedIframe.style.display = 'none';

  if (hudBottom) hudBottom.style.display = '';
  currentPlayItem = null;
  currentPlayStream = null;

  document.body.classList.remove('playing-mode', 'iframe-mode');
  playerOverlay.classList.add('hidden');
  document.body.style.cursor = 'default';
  setBuffering(false);
  isPlaying = false;
  sendToHost({ action: 'STOP_STREAM' });
}

function showHudTemporarily() {
  if (playerMode === 'iframe') {
    playerOverlay.classList.add('visible');
    document.body.style.cursor = 'default';
    return;
  }
  if (!document.body.classList.contains('playing-mode')) return;
  playerOverlay.classList.add('visible');
  document.body.style.cursor = 'default';
  clearTimeout(hudTimeout);

  hudTimeout = window.setTimeout(() => {
    if (isPlaying) {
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

// Click timeline bar to seek
timeline.addEventListener('click', (e) => {
  const rect = timeline.getBoundingClientRect();
  const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
  timelineProgress.style.width = `${ratio * 100}%`;
  setBuffering(true, 'Seeking...');
  sendToHost({ action: 'SEEK_STREAM', position: ratio });
});

// Change Audio or Subtitle track
audioSelect.addEventListener('change', () => {
  sendToHost({ action: 'SET_AUDIO_TRACK', trackId: Number(audioSelect.value) });
});

subSelect.addEventListener('change', () => {
  sendToHost({ action: 'SET_SUB_TRACK', trackId: Number(subSelect.value) });
});

// Navigation & Debounced Search
document.getElementById('category-tabs')?.addEventListener('click', (e) => {
  const target = e.target as HTMLElement;
  if (!target.classList.contains('tab')) return;

  document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
  target.classList.add('active');
  activeCategory = target.dataset.category as 'all' | MediaCategory;
  refreshCatalogView();
});

document.getElementById('search-input')?.addEventListener('input', (e) => {
  searchQuery = (e.target as HTMLInputElement).value;
  clearTimeout(searchDebounce);
  searchDebounce = window.setTimeout(() => refreshCatalogView(), 350);
});

document.addEventListener('mousemove', showHudTemporarily);
document.getElementById('btn-back')?.addEventListener('click', stopPlayback);

btnPlayPause.addEventListener('click', () => {
  isPlaying = !isPlaying;
  btnPlayPause.textContent = isPlaying ? '❚❚' : '▶';
  sendToHost({ action: isPlaying ? 'RESUME_STREAM' : 'PAUSE_STREAM' });
});

(window as any).chrome?.webview?.addEventListener('message', (event: any) => {
  const data = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
  if (data.type === 'STREAM_STATS') {
    if (bufferingLabel && !playerBuffering?.classList.contains('hidden')) {
      bufferingLabel.textContent = `Buffering • ${data.speed} (${data.peers} peers)`;
    }
    hudStats.textContent = `${data.speed} • ${data.peers} peers • ${data.progress}%`;
  }

  if (data.type === 'INIT_HUD') {
    hudTitle.textContent = data.title || 'Playing';
    hudStats.textContent = data.stats || 'Streaming';
    isPlaying = true;
    btnPlayPause.textContent = '❚❚';
    showHudTemporarily();
  }

  if (data.type === 'TIME_UPDATE') {
    setBuffering(false);
    const pct = data.totalMs > 0 ? (data.currentMs / data.totalMs) * 100 : 0;
    timelineProgress.style.width = `${pct}%`;
    timeDisplay.textContent = `${formatTime(data.currentMs)} / ${formatTime(data.totalMs)}`;
  }

  if (data.type === 'FULLSCREEN_STATE') {
    isFullscreen = Boolean(data.isFullscreen);
    btnFullscreen.textContent = isFullscreen ? '🗗' : '⛶';
    btnFullscreen.title = isFullscreen ? 'Exit Fullscreen (Esc)' : 'Fullscreen (F)';
  }

  if (data.type === 'TRACKS_LOADED') {
    audioSelect.innerHTML = (data.audioTracks || [])
      .map((t: any) => `<option value="${t.id}" ${t.id === data.currentAudio ? 'selected' : ''}>Audio: ${t.name}</option>`)
      .join('');

    subSelect.innerHTML = (data.subTracks || [])
      .map((t: any) => `<option value="${t.id}" ${t.id === data.currentSub ? 'selected' : ''}>Sub: ${t.name}</option>`)
      .join('');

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

function openSourcesModal() {
  modalSession++;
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

document.getElementById('btn-sources')?.addEventListener('click', openSourcesModal);

// Fullscreen Toggle
const btnFullscreen = document.getElementById('btn-fullscreen')!;
let isFullscreen = false;

function toggleFullscreen() {
  sendToHost({ action: 'TOGGLE_FULLSCREEN' });
}

btnFullscreen?.addEventListener('click', toggleFullscreen);

// Optional: press 'F' during playback to toggle fullscreen
window.addEventListener('keydown', (e) => {
  if (!isPlaying) return;
  if (e.key.toLowerCase() === 'f') {
    toggleFullscreen();
  } else if (e.key === 'Escape' && isFullscreen) {
    toggleFullscreen();
  }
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

// Initialize slider & icon on startup
applyVolumeUI(false);

const playerBuffering = document.getElementById('player-buffering');
const bufferingLabel = document.getElementById('buffering-label');

function setBuffering(active: boolean, text = 'Buffering stream...') {
  if (!playerBuffering) return;
  if (bufferingLabel) bufferingLabel.textContent = text;
  playerBuffering.classList.toggle('hidden', !active);
}

// Load Live Catalogs on Startup
async function init() {
  carouselsContainer.innerHTML = `<p style="color: var(--text-muted);">Loading live catalogs...</p>`;
  [moviesCache, animeCache, tvCache, sportsCache] = await Promise.all([
    fetchTrendingMovies(),
    fetchTrendingAnime(),
    fetchTrendingTV(),
    fetchSportsEvents()
  ]);
  refreshCatalogView();
}

const isHudWindow = new URLSearchParams(window.location.search).get('hud') === '1';
if (isHudWindow) {
  document.body.classList.add('playing-mode');
  playerOverlay.classList.remove('hidden');
}

init();