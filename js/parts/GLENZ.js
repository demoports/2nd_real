// Future Crew's GLENZ part, translated from GLENZ/MAIN.C, MATH.ASM,
// VEC.ASM, and NEW.ASM. The original renderer is an indexed 320x200
// framebuffer: polygon edge crossings XOR a mask, then that mask is OR-ed
// with the retained low-nibble background picture.

import { signed16, truncDiv } from '../runtime/MATH.js';
import { glenzTimelineFrameAt } from '../runtime/EFFECT_PACING.js';
import { getPacingProfile } from '../runtime/PACING.js';
import { GlenzNormal486Scanout } from '../runtime/GLENZ_SCANOUT.js';
import { glenzNormal486ProcessStateAt } from '../runtime/GLENZ_PROCESS.js';

const SOURCE_RATE = 70;
const WIDTH = 320;
const HEIGHT = 200;
const PALETTE_BYTES = 256 * 3;

// MAIN.C:290-291 gates on dis_musplus() and then calls dis_setmframe(0), so
// this part's local retrace 0 is also its dis_getmframe() origin (raw PM 2:45).
// dis_getmframe() is int FCh service 9 (DIS/DISC.ASM:150-159) reading
// es:_np_zframe inside the STMIK player segment (DIS/DISINT.ASM:406-421): the
// module's TICK counter, not the 70 Hz retrace counter.  MUSIC1.S3M carries no
// Txx anywhere, so its header tempo 130 holds for the whole module and one
// tick is trunc(44100*5 / (130*2)) = 848 samples against a 630-sample retrace.
const AUDIO_SAMPLE_RATE = 44100;
const MUSIC_TEMPO = 130;
const MUSIC_TICK_SAMPLES = Math.trunc(AUDIO_SAMPLE_RATE * 5 / (MUSIC_TEMPO * 2));
const RETRACE_SAMPLES = AUDIO_SAMPLE_RATE / SOURCE_RATE;
// A `while(dis_getmframe()<T)` spin leaves the instant the counter reaches T,
// i.e. T*848 samples after the reset; the dis_waitb() that follows it returns
// on the first retrace strictly after that instant.
function retraceAfterTick(ticks) {
  return Math.floor(ticks * MUSIC_TICK_SAMPLES / RETRACE_SAMPLES) + 1;
}
// MAIN.C:353 spins until dis_getmframe() reaches 300 and MAIN.C:354's
// dis_waitb() lands on the retrace that then builds and uploads the full
// 256-entry backdrop palette (MAIN.C:356-393).
const FULL_PALETTE_FRAME = retraceAfterTick(300);
// MAIN.C:400 spins until dis_getmframe() reaches 333, then MAIN.C:404 consumes
// one more dis_waitb() before the vector loop's first pass.
const VECTOR_STATE_ZERO_FRAME = retraceAfterTick(333);
const FIRST_VECTOR_FRAME = VECTOR_STATE_ZERO_FRAME + 1;
const ZOOM_FRAME_COUNT = 47;
// ZOOMER.C:26-31 inherits BEGLOGO's 320x400 unchained mode and wipes whole
// 80-byte planar rows; only MAIN.C:295-302 drops back to 320x200 afterwards.
const PHYSICAL_HEIGHT = 400;
const BOUNCE_FRAME_COUNT = 177;
const BOTTOM_FIRST_ROW = 150;
const BOTTOM_OFFSET = BOTTOM_FIRST_ROW * WIDTH;
const BOTTOM_BYTES = (HEIGHT - BOTTOM_FIRST_ROW) * WIDTH;

// Frames 764..789 are the only pages whose bottom 50 rows depend on
// the preceding page. At 789 the source has erased all 50 affected rows and
// the incremental page equals that frame's polygon mask. From then on each
// completed page can be captured directly. A cold seek therefore needs at
// most those 26 historical rasters plus its final presentation raster.
export const GLENZ_MAX_SEEK_RASTER_PASSES = 27;

// Exported phase boundaries; comparison sites retain MAIN.C's literals.
export const GLENZ_PHASES = Object.freeze({
  zoomEnd: ZOOM_FRAME_COUNT,
  bounceEnd: ZOOM_FRAME_COUNT + BOUNCE_FRAME_COUNT,
  fullPalette: FULL_PALETTE_FRAME,
  vectorSetup: VECTOR_STATE_ZERO_FRAME,
  vectorStart: FIRST_VECTOR_FRAME,
  firstPaletteFade: 701,
  firstPaletteBlack: 765,
  backgroundErase: 765,
  backgroundEraseEnd: 789,
  replacementPalette: 790,
  primaryMotion: 901,
  secondaryStart: 801,
  scaleDown: 2010,
  finalPaletteFade: 2070,
  finalPaletteBlack: 2134,
});

function sourceFrame(localTime) {
  return Math.max(0, Math.floor(localTime * SOURCE_RATE + 1e-7));
}

function signed32(value) {
  return value | 0;
}

function add16(a, b) {
  return signed16(a + b);
}

function sub16(a, b) {
  return signed16(a - b);
}

function mul16(a, b) {
  return signed16(Math.imul(signed16(a), signed16(b)));
}

function rgb6(value) {
  return Math.max(0, Math.min(63, value | 0)) << 2;
}

function normalizeAngle(angle) {
  let result = signed16(angle);
  while (result >= 3600) result -= 3600;
  while (result < 0) result += 3600;
  return result;
}

// SIN1024.INC is a direct C cast of sin(angle)*256.
export const GLENZ_SINE_1024 = Int16Array.from(
  { length: 1024 },
  (_, index) => Math.trunc(Math.sin(index * Math.PI / 512) * 256),
);

// MATHSIN.INC was made with the period compiler's `value + .5` conversion,
// including its asymmetric negative rounding. Two exact half-way cosine
// values landed below the boundary in that compiler's floating point.
export const GLENZ_COSINE_3600 = Int16Array.from({ length: 3600 }, (_, index) => {
  let value = Math.trunc(Math.cos(index * Math.PI / 1800) * 32767 + 0.5);
  if (index === 600 || index === 3000) value -= 1;
  return value;
});

// In the assembly, sintable16 contains one positive quadrant immediately
// followed by costable16. Indexing beyond that quadrant intentionally falls
// through into cosine storage.
export const GLENZ_SINE_3600 = Int16Array.from({ length: 3600 }, (_, index) => (
  index < 900
    ? Math.trunc(Math.sin(index * Math.PI / 1800) * 32767 + 0.5)
    : GLENZ_COSINE_3600[index - 900]
));

function sine1024(angle) {
  return GLENZ_SINE_1024[angle & 1023];
}

// decodeLBM and assertAsset guarantee FC.LBM's complete 768-byte CMAP.
function assetPalette6(asset) {
  const palette = new Uint8Array(PALETTE_BYTES);
  for (let component = 0; component < PALETTE_BYTES; component += 1) {
    palette[component] = asset.palette[component] >> 2;
  }
  return palette;
}

function expandPalette6(palette6) {
  const output = new Uint8ClampedArray(PALETTE_BYTES);
  for (let component = 0; component < PALETTE_BYTES; component += 1) {
    output[component] = rgb6(palette6[component]);
  }
  return output;
}

function assertAsset(asset, width, height, name) {
  if (!asset || asset.width !== width || asset.height !== height
      || asset.pixels?.length !== width * height
      || asset.palette?.length !== PALETTE_BYTES) {
    throw new Error(`GLENZ requires ${name} as a ${width}x${height} indexed image`);
  }
}

// MAIN.C:60-74 points[] and MAIN.C:135-149 pointsb[], with the source's own
// multiplications folded in: ZZZ=50 and QQQ=99 (MAIN.C:57-58), so 100*ZZZ=5000,
// 170*ZZZ=8500, 60*QQQ=5940 and 105*QQQ=10395.
export const GLENZ_POINTS = Object.freeze([
  Object.freeze([-5000, -5000, -5000]),
  Object.freeze([5000, -5000, -5000]),
  Object.freeze([5000, 5000, -5000]),
  Object.freeze([-5000, 5000, -5000]),
  Object.freeze([-5000, -5000, 5000]),
  Object.freeze([5000, -5000, 5000]),
  Object.freeze([5000, 5000, 5000]),
  Object.freeze([-5000, 5000, 5000]),
  Object.freeze([0, 0, -8500]),
  Object.freeze([0, 0, 8500]),
  Object.freeze([8500, 0, 0]),
  Object.freeze([-8500, 0, 0]),
  Object.freeze([0, 8500, 0]),
  Object.freeze([0, -8500, 0]),
]);

export const GLENZ_POINTS_B = Object.freeze([
  Object.freeze([-5940, -5940, -5940]),
  Object.freeze([5940, -5940, -5940]),
  Object.freeze([5940, 5940, -5940]),
  Object.freeze([-5940, 5940, -5940]),
  Object.freeze([-5940, -5940, 5940]),
  Object.freeze([5940, -5940, 5940]),
  Object.freeze([5940, 5940, 5940]),
  Object.freeze([-5940, 5940, 5940]),
  Object.freeze([0, 0, -10395]),
  Object.freeze([0, 0, 10395]),
  Object.freeze([10395, 0, 0]),
  Object.freeze([-10395, 0, 0]),
  Object.freeze([0, 10395, 0]),
  Object.freeze([0, -10395, 0]),
]);

function face(color, a, b, c) {
  return Object.freeze({ color, vertices: Object.freeze([a, b, c]) });
}

export const GLENZ_PRIMARY_FACES = Object.freeze([
  face(0x4002, 0, 1, 8), face(0x4004, 1, 2, 8),
  face(0x4006, 2, 3, 8), face(0x4008, 3, 0, 8),
  face(0x400a, 2, 1, 10), face(0x400c, 1, 5, 10),
  face(0x400e, 5, 6, 10), face(0x4010, 6, 2, 10),
  face(0x4012, 2, 6, 12), face(0x4014, 6, 7, 12),
  face(0x4016, 7, 3, 12), face(0x4018, 3, 2, 12),
  face(0x401a, 0, 3, 11), face(0x401c, 3, 7, 11),
  face(0x401e, 7, 4, 11), face(0x4020, 4, 0, 11),
  face(0x4022, 5, 1, 13), face(0x4024, 1, 0, 13),
  face(0x4026, 0, 4, 13), face(0x4028, 4, 5, 13),
  face(0x402a, 5, 4, 9), face(0x402c, 4, 7, 9),
  face(0x402e, 7, 6, 9), face(0x4030, 6, 5, 9),
]);

export const GLENZ_SECONDARY_FACES = Object.freeze([
  face(0x4004, 0, 1, 8), face(0x4002, 1, 2, 8),
  face(0x4004, 2, 3, 8), face(0x4002, 3, 0, 8),
  face(0x4004, 2, 1, 10), face(0x4002, 1, 5, 10),
  face(0x4004, 5, 6, 10), face(0x4002, 6, 2, 10),
  face(0x4004, 2, 6, 12), face(0x4002, 6, 7, 12),
  face(0x4004, 7, 3, 12), face(0x4002, 3, 2, 12),
  face(0x4004, 0, 3, 11), face(0x4002, 3, 7, 11),
  face(0x4004, 7, 4, 11), face(0x4002, 4, 0, 11),
  face(0x4004, 5, 1, 13), face(0x4002, 1, 0, 13),
  face(0x4004, 0, 4, 13), face(0x4002, 4, 5, 13),
  face(0x4004, 5, 4, 9), face(0x4002, 4, 7, 9),
  face(0x4004, 7, 6, 9), face(0x4002, 6, 5, 9),
]);

function fixedMultiply16(a, b) {
  return signed16(Math.imul(signed16(a), signed16(b)) >> 15);
}

// Literal MATH.ASM calcmatrix (rY*rX*rZ). cmatrix_yxz stores the C `ry`
// argument in the assembly's rx slot and `rx` in its ry slot.
export function glenzMatrixYXZ(rotx, roty, rotz) {
  const rx = normalizeAngle(roty);
  const ry = normalizeAngle(rotx);
  const rz = normalizeAngle(rotz);
  const rxsin = GLENZ_SINE_3600[rx];
  const rxcos = GLENZ_COSINE_3600[rx];
  const rysin = GLENZ_SINE_3600[ry];
  const rycos = GLENZ_COSINE_3600[ry];
  const rzsin = GLENZ_SINE_3600[rz];
  const rzcos = GLENZ_COSINE_3600[rz];

  let m14 = fixedMultiply16(rysin, rzsin);
  let m0 = fixedMultiply16(rycos, rzcos);
  m14 = sub16(m14, fixedMultiply16(m0, rxsin));
  const xysin = fixedMultiply16(rxsin, rysin);
  m0 = sub16(m0, fixedMultiply16(rzsin, xysin));
  let m2 = fixedMultiply16(rzcos, xysin);
  const rycosRzsin = fixedMultiply16(rycos, rzsin);
  m2 = add16(m2, rycosRzsin);
  let m12 = fixedMultiply16(rxsin, rycosRzsin);
  m12 = add16(m12, fixedMultiply16(rysin, rzcos));

  return Int16Array.of(
    m0, m2, signed16(-fixedMultiply16(rxcos, rysin)),
    signed16(-fixedMultiply16(rxcos, rzsin)), fixedMultiply16(rxcos, rzcos), rxsin,
    m12, m14, fixedMultiply16(rxcos, rycos),
  );
}

function fixedTransform(points, matrix, translation = [0, 0, 0]) {
  return points.map(([x, y, z]) => {
    const tx = Math.floor((x * matrix[0] + y * matrix[1] + z * matrix[2]) / 32768);
    const ty = Math.floor((x * matrix[3] + y * matrix[4] + z * matrix[5]) / 32768);
    const tz = Math.floor((x * matrix[6] + y * matrix[7] + z * matrix[8]) / 32768);
    return [
      signed32(tx + translation[0]),
      // Released rotlist stores row 2 (ECX) as Y and row 1 (EDX) as Z
      // (image 0x6f05..0x6f26). The two transform calls exchange these axes
      // twice, but the nonuniform jello scale between them still matters.
      signed32(tz + translation[1]),
      signed32(ty + translation[2]),
    ];
  });
}

function scaleMatrix(x, y, z) {
  return Int16Array.of(
    signed16(x * 64), 0, 0,
    0, signed16(y * 64), 0,
    0, 0, signed16(z * 64),
  );
}

function projectPoints(points) {
  return points.map(([x, y, originalZ]) => {
    const z = Math.max(originalZ, 128);
    return [
      signed16(truncDiv(x * 256, z) + 160),
      signed16(truncDiv(y * 213, z) + 130),
      signed16(originalZ),
    ];
  });
}

function initialMotionState() {
  return {
    frame: 0,
    rx: 0,
    ry: 0,
    rz: 0,
    bscale: 0,
    boingd: 7,
    boingm: 6,
    jello: 0,
    jelloa: 0,
    xscale: 120,
    yscale: 120,
    zscale: 120,
    ypos: -9000,
    yposa: 0,
    oxp: 0,
    oyp: 0,
    ozp: 0,
    oxb: 0,
    oyb: 0,
    ozb: 0,
    lightshift: 9,
  };
}

function advanceMotion(state, frame) {
  state.frame = frame;
  state.rx = (state.rx + 32) % 10800;
  state.ry = (state.ry + 7) % 10800;
  state.rz %= 10800;

  if (frame > 900) {
    let age = signed16(frame - 900);
    const amount = Math.min(age, 50);
    state.oxp = signed16(truncDiv(mul16(sine1024(age * 3), amount), 10));
    state.oyp = signed16(truncDiv(mul16(sine1024(age * 5), amount), 10));
    const raisedZ = add16(truncDiv(sine1024(age * 4), 2), 128);
    state.ozp = signed16(truncDiv(mul16(raisedZ, amount), 16));

    if (frame > 1800) {
      age = Math.min(frame - 1800 + 64, 1024);
      state.oxb = signed16(truncDiv(-sine1024(age * 6) * age, 40));
      state.oyb = signed16(truncDiv(-sine1024(age * 7) * age, 40));
      state.ozb = signed16(truncDiv((sine1024(age * 8) + 128) * age, 40));
    } else {
      state.oxb = signed16(-sine1024(age * 6));
      state.oyb = signed16(-sine1024(age * 7));
      state.ozb = signed16(sine1024(age * 8) + 128);
    }

    const fall = Math.max(-99, 1800 - frame);
    if (fall < 0) state.oyp = sub16(state.oyp, truncDiv(mul16(fall, fall), 2));
  }

  if (frame > 800) {
    if (frame > 2009) {
      if (state.xscale > 0) state.xscale -= 1;
      if (state.yscale > 0) state.yscale -= 1;
      if (state.zscale > 0) state.zscale -= 1;
      if (state.bscale > 0) state.bscale -= 1;
    } else if (frame > 2189) {
      // MAIN.C:490-494 is unreachable because :483's broader condition wins.
      if (state.bscale > 0) state.bscale -= 8;
      if (state.bscale < 0) state.bscale = 0;
    } else if (state.bscale < 180) state.bscale = add16(state.bscale, 2);
    else state.bscale = 180;
    if (state.bscale > state.xscale) state.lightshift = 10;
  } else {
    if (frame < 710) {
      state.yposa = add16(state.yposa, 31);
      state.ypos = add16(state.ypos, truncDiv(state.yposa, 40));
      if (state.ypos > -300) {
        state.ypos = sub16(state.ypos, truncDiv(state.yposa, 40));
        const negated = signed16(-state.yposa);
        state.yposa = signed16(truncDiv(mul16(negated, state.boingm), state.boingd));
        state.boingm = add16(state.boingm, 2);
        state.boingd = add16(state.boingd, 1);
      }
      if (state.ypos > -900 && state.yposa > 0) {
        state.jello = signed16(truncDiv(mul16(add16(state.ypos, 900), 5), 3));
        state.jelloa = 0;
      }
    } else if (state.ypos > -2800) state.ypos = sub16(state.ypos, 16);
    else if (state.ypos < -2800) state.ypos = add16(state.ypos, 16);

    state.xscale = add16(120, truncDiv(state.jello, 30));
    state.yscale = state.xscale;
    state.zscale = sub16(120, truncDiv(state.jello, 30));
    const oldJello = state.jello;
    state.jello = add16(state.jello, state.jelloa);
    if ((oldJello < 0 && state.jello > 0) || (oldJello > 0 && state.jello < 0)) {
      state.jelloa = signed16(truncDiv(mul16(state.jelloa, 5), 6));
    }
    state.jelloa = sub16(state.jelloa, truncDiv(state.jello, 20));
  }
  return state;
}

export function glenzMotionState(targetFrame) {
  const frame = Math.max(0, Math.trunc(targetFrame));
  const state = initialMotionState();
  for (let current = 1; current <= frame; current += 1) advanceMotion(state, current);
  return state;
}

function objectTranslation(state, secondary) {
  if (secondary) {
    return [
      state.oxb,
      add16(add16(state.ypos, 1500), state.oyb),
      add16(7500, state.ozb),
    ];
  }
  return [
    state.oxp,
    add16(add16(state.ypos, 1500), state.oyp),
    add16(7500, state.ozp),
  ];
}

export function glenzProjectObject(state, secondary = false) {
  const points = secondary ? GLENZ_POINTS_B : GLENZ_POINTS;
  const matrix = secondary
    ? glenzMatrixYXZ(
      signed16(3600 - truncDiv(state.rx, 3)),
      signed16(3600 - truncDiv(state.ry, 3)),
      signed16(3600 - truncDiv(state.rz, 3)),
    )
    : glenzMatrixYXZ(state.rx, state.ry, state.rz);
  const rotated = fixedTransform(points, matrix);
  const sx = secondary ? state.bscale : state.xscale;
  const sy = secondary ? state.bscale : state.yscale;
  const sz = secondary ? state.bscale : state.zscale;
  const transformed = fixedTransform(
    rotated,
    scaleMatrix(sx, sy, sz),
    objectTranslation(state, secondary),
  );
  if (!secondary && state.frame < 800) {
    for (const point of transformed) if (point[1] >= 1500) point[1] = 1500;
  }
  return projectPoints(transformed);
}

function faceArea(points, vertices) {
  const p0 = points[vertices[0]];
  const p1 = points[vertices[1]];
  const p2 = points[vertices[2]];
  const first = Math.imul(sub16(p0[0], p1[0]), sub16(p0[1], p2[1]));
  const second = Math.imul(sub16(p0[1], p1[1]), sub16(p0[0], p2[0]));
  return signed32(first - second);
}

function shrd16(destination, source, count) {
  const bits = count & 15;
  if (!bits) return signed16(destination);
  return signed16(((destination & 0xffff) >>> bits) | ((source & 0xffff) << (16 - bits)));
}

function faceLight(area, lightshift) {
  const low = area & 0xffff;
  const high = (area >>> 16) & 0xffff;
  let light;
  if (lightshift === 9) light = shrd16(low, high, 7);
  else {
    const shifted = shrd16(low, high, 8);
    light = add16(shrd16(shifted, high, 1), shifted);
  }
  return Math.max(0, Math.min(63, light));
}

function updateSurfacePalette(
  palette6, backPalette6, base, rawColor, light, lightshift, slotCounter,
) {
  let red;
  let green;
  let blue;
  if (rawColor & 2) {
    // VEC.ASM:430-439 leaves the light shift (or 7) in CL, and the `test bp,2`
    // taken branch at :472-476 never reassigns CL before :486-501 consumes it as
    // the red component. But the slot search at :454-459 runs `mov cx,15` and
    // `loop @@rc3`, so on a frame where this face claims a NEW slot CL is the
    // leftover probe counter -- 16 - slot/2 -- and has nothing to do with the
    // light shift. Same clobber family as the `mov ax,bp` at :460 that destroys
    // AH (modelled by the caller passing light 0); this one destroys CX.
    red = slotCounter ?? (lightshift === 9 ? 7 : lightshift);
    green = light >> 1;
    blue = light;
  } else red = green = blue = light;

  for (let low = 0; low < 16; low += 1) {
    const target = ((base + low) & 255) * 3;
    const source = low * 3;
    palette6[target] = Math.min(63, red + (backPalette6[source] >> 2));
    palette6[target + 1] = Math.min(63, green + (backPalette6[source + 1] >> 2));
    palette6[target + 2] = Math.min(63, blue + (backPalette6[source + 2] >> 2));
  }
}

function primaryPolygons(points, state, history) {
  return GLENZ_PRIMARY_FACES.map((entry) => {
    const area = faceArea(points, entry.vertices);
    const hidden = area < 0;
    const key = entry.color & 255;
    if (hidden) {
      const assigned = history.colorMap[key];
      if (assigned) {
        history.colorMap[key] = 0;
        history.colorUsed[assigned] = 0;
      }
      return { color: ((key >> 1) & 1) << 2, points: entry.vertices.map((v) => points[v]) };
    }

    let assigned = history.colorMap[key];
    // VEC.ASM:430-447 parks the clamped 0..63 light in AH. A face that already
    // owns a slot skips straight to the DAC upload with AH intact, but the
    // slot search ends at VEC.ASM:460 with `mov ax,bp` -- BP is 2..32, so AH
    // is destroyed. On the frame a face first claims a slot its 16 DAC entries
    // therefore go up with light 0, i.e. backpal>>2 alone.
    let allocated = false;
    // CX after the probe loop below, which VEC.ASM:472-476 then feeds to the DAC
    // as red. Null while the face already owns a slot and CX is still the light
    // shift.
    let slotCounter = null;
    if (!assigned) {
      // VEC.ASM:454-460: 15 probes over rolused[2,4..30], falling through to
      // BP=32 when every slot is taken. `shl al,3` then wraps to DAC base 0.
      assigned = 2;
      let remaining = 15;
      while (remaining > 0 && history.colorUsed[assigned]) {
        assigned += 2;
        remaining -= 1;
      }
      slotCounter = remaining;
      history.colorMap[key] = assigned;
      history.colorUsed[assigned] = 1;
      allocated = true;
    }
    const color = (assigned << 3) & 255;
    updateSurfacePalette(
      history.palette,
      history.backPalette,
      color,
      key,
      allocated ? 0 : faceLight(area, state.lightshift),
      state.lightshift,
      slotCounter,
    );
    return { color, points: entry.vertices.map((v) => points[v]) };
  });
}

function secondaryPolygons(points) {
  return GLENZ_SECONDARY_FACES.map((entry) => {
    const hidden = faceArea(points, entry.vertices) < 0;
    const raw = entry.color & 255;
    return {
      color: hidden ? raw : ((raw >> 1) & 1),
      points: entry.vertices.map((vertex) => points[vertex]),
    };
  });
}

function makeEdge(a, b, color) {
  let x1 = signed16(a[0]);
  let y1 = signed16(a[1]);
  let x2 = signed16(b[0]);
  let y2 = signed16(b[1]);
  if (y1 === y2) return null;
  if (y1 > y2) {
    [x1, x2] = [x2, x1];
    [y1, y2] = [y2, y1];
  }
  const deltaX = signed16(x2 - x1);
  const step = signed32(truncDiv(deltaX * 65536, y2 - y1));
  return { color: color & 255, step, x: signed32(x1 * 65536), y1, y2 };
}

// ng_pass2 orders each row's fixed crossing list in place.
let crossingFixed = new Int32Array(256);
let crossingColor = new Uint8Array(256);

function ensureCrossingCapacity(count) {
  if (count <= crossingFixed.length) return;
  let size = crossingFixed.length;
  while (size < count) size *= 2;
  crossingFixed = new Int32Array(size);
  crossingColor = new Uint8Array(size);
}

// NEW.ASM:248-253 clamps every crossing column to 1..319.
function clipColumn(fixed) {
  return Math.max(1, Math.min(319, fixed >> 16));
}

// NEW.ASM's pass 2/pass 3 pair, expressed directly as its resulting indexed
// framebuffer. Crossings are top-inclusive/bottom-exclusive, and each one XORs
// its color into the running mask at its clipped column.
function rasterizeRows(
  target, background, polygons, firstRow, lastRow, storageFirstRow = 0,
) {
  const edges = [];
  for (const polygon of polygons) {
    for (let index = 0; index < polygon.points.length; index += 1) {
      const edge = makeEdge(
        polygon.points[index],
        polygon.points[(index + 1) % polygon.points.length],
        polygon.color,
      );
      // NEW.ASM:355-360 rejects an edge only for ending above the window
      // (y1 < 0 with y2 <= 0) and puts no upper bound on y1; the row loop
      // below already skips any edge whose y2 the row has passed. An
      // `edge.y1 < HEIGHT` half here is therefore unreachable and untranscribed.
      if (edge && edge.y2 > 0) edges.push(edge);
    }
  }

  ensureCrossingCapacity(edges.length);
  let runningColor = 0;
  for (let y = firstRow; y < lastRow; y += 1) {
    let count = 0;
    for (const edge of edges) {
      if (y < edge.y1 || y >= edge.y2) continue;
      const fixed = signed32(edge.x + Math.imul(edge.step, y - edge.y1));
      // Strictly greater preserves edge order for equal crossings.
      let slot = count;
      while (slot > 0 && crossingFixed[slot - 1] > fixed) {
        crossingFixed[slot] = crossingFixed[slot - 1];
        crossingColor[slot] = crossingColor[slot - 1];
        slot -= 1;
      }
      crossingFixed[slot] = fixed;
      crossingColor[slot] = edge.color;
      count += 1;
    }

    const row = (y - storageFirstRow) * WIDTH;
    let cursor = 0;
    let crossing = 0;
    while (crossing < count) {
      const x = clipColumn(crossingFixed[crossing]);
      while (cursor < x) {
        target[row + cursor] = background[row + cursor] | runningColor;
        cursor += 1;
      }
      let combined = 0;
      do {
        combined ^= crossingColor[crossing];
        crossing += 1;
        if (crossing >= count) break;
      } while (clipColumn(crossingFixed[crossing]) === x);
      runningColor ^= combined;
    }
    while (cursor < WIDTH) {
      target[row + cursor] = background[row + cursor] | runningColor;
      cursor += 1;
    }
  }
  // A closed polygon group always returns the scan mask to zero.
  return target;
}

export function rasterizeGlenzPolygons(target, background, polygons) {
  return rasterizeRows(target, background, polygons, 0, HEIGHT);
}

// ZOOMER.C:41-52: the top bar accelerates down to row 260 and the bottom bar
// tracks it at 125/260 of its height.
function zoomBounds() {
  const bounds = [];
  let zy = 0;
  let acceleration = 0;
  for (let frame = 0; frame < ZOOM_FRAME_COUNT; frame += 1) {
    acceleration += 1;
    zy += truncDiv(acceleration, 4);
    if (zy > 260) zy = 260;
    bounds.push(Object.freeze({ top: zy, bottom: truncDiv(125 * zy, 260) }));
  }
  return Object.freeze(bounds);
}

const ZOOM_BOUNDS = zoomBounds();

// ZOOMER.C:45-58, at the mode's real 400 lines. The wipe bars are
// `memset(v,255,80)` with all four planes enabled, so they are whole rows of
// colour 255.
function zoomPresentation(pixels, title, frame) {
  const bounds = ZOOM_BOUNDS[Math.min(frame, ZOOM_FRAME_COUNT - 1)];
  for (let y = 0; y < PHYSICAL_HEIGHT; y += 1) {
    const row = y * WIDTH;
    if (y <= bounds.top || y >= 399 - bounds.bottom) {
      pixels.fill(255, row, row + WIDTH);
    } else {
      pixels.set(title.pixels.subarray(row, row + WIDTH), row);
    }
  }
  return pixels;
}

// The logical 320x200 page every other part inherits, sampled from the same
// 400-line state; presentationFrame() carries the true resolution.
function drawZoom(screen, title, titlePalette, frame) {
  const bounds = ZOOM_BOUNDS[Math.min(frame, ZOOM_FRAME_COUNT - 1)];
  for (let y = 0; y < HEIGHT; y += 1) {
    const physicalY = y * 2;
    const row = y * WIDTH;
    if (physicalY <= bounds.top || physicalY >= 399 - bounds.bottom) {
      screen.pixels.fill(255, row, row + WIDTH);
    } else {
      screen.pixels.set(
        title.pixels.subarray(physicalY * WIDTH, physicalY * WIDTH + WIDTH),
        row,
      );
    }
  }

  const palette = Uint8Array.from(titlePalette);
  // SRTITLE.LBM's own CMAP has 255 = white, but the DAC zoomer2 reads back at
  // ZOOMER.C:32-33 does not: BEG.C:25-34 writes entries 0..254 white and then
  // sets 255 to 0,0,0, and its later setpalarea(palette,0,254) at BEG.C:86
  // never touches 255. The wipe bars really are black.
  palette.fill(0, 255 * 3);
  // ZOOMER.C:59-68 fades only the low 128 entries, and its
  // setpalarea(pal2,0,128) uploads just those.
  // Geometry is written before dis_waitb(); its matching DAC pass follows it.
  const amount = Math.min(Math.max(0, frame - 1), 32);
  for (let component = 0; component < 128 * 3; component += 1) {
    palette[component] = (titlePalette[component] * (32 - amount) + 30 * amount) >> 5;
  }
  screen.setPalette(expandPalette6(palette));
}

// One pass of MAIN.C:322-349's backdrop bounce; false once the ball settles.
function applyBounceStep(buffer, background, state) {
  state.ya += 1;
  state.yy += state.ya;
  if (state.yy > 48 * 16) {
    state.yy -= state.ya;
    state.ya = truncDiv(-state.ya * 2, 3);
    if (state.ya > -4 && state.ya < 4) return false;
  }

  const y = truncDiv(state.yy, 16);
  const y1 = 130 + truncDiv(y, 2);
  const y2 = 130 + truncDiv(y * 3, 2);
  for (let row = y1 - 4; row < y1; row += 1) {
    if (row <= 199) buffer.fill(0, row * WIDTH, row * WIDTH + WIDTH);
  }
  if (y2 !== y1) {
    const step = truncDiv(25600, y2 - y1);
    for (let row = y1, source = 0; row < y2; row += 1, source += step) {
      // MAIN.C:341 verbatim; the authored bounce never reaches this branch.
      if (row > 199) continue;
      const sourceY = truncDiv(source, 256);
      buffer.set(
        background.pixels.subarray(sourceY * WIDTH, sourceY * WIDTH + WIDTH),
        row * WIDTH,
      );
    }
  }
  for (let line = 0, row = y2; line < 16; line += 1, row += 1) {
    if (row > 199) continue;
    if (line > 7) buffer.fill(0, row * WIDTH, row * WIDTH + WIDTH);
    else {
      const sourceY = 100 + line;
      buffer.set(
        background.pixels.subarray(sourceY * WIDTH, sourceY * WIDTH + WIDTH),
        row * WIDTH,
      );
    }
  }
  return true;
}

function initialBackdropPalette(backPalette) {
  const palette = new Uint8Array(PALETTE_BYTES);
  palette.set(backPalette.subarray(0, 16 * 3));
  return palette;
}

function initialVectorPalette(backPalette) {
  const palette = new Uint8Array(PALETTE_BYTES);
  for (let color = 0; color < 256; color += 1) {
    const backgroundColor = color < 16 ? color : color & 7;
    const source = backgroundColor * 3;
    const target = color * 3;
    const raised = color > 15 && (color & 8) ? 16 : 0;
    palette[target] = Math.min(63, backPalette[source] + raised);
    palette[target + 1] = Math.min(63, backPalette[source + 1] + raised);
    palette[target + 2] = Math.min(63, backPalette[source + 2] + raised);
  }
  return palette;
}

function replacementBackPalette() {
  const palette = new Uint8Array(16 * 3);
  for (let color = 0; color < 16; color += 1) {
    let red = 0;
    let green = 0;
    let blue = 0;
    if (color & 1) red += 10;
    if (color & 2) red += 30;
    if (color & 4) red += 20;
    if (color & 8) red += 16;
    if (color & 8) green += 16;
    if (color & 8) blue += 16;
    const offset = color * 3;
    palette[offset] = Math.min(63, red);
    palette[offset + 1] = Math.min(63, green);
    palette[offset + 2] = Math.min(63, blue);
  }
  return palette;
}

function fadeBackPalette(backPalette, numerator) {
  const output = new Uint8Array(16 * 3);
  for (let component = 0; component < output.length; component += 1) {
    output[component] = truncDiv(backPalette[component] * numerator, 64);
  }
  return output;
}

export class GlenzEffect {
  constructor(background, title, { pacing = 'ideal', normal486Scanout = false } = {}) {
    assertAsset(background, WIDTH, HEIGHT, 'GLENZ/FC.LBM');
    assertAsset(title, WIDTH, 400, 'BEG/SRTITLE.LBM');
    this.background = background;
    this.title = title;
    this.backPalette = assetPalette6(background).subarray(0, 16 * 3);
    this.titlePalette = assetPalette6(title);
    this.backdropPalette = initialBackdropPalette(this.backPalette);
    this.vectorPalette = initialVectorPalette(this.backPalette);
    this.replacementPalette = replacementBackPalette();
    this.bounce = null;
    this.zoomRaster = new Uint8Array(WIDTH * PHYSICAL_HEIGHT);
    this.vectorBackground = Uint8Array.from(this.bouncePage(BOUNCE_FRAME_COUNT - 1));
    this.pacing = getPacingProfile(pacing);
    this.normal486Scanout = normal486Scanout && this.pacing.id === '486dx33';
    this.scanout = null;
    this.reset();
  }

  // MAIN.C:320-351 mutates one page in place; step N requires steps 0..N.
  bouncePage(step) {
    const target = Math.max(0, Math.min(step, BOUNCE_FRAME_COUNT - 1));
    if (!this.bounce || target < this.bounce.step) {
      this.bounce = {
        step: -1,
        settled: false,
        buffer: new Uint8Array(WIDTH * HEIGHT),
        state: { yy: 0, ya: 0 },
      };
    }
    const bounce = this.bounce;
    while (bounce.step < target) {
      bounce.step += 1;
      if (bounce.settled) continue;
      if (!applyBounceStep(bounce.buffer, this.background, bounce.state)) {
        bounce.settled = true;
      }
    }
    return bounce.buffer;
  }

  reset() {
    this.scanout?.reset();
    this.processSource?.reset();
    this.processFrame = null;
    this.historyFrame = 0;
    // Calibrated machines enter the first vector page at tracker-local tick
    // 450. This is an output-page clock, separate from the logical `frame`
    // which dis_waitb() can advance by two or three in one main-loop pass.
    this.hardwareHistoryTick = 449;
    this.history = {
      state: initialMotionState(),
      palette: Uint8Array.from(this.vectorPalette),
      backPalette: Uint8Array.from(this.backPalette),
      pendingBasePalette: Uint8Array.from(this.backPalette),
      colorMap: new Uint8Array(256),
      colorUsed: new Uint8Array(256),
      primary: [],
      secondary: [],
      previousBottomMask: null,
      bottomBackground: null,
      bottomPixels: null,
    };
    this.lastSeekStatePasses = 0;
    this.lastSeekRasterPasses = 0;
    this.lastSeekPresentationPasses = 0;
  }

  // One pass of MAIN.C:417-591's inner `while(repeat--)` loop: everything a
  // retrace advances whether or not the outer drawing pass runs for it.
  stepFrame(frame) {
    const history = this.history;
    advanceMotion(history.state, frame);

    if (frame > 2069) {
      history.pendingBasePalette = fadeBackPalette(
        history.backPalette,
        Math.max(0, 2133 - frame),
      );
    } else if (frame > 700 && frame < 765) {
      history.pendingBasePalette = fadeBackPalette(
        history.backPalette,
        Math.max(0, 764 - frame),
      );
    } else if (frame > 785 && frame < 790) {
      history.backPalette.set(this.replacementPalette);
    } else if (frame >= 790 && frame < 795) {
      history.pendingBasePalette = Uint8Array.from(history.backPalette);
    }

    // MAIN.C:555-556's two memsets are inside the repeat loop even though the
    // cglenz drawing pass below is not. They only exist once frame 764's
    // drawing pass has captured the bottom rows.
    if (frame >= 765 && frame <= 789 && history.bottomBackground) {
      const row = 150 + (frame - 765) * 2;
      const start = (row - BOTTOM_FIRST_ROW) * WIDTH;
      history.bottomBackground.fill(0, start, start + WIDTH * 2);
      history.bottomPixels.fill(0, start, start + WIDTH * 2);
    }
  }

  captureBottomPage(polygons, frame) {
    const history = this.history;
    // MAIN.C:555-556 erases two framebuffer rows as well as two bgpic rows on
    // each frame 765..789. NEW.ASM only rewrites spans whose polygon mask
    // changed, so an ordinary stateless bg|mask redraw would incorrectly
    // restore the unchanged interior of a polygon. Track the released
    // incremental result for those 50 affected rows; all other rows remain
    // exactly bg|mask.
    if (frame >= 764 && frame <= 789) {
      const mask = new Uint8Array(BOTTOM_BYTES);
      rasterizeRows(mask, mask, polygons, BOTTOM_FIRST_ROW, HEIGHT, BOTTOM_FIRST_ROW);
      this.lastSeekRasterPasses += 1;
      if (!history.previousBottomMask) {
        history.bottomBackground = Uint8Array.from(this.vectorBackground.subarray(BOTTOM_OFFSET));
        history.bottomPixels = Uint8Array.from(history.bottomBackground);
        for (let offset = 0; offset < BOTTOM_BYTES; offset += 1) {
          history.bottomPixels[offset] |= mask[offset];
        }
      } else {
        for (let offset = 0; offset < BOTTOM_BYTES; offset += 1) {
          if (mask[offset] !== history.previousBottomMask[offset]) {
            history.bottomPixels[offset] = history.bottomBackground[offset] | mask[offset];
          }
        }
      }
      history.previousBottomMask = mask;

      // By frame 789 every affected source row has been zeroed, and the last
      // incremental update has made the retained page exactly the current
      // mask. Keep only the 16,000 bytes frame 789 can expose; later pages
      // render directly over a zeroed bottom background. No full framebuffer
      // checkpoint or unbounded seek cache is needed.
      if (frame === 789) {
        let settled = true;
        for (let offset = 0; offset < BOTTOM_BYTES; offset += 1) {
          if (history.bottomPixels[offset] !== mask[offset]) {
            settled = false;
            break;
          }
        }
        if (settled) {
          history.bottomPixels = mask;
          history.bottomBackground = null;
          history.previousBottomMask = null;
        }
      }
    }
  }

  // MAIN.C:593-640's stateful demo_glz work. Intermediate pages still run its
  // palette-slot side effects, but only the page a seek will present retains
  // polygons. After the finite erase interval they need no historical raster.
  runPass(frame, present) {
    const history = this.history;
    const primary = history.state.xscale > 4
      ? primaryPolygons(
        glenzProjectObject(history.state, false),
        history.state,
        history,
      )
      : [];
    const captureIncrementalBottom = frame >= 764 && frame <= 789;
    const secondary = (present || captureIncrementalBottom)
      && frame > 800 && history.state.bscale > 4
      ? secondaryPolygons(glenzProjectObject(history.state, true))
      : [];

    if (captureIncrementalBottom) {
      this.captureBottomPage([...primary, ...secondary], frame);
    }
    if (frame > 789) {
      history.bottomPixels = null;
      history.bottomBackground = null;
      history.previousBottomMask = null;
    }
    if (present) {
      history.primary = primary;
      history.secondary = secondary;
      this.lastSeekPresentationPasses += 1;
    }
    this.historyFrame = frame;
  }

  // Draw only the completed page exposed by render().
  drawPass(frame) {
    this.runPass(frame, true);
  }

  replayPass(frame) {
    this.runPass(frame, false);
  }

  // One outer main-loop pass. MAIN.C:414-415 uploads pal[] before `frame`
  // advances, so a change made by stepFrame reaches the low 16 DAC entries on
  // the following retrace; MAIN.C:417-591 then runs one stepFrame per retrace
  // dis_waitb() reported, and MAIN.C:593-640 draws once at the end.
  advanceHistory(targetFrame, present = true) {
    if (targetFrame <= this.historyFrame) return;
    this.history.palette.set(this.history.pendingBasePalette, 0);
    for (let frame = this.historyFrame + 1; frame <= targetFrame; frame += 1) {
      this.stepFrame(frame);
    }
    this.lastSeekStatePasses += 1;
    if (present) this.drawPass(targetFrame);
    else this.replayPass(targetFrame);
  }

  ensureHistory(targetFrame) {
    // All objects and palette motion are finished by this point. Capping also
    // makes a direct seek into GLENZ's long black tail inexpensive.
    const target = Math.min(Math.max(0, targetFrame), 2200);
    if (target < this.historyFrame) this.reset();
    this.lastSeekStatePasses = 0;
    this.lastSeekRasterPasses = 0;
    this.lastSeekPresentationPasses = 0;
    // The ideal profile is one outer pass per retrace, so each frame needs its
    // own palette-slot pass rather than one pass over the whole span. Only the
    // requested completed page needs presentation geometry.
    for (let frame = this.historyFrame + 1; frame <= target; frame += 1) {
      this.advanceHistory(frame, frame === target);
    }
    return this.history;
  }

  ensureHardwareHistory(targetTick) {
    if (targetTick < this.hardwareHistoryTick) this.reset();
    this.lastSeekStatePasses = 0;
    this.lastSeekRasterPasses = 0;
    this.lastSeekPresentationPasses = 0;
    const finalTimelineFrame = glenzTimelineFrameAt(targetTick, this.pacing);
    const finalFrame = Math.min(2200, Math.max(0, finalTimelineFrame - VECTOR_STATE_ZERO_FRAME));
    for (let tick = this.hardwareHistoryTick + 1; tick <= targetTick; tick += 1) {
      const timelineFrame = glenzTimelineFrameAt(tick, this.pacing);
      if (timelineFrame >= FIRST_VECTOR_FRAME) {
        const frame = Math.min(2200, timelineFrame - VECTOR_STATE_ZERO_FRAME);
        this.advanceHistory(frame, frame === finalFrame);
      }
      this.hardwareHistoryTick = tick;
      if (this.historyFrame >= 2200) {
        this.hardwareHistoryTick = targetTick;
        break;
      }
    }
    return this.history;
  }

  // zoomer2 wipes BEGLOGO's inherited 320x400 mode; every later phase is the
  // 320x200 page render() writes.
  presentationFrame(localTime, state = {}) {
    if (this.normal486Scanout && state.processLocalMs !== undefined) {
      return this.normalProcessFrame(state.processLocalMs).presentation;
    }
    this.processFrame = null;
    const localTick = sourceFrame(localTime);
    if (this.normal486Scanout && localTick >= 449) return this.normalScanout().render(localTick);
    const timelineFrame = glenzTimelineFrameAt(sourceFrame(localTime), this.pacing);
    if (timelineFrame >= ZOOM_FRAME_COUNT) return null;
    return Object.freeze({
      pixels: zoomPresentation(this.zoomRaster, this.title, timelineFrame),
      width: WIDTH,
      height: PHYSICAL_HEIGHT,
    });
  }

  normalScanout() {
    this.scanout ??= new GlenzNormal486Scanout(new GlenzEffect(this.background, this.title));
    return this.scanout;
  }

  // Optional whole-process clock, measured from the original loader dispatch.
  // Without it, the existing local-retrace diagnostic API is unchanged.
  normalProcessFrame(processLocalMs) {
    const timing = glenzNormal486ProcessStateAt(processLocalMs);
    const key = `${timing.phase}/${timing.frame ?? timing.localRetrace ?? ''}/${timing.firstScan ?? false}`;
    if (this.processFrame?.key === key) return this.processFrame;
    let presentation, palette6, completedPixels;
    if (timing.phase === 'vectors') {
      const scanout = this.normalScanout();
      presentation = scanout.render(timing.localRetrace);
      palette6 = scanout.source.history.palette;
      completedPixels = scanout.completedPixels;
    } else {
      let pixels, height;
      if (timing.phase === 'title') {
        pixels = this.title.pixels;
        height = PHYSICAL_HEIGHT;
        palette6 = Uint8Array.from(this.titlePalette);
        palette6.fill(0, 255 * 3);
      } else {
        this.processSource ??= new GlenzEffect(this.background, this.title, { pacing: '486dx33' });
        this.processScreen ??= {
          width: WIDTH, height: HEIGHT,
          pixels: new Uint8Array(WIDTH * HEIGHT),
          palette: new Uint8ClampedArray(PALETTE_BYTES),
          setPalette(palette) { this.palette.set(palette); },
        };
        const time = (timing.phase === 'zoom' ? timing.frame : timing.localRetrace) / SOURCE_RATE;
        this.processSource.render(this.processScreen, time);
        const frame = this.processSource.presentationFrame(time) ?? this.processScreen;
        pixels = frame.pixels;
        height = frame.height;
        palette6 = Uint8Array.from(this.processScreen.palette, value => value >>> 2);
        if (timing.firstScan) {
          // The DIS reset occurs with58 physical rows already scanned. The
          // first ZOOMER pass writes only rows0 and399, so row0 still shows
          // the inherited title while the bottom wipe is already visible.
          pixels.set(this.title.pixels.subarray(0, WIDTH), 0);
        }
      }
      const resolvedRgb6 = new Uint8Array(pixels.length * 3);
      for (let pixel = 0; pixel < pixels.length; pixel += 1) {
        const color = pixels[pixel] * 3, component = pixel * 3;
        resolvedRgb6[component] = palette6[color];
        resolvedRgb6[component + 1] = palette6[color + 1];
        resolvedRgb6[component + 2] = palette6[color + 2];
      }
      presentation = { pixels, width: WIDTH, height, resolvedRgb6 };
      if (height === HEIGHT) completedPixels = pixels;
      else {
        this.processLogical ??= new Uint8Array(WIDTH * HEIGHT);
        for (let y = 0; y < HEIGHT; y += 1) {
          this.processLogical.set(pixels.subarray(y * 2 * WIDTH, (y * 2 + 1) * WIDTH), y * WIDTH);
        }
        completedPixels = this.processLogical;
      }
    }
    this.processFrame = { key, presentation, palette6, completedPixels };
    return this.processFrame;
  }

  render(screen, localTime, state = {}) {
    if (screen.width !== WIDTH || screen.height !== HEIGHT) {
      throw new Error('GLENZ requires a 320x200 indexed framebuffer');
    }
    if (this.normal486Scanout && state.processLocalMs !== undefined) {
      const frame = this.normalProcessFrame(state.processLocalMs);
      screen.pixels.set(frame.completedPixels);
      screen.setPalette(expandPalette6(frame.palette6));
      return;
    }
    this.processFrame = null;
    const localTick = sourceFrame(localTime);
    if (this.normal486Scanout && localTick >= 449) {
      const scanout = this.normalScanout();
      scanout.render(localTick);
      screen.pixels.set(scanout.completedPixels);
      screen.setPalette(expandPalette6(scanout.source.history.palette));
      return;
    }
    const timelineFrame = glenzTimelineFrameAt(localTick, this.pacing);
    if (timelineFrame < ZOOM_FRAME_COUNT) {
      drawZoom(screen, this.title, this.titlePalette, timelineFrame);
      return;
    }

    if (timelineFrame < ZOOM_FRAME_COUNT + BOUNCE_FRAME_COUNT) {
      screen.pixels.set(this.bouncePage(timelineFrame - ZOOM_FRAME_COUNT));
      screen.setPalette(expandPalette6(this.backdropPalette));
      return;
    }

    screen.pixels.set(this.vectorBackground);
    if (timelineFrame < FULL_PALETTE_FRAME) {
      screen.setPalette(expandPalette6(this.backdropPalette));
      return;
    }
    if (timelineFrame < FIRST_VECTOR_FRAME) {
      screen.setPalette(expandPalette6(this.vectorPalette));
      return;
    }

    const frame = timelineFrame - VECTOR_STATE_ZERO_FRAME;
    const history = this.pacing.identity
      ? this.ensureHistory(frame)
      : this.ensureHardwareHistory(localTick);
    // vectorBackground is never mutated. Frames 765..789 replace its bottom
    // rows with the tracked incremental page; later frames rasterize once over
    // a framebuffer whose bottom rows have already been zeroed.
    let rasterBackground = this.vectorBackground;
    if (frame > 789) {
      // Once all 50 rows have been erased, the incremental result is exactly
      // the current polygon mask. Seed those rows with zero and rasterize the
      // requested page directly, avoiding a redundant bottom-only pass.
      screen.pixels.fill(0, BOTTOM_OFFSET);
      rasterBackground = screen.pixels;
    }
    rasterizeGlenzPolygons(
      screen.pixels, rasterBackground, [...history.primary, ...history.secondary],
    );
    this.lastSeekRasterPasses += 1;
    if (frame >= 765 && frame <= 789 && history.bottomPixels) {
      screen.pixels.set(history.bottomPixels, BOTTOM_OFFSET);
    }
    screen.setPalette(expandPalette6(history.palette));
  }
}

// Export MAIN.C's dis_getmframe() gate conversion from the module tick clock.
export const GLENZ_MUSIC_TICK_SAMPLES = MUSIC_TICK_SAMPLES;
export const GLENZ_RETRACE_SAMPLES = RETRACE_SAMPLES;
export const GLENZ_GATE_TICKS = Object.freeze({ fullPalette: 300, vector: 333 });
