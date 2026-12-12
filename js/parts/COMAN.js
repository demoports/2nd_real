// Future Crew's 3D sinus field, translated directly from COMAN/MAIN.C,
// ASM.ASM and the released generated THELOOP.INC. The original
// inner loop used packed 16/32-bit x86 arithmetic; the helpers below preserve
// those carries and word wraps instead of replacing it with a float raymarch.

import { expandPalette6 } from '../runtime/VGA.js';
import { signed16, truncDiv } from '../runtime/MATH.js';
import { getPacingProfile } from '../runtime/PACING.js';
import { comanNormal486StateAt, comanNormal486RiseAt } from '../runtime/COMAN_TIMING.js';

const SOURCE_RATE = 70;
const WIDTH = 320;
const HEIGHT = 200;
const FIELD_WIDTH = 160;
const FIELD_HEIGHT = 200;
const VBUF_SIZE = FIELD_WIDTH * FIELD_HEIGHT;
const HORIZON = 70;
const BAIL = 192;
const BAIL_HALVE = 64;
// MAIN.C:54 passes this through ASM.ASM:125; THELOOP.INC:38 stores but never reads it.
const CAMERA_LEVEL = -270;
const INTERPOLATION_SCALE = 1 << 16;

// Random seeks rebuild scalar camera/control history, then run THELOOP only for
// the requested page. drawColumn overwrites every byte surviving ASM.ASM's
// post-copy clear, bounding the expensive ray pass to one page.
export const COMAN_MAX_TERRAIN_ADVANCES_PER_RENDER = 1;

function addWord(left, right) {
  return (left + right) & 0xffff;
}

// x86 ADD/ADC scratch. drawColumn runs this up to four times per plotted
// pixel across 160 columns and 128 ray steps, so the carry is published here
// instead of in a fresh `{ value, carry }` object per addition. `addCarry` is
// CF: read it in the statement right after the call that produced it, never
// inside the same expression as another addDword.
let addCarry = 0;

function addDword(left, right, carry = 0) {
  const total = (left >>> 0) + (right >>> 0) + carry;
  addCarry = total > 0xffffffff ? 1 : 0;
  return total >>> 0;
}

function adcLowWord(dword, word, carry) {
  const total = (dword & 0xffff) + (word & 0xffff) + carry;
  return ((dword & 0xffff0000) | (total & 0xffff)) >>> 0;
}

function swappedWords(value) {
  const dword = value >>> 0;
  return (((dword & 0xffff) << 16) | (dword >>> 16)) >>> 0;
}

function sourceFrame(localTime) {
  return Math.max(0, Math.floor(localTime * SOURCE_RATE + 1e-7));
}

function sin1024(angle) {
  // COMAN/SIN1024.INC is exactly this Microsoft-C truncation for all entries.
  return Math.trunc(Math.sin((angle & 1023) * Math.PI * 2 / 1024) * 256);
}

function makePalette(background) {
  const palette6 = new Uint8Array(768);
  for (let index = 0; index < 256; index += 1) {
    const color = 223 - truncDiv(index * 22, 26);
    let green = truncDiv(230 - index, 4) + truncDiv(sin1024(index * 4), 32);
    green = Math.max(0, Math.min(63, green));
    const blue = Math.min(63, truncDiv(255 - index, 3));
    const red = truncDiv(40 - Math.min(40, Math.abs(index - 220)), 3);
    const offset = color * 3;
    palette6[offset] = red;
    palette6[offset + 1] = green;
    palette6[offset + 2] = blue;
  }
  for (let component = 0; component < (256 - 16) * 3; component += 1) {
    palette6[component] = Math.min(63, truncDiv(palette6[component] * 9, 6));
  }
  for (let index = 0; index < 24; index += 1) {
    const color = 255 - index;
    palette6[color * 3] = truncDiv(Math.max(0, index - 4), 2);
    palette6[color * 3 + 1] = 0;
    palette6[color * 3 + 2] = 0;
  }
  palette6[0] = 0;
  palette6[1] = 0;
  palette6[2] = 0;

  const palette = expandPalette6(palette6);
  // ASM.ASM:143-172 guards COMBG with undefined PXLSUX; MAKEFILE:4 also omits
  // `_combg.obk`. MAIN.C:161-164 consequently reads beyond its 16-byte combg
  // array for DAC entries 240..255. Using COMBG's palette there is unobservable:
  // THELOOP never plots an index above 127.
  if (background?.palette) {
    for (let component = 240 * 3; component < 768; component += 1) {
      palette[component] = (background.palette[component] >> 2) << 2;
    }
  }
  return palette;
}

function legacyRandom(state) {
  state.seed = (Math.imul(state.seed, 214013) + 2531011) | 0;
  return (state.seed >>> 16) & 32767;
}

export const COMAN_WAVE_SIN = Int16Array.from({ length: 1024 }, (_value, index) => {
  let envelope = index / 700;
  if (envelope > 1) envelope = 2 - envelope;
  return Math.trunc(Math.sin(index * 3.1415926535 * 3 / 1024)
    * envelope * envelope * 400);
});

export function generateComanWaves() {
  const wave1 = new Int16Array(32768);
  const wave2 = new Int16Array(32768);
  const random = { seed: 1 };
  for (let coordinate = 0; coordinate < 32768; coordinate += 1) {
    const phase7 = truncDiv(coordinate * 1024 * 7, 32768) & 1023;
    const phase3 = truncDiv(coordinate * 1024 * 3, 32768) & 1023;
    const noise = truncDiv((legacyRandom(random) & 7) * (coordinate & 255), 256);
    let value = truncDiv(COMAN_WAVE_SIN[phase7], 8)
      + truncDiv(COMAN_WAVE_SIN[phase3], 7) + noise;
    wave1[coordinate] = truncDiv(value * 5, 9);

    const phase5 = truncDiv(coordinate * 1024 * 5, 32768) & 1023;
    const phase2 = truncDiv(coordinate * 1024 * 2, 32768) & 1023;
    value = truncDiv(COMAN_WAVE_SIN[phase5], 5)
      + truncDiv(COMAN_WAVE_SIN[phase2], 6);
    wave2[coordinate] = truncDiv(value * 7, 9);
  }
  return Object.freeze({ wave1, wave2 });
}

/** Decode a retained W1DTA/W2DTA byte stream into signed LE16 words. */
export function decodeComanWave(source) {
  if (source instanceof Int16Array) {
    if (source.length !== 32768) throw new Error('COMAN wave must contain 32768 words');
    return Int16Array.from(source);
  }
  if (!(source instanceof Uint8Array)) {
    throw new TypeError('COMAN wave must be a Uint8Array or an Int16Array');
  }
  if (source.byteLength !== 65536) throw new Error('COMAN wave must contain 65536 bytes');
  const view = new DataView(source.buffer, source.byteOffset, source.byteLength);
  return Int16Array.from({ length: 32768 }, (_value, index) => view.getInt16(index * 2, true));
}

// MAIN.C:6 excludes the generator at :179-214; the release links W1DTA/W2DTA.
// Generate lazily only when retained data is absent.
let generatedWaves = null;

function fallbackWaves() {
  if (!generatedWaves) generatedWaves = generateComanWaves();
  return generatedWaves;
}

const Z_WAVE = Int16Array.from({ length: BAIL }, (_value, index) => (
  Math.trunc(16 * Math.sin(index * 3.1415926535 * 2 * 3 / BAIL))
));

const RAY_STEPS = Object.freeze(Array.from({ length: BAIL_HALVE + (BAIL - BAIL_HALVE) / 2 },
  (_value, index) => {
    const distance = index < BAIL_HALVE ? index : BAIL_HALVE + (index - BAIL_HALVE) * 2;
    return Object.freeze({
      distance,
      stepScale: distance < BAIL_HALVE ? 1 : 2,
      terrainBias: Z_WAVE[distance] - 240,
      // The released THELOOP.INC (and therefore THELOOP.OBJ) uses 140 here.
      // The surviving DOLOOP.C says 120, so it is a stale generator revision.
      colorBias: 140 - truncDiv(distance, 8),
      heightDelta: swappedWords(distance * 2560),
    });
  }));

const INITIAL_RAY_DIRECTION = swappedWords(-(200 - HORIZON) * 2560);
const ONE_ROW_DIRECTION = swappedWords(2560);
const THREE_ROW_DIRECTION = swappedWords(3 * 2560);

// Run the exact generated THELOOP.INC for one reordered 160-byte vbuf column.
function drawColumn(vbuf, wave1, wave2, xPosition, yPosition, xAdd, yAdd, bottom) {
  let si = xPosition & 0xfffe;
  let di = yPosition & 0xfffe;
  const xStep1 = xAdd & 0xfffe;
  const yStep1 = yAdd & 0xfffe;
  const xStep2 = (xStep1 * 2) & 0xffff;
  const yStep2 = (yStep1 * 2) & 0xffff;
  let bp = bottom;
  let eax = 0;
  let ecx = INITIAL_RAY_DIRECTION;

  for (const ray of RAY_STEPS) {
    const xStep = ray.stepScale === 1 ? xStep1 : xStep2;
    const yStep = ray.stepScale === 1 ? yStep1 : yStep2;
    si = addWord(si, xStep);
    di = addWord(di, yStep);
    let bx = wave1[si >>> 1] & 0xffff;
    bx = addWord(bx, wave2[di >>> 1]);
    bx = addWord(bx, ray.terrainBias);

    let ax = eax & 0xffff;
    if (signed16(ax) < signed16(bx)) {
      const pixel = (addWord(bx, ray.colorBias) & 0xff) >>> 1;
      while (true) {
        eax = addDword(eax, ray.heightDelta);
        eax = adcLowWord(eax, 0, addCarry);
        if (bp >= 0 && bp < VBUF_SIZE) vbuf[bp] = pixel;
        ax = eax & 0xffff;
        if (signed16(ax) >= signed16(bx)) {
          // _@seek1a: ADC consumes the unsigned carry from CMP AX,BX.
          const compareCarry = ax < bx ? 1 : 0;
          ecx = addDword(ecx, ONE_ROW_DIRECTION, compareCarry);
          ecx = adcLowWord(ecx, 0, addCarry);
          bp -= FIELD_WIDTH;
          break;
        }

        eax = addDword(eax, ray.heightDelta);
        eax = adcLowWord(eax, 0, addCarry);
        if (bp - FIELD_WIDTH >= 0 && bp - FIELD_WIDTH < VBUF_SIZE) {
          vbuf[bp - FIELD_WIDTH] = pixel;
        }
        ax = eax & 0xffff;
        if (signed16(ax) >= signed16(bx)) {
          // _@seek2a then _@seek1a. SUB BP destroys CMP's flags; the first
          // ADD supplies the carry consumed by the following ADC.
          bp -= FIELD_WIDTH;
          ecx = addDword(ecx, ONE_ROW_DIRECTION);
          ecx = addDword(ecx, ONE_ROW_DIRECTION, addCarry);
          ecx = adcLowWord(ecx, 0, addCarry);
          bp -= FIELD_WIDTH;
          break;
        }

        eax = addDword(eax, ray.heightDelta);
        eax = adcLowWord(eax, 0, addCarry);
        if (bp - FIELD_WIDTH * 2 >= 0 && bp - FIELD_WIDTH * 2 < VBUF_SIZE) {
          vbuf[bp - FIELD_WIDTH * 2] = pixel;
        }
        ecx = addDword(ecx, THREE_ROW_DIRECTION);
        ecx = adcLowWord(ecx, 0, addCarry);
        bp -= FIELD_WIDTH * 3;
        ax = eax & 0xffff;
        if (signed16(ax) >= signed16(bx)) break;
      }
    }

    eax = addDword(eax, ecx);
    let carry = addCarry;
    if (ray.stepScale === 2) {
      eax = addDword(eax, ecx, carry);
      carry = addCarry;
    }
    eax = adcLowWord(eax, 0xffff, carry);
  }
}

function initialState() {
  return { nextFrame: 0, rot2: 0, rot: 0, xwav: 0, ywav: 0, startrise: 160 };
}

function cloneState(state) {
  return { ...state };
}

export const COMAN_CONSTANTS = Object.freeze({
  sourceRate: SOURCE_RATE,
  horizon: HORIZON,
  bail: BAIL,
  // DISINT.ASM:266-271 returns `_np_row - 64`; MAIN.C:63's `a>-30` sink gate
  // therefore opens at raw PM 96:35. From the raw 93:00 process anchor, the
  // first 70 Hz sample is ceil((15,737,184-14,582,208)/630) = 1834.
  finalRiseFirstFrame: 1834,
  initialPaletteHoldFrame: 4,
  // The raw 93:00 renderer anchor is after main() has restored this palette
  // and doit() has passed its negative-musplus wait. The frame-4 extra wait
  // re-uploads the same palette; it does not create a black DAC interval.
  paletteVisibleFrame: 0,
  pageLatencyRetraces: 2,
  cameraLevel: CAMERA_LEVEL,
  raySteps: RAY_STEPS,
  initialRayDirection: INITIAL_RAY_DIRECTION,
  oneRowDirection: ONE_ROW_DIRECTION,
  threeRowDirection: THREE_ROW_DIRECTION,
});

// Completed-page schedules, not time scales. Capture anchors (geometry 15 at
// 486 tick 59; geometry 10 at 386 tick 141) and 3/5-retrace cadence determine
// page zero. Controls lead by one hidden-page flip. `lastCaptured*` is the last
// nonblack page: MAIN.C:63-66 sinks by tick 1946 but exits at tick 2010.97, so
// geometry remains unclamped through scene end.
export const COMAN_PACING_SCHEDULES = Object.freeze({
  '486dx33': Object.freeze({
    firstPageTick: 14,
    controlStartTick: 11,
    retracesPerPage: 3,
    firstNonblackGeometryFrame: 15,
    firstNonblackTick: 59,
    lastCapturedGeometryFrame: 644,
    lastCapturedTick: 1946,
  }),
  '386dx33': Object.freeze({
    firstPageTick: 91,
    controlStartTick: 86,
    retracesPerPage: 5,
    firstNonblackGeometryFrame: 10,
    firstNonblackTick: 141,
    lastCapturedGeometryFrame: 371,
    lastCapturedTick: 1946,
  }),
});

// Only the 386 proxy inherits WATER: its ignored-wait fade remains visible
// through WATER tick 2136. WATER raw 86:61 precedes COMAN raw 93:00 by
// 1,310,160 audio frames; COMAN's canonical clock advances underneath.
export const COMAN_WATER_HANDOFF = Object.freeze({
  audioFrameOffset: 1_310_160,
  retraceOffset: 1_310_160 / 630,
  inheritedWaterBaseTick: Math.floor(1_310_160 / 630),
  '386dx33': Object.freeze({
    lastComanTick: 57,
    lastWaterTick: 2136,
    firstBlackComanTick: 58,
  }),
});

function idealComanPresentation(tick) {
  let geometryFrame = -1;
  if (tick >= COMAN_CONSTANTS.pageLatencyRetraces) {
    geometryFrame = tick <= COMAN_CONSTANTS.initialPaletteHoldFrame
      ? tick - COMAN_CONSTANTS.pageLatencyRetraces
      : tick - COMAN_CONSTANTS.pageLatencyRetraces - 1;
  }
  if (geometryFrame < 0) {
    return Object.freeze({
      profileId: 'ideal',
      tick,
      geometryFrame: -1,
      pageOrdinal: -1,
      visibleStartTick: null,
      waitTick: null,
      trackerTick: null,
      retracesPerPage: 1,
    });
  }
  const visibleStartTick = geometryFrame < 3 ? geometryFrame + 2 : geometryFrame + 3;
  return Object.freeze({
    profileId: 'ideal',
    tick,
    geometryFrame,
    pageOrdinal: geometryFrame,
    visibleStartTick,
    waitTick: geometryFrame,
    // The frame==4 palette upload adds one ignored retrace to canonical music
    // time but not to MAIN.C's accumulated `frame` counter.
    trackerTick: geometryFrame < 4 ? geometryFrame : geometryFrame + 1,
    retracesPerPage: 1,
  });
}

/** Resolve COMAN's completed page and its independent source control clocks. */
export function comanPresentationAt(tick, pacing = 'ideal') {
  if (!Number.isSafeInteger(tick) || tick < 0) {
    throw new RangeError('COMAN tick must be a safe integer >= 0');
  }
  const profile = getPacingProfile(pacing);
  if (profile.identity) return idealComanPresentation(tick);
  const schedule = COMAN_PACING_SCHEDULES[profile.id];
  if (!schedule) throw new RangeError(`COMAN has no calibrated schedule for ${profile.id}`);
  if (tick < schedule.firstPageTick) {
    return Object.freeze({
      profileId: profile.id,
      tick,
      geometryFrame: -1,
      pageOrdinal: -1,
      visibleStartTick: null,
      waitTick: null,
      trackerTick: null,
      retracesPerPage: schedule.retracesPerPage,
    });
  }

  const geometryFrame = Math.floor(
    (tick - schedule.firstPageTick) / schedule.retracesPerPage,
  );
  return Object.freeze({
    profileId: profile.id,
    tick,
    geometryFrame,
    pageOrdinal: geometryFrame,
    visibleStartTick: schedule.firstPageTick
      + geometryFrame * schedule.retracesPerPage,
    // `frame` advances by dis_waitb's full return value, while the expensive
    // ray/copy outer loop advances only once per completed page.
    waitTick: geometryFrame * schedule.retracesPerPage,
    // dis_musplus is sampled at the start of the geometry iteration. Its
    // hidden-page copy becomes visible on the following completed flip.
    trackerTick: schedule.controlStartTick
      + geometryFrame * schedule.retracesPerPage,
    retracesPerPage: schedule.retracesPerPage,
  });
}

function comanGeometryVisibleStartTick(geometryFrame, profile) {
  if (profile.identity) return geometryFrame < 3 ? geometryFrame + 2 : geometryFrame + 3;
  const schedule = COMAN_PACING_SCHEDULES[profile.id];
  if (!schedule) throw new RangeError(`COMAN has no calibrated schedule for ${profile.id}`);
  return schedule.firstPageTick + geometryFrame * schedule.retracesPerPage;
}

/**
 * Resolve the two completed source pages surrounding a continuous wall-clock
 * position. Rendering those endpoints stays source-exact; only the browser
 * presentation between them is derived. The result depends on time alone, so
 * a late or high-refresh rAF skips/repeats samples without changing motion.
 */
export function comanSmoothPresentationAt(localTime, pacing = 'ideal') {
  if (!Number.isFinite(localTime) || localTime < 0) {
    throw new RangeError('COMAN local time must be finite and >= 0');
  }
  const profile = getPacingProfile(pacing);
  const rawPosition = localTime * SOURCE_RATE;
  const nearestTick = Math.round(rawPosition);
  // Match sourceFrame() at exact retrace-derived seconds without adding a
  // permanent epsilon to the interpolation fraction.
  const position = Math.abs(rawPosition - nearestTick) < 1e-7
    ? nearestTick : rawPosition;
  if (!Number.isSafeInteger(Math.floor(position))) {
    throw new RangeError('COMAN local time exceeds the safe source-tick range');
  }
  const tick = Math.floor(position);
  const current = comanPresentationAt(tick, profile);
  if (current.geometryFrame < 0) {
    return Object.freeze({
      tick,
      geometryFrame: -1,
      nextGeometryFrame: -1,
      visibleStartTick: null,
      nextVisibleStartTick: null,
      mix: 0,
    });
  }
  const nextGeometryFrame = current.geometryFrame + 1;
  const nextStartTick = comanGeometryVisibleStartTick(nextGeometryFrame, profile);
  const interval = nextStartTick - current.visibleStartTick;
  const mix = Math.max(0, Math.min(1, (position - current.visibleStartTick) / interval));
  return Object.freeze({
    tick,
    geometryFrame: current.geometryFrame,
    nextGeometryFrame,
    visibleStartTick: current.visibleStartTick,
    nextVisibleStartTick: nextStartTick,
    mix,
  });
}

function comanControlForGeometry(geometryFrame, profile) {
  if (profile.identity) {
    return {
      repeats: 1,
      waitTick: geometryFrame,
      trackerTick: geometryFrame < COMAN_CONSTANTS.initialPaletteHoldFrame
        ? geometryFrame : geometryFrame + 1,
    };
  }
  const schedule = COMAN_PACING_SCHEDULES[profile.id];
  if (!schedule) throw new RangeError(`COMAN has no calibrated schedule for ${profile.id}`);
  return {
    // frepeat is initialized to one. Every later outer iteration consumes the
    // full retrace count returned by the preceding dis_waitb call.
    repeats: geometryFrame === 0 ? 1 : schedule.retracesPerPage,
    waitTick: geometryFrame * schedule.retracesPerPage,
    trackerTick: schedule.controlStartTick
      + geometryFrame * schedule.retracesPerPage,
  };
}

function advanceComanPose(state, profile, normalRise = undefined) {
  const frame = state.nextFrame;
  const control = comanControlForGeometry(frame, profile);
  // MAIN.C's while(frepeat--) applies the rise controls once for every
  // accumulated retrace, while rotation/raycasting below runs just once.
  for (let repeat = 0; normalRise === undefined && repeat < control.repeats; repeat += 1) {
    if (control.trackerTick >= COMAN_CONSTANTS.finalRiseFirstFrame
        && state.startrise < 160) {
      state.startrise += 1;
    }
    if (control.waitTick < 400 && state.startrise > 0) state.startrise -= 1;
  }
  if (normalRise !== undefined) state.startrise = normalRise;

  state.rot2 += 4;
  state.rot += truncDiv(sin1024(state.rot2), 15);
  return {
    geometryFrame: frame,
    xPosition: state.xwav,
    yPosition: state.ywav,
    rotation: state.rot >> 3,
    startrise: state.startrise,
  };
}

function roundedRatio(numerator, denominator) {
  return numerator < 0
    ? -Math.floor((-numerator + denominator / 2) / denominator)
    : Math.floor((numerator + denominator / 2) / denominator);
}

function interpolateInteger(from, to, weight) {
  return roundedRatio(
    from * (INTERPOLATION_SCALE - weight) + to * weight,
    INTERPOLATION_SCALE,
  );
}

function wrappedAngleDelta(from, to) {
  const delta = ((to - from) % 1024 + 1024) % 1024;
  return delta > 512 ? delta - 1024 : delta;
}

function interpolatedSin(scaledRotation, offset = 0) {
  const scaledAngle = scaledRotation + offset * INTERPOLATION_SCALE;
  const angle = Math.floor(scaledAngle / INTERPOLATION_SCALE);
  const fraction = scaledAngle - angle * INTERPOLATION_SCALE;
  return interpolateInteger(sin1024(angle), sin1024(angle + 1), fraction);
}

/**
 * Interpolate only COMAN's camera pose. Integer source pages and their vbuf
 * history remain authoritative; this derived pose is used by presentation.
 */
export function interpolateComanPose(lower, upper, mix) {
  if (!lower || !upper) throw new TypeError('COMAN interpolation requires two poses');
  if (!Number.isFinite(mix) || mix < 0 || mix > 1) {
    throw new RangeError('COMAN interpolation mix must be finite and within 0..1');
  }
  const weight = Math.round(mix * INTERPOLATION_SCALE);
  const angleDelta = wrappedAngleDelta(lower.rotation, upper.rotation);
  const scaledRotation = lower.rotation * INTERPOLATION_SCALE + angleDelta * weight;
  return Object.freeze({
    geometryFrame: lower.geometryFrame,
    nextGeometryFrame: upper.geometryFrame,
    weight,
    mix: weight / INTERPOLATION_SCALE,
    xPosition: interpolateInteger(lower.xPosition, upper.xPosition, weight),
    yPosition: interpolateInteger(lower.yPosition, upper.yPosition, weight),
    rotation: scaledRotation / INTERPOLATION_SCALE,
    startrise: interpolateInteger(lower.startrise, upper.startrise, weight),
    rsin: interpolatedSin(scaledRotation),
    rcos: interpolatedSin(scaledRotation, 256),
    rsin2: interpolatedSin(scaledRotation, 177),
    rcos2: interpolatedSin(scaledRotation, 177 + 256),
  });
}

function exactComanPoseTrig(pose) {
  return {
    ...pose,
    rsin: sin1024(pose.rotation),
    rcos: sin1024(pose.rotation + 256),
    rsin2: sin1024(pose.rotation + 177),
    rcos2: sin1024(pose.rotation + 177 + 256),
  };
}

function advanceComanScalarState(state, profile, normalRise = undefined) {
  const frame = state.nextFrame;
  const pose = exactComanPoseTrig(advanceComanPose(state, profile, normalRise));
  // drawComanTerrain's returned camera step is column 80, where x is zero.
  // It depends only on the pose, not on either height field or the vbuf.
  state.xwav += truncDiv(160 * pose.rsin, 256) * 4;
  state.ywav += truncDiv(160 * pose.rcos2, 256) * 4;
  state.nextFrame = frame + 1;
  return pose;
}

function drawComanTerrain(vbuf, wave1, wave2, pose) {
  let centerXAdd = 0;
  let centerYAdd = 0;
  for (let column = 0; column < FIELD_WIDTH; column += 1) {
    const x = column - 80;
    const xAdd = truncDiv(x * pose.rcos + 160 * pose.rsin, 256);
    const yAdd = truncDiv(160 * pose.rcos2 - x * pose.rsin2, 256);
    const vbufColumn = (column & 1) * 80 + (column >> 1);
    drawColumn(
      vbuf, wave1, wave2,
      pose.xPosition, pose.yPosition, xAdd, yAdd,
      vbufColumn + 199 * FIELD_WIDTH,
    );
    if (column === 80) {
      centerXAdd = xAdd;
      centerYAdd = yAdd;
    }
  }
  return { centerXAdd, centerYAdd };
}

function copyComanPage(vbuf, output, rise) {
  output.fill(0);
  for (let sourceY = 60; sourceY < FIELD_HEIGHT; sourceY += 1) {
    // ASM.ASM:178-182 points DI at 52*80 and zero-fills 18*80/4 dwords with
    // `rep stosd`, which leaves DI at 70*80 before the copy loop at :190.
    // The 140 rows of vbuf starting at SI = 60*160 therefore land on planar
    // rows 70..209, i.e. vbuf row 60 is Canvas row 70: a +10 origin, not a
    // scanout quirk. MAIN.C:106's A000+5*startrise destination segment adds
    // one planar scanline per rise on top of that.
    const targetY = sourceY + 10 + rise;
    // The copy is unbounded, so its rows past 199 land in VRAM the CRTC never
    // scans out.
    if (targetY < 0 || targetY >= HEIGHT) continue;
    const sourceRow = sourceY * FIELD_WIDTH;
    const targetRow = targetY * WIDTH;
    for (let column = 0; column < FIELD_WIDTH; column += 1) {
      const vbufColumn = (column & 1) * 80 + (column >> 1);
      const pixel = vbuf[sourceRow + vbufColumn];
      output[targetRow + column * 2] = pixel;
      output[targetRow + column * 2 + 1] = pixel;
    }
  }
}

export class ComanEffect {
  constructor(background, retainedWaves = null, {
    pacing = 'ideal', inherited = null, smoothPresentation = false, normal486Scanout = false,
  } = {}) {
    this.background = background;
    this.palette = makePalette(background);
    this.wave1 = retainedWaves?.wave1
      ? decodeComanWave(retainedWaves.wave1) : fallbackWaves().wave1;
    this.wave2 = retainedWaves?.wave2
      ? decodeComanWave(retainedWaves.wave2) : fallbackWaves().wave2;
    this.pacing = getPacingProfile(pacing);
    this.normal486Scanout = Boolean(normal486Scanout) && this.pacing.id === '486dx33';
    if (inherited !== null && typeof inherited?.render !== 'function') {
      throw new TypeError('COMAN inherited effect must provide render()');
    }
    this.inherited = inherited;
    this.smoothPresentation = Boolean(smoothPresentation) && !this.normal486Scanout;
    this.presentationVbuf = this.smoothPresentation ? new Uint8Array(VBUF_SIZE) : null;
    this.presentationPixels = this.smoothPresentation
      ? new Uint8Array(WIDTH * HEIGHT) : null;
    this.reset();
  }

  reset() {
    this.vbuf = new Uint8Array(VBUF_SIZE);
    this.output = new Uint8Array(WIDTH * HEIGHT);
    this.state = initialState();
    this.renderedFrame = -1;
    this.renderedPose = null;
    this.presentationPose = null;
    this.lastRenderTerrainAdvanceCount = 0;
  }

  // render() rebuilds either direction; route restarts use reset().
  rewind() {
    return this;
  }

  rebuildScalarHistory(targetFrame) {
    this.state = initialState();
    while (this.state.nextFrame < targetFrame) {
      advanceComanScalarState(this.state, this.pacing,
        this.normal486Scanout ? comanNormal486RiseAt(this.state.nextFrame) : undefined);
    }
    this.vbuf.fill(0);
    this.output.fill(0);
    this.renderedFrame = targetFrame - 1;
    this.renderedPose = null;
  }

  advance() {
    const frame = this.state.nextFrame;
    const pose = exactComanPoseTrig(advanceComanPose(this.state, this.pacing,
      this.normal486Scanout ? comanNormal486RiseAt(frame) : undefined));
    const { centerXAdd, centerYAdd } = drawComanTerrain(
      this.vbuf, this.wave1, this.wave2, pose,
    );
    this.state.xwav += centerXAdd * 4;
    this.state.ywav += centerYAdd * 4;
    copyComanPage(this.vbuf, this.output, pose.startrise);

    // ASM.ASM:216-229 clears exactly this band after copying. Other rows are
    // deliberately retained because THELOOP overwrites its solid columns on
    // the next pass.
    this.vbuf.fill(0, 68 * FIELD_WIDTH, 98 * FIELD_WIDTH);
    this.renderedFrame = frame;
    this.renderedPose = pose;
    this.state.nextFrame = frame + 1;
    this.lastRenderTerrainAdvanceCount += 1;
  }

  render(screen, localTime, state = null) {
    if (screen.width !== WIDTH || screen.height !== HEIGHT) {
      throw new Error(`COMAN requires a ${WIDTH}x${HEIGHT} indexed framebuffer`);
    }
    const displayFrame = sourceFrame(localTime);
    const inheritedSchedule = COMAN_WATER_HANDOFF[this.pacing.id];
    if (this.inherited && inheritedSchedule
        && displayFrame <= inheritedSchedule.lastComanTick) {
      const inheritedTick = COMAN_WATER_HANDOFF.inheritedWaterBaseTick + displayFrame;
      this.inherited.render(screen, inheritedTick / SOURCE_RATE);
      return;
    }
    // The ideal mapper preserves the two black physical pages and frame-4
    // palette wait exactly. Calibrated mappers expose only whole pages copied
    // through that same A000/A800 pipeline at their captured completion ticks.
    const targetFrame = this.normal486Scanout
      ? comanNormal486StateAt(state?.processLocalMs ?? localTime * 1000).geometryFrame
      : comanPresentationAt(displayFrame, this.pacing).geometryFrame;
    this.lastRenderTerrainAdvanceCount = 0;
    if (targetFrame !== this.renderedFrame) {
      if (targetFrame < 0) {
        this.output.fill(0);
        this.renderedFrame = targetFrame;
        this.renderedPose = null;
      } else {
        // Sequential pages retain live state; jumps rebuild scalars and run THELOOP once.
        if (this.state.nextFrame !== targetFrame) this.rebuildScalarHistory(targetFrame);
        this.advance();
        if (this.lastRenderTerrainAdvanceCount
            > COMAN_MAX_TERRAIN_ADVANCES_PER_RENDER) {
          throw new Error('COMAN exceeded its bounded terrain-render budget');
        }
      }
    }
    screen.pixels.set(this.output);
    screen.setPalette(this.palette);
  }

  presentationFrame(localTime, scene = {}) {
    if (!this.smoothPresentation) return null;
    this.presentationPose = null;
    const inheritedSchedule = COMAN_WATER_HANDOFF[this.pacing.id];
    const displayFrame = sourceFrame(localTime);
    if (this.inherited && inheritedSchedule
        && displayFrame <= inheritedSchedule.lastComanTick) return null;

    const presentation = comanSmoothPresentationAt(localTime, this.pacing);
    if (presentation.geometryFrame < 0) return null;
    // Presentation requires the exact lower endpoint produced by render().
    if (this.renderedFrame !== presentation.geometryFrame) return null;
    const sceneEndTick = Number.isFinite(scene.duration)
      ? scene.duration * SOURCE_RATE : Infinity;
    if (presentation.nextVisibleStartTick >= sceneEndTick) return null;

    const previewState = cloneState(this.state);
    const nextPose = advanceComanPose(previewState, this.pacing);
    const pose = interpolateComanPose(this.renderedPose, nextPose, presentation.mix);
    this.presentationPose = pose;
    if (pose.weight === 0) {
      this.presentationPixels.set(this.output);
    } else {
      // advance() leaves vbuf in ASM.ASM's exact post-copy/post-clear state.
      // Replaying the current pose against that state is idempotent, and the
      // upper pose is byte-identical to the next exact source page. Fractional
      // poses therefore preserve both endpoints without blending palette
      // indices or mutating the authoritative simulation.
      this.presentationVbuf.set(this.vbuf);
      drawComanTerrain(this.presentationVbuf, this.wave1, this.wave2, pose);
      copyComanPage(this.presentationVbuf, this.presentationPixels, pose.startrise);
    }
    return { pixels: this.presentationPixels, width: WIDTH, height: HEIGHT };
  }
}

// Loader-facing registry alias.
export const HeightFieldEffect = ComanEffect;
