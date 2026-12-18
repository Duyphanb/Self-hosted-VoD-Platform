export const preferenceKey = 'vod.player.preferences.v1';
export const rates = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
export const defaults = { volume: 1, muted: false, playbackRate: 1, autoNext: true, theater: false };
export type Preferences = typeof defaults;
type Records = Record<string, Partial<Preferences> & { updatedAt?: number }>;
let fallback: Records | undefined;

function parseRecords(raw: string | null): Records {
  try {
    const data = JSON.parse(raw ?? 'null');
    if (data?.version === 1 && data.users && typeof data.users === 'object' && !Array.isArray(data.users)) {
      return data.users;
    }
  } catch {
    return {};
  }
  return {};
}

function records(): Records {
  if (fallback) return fallback;
  try {
    return parseRecords(localStorage.getItem(preferenceKey));
  } catch {
    fallback = {};
    return fallback;
  }
}

export function autoNextDisabledInSnapshot(id: string, raw: string | null) {
  return parseRecords(raw)[id]?.autoNext === false;
}

function validate(value: Partial<Preferences>): Preferences {
  const { volume, muted, playbackRate, autoNext, theater } = value;
  return {
    volume: typeof volume === 'number' && volume >= 0 && volume <= 1 ? Math.round(volume * 20) / 20 : 1,
    muted: muted === true,
    playbackRate: playbackRate && rates.includes(playbackRate) ? playbackRate : 1,
    autoNext: autoNext !== false,
    theater: theater === true
  };
}

export function readPreferences(id: string) {
  return validate(records()[id] ?? {});
}

export function readSettings(id: string) {
  const prefs = readPreferences(id);
  return { prefs, temporary: fallback !== undefined };
}

export function writePreference<K extends keyof Preferences>(id: string, key: K, value: Preferences[K]) {
  const users = records();
  const previous = users[id];
  const next = validate({ ...previous, [key]: value });
  // Prefer the newly written user on ties within the same millisecond.
  const entries = Object.entries(users).filter(([user]) => user !== id)
    .sort(([, a], [, b]) => (b?.updatedAt ?? 0) - (a?.updatedAt ?? 0)).slice(0, 9);
  const limited = {
    [id]: { ...previous, [key]: next[key], updatedAt: Date.now() }, ...Object.fromEntries(entries)
  };
  try {
    if (!fallback) localStorage.setItem(preferenceKey, JSON.stringify({ version: 1, users: limited }));
    else fallback = limited;
  } catch {
    fallback = limited;
  }
  return next[key];
}

export function applyPreferences(video: HTMLVideoElement, prefs: Preferences) {
  video.volume = prefs.volume;
  video.muted = prefs.muted;
  if (video.defaultPlaybackRate !== prefs.playbackRate) video.defaultPlaybackRate = prefs.playbackRate;
  if (video.playbackRate !== prefs.playbackRate) video.playbackRate = prefs.playbackRate;
}
