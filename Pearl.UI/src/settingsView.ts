// Markup for Pearl's Settings tab. Pure: state in, HTML string out. main.ts keeps all behaviour (event handlers,
// persistence); every control keeps the id it had before, so those handlers work unchanged.
//
//  - toggles are <input type="checkbox"> inside a styled switch (still `.checked` / `change`)
//  - "Preferred source type" and "Default Audio/Subs mode" are radio groups: the `change` event bubbles to the group
//    element that carries the old select's id, and `event.target.value` is the chosen option, as before.

export interface SettingsViewModel {
  language: string;
  posters: readonly string[];
  sourceMode: string;
  lowResourceMode: boolean;
  autoFullscreen: boolean;
  autoFullscreenOnStart: boolean;
  defaultAudioSubMode: string;
  keepUntaggedLinks: boolean;
  subtitleLanguage: string;
  recordWatchHistory: boolean;
  stillWatchingPromptEnabled: boolean;
  stillWatchingEpisodeLimit: number;
  subtitleLanguages: ReadonlyArray<{ id: string; label: string }>;
  adultEnabled: boolean;
  adultIntro: boolean;
  adShieldEnabled: boolean;
  blockedTotal: number;
  historyCount: number;
  favoritesCount: number;
  cachePresent: boolean;
  autoUpdateOnStartup: boolean;
  uiSounds: boolean;
  soundStyle: string;
}

const ICONS: Record<string, string> = {
  play: '<polygon points="7 4 20 12 7 20 7 4"/>',
  captions: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M7 10h4M13 10h4M7 14h6"/>',
  shield: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6l8-3z"/><path d="M9 12l2 2 4-4"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  database:
    '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5"/><path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/>'
};

const icon = (name: string): string =>
  `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" ` +
  `stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${ICONS[name] ?? ''}</svg>`;

const esc = (t: string): string =>
  t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const plural = (n: number, word: string): string => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;

function row(label: string, hint: string, control: string, extraClass = ''): string {
  return `
      <div class="settings-row${extraClass}">
        <div class="settings-text">
          <div class="settings-label">${label}</div>
          <div class="settings-hint">${hint}</div>
        </div>
        <div class="settings-control">${control}</div>
      </div>`;
}

// The whole row is the click target; the switch is the visual.
function toggleRow(id: string, label: string, hint: string, on: boolean, disabled = false): string {
  return `
      <label class="settings-row is-toggle" for="${id}">
        <div class="settings-text">
          <div class="settings-label">${label}</div>
          <div class="settings-hint">${hint}</div>
        </div>
        <span class="pearl-switch">
          <input type="checkbox" role="switch" id="${id}"${on ? ' checked' : ''}${disabled ? ' disabled' : ''} />
          <span class="pearl-switch-track" aria-hidden="true"><span class="pearl-switch-thumb"></span></span>
        </span>
      </label>`;
}

function segmented(id: string, ariaLabel: string, options: ReadonlyArray<[string, string]>, current: string): string {
  const items = options
    .map(
      ([value, text]) =>
        `<label class="seg-opt"><input type="radio" name="${id}" value="${value}"${value === current ? ' checked' : ''} />` +
        `<span>${text}</span></label>`
    )
    .join('');
  return `<div class="seg" id="${id}" role="radiogroup" aria-label="${esc(ariaLabel)}">${items}</div>`;
}

function card(iconName: string, tone: string, title: string, desc: string, rows: string): string {
  return `
    <section class="settings-card tone-${tone}">
      <header class="settings-card-head">
        <span class="settings-card-icon">${icon(iconName)}</span>
        <div>
          <h3 class="settings-card-title">${title}</h3>
          <p class="settings-card-desc">${desc}</p>
        </div>
      </header>${rows}
    </section>`;
}

function stat(value: string, label: string, tone = '', id = ''): string {
  return `<div class="stat-tile${tone ? ` tone-${tone}` : ''}"><div class="stat-value"${id ? ` id="${id}"` : ''}>${value}</div><div class="stat-label">${label}</div></div>`;
}

export function buildSettingsHtml(vm: SettingsViewModel): string {
  const languageOptions =
    `<option value="any"${vm.subtitleLanguage === 'any' ? ' selected' : ''}>No preference</option>` +
    vm.subtitleLanguages
      .map((d) => `<option value="${esc(d.id)}"${d.id === vm.subtitleLanguage ? ' selected' : ''}>${esc(d.label)}</option>`)
      .join('');

  const names: Record<string, string> = {
    en: 'English', vi: 'Tiếng Việt', es: 'Español', fr: 'Français', de: 'Deutsch', pt: 'Português', it: 'Italiano', ru: 'Русский',
    ja: '日本語', ko: '한국어', zh: '中文', ar: 'العربية', id: 'Bahasa Indonesia', th: 'ไทย', hi: 'हिन्दी', tr: 'Türkçe'
  };
  const uiLanguageOptions = vm.subtitleLanguages
    .map((d) => `<option value="${esc(d.id)}"${d.id === vm.language ? ' selected' : ''}>${names[d.id] ?? esc(d.label)}</option>`)
    .join('');
  const playback = card(
    'play',
    'blue',
    'Playback &amp; sources',
    'How Pearl lists and starts a stream.',
    row(
      'Preferred source type',
      'Which kind of link is listed first for a movie or episode. Nothing is hidden.',
      segmented(
        'settings-source-mode',
        'Preferred source type',
        [
          ['auto', 'Auto'],
          ['embed', 'Embeds'],
          ['http', 'Direct'],
          ['torrent', 'Torrents']
        ],
        vm.sourceMode
      ),
      ' stack'
    ) +
      toggleRow(
        'settings-low-resource',
        'Low-resource mode',
        'Stops background torrent prefetching, and races only the link you click when a torrent starts.',
        vm.lowResourceMode
      ) +
      toggleRow(
        'settings-auto-fullscreen',
        'Auto fullscreen',
        'Switches to fullscreen when you start playing any source.',
        vm.autoFullscreen
      ) +
      toggleRow(
        'settings-still-watching',
        'Ask &quot;Are you still watching?&quot;',
        'Off by default. When on, Pearl pauses and asks before starting another episode once several have started on their own in a row. Any click, key press, pause or episode you pick yourself starts the count over.',
        vm.stillWatchingPromptEnabled
      ) +
      row(
        'Episodes before asking',
        'How many episodes may start on their own before the prompt appears. Only used when the option above is on.',
        segmented(
          'settings-still-watching-limit',
          'Episodes before asking',
          [
            ['4', '4 episodes'],
            ['5', '5 episodes']
          ],
          String(vm.stillWatchingEpisodeLimit)
        ),
        ' stack'
      )
  );

  const episodes = card(
    'captions',
    'blue',
    'Episode links',
    'Filter the links shown for series and anime.',
    row(
      'Default Audio/Subs mode',
      'Starting mode of the Audio/Subs button in episode lists.',
      segmented(
        'settings-default-audio-sub',
        'Default Audio/Subs mode',
        [
          ['all', 'All'],
          ['sub', 'Sub'],
          ['dub', 'Dub']
        ],
        vm.defaultAudioSubMode
      ),
      ' stack'
    ) +
      toggleRow(
        'settings-keep-untagged',
        'Keep untagged links in Sub / Dub',
        'Links with no audio or subtitle tag stay visible while Sub or Dub is selected.',
        vm.keepUntaggedLinks
      ) +
      row(
        'Subtitle language',
        'In Sub mode, favors links for this language and hides sub links tagged only for other languages. The built-in player also picks a matching subtitle track when one exists. Embedded players use their own menus.',
        `<select id="settings-subtitle-language" class="hud-select settings-select" aria-label="Subtitle language">${languageOptions}</select>`,
        ' stack'
      )
  );

  const privacy = card(
    'shield',
    'green',
    'Privacy &amp; ads',
    'Keep web players tidy and quiet.',
    toggleRow(
      'settings-ad-shield',
      'Ad &amp; Tracker Shield',
      'Blocks popups, ads and trackers inside web/embed players (VidLink, VidRift...). Native and torrent playback are never touched. VidSrc.sh and AutoEmbed are never filtered, because they stop playing when their traffic is intercepted.',
      vm.adShieldEnabled
    )
  );

  const content = card(
    'eye',
    'amber',
    'Content',
    'What shows up in your catalog.',
    toggleRow(
      'settings-adult-content',
      'Include 18+ Content <span class="settings-badge">18+</span>',
      'Include adult-rated titles in search results and anime lists. Off by default. This is here to stop any adult content from accidentally showing up alongside regular content.',
      vm.adultEnabled
    ) +
      toggleRow(
        'settings-adult-intro',
        '18+ entrance animation',
        'Pink glow and artwork when you turn on 18+ content or open its tab. Available while 18+ content is on.',
        vm.adultIntro,
        !vm.adultEnabled
      )
  );

  const history = card(
    'clock',
    'violet',
    'Watch history',
    'Continue Watching and resume points.',
    toggleRow(
      'settings-record-history',
      'Record watch history',
      'When off, new plays and progress are not saved. Existing history is kept.',
      vm.recordWatchHistory
    ) +
      row(
        'Clear watch history',
        `<span id="settings-history-count">${plural(vm.historyCount, 'title')}</span> saved. Favorites are not affected. Clearing also removes any hidden 18+ titles.`,
        '<button type="button" id="settings-clear-history" class="hud-btn settings-btn danger">Clear watch history</button>'
      ) +
      row(
        'Clear favorites',
        'Removes every saved favorite, including hidden 18+ titles. Watch history is not affected.',
        '<button type="button" id="settings-clear-favorites" class="hud-btn settings-btn danger">Clear favorites</button>'
      )
  );

  const data = card(
    'database',
    'slate',
    'Data',
    'Cache and defaults.',
    toggleRow(
      'settings-auto-update',
      'Auto-update on startup',
      'When a newer version is found at startup, download and install it without asking. Pearl restarts to install it.',
      vm.autoUpdateOnStartup
    ) +
        toggleRow(
      'settings-fullscreen-on-start',
      'Start in fullscreen',
      'Open Pearl in fullscreen when it launches.',
      vm.autoFullscreenOnStart
    ) +
      toggleRow('settings-ui-sounds', 'UI Sound Effects', 'Soft sounds when you switch tabs, open titles and press controls.', vm.uiSounds) +
    row(
      'Sound style',
      'Pick a set to hear it. Used when UI Sound Effects is on.',
      segmented(
        'settings-sound-style',
        'Sound style',
        [['pearl', 'Pearl'], ['glass', 'Glass'], ['wood', 'Wood'], ['soft', 'Soft'], ['deep', 'Deep']],
        vm.soundStyle
      ),
      ' stack'
    ) +
    row(
      'Stream sources',
      'Add or manage your own sources.',
      '<button type="button" id="settings-manage-sources" class="hud-btn settings-btn">Manage sources</button>'
    ) +
    row(
      'Catalog cache',
      `${vm.cachePresent ? 'A saved catalog is stored.' : 'No saved catalog.'} Clearing reloads it. Watch history and favorites are not affected.`,
      '<button type="button" id="settings-clear-cache" class="hud-btn settings-btn">Clear cache &amp; reload</button>'
    ) +
      row(
        'Reset settings',
        'Restore every setting on this page to its default.',
        '<button type="button" id="settings-reset" class="hud-btn settings-btn">Reset to defaults</button>'
      ) +
      row(
        'Erase all data',
        'Removes history, favorites, settings, saved sources, debrid key and player cookies, then reloads Pearl. This cannot be undone.',
        '<button type="button" id="settings-erase-all" class="hud-btn settings-btn danger">Erase all data</button>'
      )
  );

  // One preview row. Starts at a different poster per row; a plain block stands in when there is none.
const posterRow = (row: number): string =>
  '<div style="display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:4px">' +
  Array.from({ length: 6 }, (_, i) => {
    const src = vm.posters[row * 6 + i];
    const box = 'display:block;width:100%;aspect-ratio:4/5;border-radius:4px;background:var(--border)';
    return src
      ? `<img data-poster-slot src="${esc(src)}" alt="" style="${box};object-fit:cover" />`
      : `<span data-poster-slot style="${box}"></span>`;
  }).join('') +
  '</div>';

  const language = card(
    'captions',
    'blue',
    'Language',
    'Choose the language Pearl is shown in.',
    `<div class="settings-row stack">
       <div class="settings-control">
         <select id="settings-language" class="hud-select settings-select" style="min-height:44px" aria-label="Language" data-no-translate>${uiLanguageOptions}</select>
       </div>
     </div>
     <div class="settings-hint">Preview</div>
     <div aria-hidden="true" style="margin:6px 0 12px;padding:10px;border:1px solid var(--border);border-radius:12px;background:#05070d;display:flex;flex-direction:column;gap:6px;font-size:10px;line-height:1.4;overflow:hidden;overflow-wrap:anywhere">
       <div style="display:flex;flex-wrap:wrap;gap:4px;align-items:center"><b style="letter-spacing:2px">● PEARL</b><span style="padding:2px 5px;border:1px solid var(--border);border-radius:99px">Home</span><span style="padding:2px 5px;border:1px solid var(--border);border-radius:99px">Discover</span><span style="padding:2px 5px;border:1px solid var(--border);border-radius:99px">Movies</span><span style="padding:2px 5px;border:1px solid var(--border);border-radius:99px">TV Shows</span><span style="padding:2px 5px;border:1px solid var(--border);border-radius:99px">Anime</span><span style="padding:2px 5px;border:1px solid var(--border);border-radius:99px">Favorites</span><span style="padding:2px 5px;border:1px solid var(--border);border-radius:99px">History</span></div>
       <div style="display:flex;flex-wrap:wrap;gap:4px"><span style="padding:2px 5px;border:1px solid var(--border);border-radius:99px">Updates</span><span style="padding:2px 5px;border:1px solid var(--border);border-radius:99px">✕ Clear</span><span style="flex:1;min-width:90px;padding:2px 8px;border:1px solid var(--border);border-radius:99px">Search titles...</span></div>
       <div style="padding:10px 10px 8px;border-radius:8px;background:linear-gradient(120deg,var(--border),transparent)"><span style="display:inline-block;padding:4px 10px;border-radius:6px;background:var(--accent);color:#000;font-weight:700">▶ Watch Now</span></div>
       <div><div style="font-weight:700;margin-bottom:4px">Continue Watching</div>${posterRow(0)}</div><div><div style="font-weight:700;margin-bottom:4px">Recommended For You</div>${posterRow(1)}</div><div><div style="font-weight:700;margin-bottom:4px">New Picks</div>${posterRow(2)}</div>
     </div>`
  );

  return `
    <div id="pearl-settings-view" class="settings-page">
      <header class="settings-hero">
        <h2 class="settings-title">Settings</h2>
        <p class="settings-sub">Make Pearl yours. Changes save automatically.</p>
      </header>

      <div class="settings-stats">
        ${stat(vm.blockedTotal.toLocaleString(), 'Ads &amp; trackers blocked', 'green')}
        ${stat(vm.historyCount.toLocaleString(), 'Titles in history', 'violet', 'settings-stat-history')}
        ${stat(vm.favoritesCount.toLocaleString(), 'Favorites', '', 'settings-stat-favorites')}
      </div>

      <div class="settings-grid">${playback}${episodes}${privacy}${content}<div style="display:flex;flex-direction:column;gap:18px;min-width:0">${history}${language}</div>${data}
      </div>

      <p id="settings-status" class="settings-status" role="status" aria-live="polite"></p>
    </div>
  `;
}