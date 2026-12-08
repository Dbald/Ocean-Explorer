import { describe, expect, it } from 'vitest';
import { FIRST_CUE, FIRST_TARGET, cueFor, initialFirstDive, isRunning, playtestSummary, stepFirstDive, type FirstDiveEvent, type FirstDiveState } from '../../src/lesson/firstDive.ts';

const run = (events: FirstDiveEvent[], from: FirstDiveState = initialFirstDive()) => events.reduce(stepFirstDive, from);
const title = (id: string) => `Title of ${id}`;

describe('first dive', () => {
  it('shows nothing while the camera is still arriving', () => {
    const s = run([{ type: 'begin' }]);
    expect(s.phase).toBe('arriving');
    expect(cueFor(s, title)).toBeNull();
  });

  it('cues the parrotfish with an instruction, then the barracuda with only its name', () => {
    let s = run([{ type: 'begin' }, { type: 'showCue1', now: 1000 }]);
    expect(cueFor(s, title)).toEqual({ id: FIRST_TARGET, text: FIRST_CUE, instruction: true });
    s = run([{ type: 'tap', id: FIRST_TARGET, now: 3000 }], s);
    expect(s.phase).toBe('between');
    expect(s.firstOnCue).toBe(true);
    expect(cueFor(s, title)).toBeNull();
    s = run([{ type: 'showCue2', now: 8000 }], s);
    expect(cueFor(s, title)).toEqual({ id: 'great-barracuda', text: 'Title of great-barracuda', instruction: false });
    s = run([{ type: 'tap', id: 'great-barracuda', now: 9500 }], s);
    expect(s.phase).toBe('done');
    expect(s.secondOnCue).toBe(true);
    expect(isRunning(s)).toBe(false);
    expect(playtestSummary(s)).toBe('first tap 2.0s · second tap 1.5s · free taps 0');
  });

  it('counts a tap on any animal as the first tap, and cues one they have not met', () => {
    const s = run([{ type: 'begin' }, { type: 'showCue1', now: 0 }, { type: 'tap', id: 'great-barracuda', now: 900 }, { type: 'showCue2', now: 5000 }]);
    expect(s.firstOnCue).toBe(false);
    expect(s.target).toBe(FIRST_TARGET);
  });

  it('ignores a late cue timer once the visitor has already tapped', () => {
    const s = run([{ type: 'begin' }, { type: 'tap', id: FIRST_TARGET, now: 500 }, { type: 'showCue1', now: 1900 }]);
    expect(s.phase).toBe('between');
    expect(cueFor(s, title)).toBeNull();
  });

  it('finishes without a second cue when the visitor taps another animal on their own', () => {
    const s = run([{ type: 'begin' }, { type: 'showCue1', now: 0 }, { type: 'tap', id: FIRST_TARGET, now: 1000 }, { type: 'tap', id: FIRST_TARGET, now: 1200 }, { type: 'tap', id: 'blue-tang', now: 4000 }]);
    expect(s.phase).toBe('done');
    expect(s.cue2At).toBeNull();
    expect(playtestSummary(s)).toContain('(no cue needed)');
  });

  it('counts free taps after the intro, and cancel never undoes a finished dive', () => {
    let s = run([{ type: 'begin' }, { type: 'showCue1', now: 0 }, { type: 'tap', id: FIRST_TARGET, now: 1 }, { type: 'tap', id: 'blue-tang', now: 2 }]);
    s = run([{ type: 'tap', id: 'sea-fan', now: 3 }, { type: 'tap', id: 'brain-coral', now: 4 }, { type: 'cancel' }], s);
    expect(s.phase).toBe('done');
    expect(s.freeTaps).toBe(2);
  });

  it('stops pointing when the visitor leaves', () => {
    const s = run([{ type: 'begin' }, { type: 'showCue1', now: 0 }, { type: 'cancel' }]);
    expect(s.phase).toBe('off');
    expect(cueFor(s, title)).toBeNull();
    expect(playtestSummary(s)).toContain('left before tapping');
  });
});
