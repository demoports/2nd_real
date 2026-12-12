// Future Crew's 512 mini-ball part, translated from DOTS/MAIN.C and
// DOTS/ASM.ASM. The DOS routine restores each dot's previous shadow and 4x3
// footprint immediately before redrawing it, preserving collision and
// stale-pixel behaviour that a full-frame clear would remove.

import { expandPalette6 } from '../runtime/VGA.js';
import { truncDiv } from '../runtime/MATH.js';
import { getPacingProfile } from '../runtime/PACING.js';
import { dotsHealthy486StateAt, dotsHealthy486BackgroundTail, createDotsHealthy486Scanout } from '../runtime/DOTS_TIMING.js';

export const DOTS_FRAME_RATE = 70;
export const DOTS_FADE_FRAMES = 130;
export const DOTS_RUN_FRAMES = 2450;
export const DOTS_SNAPSHOT_INTERVAL = 64;

// Silent-capture completed-state matching. DOTS.EXE is launched while the
// preceding PLZ page is already black, so its two-wait DAC fade has completed
// this many authored retraces by the canonical 77:00 chapter boundary. Once
// visible, the drawing loop still completes one logical page per retrace on
// both reference machines; this is a process lead, not a global time scale.
export const DOTS_PACING_SCHEDULES = Object.freeze({
  ideal: Object.freeze({ profileId: 'ideal', sourceLeadRetraces: 0 }),
  '486dx33': Object.freeze({ profileId: '486dx33', sourceLeadRetraces: 21 }),
  '386dx33': Object.freeze({ profileId: '386dx33', sourceLeadRetraces: 17 }),
});

const WIDTH = 320;
const HEIGHT = 200;
const VISIBLE_BYTES = WIDTH * HEIGHT;
const VGA_BYTES = 65_536;
const DOT_COUNT = 512;

// The released program leaves its permutation cursor uninitialized. The
// healthy 486 START 3 trace begins at 20 and completes all 2,450 steps; the
// normal DOS run instead corrupts its own code. Use the healthy reference for
// the 486 port, preserving the working effect. Other profiles retain zero.
export const DOTS_HEALTHY_486_INITIAL_SEQUENCE = 20;

// Immutable anchors are shared by initial cursor and source heap state. Each
// family bounds completed-state replay below 64 iterations; native scanout
// then performs at most one additional draw into its presentation buffer.
export const DOTS_SEEK_ANCHOR_COUNT = Math.floor(DOTS_RUN_FRAMES / DOTS_SNAPSHOT_INTERVAL) + 1;
export const DOTS_SEEK_ANCHOR_STATE_BYTES = VGA_BYTES + DOT_COUNT * 6 * 2;
export const DOTS_SEEK_ANCHOR_MEMORY_BYTES =
  DOTS_SEEK_ANCHOR_COUNT * DOTS_SEEK_ANCHOR_STATE_BYTES;
export const DOTS_MAX_ADVANCES_PER_RENDER = DOTS_SNAPSHOT_INTERVAL - 1;
export const DOTS_MAX_SCANOUT_ADVANCES_PER_RENDER = DOTS_SNAPSHOT_INTERVAL;

const sharedSeekAnchors = new Map();

function i16(value) {
  return (value << 16) >> 16;
}

function u16(value) {
  return value & 0xffff;
}

function sourceFrame(localTime) {
  const time = Number.isFinite(localTime) ? Math.max(0, localTime) : 0;
  return Math.max(0, Math.floor(time * DOTS_FRAME_RATE + 1e-7));
}

export function dotsPresentationFrameAt(tick, pacing = 'ideal') {
  if (!Number.isSafeInteger(tick) || tick < 0) {
    throw new RangeError('DOTS tick must be a safe integer >= 0');
  }
  const profile = getPacingProfile(pacing);
  return Math.min(
    DOTS_FADE_FRAMES + DOTS_RUN_FRAMES,
    tick + DOTS_PACING_SCHEDULES[profile.id].sourceLeadRetraces,
  );
}

export const DOTS_SIN1024 = Int16Array.from({ length: 1024 }, (_value, index) => (
  Math.trunc(Math.sin(index * Math.PI * 2 / 1024) * 256)
));

function sine(angle) {
  return DOTS_SIN1024[angle & 1023];
}

function cosine(angle) {
  return DOTS_SIN1024[(angle + 256) & 1023];
}

function legacyRandom(state) {
  state.seed = (Math.imul(state.seed, 214013) + 2531011) | 0;
  return (state.seed >>> 16) & 32767;
}

function makePalette6() {
  const palette = new Uint8Array(768);
  const colors = [[0, 0, 0], [4, 25, 30], [8, 40, 45], [16, 55, 60]];
  for (let shade = 0; shade < 16; shade += 1) {
    const scale = 100 + shade * 9;
    for (let group = 0; group < 4; group += 1) {
      const color = shade * 4 + group;
      palette[color * 3] = colors[group][0];
      palette[color * 3 + 1] = truncDiv(colors[group][1] * scale, 256);
      palette[color * 3 + 2] = truncDiv(colors[group][2] * scale, 256);
    }
  }
  for (let row = 0; row < 100; row += 1) {
    let value = 64 - truncDiv(256, row + 4);
    value = truncDiv(value * value, 64);
    value = truncDiv(value, 4);
    const color = row + 64;
    palette[color * 3] = value;
    palette[color * 3 + 1] = value;
    palette[color * 3 + 2] = value;
  }
  palette[255 * 3] = 31;
  palette[255 * 3 + 2] = 15;
  return palette;
}

const BASE_PALETTE6 = makePalette6();
const BASE_PALETTE = expandPalette6(BASE_PALETTE6);
const BLACK_PALETTE = new Uint8ClampedArray(768);

function fadePaletteAt(timelineFrame) {
  // The source waits twice before each DAC write. At retrace 2 it has written
  // pal-64 (still black), and at retrace 130 it has written pal-0.
  const subtraction = Math.min(64, 65 - Math.floor(timelineFrame / 2));
  const palette6 = new Uint8Array(768);
  for (let index = 0; index < palette6.length; index += 1) {
    palette6[index] = Math.max(0, BASE_PALETTE6[index] - subtraction);
  }
  return expandPalette6(palette6);
}

function runningPaletteAt(frame) {
  if (frame <= 2361) return BASE_PALETTE;
  if (frame <= 2400) {
    // setpalette() precedes the state update, so the visible DAC is one
    // logical frame behind pal2.
    const age = frame - 2361;
    const palette6 = new Uint8Array(768);
    for (let component = 0; component < 768; component += 3) {
      palette6[component] = Math.min(63, BASE_PALETTE6[component] + age * 3);
      palette6[component + 1] = Math.min(63, BASE_PALETTE6[component + 1] + age * 3);
      palette6[component + 2] = Math.min(63, BASE_PALETTE6[component + 2] + age * 4);
    }
    return expandPalette6(palette6);
  }
  if (frame <= 2440) {
    const value = Math.max(0, 63 - (frame - 2401) * 2);
    const palette = new Uint8ClampedArray(768);
    palette.fill(value << 2);
    return palette;
  }
  return BLACK_PALETTE;
}

function makeBackground() {
  const background = new Uint8Array(VGA_BYTES);
  for (let row = 0; row < 100; row += 1) {
    background.fill(row + 64, (row + 100) * WIDTH, (row + 101) * WIDTH);
  }
  return background;
}

function restoreBytes(vram, background, address, length, scanout = null, instruction = 0) {
  for (let index = 0; index < length; index += 1) {
    const target = (address + index) & 0xffff;
    vram[target] = background[target];
    scanout?.write(target, background[target], instruction);
  }
}

function restoreBall(vram, background, address, scanout = null, instruction = 0) {
  restoreBytes(vram, background, address, 4, scanout, instruction);
  restoreBytes(vram, background, address + WIDTH, 4, scanout, instruction + 3);
  restoreBytes(vram, background, address + WIDTH * 2, 4, scanout, instruction + 6);
}

function writeByte(vram, address, value, scanout = null, instruction = 0) {
  vram[address & 0xffff] = value;
  scanout?.write(address & 0xffff, value, instruction);
}

function writeWord(vram, address, value, scanout = null, instruction = 0) {
  writeByte(vram, address, value, scanout, instruction);
  writeByte(vram, address + 1, value >>> 8, scanout, instruction);
}

function backgroundWord(background, address) {
  return background[address & 0xffff] | (background[(address + 1) & 0xffff] << 8);
}

function initialPermutationAndSeed() {
  const random = { seed: 1 };
  const permutation = Int16Array.from({ length: DOT_COUNT }, (_value, index) => index);
  for (let swap = 0; swap < 500; swap += 1) {
    const left = legacyRandom(random) % DOT_COUNT;
    const right = legacyRandom(random) % DOT_COUNT;
    const value = permutation[left];
    permutation[left] = permutation[right];
    permutation[right] = value;
  }
  // MAIN.C performs another 500 swaps on identical zero/initial coordinates.
  // They do not alter a dot, but their two rand() calls per iteration define
  // the seed used by the later random cloud.
  for (let swap = 0; swap < 500; swap += 1) {
    legacyRandom(random);
    legacyRandom(random);
  }
  return { permutation, seed: random.seed };
}

const INITIAL = initialPermutationAndSeed();
const BACKGROUND = makeBackground();

function cloneState(effect) {
  return {
    frame: effect.frame,
    dropper: effect.dropper,
    gravity: effect.gravity,
    rota: effect.rota,
    rot: effect.rot,
    rots: effect.rots,
    rotCos: effect.rotCos,
    rotSin: effect.rotSin,
    sequence: effect.sequence,
    shapeIndex: effect.shapeIndex,
    randomSeed: effect.random.seed,
    bpMin: effect.bpMin, bpMax: effect.bpMax,
    x: Int16Array.from(effect.x),
    y: Int16Array.from(effect.y),
    z: Int16Array.from(effect.z),
    yadd: Int16Array.from(effect.yadd),
    oldShadow: Uint16Array.from(effect.oldShadow),
    oldBall: Uint16Array.from(effect.oldBall),
    vram: Uint8Array.from(effect.vram),
  };
}

function restoreState(effect, snapshot) {
  effect.frame = snapshot.frame;
  effect.dropper = snapshot.dropper;
  effect.gravity = snapshot.gravity;
  effect.rota = snapshot.rota;
  effect.rot = snapshot.rot;
  effect.rots = snapshot.rots;
  effect.rotCos = snapshot.rotCos;
  effect.rotSin = snapshot.rotSin;
  effect.sequence = snapshot.sequence;
  effect.shapeIndex = snapshot.shapeIndex;
  effect.random.seed = snapshot.randomSeed;
  effect.bpMin = snapshot.bpMin; effect.bpMax = snapshot.bpMax;
  effect.x.set(snapshot.x);
  effect.y.set(snapshot.y);
  effect.z.set(snapshot.z);
  effect.yadd.set(snapshot.yadd);
  effect.oldShadow.set(snapshot.oldShadow);
  effect.oldBall.set(snapshot.oldBall);
  effect.vram.set(snapshot.vram);
}

export class DotsEffect {
  constructor({ pacing = 'ideal', healthy486Scanout = false } = {}) {
    this.permutation = Int16Array.from(INITIAL.permutation);
    this.pacing = getPacingProfile(pacing);
    this.healthy486Scanout = healthy486Scanout && this.pacing.id === '486dx33';
    this.background = BACKGROUND;
    if (this.healthy486Scanout) {
      // The released ASM reads beyond halloc(64000) during offscreen restores.
      // These are independently observed initial guest RAM bytes, not pixels.
      this.background = Uint8Array.from(BACKGROUND);
      this.background.set(dotsHealthy486BackgroundTail(), VISIBLE_BYTES);
    }
    this.initialSequence = this.pacing.id === '486dx33' ? DOTS_HEALTHY_486_INITIAL_SEQUENCE : 0;
    this.snapshotFamily = `${this.initialSequence}:${this.healthy486Scanout}`;
    this.snapshots = new Map(sharedSeekAnchors.get(this.snapshotFamily));
    this.reset();
    if (!sharedSeekAnchors.has(this.snapshotFamily)) {
      // Snapshot arrays are immutable; restoreState copies into live buffers.
      while (this.frame < DOTS_RUN_FRAMES) this.advanceOne();
      sharedSeekAnchors.set(this.snapshotFamily, new Map(this.snapshots));
    }
    this.snapshots = new Map(sharedSeekAnchors.get(this.snapshotFamily));
    this.reset();
  }

  reset() {
    this.x = new Int16Array(DOT_COUNT);
    this.y = new Int16Array(DOT_COUNT);
    this.y.fill(i16(2560 - 22000));
    this.z = new Int16Array(DOT_COUNT);
    this.yadd = new Int16Array(DOT_COUNT);
    this.oldShadow = new Uint16Array(DOT_COUNT);
    this.oldBall = new Uint16Array(DOT_COUNT);
    this.vram = Uint8Array.from(BACKGROUND);
    this.random = { seed: INITIAL.seed };
    this.frame = 0;
    this.dropper = 22000;
    this.gravity = 3;
    this.rota = -64;
    this.rot = 0;
    this.rots = 0;
    this.rotCos = 0;
    this.rotSin = 0;
    this.sequence = this.initialSequence;
    this.shapeIndex = 0;
    this.bpMin = 30000; this.bpMax = -30000;
    this.activeScanout = null;
    this.lastScanoutFrame = -1;
    this.scanoutPixels = new Uint8Array(VISIBLE_BYTES);
    this.scanoutPaletteEvents = [];
    this.lastRestoreFrame = 0;
    this.lastReplayFrames = 0;
    this.snapshots.clear();
    const anchors = sharedSeekAnchors.get(this.snapshotFamily);
    if (anchors) {
      for (const [frame, snapshot] of anchors) {
        this.snapshots.set(frame, snapshot);
      }
    } else {
      this.snapshots.set(0, cloneState(this));
    }
  }

  // Rewinds retain the live page and immutable anchors; reset rebuilds live state.
  rewind() {
    return this;
  }

  restoreFor(targetFrame) {
    let selected = this.frame <= targetFrame ? this.frame : -1;
    let snapshot = null;
    for (const [frame, candidate] of this.snapshots) {
      if (frame <= targetFrame && frame > selected) {
        selected = frame;
        snapshot = candidate;
      }
    }
    if (snapshot) restoreState(this, snapshot);
    this.lastRestoreFrame = this.frame;
  }

  advanceTo(targetFrame) {
    const target = Math.max(0, Math.min(DOTS_RUN_FRAMES, Math.trunc(targetFrame)));
    this.restoreFor(target);
    this.lastReplayFrames = 0;
    while (this.frame < target) {
      this.advanceOne();
      this.lastReplayFrames += 1;
    }
    if (this.lastReplayFrames > DOTS_MAX_ADVANCES_PER_RENDER) {
      throw new Error('DOTS exceeded its bounded draw-replay budget');
    }
  }

  advanceOne() {
    this.frame += 1;
    if (this.frame === 500) this.shapeIndex = 0;
    const dot = this.permutation[this.sequence];
    this.sequence = (this.sequence + 1) % DOT_COUNT;
    const shape = this.shapeIndex;

    if (this.frame < 500) {
      this.x[dot] = i16(sine(shape * 11) * 40);
      this.y[dot] = i16(cosine(shape * 13) * 10 - this.dropper);
      this.z[dot] = i16(sine(shape * 17) * 40);
      this.yadd[dot] = 0;
    } else if (this.frame < 900) {
      this.x[dot] = i16(cosine(shape * 15) * 55);
      this.y[dot] = i16(this.dropper);
      this.z[dot] = i16(sine(shape * 15) * 55);
      this.yadd[dot] = -260;
    } else if (this.frame < 1700) {
      const radius = truncDiv(sine(this.frame), 8);
      this.x[dot] = i16(cosine(shape * 66) * radius);
      this.y[dot] = 8000;
      this.z[dot] = i16(sine(shape * 66) * radius);
      this.yadd[dot] = -300;
    } else if (this.frame < 2360) {
      this.x[dot] = i16(legacyRandom(this.random) - 16384);
      this.y[dot] = i16(8000 - truncDiv(legacyRandom(this.random), 2));
      this.z[dot] = i16(legacyRandom(this.random) - 16384);
      this.yadd[dot] = 0;
      if (this.frame > 1900 && !(this.frame & 31) && this.gravity > 0) this.gravity -= 1;
    }

    if (this.dropper > 4000) this.dropper -= 100;
    this.rotCos = i16(cosine(this.rot) * 64);
    this.rotSin = i16(sine(this.rot) * 64);
    this.rots = i16(this.rots + 2);
    if (this.frame > 1900) {
      this.rot = i16(this.rot + truncDiv(this.rota, 64));
      this.rota = i16(this.rota - 1);
    } else {
      this.rot = sine(this.rots);
    }
    this.shapeIndex = i16(this.shapeIndex + 1);

    for (let index = 0; index < DOT_COUNT; index += 1) this.drawDot(index);

    if (this.frame % DOTS_SNAPSHOT_INTERVAL === 0 && !this.snapshots.has(this.frame)) {
      this.snapshots.set(this.frame, cloneState(this));
    }
  }

  drawDot(index) {
    // Normal-core instruction offsets from released ASM image 0x56d8.
    // Ordered store timing is independently checked by tools/verify-dots.
    const scanout = this.activeScanout;
    const instruction = scanout?.instructions ?? 0;
    const x = this.x[index];
    const z = this.z[index];
    const depth = i16(
      (Math.imul(z, this.rotCos) >> 16) - (Math.imul(x, this.rotSin) >> 16) + 9000,
    );
    // ASM.ASM:92, :102 and :140 divide by bp with `idiv`, so a zero depth
    // would raise #DE, not skip the dot. 9000 plus the rotated Z never
    // reaches zero on the released path; this guard exists only so JS cannot
    // quietly produce an Infinity where the original would have crashed.
    if (depth === 0) return;

    const sum = (Math.imul(x, this.rotCos) + Math.imul(z, this.rotSin)) | 0;
    const numerator = ((sum >> 8) + (sum >> 11)) | 0;
    const screenX = i16(truncDiv(numerator, depth) + 160);
    const shadowY = i16(truncDiv(8 * 65_536, depth) + 100);
    if (u16(screenX) > 319 || u16(shadowY) > 199) {
      const firstStore = instruction + (u16(screenX) > 319 ? 34 : 40);
      this.restoreInvalidDot(index, scanout, firstStore);
      if (scanout) scanout.instructions = firstStore + 16 + (index === DOT_COUNT - 1 ? 1 : 0);
      return;
    }

    const shadowAddress = u16(shadowY * WIDTH + screenX);
    const previousShadow = this.oldShadow[index];
    restoreBytes(this.vram, this.background, previousShadow, 2, scanout, instruction + 46);
    writeWord(this.vram, shadowAddress, 87 | (87 << 8), scanout, instruction + 48);
    this.oldShadow[index] = shadowAddress;

    let velocity = i16(this.yadd[index] + this.gravity);
    let position = i16(this.y[index] + velocity);
    const bounceInstructions = position >= 8105 ? 8 : 0;
    if (position >= 8105) {
      velocity = i16((-velocity * 13) >> 4);
      position = i16(position + velocity);
    }
    this.yadd[index] = velocity;
    this.y[index] = position;

    const screenY = i16(truncDiv(position * 64, depth) + 100);
    if (u16(screenY) > 199) {
      restoreBall(this.vram, this.background, this.oldBall[index], scanout, instruction + 66 + bounceInstructions);
      if (scanout) scanout.instructions = instruction + 78 + bounceInstructions + (index === DOT_COUNT - 1 ? 1 : 0);
      return;
    }

    const ballAddress = u16(screenY * WIDTH + screenX);
    restoreBall(this.vram, this.background, this.oldBall[index], scanout, instruction + 71 + bounceInstructions);
    const depthIndex = (u16(depth) >>> 6) & ~3;
    let extremaInstructions = 0;
    if (depthIndex < this.bpMin) { this.bpMin = depthIndex; extremaInstructions++; }
    if (depthIndex > this.bpMax) { this.bpMax = depthIndex; extremaInstructions++; }
    const shadeInstruction = instruction + bounceInstructions + extremaInstructions;
    const tableIndex = ((u16(depth) >>> 6) & ~3) >>> 2;
    let color = truncDiv((tableIndex - 31) * 3, 4) + 8;
    color = 15 - Math.max(0, Math.min(15, color));
    const edge = 2 + color * 4;
    const center = 3 + color * 4;
    writeWord(this.vram, ballAddress + 1, edge | (edge << 8), scanout, shadeInstruction + 85);
    writeByte(this.vram, ballAddress + WIDTH, edge, scanout, shadeInstruction + 87);
    writeByte(this.vram, ballAddress + WIDTH + 1, center, scanout, shadeInstruction + 87);
    writeByte(this.vram, ballAddress + WIDTH + 2, center, scanout, shadeInstruction + 87);
    writeByte(this.vram, ballAddress + WIDTH + 3, edge, scanout, shadeInstruction + 87);
    writeWord(this.vram, ballAddress + WIDTH * 2 + 1, edge | (edge << 8), scanout, shadeInstruction + 89);
    this.oldBall[index] = ballAddress;
    if (scanout) scanout.instructions = shadeInstruction + 95;
  }

  restoreInvalidDot(index, scanout = null, instruction = 0) {
    const oldBall = this.oldBall[index];
    restoreBall(this.vram, this.background, oldBall, scanout, instruction);
    const oldShadow = this.oldShadow[index];
    // @@2 accidentally stores AX (the low word from the third restored bgpic
    // dword) into old1 before restoring the old shadow.
    this.oldShadow[index] = backgroundWord(this.background, oldBall + WIDTH * 2);
    restoreBytes(this.vram, this.background, oldShadow, 2, scanout, instruction + 10);
  }

  render(screen, localTime, state = null) {
    if (screen?.width !== WIDTH || screen?.height !== HEIGHT
        || !(screen.pixels instanceof Uint8Array)
        || typeof screen.setPalette !== 'function') {
      throw new TypeError('DotsEffect requires a 320x200 indexed framebuffer');
    }
    if (this.healthy486Scanout) {
      this.renderHealthy486(screen, state?.processLocalMs ?? localTime * 1000);
      return;
    }
    const timelineFrame = dotsPresentationFrameAt(sourceFrame(localTime), this.pacing);
    this.lastRestoreFrame = this.frame;
    this.lastReplayFrames = 0;
    if (timelineFrame < DOTS_FADE_FRAMES) {
      screen.pixels.set(BACKGROUND.subarray(0, VISIBLE_BYTES));
      screen.setPalette(fadePaletteAt(timelineFrame));
      return;
    }
    const frame = Math.min(DOTS_RUN_FRAMES, timelineFrame - DOTS_FADE_FRAMES);
    this.advanceTo(frame);
    screen.pixels.set(this.vram.subarray(0, VISIBLE_BYTES));
    screen.setPalette(runningPaletteAt(frame));
  }

  renderHealthy486(screen, processLocalMs) {
    const state = dotsHealthy486StateAt(processLocalMs);
    if (state.captureFrame !== this.lastScanoutFrame) {
      if (state.drawFrame === 0) {
        this.scanoutPixels.set(BACKGROUND.subarray(0, VISIBLE_BYTES));
      } else {
        this.advanceTo(state.drawFrame - 1);
        this.scanoutPixels.set(this.vram.subarray(0, VISIBLE_BYTES));
        this.activeScanout = createDotsHealthy486Scanout(state, this.scanoutPixels);
        try { this.advanceOne(); } finally { this.activeScanout = null; }
        this.lastReplayFrames += 1;
      }
      this.lastScanoutFrame = state.captureFrame;
      this.scanoutPaletteEvents = state.events;
    }
    screen.pixels.set(this.scanoutPixels);
    screen.setPalette(expandPalette6(state.palette6));
  }

  presentationFrame() {
    if (!this.healthy486Scanout || this.lastScanoutFrame < 0) return null;
    return { width: WIDTH, height: HEIGHT, pixels: this.scanoutPixels, paletteEvents: this.scanoutPaletteEvents };
  }

}
