/**
 * The first dive: a playable intro for Explore.
 *
 * A first-time visitor lands on the reef with no idea what they can touch.
 * Instead of a tutorial, the reef points at one animal that is already doing
 * something worth watching (the parrotfish, grazing algae off a rock) with a
 * pulse and two plain words. That first tap does the teaching: the camera
 * moves in, the card opens and the narrator explains what it is doing.
 *
 * Then a second animal pulses with no words, only its name. If the visitor
 * taps it, they've learned how this reef works. After that the cues stop and
 * the reef is theirs.
 *
 * This module is pure (no DOM, no three.js) so it can be unit tested. The app
 * owns the timers (including waiting for the first card to close) and feeds it
 * events; the scene draws whatever `cueFor` says.
 */

export type FirstDivePhase =
  /** Not running (static presentation, another mode, or already done on this device). */
  | 'off'
  /** Explore just opened; the camera is still settling on the reef. */
  | 'arriving'
  /** Cue 1 is showing: pulse + "Tap the fish". */
  | 'cue1'
  /** The first card is open. Cue 2 waits until it closes. */
  | 'between'
  /** Cue 2 is showing: pulse + the animal's name, no instruction. */
  | 'cue2'
  /** Both taps happened. The visitor explores freely. */
  | 'done';

export interface FirstDiveState {
  phase: FirstDivePhase;
  /** The animal the current cue points at. */
  target: string | null;
  /** Playtest timings, in ms from performance.now(). */
  cue1At: number | null;
  firstTapAt: number | null;
  /** Did the first tap land on the cued animal, or did they pick their own? */
  firstOnCue: boolean | null;
  firstTapId: string | null;
  cue2At: number | null;
  secondTapAt: number | null;
  secondOnCue: boolean | null;
  /** Taps after the intro finished, with no cue at all: the real signal. */
  freeTaps: number;
}

export type FirstDiveEvent =
  | { type: 'begin' }
  | { type: 'showCue1'; now: number }
  | { type: 'tap'; id: string; now: number }
  | { type: 'showCue2'; now: number }
  /** The visitor left Explore or moved to another stop before finishing. */
  | { type: 'cancel' };

/** Cue 1: an animal in motion, framed from the reef stop, with a clear payoff in its close-up. */
export const FIRST_TARGET = 'stoplight-parrotfish';
export const FIRST_CUE = 'Tap the fish';
/** Cue 2 candidates, in order. The first one the visitor hasn't already met wins. */
export const SECOND_TARGETS = ['great-barracuda', 'stoplight-parrotfish'];

export function initialFirstDive(): FirstDiveState {
  return {
    phase: 'off',
    target: null,
    cue1At: null,
    firstTapAt: null,
    firstOnCue: null,
    firstTapId: null,
    cue2At: null,
    secondTapAt: null,
    secondOnCue: null,
    freeTaps: 0,
  };
}

export function stepFirstDive(s: FirstDiveState, e: FirstDiveEvent): FirstDiveState {
  switch (e.type) {
    case 'begin':
      return { ...initialFirstDive(), phase: 'arriving' };
    case 'showCue1':
      return s.phase === 'arriving' ? { ...s, phase: 'cue1', target: FIRST_TARGET, cue1At: e.now } : s;
    case 'tap':
      // Any tap counts as "they got it". Tapping a different animal than the cue is even better.
      if (s.phase === 'arriving' || s.phase === 'cue1') {
        return { ...s, phase: 'between', target: null, firstTapAt: e.now, firstOnCue: s.phase === 'cue1' && e.id === s.target, firstTapId: e.id };
      }
      // With the first card still open, tapping a different animal is the second tap, unprompted.
      if (s.phase === 'between') return e.id === s.firstTapId ? s : { ...s, phase: 'done', secondTapAt: e.now, secondOnCue: false };
      if (s.phase === 'cue2') return { ...s, phase: 'done', target: null, secondTapAt: e.now, secondOnCue: e.id === s.target };
      if (s.phase === 'done') return { ...s, freeTaps: s.freeTaps + 1 };
      return s;
    case 'showCue2': {
      if (s.phase !== 'between') return s;
      const target = SECOND_TARGETS.find((id) => id !== s.firstTapId) ?? SECOND_TARGETS[0];
      return { ...s, phase: 'cue2', target, cue2At: e.now };
    }
    case 'cancel':
      return s.phase === 'done' ? s : { ...s, phase: 'off', target: null };
  }
}

/** What the scene should point at right now, if anything. Cue 2 has no instruction, only the name. */
export function cueFor(s: FirstDiveState, titleOf: (id: string) => string): { id: string; text: string; instruction: boolean } | null {
  if (s.phase === 'cue1' && s.target) return { id: s.target, text: FIRST_CUE, instruction: true };
  if (s.phase === 'cue2' && s.target) return { id: s.target, text: titleOf(s.target), instruction: false };
  return null;
}

export function isRunning(s: FirstDiveState) {
  return s.phase === 'arriving' || s.phase === 'cue1' || s.phase === 'between' || s.phase === 'cue2';
}

const secs = (a: number | null, b: number | null) => (a !== null && b !== null ? `${((b - a) / 1000).toFixed(1)}s` : '—');

/** One line for the playtest readout: the two numbers from the design notes, plus free taps. */
export function playtestSummary(s: FirstDiveState) {
  const parts: string[] = [];
  if (s.firstTapAt === null) parts.push(s.cue1At === null ? 'arriving' : 'first tap: waiting');
  else parts.push(s.cue1At === null ? 'first tap before the cue' : `first tap ${secs(s.cue1At, s.firstTapAt)}${s.firstOnCue ? '' : ' (own pick)'}`);
  if (s.secondTapAt !== null) {
    parts.push(s.cue2At === null ? `second tap ${secs(s.firstTapAt, s.secondTapAt)} (no cue needed)` : `second tap ${secs(s.cue2At, s.secondTapAt)}${s.secondOnCue ? '' : ' (own pick)'}`);
  } else if (s.cue2At !== null) parts.push('second tap: waiting');
  if (s.phase === 'done') parts.push(`free taps ${s.freeTaps}`);
  if (s.phase === 'off' && s.firstTapAt === null) parts.push('left before tapping');
  return parts.join(' · ');
}
