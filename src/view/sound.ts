// Every sound is made on the fly with Web Audio: no files to load, no voices.
import type { BikeState } from '../bike/controller';
import type { Surface } from '../world/physics';

// Tire sound per surface: band-passed noise. Pavement buzzes, dirt crunches, grass swishes (tall grass louder).
const TIRE: Record<Surface, { freq: number; q: number; level: number }> = {
  ground: { freq: 1400, q: 1.6, level: 0.16 },
  dirt: { freq: 600, q: 0.8, level: 0.3 },
  grass: { freq: 3200, q: 0.6, level: 0.14 },
  tallgrass: { freq: 2600, q: 0.5, level: 0.2 },
  ramp: { freq: 450, q: 2.5, level: 0.25 },
  wall: { freq: 800, q: 1.5, level: 0.2 },
  rail: { freq: 2200, q: 9, level: 0.12 },
  rock: { freq: 700, q: 1.8, level: 0.22 },
};
const SCALE = [0, 2, 4, 7, 9, 12, 14, 16]; // trick chimes climb a major pentatonic scale with each trick in a combo

// The bike's moving parts. Each one stays small and short so the tire sound still says what you're riding on.
// Freehub: a coasting wheel clicks its pawls, `pawls` a turn, up to MAX_TICKS a second (past that it's a buzz anyway).
const MAX_TICKS = 60, TICK_FROM_HZ = 0.15;
export function freehubRate(wheelHz: number, pawls = 12): number {
  return wheelHz < TICK_FROM_HZ ? 0 : Math.min(MAX_TICKS, wheelHz * pawls);
}
// Suspension thunk: a landing that took most of the travel without bottoming (bottoming has its own clunk). 0 = none.
const THUNK_FROM = 0.6;
export function thunkLevel(used: number): number {
  return used < THUNK_FROM || used > 1 ? 0 : 0.18 + 0.22 * ((used - THUNK_FROM) / (1 - THUNK_FROM));
}
// Brake squeal: grabbing the brakes hard from speed on hard ground, at most once every SQUEAL_GAP seconds.
const HARD: Surface[] = ['ground', 'ramp', 'rock', 'wall', 'rail'];
const SQUEAL_SPEED = 6, SQUEAL_GAP = 20;
export function squeals(was: number, braking: number, speed: number, surface: Surface, grounded: boolean, since: number): boolean {
  return grounded && was < 0.9 && braking >= 0.9 && speed >= SQUEAL_SPEED && HARD.includes(surface) && since >= SQUEAL_GAP;
}

// What the ride is doing that BikeState doesn't say: the speed the wheels roll at in m/s (0 while paused), the
// wheel's radius, how hard the brakes are held 0..1, whether it's rolling on the ground without the legs driving it
// (the freehub ticks), and the freehub's voice from Tune.
export interface SoundCues {
  roll: number; wheelRadius: number; braking: number; coasting: boolean;
  freehub?: { voice: number; pawls: number; level: number };
}

export interface Sound {
  unlock(): void;
  update(s: BikeState, cues?: SoundCues): void;
  pop(): void;
  land(strength: number, surface: Surface, used?: number): void; // used: share of the travel it took (1 bottoms out)
  bottom(): void; // the suspension hits its bump stop: a hard clunk
  trick(count: number): void;
  bank(): void;
  crash(big: boolean): void;
  bump(): void;
  scrape(): void;
}

export function createSound(): Sound {
  const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new Ctx();
  const master = ctx.createGain();
  master.gain.value = 0.8;
  master.connect(ctx.destination);
  const noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
  const data = noise.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;

  const layer = (type: BiquadFilterType, freq: number, q: number) => {
    const src = ctx.createBufferSource();
    src.buffer = noise;
    src.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = freq;
    filter.Q.value = q;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    src.connect(filter).connect(gain).connect(master);
    src.start();
    return { filter, gain };
  };
  const tire = layer('bandpass', 1400, 1.6);
  const wind = layer('lowpass', 400, 0.7);
  const skid = layer('bandpass', 2600, 0.8); // the rear tire sliding
  const rattle = layer('bandpass', 650, 3); // a speed wobble: the bike shaking itself apart

  const tone = (freq: number, at: number, len: number, level: number, type: OscillatorType = 'sine', to?: number) => {
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, at);
    if (to) osc.frequency.exponentialRampToValueAtTime(to, at + len);
    const g = ctx.createGain();
    g.gain.setValueAtTime(level, at);
    g.gain.exponentialRampToValueAtTime(0.001, at + len);
    osc.connect(g).connect(master);
    osc.start(at);
    osc.stop(at + len + 0.05);
  };
  const hiss = (at: number, len: number, level: number, freq: number, q = 1) => {
    const src = ctx.createBufferSource();
    src.buffer = noise;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = freq;
    filter.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(level, at);
    g.gain.exponentialRampToValueAtTime(0.001, at + len);
    src.connect(filter).connect(g).connect(master);
    src.start(at, Math.random());
    src.stop(at + len + 0.05);
  };
  const note = (semi: number) => 523.25 * Math.pow(2, semi / 12);

  // the freehub's clicks, each made once: a few milliseconds of sound, built from a knock of noise and a few damped
  // rings (frequency, how fast it dies, how loud). Tune picks the voice.
  const voice = (len: number, knock: number, knockDecay: number, rings: [number, number, number][]) => {
    const b = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * len), ctx.sampleRate);
    const d = b.getChannelData(0);
    let peak = 0;
    for (let i = 0; i < d.length; i++) {
      const t = i / ctx.sampleRate;
      let v = knock * Math.exp(-t / knockDecay) * (Math.random() * 2 - 1);
      for (const [f, decay, lvl] of rings) v += lvl * Math.exp(-t / decay) * Math.sin(2 * Math.PI * f * t);
      d[i] = v;
      peak = Math.max(peak, Math.abs(v));
    }
    for (let i = 0; i < d.length; i++) d[i] /= peak || 1; // every voice peaks at 1, so loudness is Tune's alone
    return b;
  };
  const VOICES = [
    voice(0.008, 0.5, 0.0012, [[4300, 0.0012, 1]]), // ring: the first try, a bright single ring
    voice(0.006, 1, 0.0006, [[2900, 0.0009, 0.6], [6100, 0.0006, 0.5], [8700, 0.0004, 0.4]]), // ratchet: dry steel on steel
    voice(0.012, 0.8, 0.0015, [[1500, 0.0025, 0.8], [3400, 0.0012, 0.4]]), // clack: lower and chunkier, a loose old hub
    voice(0.004, 0.4, 0.0004, [[5200, 0.0007, 0.8], [7600, 0.0005, 0.6]]), // buzz: tiny and high, for lots of pawls
  ];
  const ticks = ctx.createBiquadFilter();
  ticks.type = 'highpass';
  ticks.frequency.value = 900;
  const tickGain = ctx.createGain();
  tickGain.gain.value = 0.09;
  ticks.connect(tickGain).connect(master);
  let nextTick = 0;
  const tick = (at: number, v: number) => {
    const src = ctx.createBufferSource();
    src.buffer = VOICES[Math.max(0, Math.min(VOICES.length - 1, Math.round(v)))];
    src.playbackRate.value = 0.94 + 0.12 * Math.random();
    src.connect(ticks);
    src.start(at);
  };
  const squeal = (at: number) => {
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(0.035, at + 0.05);
    g.gain.setValueAtTime(0.035, at + 0.25);
    g.gain.exponentialRampToValueAtTime(0.0001, at + 0.5);
    g.connect(master);
    for (const [f, lvl] of [[3100, 1], [4650, 0.4]]) {
      const osc = ctx.createOscillator();
      osc.frequency.setValueAtTime(f, at);
      osc.frequency.linearRampToValueAtTime(f * 1.06, at + 0.5);
      const og = ctx.createGain();
      og.gain.value = lvl;
      osc.connect(og).connect(g);
      osc.start(at);
      osc.stop(at + 0.55);
    }
  };
  let braking = 0, squealAt = -Infinity;

  return {
    unlock() {
      // iPad Safari starts audio only from a tap
      void ctx.resume();
    },
    update(s, cues) {
      const now = ctx.currentTime;
      const speed = s.crash ? 0 : Math.min(1, s.speed / 10);
      const t = TIRE[s.surface];
      tire.gain.gain.setTargetAtTime(s.grounded && !s.crash ? t.level * speed : 0, now, 0.05);
      tire.filter.frequency.setTargetAtTime(t.freq * (0.7 + 0.5 * speed), now, 0.05);
      tire.filter.Q.setTargetAtTime(t.q, now, 0.1);
      wind.gain.gain.setTargetAtTime(0.35 * speed * speed + (s.grounded ? 0 : 0.08), now, 0.15);
      wind.filter.frequency.setTargetAtTime(300 + 900 * speed, now, 0.15);
      skid.gain.gain.setTargetAtTime(s.skidding ? 0.12 + 0.25 * speed : 0, now, 0.04);
      skid.filter.frequency.setTargetAtTime(s.surface === 'ground' ? 3000 : 1200, now, 0.05);
      const wobble = s.crash ? 0 : ((s as { wobble?: number }).wobble ?? 0);
      rattle.gain.gain.setTargetAtTime(wobble * 0.5 * (0.55 + 0.45 * Math.sin(now * 70)), now, 0.02);
      if (!cues) return;
      // the freehub: clicks scheduled a frame or so ahead, the gap following the wheel's speed with a little wander
      const fh = cues.freehub ?? { voice: 0, pawls: 12, level: 0.09 };
      tickGain.gain.setTargetAtTime(fh.level, now, 0.05);
      const rate = cues.coasting && !s.crash ? freehubRate(cues.roll / (2 * Math.PI * cues.wheelRadius), fh.pawls) : 0;
      if (rate > 0) {
        if (nextTick < now) nextTick = now + 0.005;
        while (nextTick < now + 0.06) {
          tick(nextTick, fh.voice);
          nextTick += (0.9 + 0.2 * Math.random()) / rate;
        }
      }
      if (squeals(braking, cues.braking, cues.roll, s.surface, s.grounded && !s.crash, now - squealAt) && Math.random() < 0.6) {
        squealAt = now;
        squeal(now);
      }
      braking = cues.braking;
    },
    pop() {
      tone(260, ctx.currentTime, 0.14, 0.25, 'triangle', 640);
    },
    land(strength, surface, used) {
      const now = ctx.currentTime;
      tone(110, now, 0.18 + 0.1 * strength, 0.35 * Math.min(1.5, strength + 0.3), 'sine', 55);
      hiss(now, 0.15 + 0.1 * strength, 0.25 * strength, TIRE[surface].freq, 0.8);
      // the suspension working hard: a damped thock just after the touchdown
      const thunk = thunkLevel(used ?? 0);
      if (thunk > 0) {
        tone(95, now + 0.02, 0.11, thunk, 'triangle', 48);
        hiss(now + 0.02, 0.06, thunk * 0.5, 320, 2);
      }
    },
    bottom() {
      const now = ctx.currentTime;
      tone(70, now, 0.14, 0.45, 'square', 38);
      tone(180, now, 0.05, 0.2, 'triangle', 90);
    },
    trick(count) {
      // count 0 (a trick that scored nothing) would read SCALE[-1]: a NaN note throws and stops the frame loop
      const now = ctx.currentTime, semi = SCALE[Math.min(SCALE.length - 1, Math.max(1, count) - 1)];
      tone(note(semi), now, 0.18, 0.18, 'triangle');
      tone(note(semi + 7), now + 0.07, 0.22, 0.14, 'triangle');
    },
    bank() {
      const now = ctx.currentTime;
      [0, 4, 7, 12].forEach((semi, i) => tone(note(semi), now + i * 0.07, 0.25, 0.16, 'square'));
    },
    crash(big) {
      const now = ctx.currentTime;
      hiss(now, 0.4, 0.5, 900, 0.5);
      tone(90, now, 0.35, 0.5, 'sine', 40);
      if (big) for (let i = 0; i < 5; i++) tone(note(24 + ((i * 5) % 12)), now + 0.25 + i * 0.09, 0.12, 0.08, 'sine');
    },
    bump() {
      tone(140, ctx.currentTime, 0.12, 0.3, 'sine', 70);
    },
    scrape() {
      hiss(ctx.currentTime, 0.12, 0.12, 1800, 1.5);
    },
  };
}
