import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindPad, createPad } from '../src/input/controls';
import { guardTouches } from '../src/lab/touch';

function setup() {
  vi.useFakeTimers();
  const screen = Object.assign(new EventTarget(), { innerWidth: 1000, innerHeight: 800 });
  vi.stubGlobal('window', screen);
  vi.stubGlobal('document', new EventTarget());
  const canvas = screen as unknown as HTMLElement;
  const pad = createPad(() => screen.innerWidth);
  const releaseBrake = vi.fn();
  // In the browser the window capture listener runs before the canvas gets the pointer.
  guardTouches(canvas, pad, { releaseBrake, braking: () => false, update() {}, setAirHints() {} });
  bindPad(canvas, pad);
  const pointer = (type: string, id: number, x: number) =>
    screen.dispatchEvent(Object.assign(new Event(type), { pointerType: 'touch', pointerId: id, clientX: x, clientY: 496 }));
  const fingers = (type: string, ...xs: number[]) =>
    screen.dispatchEvent(Object.assign(new Event(type), { touches: xs.map(clientX => ({ clientX })) }));
  return { pad, pointer, fingers, releaseBrake };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('guardTouches', () => {
  it('keeps steering when a second contact lands right on the stick and lifts', () => {
    const { pad, pointer, fingers } = setup();
    pointer('pointerdown', 1, 130);
    fingers('touchstart', 130);
    pointer('pointermove', 1, 200);
    pointer('pointerdown', 2, 135);
    fingers('touchstart', 200, 135);
    expect(pad.read().steer).toBe(1);
    pointer('pointerup', 2, 135);
    fingers('touchend', 200);
    vi.advanceTimersByTime(80);
    pointer('pointermove', 1, 60);
    expect(pad.read().steer).toBe(-1);
  });

  it('still rescues a lost lift when the other finger is on the right', () => {
    const { pad, pointer, fingers } = setup();
    pointer('pointerdown', 1, 130);
    fingers('touchstart', 130);
    pointer('pointerdown', 2, 800);
    fingers('touchstart', 130, 800);
    // No pointerup or touchend for the first finger.
    pointer('pointerdown', 3, 140);
    fingers('touchstart', 140, 800);
    vi.advanceTimersByTime(80);
    pointer('pointermove', 3, 210);
    expect(pad.read().steer).toBe(1);
    expect(pad.thumbs().right).not.toBeNull();
  });

  it('keeps both controls when two thumbs land less than 60 ms apart', () => {
    const { pad, pointer, fingers } = setup();
    pointer('pointerdown', 1, 130);
    fingers('touchstart', 130);
    vi.advanceTimersByTime(20);
    pointer('pointerdown', 2, 800);
    fingers('touchstart', 130, 800);
    vi.advanceTimersByTime(80);
    expect(pad.thumbs().left).not.toBeNull();
    pointer('pointerup', 2, 800);
    expect(pad.read().hop).toBe(0);
  });

  it('does not let an old empty list release a thumb that landed again', () => {
    const { pad, pointer, fingers } = setup();
    pointer('pointerdown', 1, 130);
    fingers('touchstart', 130);
    pointer('pointerup', 1, 130);
    fingers('touchend');
    vi.advanceTimersByTime(20);
    pointer('pointerdown', 2, 150);
    fingers('touchstart', 150);
    vi.advanceTimersByTime(80);
    expect(pad.thumbs().left?.x).toBe(150);
  });

  it('still clears a lost pointer and brake when the screen stays empty', () => {
    const { pad, pointer, fingers, releaseBrake } = setup();
    pointer('pointerdown', 1, 130);
    fingers('touchstart', 130);
    fingers('touchcancel');
    vi.advanceTimersByTime(59);
    expect(pad.thumbs().left).not.toBeNull();
    vi.advanceTimersByTime(1);
    expect(pad.thumbs().left).toBeNull();
    expect(releaseBrake.mock.calls).toEqual([[null]]);
  });
});
