// One place that decides what "18+" means for a card. The "Include 18+ Content" setting only ever hides these titles
// at render time; nothing here (or anywhere that calls it) deletes a saved title, so turning the setting back on
// restores History, Continue Watching and Favorites exactly as they were.

/** Anything that can carry the flag: a MediaItem, or the stored copy of one (older saves may use `adult`). */
export interface AdultFlagged {
  id?: string;
  isAdult?: boolean | null;
  adult?: boolean | null;
}

// Titles seen flagged 18+ (18+ tab, search, a card, a save), remembered by id. A saved History / Favorites entry written
// before the flag was stored, or from a path that did not carry it, still has its id here, so it can be hidden without
// refetching anything. This is only a record of what is adult, never user data, so nothing ever removes from it.
const ADULT_IDS_KEY = 'pearl_adult_title_ids_v1';
const ADULT_IDS_MAX = 5000;
let knownAdultIds: Set<string> | null = null;

function adultIds(): Set<string> {
  if (!knownAdultIds) {
    knownAdultIds = new Set<string>();
    try {
      const raw: unknown = JSON.parse(localStorage.getItem(ADULT_IDS_KEY) || '[]');
      if (Array.isArray(raw)) raw.forEach((id) => typeof id === 'string' && knownAdultIds!.add(id));
    } catch {
      // Unreadable or no storage: start empty.
    }
  }
  return knownAdultIds;
}

/** Records the id of every item that is flagged 18+. Cheap; only writes when something new was learned. */
export function rememberAdultItems(items: readonly AdultFlagged[]): void {
  const ids = adultIds();
  let added = false;
  for (const item of items) {
    if ((item.isAdult === true || item.adult === true) && item.id && !ids.has(item.id)) {
      ids.add(item.id);
      added = true;
    }
  }
  if (!added) return;
  try {
    localStorage.setItem(ADULT_IDS_KEY, JSON.stringify([...ids].slice(-ADULT_IDS_MAX)));
  } catch {
    // Quota / storage errors: the in-memory set still works for this session.
  }
}

export function isAdultItem(item: AdultFlagged | null | undefined): boolean {
  if (!item) return false;
  if (item.isAdult === true || item.adult === true) return true;
  return Boolean(item.id) && adultIds().has(item.id as string);
}

/** Items with the flag missing or false (and not known as adult by id) are always kept. Returns a new array. */
export function filterByAdultSetting<T extends AdultFlagged>(items: readonly T[], adultEnabled: boolean): T[] {
  return adultEnabled ? items.slice() : items.filter((item) => !isAdultItem(item));
}

/** Same, for stored records that wrap an item (watch-history entries). */
export function filterEntriesByAdultSetting<T extends { item: AdultFlagged }>(entries: readonly T[], adultEnabled: boolean): T[] {
  return adultEnabled ? entries.slice() : entries.filter((entry) => !isAdultItem(entry.item));
}