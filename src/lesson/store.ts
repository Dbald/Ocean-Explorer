/**
 * Local session storage. Stores only non-identifying lesson progress and
 * display preferences on this device — no names, accounts or analytics.
 * (The opt-in `?playtest` readout keeps its timings here too, on this device only.)
 * Every access is guarded: storage can be unavailable (private windows,
 * blocked site data), and the lesson must still work without it.
 */
import { hydrate, type LessonState } from './controller.ts';

const SESSION_KEY = 'ocean-explorer:session:v1';
const PREFS_KEY = 'ocean-explorer:prefs:v1';
const PLAYTEST_KEY = 'ocean-explorer:playtest:v1';

export interface Preferences {
  textScale: number;
  quality: 'high' | 'low';
  presentation: '3d' | 'static';
  ambientMotion: boolean;
  instantCamera: boolean;
  captions: boolean;
  /**
   * Name tags on every creature at once. Off by default: a creature's name
   * shows when the pointer is over it, or when it is selected.
   */
  labelsAlways: boolean;
  autoNarrate: boolean;
  voiceVolume: number;
  ambienceVolume: number;
  showPerformance: boolean;
  /** The first dive (Explore's playable intro) has been completed on this device. */
  firstDiveDone: boolean;
}

export function defaultPreferences(reducedMotion: boolean): Preferences {
  return {
    textScale: 1,
    quality: 'high',
    presentation: '3d',
    ambientMotion: !reducedMotion,
    instantCamera: reducedMotion,
    captions: true,
    labelsAlways: false,
    autoNarrate: true,
    voiceVolume: 0.9,
    ambienceVolume: 0.35,
    showPerformance: false,
    firstDiveDone: false,
  };
}

function read(key: string): unknown {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function write(key: string, value: unknown) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage unavailable — the session simply won't survive a refresh.
  }
}

export function loadSession(): LessonState {
  return hydrate(read(SESSION_KEY));
}

export function saveSession(state: LessonState) {
  write(SESSION_KEY, state);
}

export function loadPreferences(reducedMotion: boolean): Preferences {
  const base = defaultPreferences(reducedMotion);
  const stored = read(PREFS_KEY);
  if (!stored || typeof stored !== 'object') return base;
  const merged = { ...base, ...(stored as Partial<Preferences>) };
  merged.textScale = Math.min(1.5, Math.max(0.75, Number(merged.textScale) || 1));
  return merged;
}

export function savePreferences(prefs: Preferences) {
  write(PREFS_KEY, prefs);
}

/** Playtest runs of the first dive, newest first: one summary line each. */
export function loadPlaytestRuns(): string[] {
  const stored = read(PLAYTEST_KEY);
  return Array.isArray(stored) ? stored.filter((r): r is string => typeof r === 'string') : [];
}

export function savePlaytestRuns(runs: string[]) {
  write(PLAYTEST_KEY, runs.slice(0, 50));
}

/** Clear session: removes all stored progress and preferences from this device. */
export function clearAll() {
  try {
    window.localStorage.removeItem(SESSION_KEY);
    window.localStorage.removeItem(PREFS_KEY);
    window.localStorage.removeItem(PLAYTEST_KEY);
  } catch {
    // Nothing stored or storage unavailable.
  }
}
