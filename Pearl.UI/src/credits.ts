// Runtime-based credits prediction. Embed sources (VidRift, VidLink, ...) expose no outro/chapter markers, so the
// point where the credits roll is estimated from the total runtime and the kind of media instead.

export type CreditsKind = 'anime' | 'tv' | 'movie' | 'short';

interface LeadProfile {
  /** Share of the total runtime expected to be credits. */
  ratio: number;
  minSec: number;
  maxSec: number;
}

const LEAD_PROFILES: Record<CreditsKind, LeadProfile> = {
  short: { ratio: 0.08, minSec: 15, maxSec: 35 },
  anime: { ratio: 0.075, minSec: 45, maxSec: 135 },
  tv: { ratio: 0.06, minSec: 50, maxSec: 150 },
  movie: { ratio: 0.04, minSec: 90, maxSec: 240 }
};

/** Hard ceiling for every lead time (profiles, override, ratio rule): auto-complete never fires earlier than this. */
export const CREDITS_MAX_LEAD_SEC = 120;

/** Lead time used when the runtime is unknown. */
export const CREDITS_FALLBACK_LEAD_SEC = 60;
/** An override is never smaller than this... */
export const CREDITS_OVERRIDE_MIN_SEC = 15;
/** ...and never larger than this share of the runtime. */
export const CREDITS_OVERRIDE_MAX_RATIO = 0.35;
/** Past this share of the runtime the episode counts as finished whatever the predicted lead says. */
export const CREDITS_PROGRESS_RATIO = 0.97;
/** Anything this short or shorter is never auto-completed (trailers, clips, placeholder durations). */
export const CREDITS_MIN_DURATION_SEC = 30;
/** Real playback needed inside the credits window before it counts, so a seek to the end can't complete an episode. */
export const CREDITS_MIN_TAIL_PLAY_SEC = 4;
/** Runtimes under this are treated as shorts, whatever the catalog category says. */
export const CREDITS_SHORT_MAX_DURATION_SEC = 8 * 60;

function isPositive(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0;
}

export interface CreditsLeadInput {
  durationSec: number;
  kind?: CreditsKind;
  overrideLeadSec?: number;
}

/** Seconds before the end at which the credits are expected to start. */
export function predictCreditsLeadSec({ durationSec, kind = 'tv', overrideLeadSec }: CreditsLeadInput): number {
  if (!isPositive(durationSec)) return CREDITS_FALLBACK_LEAD_SEC;

  if (isPositive(overrideLeadSec)) {
    const capped = Math.max(CREDITS_OVERRIDE_MIN_SEC, Math.min(overrideLeadSec, durationSec * CREDITS_OVERRIDE_MAX_RATIO));
    return Math.min(capped, CREDITS_MAX_LEAD_SEC);
  }

  const profile = LEAD_PROFILES[kind] ?? LEAD_PROFILES.tv;
  const lead = Math.min(profile.maxSec, Math.max(profile.minSec, durationSec * profile.ratio));
  return Math.min(lead, CREDITS_MAX_LEAD_SEC);
}

/**
 * Playback position (seconds) from which the credits window is considered open: the earlier of the predicted lead
 * and the 97% mark, but never more than CREDITS_MAX_LEAD_SEC before the end (the 97% mark alone would be ~3.5 min
 * out on a 2-hour movie).
 */
export function creditsWindowStartSec(durationSec: number, kind?: CreditsKind, overrideLeadSec?: number): number {
  const lead = predictCreditsLeadSec({ durationSec, kind, overrideLeadSec });
  const start = Math.min(durationSec - lead, durationSec * CREDITS_PROGRESS_RATIO);
  return Math.max(start, durationSec - CREDITS_MAX_LEAD_SEC);
}

export interface AutoCompleteInput {
  currentTimeSec: number;
  durationSec: number;
  /** Seconds of real playback seen inside the credits window (seeks don't count). */
  playedInTailSec: number;
  kind?: CreditsKind;
  alreadyCompleted?: boolean;
  overrideLeadSec?: number;
}

export function shouldAutoCompleteEpisode({
  currentTimeSec,
  durationSec,
  playedInTailSec,
  kind,
  alreadyCompleted = false,
  overrideLeadSec
}: AutoCompleteInput): boolean {
  if (alreadyCompleted) return false;
  if (!Number.isFinite(durationSec) || durationSec <= CREDITS_MIN_DURATION_SEC) return false;
  if (!Number.isFinite(currentTimeSec) || currentTimeSec < 0) return false;

  // currentTime >= duration - lead, or progress >= 97%, whichever opens first, both bounded to the last 2 minutes.
  const inCreditsWindow = currentTimeSec >= creditsWindowStartSec(durationSec, kind, overrideLeadSec);
  return inCreditsWindow && playedInTailSec >= CREDITS_MIN_TAIL_PLAY_SEC;
}

/** Catalog category + runtime -> predictor kind. null = not something that has credits to wait for (live TV, sports). */
export function resolveCreditsKind(category: string, durationSec?: number): CreditsKind | null {
  if (category !== 'movie' && category !== 'tv' && category !== 'anime') return null;
  if (isPositive(durationSec) && durationSec < CREDITS_SHORT_MAX_DURATION_SEC) return 'short';
  return category;
}