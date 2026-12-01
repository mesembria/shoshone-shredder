import { describe, expect, it } from 'vitest';
import { freehubRate, squeals, thunkLevel } from '../src/view/sound';

describe('freehub ticking', () => {
  it('is quiet with the wheel (nearly) still', () => {
    expect(freehubRate(0)).toBe(0);
    expect(freehubRate(0.1)).toBe(0);
  });
  it('ticks faster as the wheel spins faster, up to a cap', () => {
    expect(freehubRate(1)).toBeGreaterThan(0);
    expect(freehubRate(3)).toBeGreaterThan(freehubRate(1));
    expect(freehubRate(50)).toBe(freehubRate(100));
  });
});

describe('suspension thunk', () => {
  it('only plays when a landing takes most of the travel', () => {
    expect(thunkLevel(0)).toBe(0);
    expect(thunkLevel(0.5)).toBe(0);
    expect(thunkLevel(0.7)).toBeGreaterThan(0);
  });
  it('gets louder toward full travel', () => {
    expect(thunkLevel(0.95)).toBeGreaterThan(thunkLevel(0.7));
  });
  it('leaves bottoming to its own clunk', () => {
    expect(thunkLevel(1.2)).toBe(0);
  });
});

describe('brake squeal', () => {
  const hard = (over: Partial<{ was: number; braking: number; speed: number; surface: Parameters<typeof squeals>[3]; grounded: boolean; since: number }> = {}) => {
    const a = { was: 0, braking: 1, speed: 8, surface: 'ground' as const, grounded: true, since: 60, ...over };
    return squeals(a.was, a.braking, a.speed, a.surface, a.grounded, a.since);
  };
  it('can squeal grabbing the brakes from speed on pavement', () => expect(hard()).toBe(true));
  it('only on the grab, not while holding them', () => expect(hard({ was: 1 })).toBe(false));
  it('not at low speed', () => expect(hard({ speed: 3 })).toBe(false));
  it('not on soft ground', () => {
    expect(hard({ surface: 'grass' })).toBe(false);
    expect(hard({ surface: 'tallgrass' })).toBe(false);
    expect(hard({ surface: 'dirt' })).toBe(false);
  });
  it('not in the air', () => expect(hard({ grounded: false })).toBe(false));
  it('stays rare: not again soon after the last one', () => expect(hard({ since: 5 })).toBe(false));
});
