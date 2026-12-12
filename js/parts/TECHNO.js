// Future Crew's TECHNO part, translated from TECHNO/KOE.C, KOEA.ASM and
// KOEB.ASM. The renderer stays indexed: Canvas2D only sees the framebuffer
// after VGA.js expands the palette.

import { expandPalette6, IndexedFramebuffer } from '../runtime/VGA.js';
import { technoNormal486StateAt, technoNormal486StateAtFrame, TECHNO_NORMAL_486_PROVENANCE } from '../runtime/TECHNO_PACING.js';
import { clamp, truncDiv } from '../runtime/MATH.js';
import { TUNNEL_FIXED_WAIT_RETRACES, TunnelEffect } from './TUNNEL.js';
import { technoBoxAgeAt, technoMachineTiming } from '../runtime/EFFECT_PACING.js';
import { getPacingProfile } from '../runtime/PACING.js';

const TECHNO_FRAME_RATE = 70;
const TECHNO_SAMPLE_RATE = 44_100;
export const TECHNO_AUDIO_FRAMES_PER_RETRACE = TECHNO_SAMPLE_RATE / TECHNO_FRAME_RATE;

// TECHNO starts while TUNNELI's last framebuffer remains displayed. At raw PM
// 18:60 KOE.C resets its process-local music frame; KOEB still has two reset
// waits and one leading render wait, blacking the DAC after the first. The
// deterministic clock assumes allocation and table setup reach the preceding
// 16:60 predicate; hardware could overrun it during that CPU-only work.
export const TECHNO_SETMFRAME_CUE = Object.freeze({
  order: 18,
  normalizedOrder: 16,
  row: 60,
  audioFrame: 2_605_056,
});
export const TECHNO_PM_START_AUDIO_FRAME = TECHNO_SETMFRAME_CUE.audioFrame;

// Playback uses raw separator-bearing orders; normalized order is diagnostic.
export const TECHNO_TROLL_CUE = Object.freeze({
  sourceOrder: 35,
  order: 35,
  normalizedOrder: 30,
  row: 49,
  audioFrame: 4_775_088,
});

// KOE.C:708-709 leaves the TROLL hold as soon as dis_musplus() rises above -6.
// The next FE separator is between raw orders 37 and 38, so that is row 59 of
// order 37. The audio-frame cue is exact; renderers sample it on the first
// following 70 Hz retrace.
export const TECHNO_PANIC_HANDOFF_CUE = Object.freeze({
  order: 37,
  normalizedOrder: 32,
  row: 59,
  audioFrame: 5_126_160,
});
export const TECHNO_DURATION_AUDIO_FRAMES = TECHNO_PANIC_HANDOFF_CUE.audioFrame
  - TECHNO_PM_START_AUDIO_FRAME;
export const TECHNO_DURATION = TECHNO_DURATION_AUDIO_FRAMES / TECHNO_SAMPLE_RATE;
export const TECHNO_DURATION_FRAMES = Math.ceil(
  TECHNO_DURATION_AUDIO_FRAMES / TECHNO_AUDIO_FRAMES_PER_RETRACE,
);

// Raw order 38 is an FE separator, so normalized order 33 begins after the
// actual PANIC cue at raw 37:59. Export both boundary clocks.
const TECHNO_OLD_ORDER33_AUDIO_FRAME = 5_138_880;
export const TECHNO_OLD_ORDER33_LOCAL_TIME = (
  TECHNO_OLD_ORDER33_AUDIO_FRAME - TECHNO_PM_START_AUDIO_FRAME
) / TECHNO_SAMPLE_RATE;

const WIDTH = 320;
const HEIGHT = 200;
const VIRTUAL_WIDTH = 640;
const VIRTUAL_HEIGHT = 400;
const PALETTE_BYTES = 256 * 3;
const TAU = Math.PI * 2;

// dis_getmframe() (int FCh service 9, DIS/DISC.ASM:150-159) returns STMIK's
// music TICK counter from es:_np_zframe (DIS/DISINT.ASM:406-421), not retraces.
// MUSIC1.S3M holds tempo 130 throughout, so one tick is 848 samples. BOTH of
// TECHNO's dis_getmframe() gates -- KOEA.ASM:900-904 and KOE.C:495 -- use this
// unit and require conversion before comparison with retraces.
const TECHNO_MUSIC_TEMPO = 130;
export const TECHNO_MUSIC_TICK_SAMPLES = Math.trunc(
  TECHNO_SAMPLE_RATE * 5 / (TECHNO_MUSIC_TEMPO * 2),
);
const ticksToRetrace = (ticks) => (
  ticks * TECHNO_MUSIC_TICK_SAMPLES / TECHNO_AUDIO_FRAMES_PER_RETRACE
);

const RESET_BLACK_FRAME = 1;
const KOEB_INIT_FRAME = 2;
const KOEB_START_FRAME = 3;
const KOEB_UPDATE_FRAMES = 256;
const KOEB_END_FRAME = KOEB_START_FRAME + KOEB_UPDATE_FRAMES;
const KOEA_START_FRAME = KOEB_END_FRAME;
// KOEA.ASM:900-904 ends do_interference at music tick 925; the nearby retrace
// gate is commented out. Conversion lands at local retrace 1246, consistent
// with EFFECT_PACING.js's completed-page boundaries.
export const TECHNO_KOEA_DEADLINE_TICKS = 925;
const KOEA_END_FRAME = Math.ceil(ticksToRetrace(TECHNO_KOEA_DEADLINE_TICKS));
const KOEA_UPDATE_FRAMES = KOEA_END_FRAME - KOEA_START_FRAME;
// KOE.C:224-228 runs flash(-1) -- a pure DAC read -- and then flash(32),
// flash(64), flash(192) and flash(256). Only the latter four wait a retrace,
// so the first three are the visible interference flash and the mode/page
// switch (KOE.C:229-266) runs on the retrace flash(256) completes.
const MODE_SWITCH_FRAME = KOEA_END_FRAME + 3;
// KOE.C:229-241 leaves CRTC offset 20 (40 bytes per plane per row) and latches
// all four planes, so KOE.C:266's memset(vram,255,8000) covers 200 rows x 40
// bytes in every plane: all 64,000 pixels read back as colour 15, not 8,000
// pixels of a byte-per-pixel 255.
const PANEL_MODE_COLOR = 15;

function firstLocalRetraceAt(audioFrame) {
  return Math.ceil(
    (audioFrame - TECHNO_PM_START_AUDIO_FRAME) / TECHNO_AUDIO_FRAMES_PER_RETRACE,
  );
}

// KOE.C:275-281 waits for the first dis_musrow()&7 == 7, and KOE.C:303-307
// repeats that wait after each panel. These are the exact raw PM frames those
// five gates fall on: 24:63, 26:07, 26:15, 26:23 and 26:31. After each of the
// latter four, KOE.C:309-313's flashes consume four fixed retraces before the
// next panel starts.
const PANEL_TRACKER_AUDIO_FRAMES = Object.freeze([
  3_426_768, 3_447_120, 3_467_472, 3_487_824, 3_508_176,
]);
export const TECHNO_PANEL_CUES = Object.freeze([
  Object.freeze({
    panel: 0,
    startFrame: firstLocalRetraceAt(PANEL_TRACKER_AUDIO_FRAMES[0]),
    fadeFrame: firstLocalRetraceAt(PANEL_TRACKER_AUDIO_FRAMES[1]),
  }),
  Object.freeze({
    panel: 1,
    startFrame: firstLocalRetraceAt(PANEL_TRACKER_AUDIO_FRAMES[1]) + 4,
    fadeFrame: firstLocalRetraceAt(PANEL_TRACKER_AUDIO_FRAMES[2]),
  }),
  Object.freeze({
    panel: 2,
    startFrame: firstLocalRetraceAt(PANEL_TRACKER_AUDIO_FRAMES[2]) + 4,
    fadeFrame: firstLocalRetraceAt(PANEL_TRACKER_AUDIO_FRAMES[3]),
  }),
  Object.freeze({
    panel: 3,
    startFrame: firstLocalRetraceAt(PANEL_TRACKER_AUDIO_FRAMES[3]) + 4,
    fadeFrame: firstLocalRetraceAt(PANEL_TRACKER_AUDIO_FRAMES[4]),
  }),
]);

// Four final flash retraces plus doit1()'s leading waitborder() put the first
// line-box page five retraces after the last tracker gate.
export const TECHNO_BOX1_START_FRAME = firstLocalRetraceAt(
  PANEL_TRACKER_AUDIO_FRAMES[4],
) + 5;
export const TECHNO_BOX2_START_FRAME = TECHNO_BOX1_START_FRAME + 70 * 6 + 1;
export const TECHNO_BOX3_START_FRAME = TECHNO_BOX2_START_FRAME + 70 * 12 + 1;
// doit3()'s own count/xpos slide (KOE.C:501-509) would reach xpos==0 700 pages
// in; the live music-frame gate below wins first in the ideal schedule.

// KOE.C:495-500 polls dis_getmframe() and exits doit3 after music tick 2520.
// DIS/DISC.ASM:150-159 reads STMIK's `_np_zframe`; at tempo 130 each tick is
// 848 samples, placing tick 2520 at local retrace 3392 (raw PM 35:36).
export const TECHNO_BOX3_DEADLINE_TICKS = 2520;
export const TECHNO_BOX3_DEADLINE_FRAME = ticksToRetrace(TECHNO_BOX3_DEADLINE_TICKS);
// Tick 2521 begins at retrace 3393.346. A loop-top poll may still latch the
// boundary page on 3394, but the next poll must exit; 3395 is the first complete
// black setup raster.
const TECHNO_BOX3_GATE_OBSERVABLE_FRAME = Math.ceil(
  ticksToRetrace(TECHNO_BOX3_DEADLINE_TICKS + 1),
);
// After the final box page, doit3() switches to mode 13h and inittwk() clears
// both VRAM and all 768 DAC components. Its four explicit setup waits land on
// frames 3395..3398 in the completed-retrace model; setpalarea() runs
// immediately after the fourth, so only frames 3395..3397 retain the black
// DAC. The loaded TROLL page remains offscreen until the tracker cue.
export const TECHNO_TROLL_SETUP_START_FRAME = TECHNO_BOX3_GATE_OBSERVABLE_FRAME + 1;
export const TECHNO_TROLL_PALETTE_FRAME = TECHNO_TROLL_SETUP_START_FRAME + 3;
export const TECHNO_TROLL_START_FRAME = firstLocalRetraceAt(
  TECHNO_TROLL_CUE.audioFrame,
);

const TROLL_REVEAL_FRAMES = 53;
const TROLL_RIPPLE_FRAMES = 50;

// waitborder() (KOE.C:34-56) snaps curpal to bank 15 whenever dis_musrow()&7
// is 7, then decays it one bank per retrace. Every eighth PM row from raw
// 28:07 through 35:31 does that, and at this tempo those rows are exactly
// 20,352 audio frames apart. The 61st would land on local retrace 3405, after
// the third line-box loop has already cleared its page, so 60 is every event
// the line-box pages can show.
const BOX_PALETTE_FLASH_FRAMES = Object.freeze(Array.from(
  { length: 60 },
  (_, index) => firstLocalRetraceAt(3_528_528 + index * 20_352),
));

const SIN1024 = Int16Array.from({ length: 1024 }, (_, index) => (
  Math.trunc(Math.sin(index * TAU / 1024) * 256)
));

function asBytes(source, label) {
  if (source instanceof ArrayBuffer) return new Uint8Array(source);
  if (ArrayBuffer.isView(source)) {
    return new Uint8Array(source.buffer, source.byteOffset, source.byteLength);
  }
  throw new TypeError(`${label} must be an ArrayBuffer or typed array`);
}

function readIndex(bytes, cursor, end, label) {
  if (cursor.offset >= end) throw new Error(`${label}: truncated OMF index`);
  let value = bytes[cursor.offset++];
  if (value & 0x80) {
    if (cursor.offset >= end) throw new Error(`${label}: truncated OMF index`);
    value = ((value & 0x7f) << 8) | bytes[cursor.offset++];
  }
  return value;
}

/** Extract the single data segment from a retained Microsoft OMF object. */
export function decodeTechnoOmfData(source, expectedLength, label = 'TECHNO OMF data') {
  const bytes = asBytes(source, label);
  if (bytes.length === expectedLength) return Uint8Array.from(bytes);

  const chunks = [];
  let maximum = 0;
  let offset = 0;
  while (offset < bytes.length) {
    if (offset + 3 > bytes.length) throw new Error(`${label}: truncated OMF record`);
    const type = bytes[offset];
    const length = bytes[offset + 1] | (bytes[offset + 2] << 8);
    const recordEnd = offset + 3 + length;
    if (length < 1 || recordEnd > bytes.length) {
      throw new Error(`${label}: invalid OMF record length`);
    }
    // The Turbo tools which emitted the retained OBKs use a zero byte to mean
    // "checksum omitted". Validate records which do carry a checksum.
    if (bytes[recordEnd - 1] !== 0) {
      let checksum = 0;
      for (let index = offset; index < recordEnd; index += 1) checksum += bytes[index];
      if ((checksum & 255) !== 0) throw new Error(`${label}: bad OMF checksum`);
    }

    if (type === 0xa0) { // LEDATA16
      const cursor = { offset: offset + 3 };
      const segment = readIndex(bytes, cursor, recordEnd - 1, label);
      if (cursor.offset + 2 > recordEnd - 1) throw new Error(`${label}: truncated LEDATA`);
      const dataOffset = bytes[cursor.offset] | (bytes[cursor.offset + 1] << 8);
      cursor.offset += 2;
      if (segment !== 1) throw new Error(`${label}: unexpected OMF segment ${segment}`);
      const data = bytes.subarray(cursor.offset, recordEnd - 1);
      chunks.push({ offset: dataOffset, data });
      maximum = Math.max(maximum, dataOffset + data.length);
    }
    offset = recordEnd;
  }
  if (offset !== bytes.length || maximum !== expectedLength) {
    throw new Error(`${label}: expected ${expectedLength} data bytes, found ${maximum}`);
  }
  const output = new Uint8Array(maximum);
  const written = new Uint8Array(maximum);
  for (const chunk of chunks) {
    for (let index = 0; index < chunk.data.length; index += 1) {
      const target = chunk.offset + index;
      if (written[target]) throw new Error(`${label}: overlapping LEDATA records`);
      output[target] = chunk.data[index];
      written[target] = 1;
    }
  }
  if (written.some((value) => value === 0)) throw new Error(`${label}: sparse OMF data`);
  return output;
}

/** Decode LBM2P's retained TROLL.UP stream. */
export function decodeTechnoTroll(source) {
  const bytes = asBytes(source, 'TECHNO/TROLL.UP');
  if (bytes.length < 784) throw new Error('TECHNO/TROLL.UP is truncated');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint16(2, true);
  const height = view.getUint16(4, true);
  const colors = view.getUint16(6, true);
  const paragraph = view.getUint16(8, true);
  if (width !== WIDTH || height !== VIRTUAL_HEIGHT || colors !== 256) {
    throw new Error(`Unexpected TROLL.UP header ${width}x${height}/${colors}`);
  }
  const palette6 = Uint8Array.from(bytes.subarray(16, 16 + PALETTE_BYTES));
  if (palette6.some((value) => value > 63)) throw new Error('TROLL.UP palette is not VGA6');

  const pixels = new Uint8Array(width * height);
  let input = paragraph * 16;
  for (let y = 0; y < height; y += 1) {
    if (input + 2 > bytes.length) throw new Error(`TROLL.UP row ${y} is truncated`);
    const packedLength = bytes[input] | (bytes[input + 1] << 8);
    input += 2;
    const packedEnd = input + (packedLength & 0x3fff);
    if (packedEnd > bytes.length) throw new Error(`TROLL.UP row ${y} overruns the file`);
    let output = y * width;
    const outputEnd = output + width;
    while (input < packedEnd) {
      const token = bytes[input++];
      if (token & 0x80) {
        const count = token & 0x7f;
        if (input >= packedEnd || output + count > outputEnd) {
          throw new Error(`TROLL.UP row ${y} has an invalid run`);
        }
        pixels.fill(bytes[input++], output, output + count);
        output += count;
      } else {
        if (output >= outputEnd) throw new Error(`TROLL.UP row ${y} is too wide`);
        pixels[output++] = token;
      }
    }
    if (output !== outputEnd) throw new Error(`TROLL.UP row ${y} is too short`);
  }
  return Object.freeze({ width, height, pixels, palette6 });
}

/** Expand both retained OMF circles into KOEA's mirrored 640x400 pages. */
export function decodeTechnoCircles(circleObject, circle2Object) {
  const circle = decodeTechnoOmfData(circleObject, 24_000, 'TECHNO/_CIRCLE.OBK');
  const circle2 = decodeTechnoOmfData(circle2Object, 8_000, 'TECHNO/_CIRCLE2.OBK');
  const base = new Uint8Array(VIRTUAL_WIDTH * VIRTUAL_HEIGHT);
  const overlay = new Uint8Array(VIRTUAL_WIDTH * VIRTUAL_HEIGHT);

  for (let y = 0; y < HEIGHT; y += 1) {
    const circleRow = y * 120;
    const circle2Row = y * 40;
    for (let x = 0; x < WIDTH; x += 1) {
      const byte = x >> 3;
      const bit = 7 - (x & 7);
      let color = 0;
      for (let plane = 0; plane < 3; plane += 1) {
        color |= ((circle[circleRow + plane * 40 + byte] >> bit) & 1) << plane;
      }
      const color2 = ((circle2[circle2Row + byte] >> bit) & 1) << 3;
      const mirrorX = VIRTUAL_WIDTH - 1 - x;
      const mirrorY = VIRTUAL_HEIGHT - 1 - y;
      base[y * VIRTUAL_WIDTH + x] = color;
      base[y * VIRTUAL_WIDTH + mirrorX] = color;
      base[mirrorY * VIRTUAL_WIDTH + x] = color;
      base[mirrorY * VIRTUAL_WIDTH + mirrorX] = color;
      overlay[y * VIRTUAL_WIDTH + x] = color2;
      overlay[y * VIRTUAL_WIDTH + mirrorX] = color2;
      overlay[mirrorY * VIRTUAL_WIDTH + x] = color2;
      overlay[mirrorY * VIRTUAL_WIDTH + mirrorX] = color2;
    }
  }
  return Object.freeze({ circle, circle2, base, overlay });
}

function floorDiv(numerator, denominator) {
  return Math.floor(numerator / denominator);
}

function positiveModulo(value, modulus) {
  return ((value % modulus) + modulus) % modulus;
}

function sin1024(angle) {
  return SIN1024[angle & 1023];
}

function setPalette6(palette, color, r, g, b) {
  const offset = color * 3;
  palette[offset] = clamp(Math.trunc(r), 0, 63) << 2;
  palette[offset + 1] = clamp(Math.trunc(g), 0, 63) << 2;
  palette[offset + 2] = clamp(Math.trunc(b), 0, 63) << 2;
}

// Palette helpers reuse scratch buffers; IndexedFramebuffer copies uploads.
export function linkedTrollPalette(source) {
  if (!source || source.length < PALETTE_BYTES) {
    throw new TypeError('TECHNO linked TROLL palette requires 768 VGA6 components');
  }
  const output = new Uint8ClampedArray(PALETTE_BYTES);
  // KOEA.ASM's inittwk first clears all 768 DAC components. Its linked
  // _setpalarea then shifts count once instead of multiplying it by three;
  // setpalarea(...,0,256) consequently uploads components 0..511 only.
  for (let index = 0; index < 512; index += 1) output[index] = (source[index] & 63) << 2;
  return output;
}

function technoLocalFrame(localTime) {
  const time = Number(localTime);
  if (!Number.isFinite(time) || time <= 0) return 0;
  return Math.floor(time * TECHNO_FRAME_RATE + 1e-7);
}

// Ideal and calibrated profiles share one (start frame, phase, renderer) ladder.
const IDEAL_TIMING = Object.freeze({
  koebTimelineOffset: 0,
  koeaStartFrame: KOEA_START_FRAME,
  panelModeFrame: MODE_SWITCH_FRAME,
  box3ExitFrame: TECHNO_TROLL_SETUP_START_FRAME,
  trollStartFrame: TECHNO_TROLL_START_FRAME,
});

function technoTiming(pacing) {
  const profile = getPacingProfile(pacing);
  // Calibrated profiles require measured timing; only identity uses the ideal ladder.
  if (profile.identity) return IDEAL_TIMING;
  const timing = technoMachineTiming(profile);
  if (!timing) {
    throw new RangeError(`TECHNO has no measured timing for pacing profile ${profile.id}`);
  }
  return timing;
}

const PHASE_LADDERS = new Map();

function technoPhaseLadder(pacing) {
  const profile = getPacingProfile(pacing);
  let ladder = PHASE_LADDERS.get(profile.id);
  if (!ladder) {
    ladder = buildPhaseLadder(technoTiming(profile));
    PHASE_LADDERS.set(profile.id, ladder);
  }
  return ladder;
}

// The ladder is written in the order the source reaches its phases, so the
// entry that owns a frame is the last one whose start frame it has passed.
function technoPhaseEntry(ladder, frame) {
  for (let index = ladder.length - 1; index > 0; index -= 1) {
    if (frame >= ladder[index].frame) return ladder[index];
  }
  return ladder[0];
}

export function technoPhaseAt(localTime, pacing = 'ideal') {
  const frame = technoLocalFrame(localTime);
  return Object.freeze({
    frame,
    phase: technoPhaseEntry(technoPhaseLadder(pacing), frame).phase,
  });
}

const PAL0 = Uint8Array.from([
  0,30,40, 0,0,0, 0,0,0, 0,0,0, 0,0,0, 0,0,0, 0,0,0, 0,0,0,
  0,30,40, 0,0,0, 0,0,0, 0,0,0, 0,0,0, 0,0,0, 0,0,0, 0,0,0,
]);
const PAL1 = Uint8Array.from([
  30,26,30, 60,53,60, 50,44,50, 40,35,40,
  30,26,30, 20,17,20, 10,8,10, 0,0,0,
  30,26,30, 60,53,60, 50,44,50, 40,35,40,
  30,26,30, 20,17,20, 10,8,10, 0,0,0,
]);
const PAL2 = Uint8Array.from([
  0,0,0, 10,7,10, 20,15,20, 30,23,30,
  40,31,40, 50,38,50, 60,46,60, 30,23,30,
  0,0,0, 10,7,10, 20,15,20, 30,23,30,
  40,31,40, 50,38,50, 60,46,60, 30,23,30,
]);

// Both interference palettes only ever touch banks 0..15; the rest of the
// scratch stays at the zero the DAC clear left.
const INTERFERENCE_PALETTE6 = new Uint8Array(PALETTE_BYTES);
const INTERFERENCE_PALETTE = new Uint8ClampedArray(PALETTE_BYTES);
const FLASH_PALETTE = new Uint8ClampedArray(PALETTE_BYTES);

function koebPalette(frame) {
  const palette6 = INTERFERENCE_PALETTE6;
  if (frame <= 0) {
    palette6.fill(0, 0, 48);
    return expandPalette6(palette6, INTERFERENCE_PALETTE);
  }
  const byteShift = positiveModulo(-frame * 3, 24);
  const fader = Math.min(512, frame * 2);
  for (let target = 0; target < 48; target += 1) {
    const source = PAL0[byteShift + (target % 24)];
    palette6[target] = fader <= 256
      ? truncDiv(source * fader, 256)
      : Math.min(63, source + fader - 256);
  }
  return expandPalette6(palette6, INTERFERENCE_PALETTE);
}

function koeaPalette(frame) {
  const palette6 = INTERFERENCE_PALETTE6;
  // KOEA enters with patdir=0. Its first update (local retrace 259) therefore
  // displays the unrotated banks, then observes raw PM row 20:60 (row&7=4) and
  // sets patdir=-3. Every following update rotates by one RGB triplet.
  const byteShift = frame <= KOEA_START_FRAME
    ? 0
    : positiveModulo(-(frame - KOEA_START_FRAME) * 3, 24);
  for (let color = 0; color < 8; color += 1) {
    const source = byteShift + color * 3;
    const targetA = color * 3;
    const targetB = (color + 8) * 3;
    palette6.set(PAL1.subarray(source, source + 3), targetA);
    palette6.set(PAL2.subarray(source, source + 3), targetB);
  }
  return expandPalette6(palette6, INTERFERENCE_PALETTE);
}

function paletteTowardWhite(source, level, output = new Uint8ClampedArray(PALETTE_BYTES)) {
  const amount = clamp(Math.trunc(level), 0, 256);
  for (let index = 0; index < PALETTE_BYTES; index += 1) {
    const base = source[index] >> 2;
    output[index] = truncDiv(base * (256 - amount) + 63 * amount, 256) << 2;
  }
  return output;
}

function panelBasePalette() {
  const palette = new Uint8ClampedArray(PALETTE_BYTES);
  for (let color = 0; color < 16; color += 1) {
    setPalette6(palette, color, color * 3, truncDiv(color * 7, 2), color * 4);
  }
  return palette;
}

const PANEL_BASE_PALETTE = panelBasePalette();
const WHITE16_PALETTE = paletteTowardWhite(PANEL_BASE_PALETTE, 256);
const BLACK_PALETTE = new Uint8ClampedArray(PALETTE_BYTES);

function boxPalettes() {
  const output = [];
  const bases = [[0,0,0], [38,33,44], [52,45,58], [67,61,73], [83,77,89]];
  for (let bank = 0; bank < 16; bank += 1) {
    const palette = new Uint8ClampedArray(PALETTE_BYTES);
    for (let color = 0; color < 16; color += 1) {
      let bits = 0;
      for (let mask = color; mask; mask >>= 1) bits += mask & 1;
      let [r, g, b] = bases[bits];
      r = truncDiv(r * 64, 111);
      g = truncDiv(g * 64, 111);
      b = truncDiv(b * 64, 111);
      r = truncDiv(r * (10 + bank), 10);
      g = truncDiv(g * (10 + truncDiv(bank * 7, 9)), 10);
      b = truncDiv(b * (10 + truncDiv(bank * 5, 9)), 10);
      setPalette6(palette, color, r, g, b);
    }
    output.push(palette);
  }
  return Object.freeze(output);
}

const BOX_PALETTES = boxPalettes();

// curpal, KOE.C:43 and :51-54: bank 15 on the gate, one bank less per retrace.
function latestBoxPaletteBank(frame) {
  let low = 0;
  let high = BOX_PALETTE_FLASH_FRAMES.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (BOX_PALETTE_FLASH_FRAMES[middle] <= frame) low = middle + 1;
    else high = middle;
  }
  if (low === 0) return 0;
  return Math.max(0, 15 - (frame - BOX_PALETTE_FLASH_FRAMES[low - 1]));
}

// power0[], KOE.C:173-191: a 16x256 table of the signed byte scaled by
// power/15, with row 15 left unscaled.
function powerValue(power, value) {
  if (power === 15) return (value << 24) >> 24;
  return truncDiv(((value << 24) >> 24) * power, 15);
}

function renderKOEB(screen, circles, frame) {
  for (let y = 0; y < HEIGHT; y += 1) {
    const source = (y + 100) * VIRTUAL_WIDTH + 160;
    screen.pixels.set(circles.base.subarray(source, source + WIDTH), y * WIDTH);
  }
  screen.setPalette(koebPalette(frame));
}

// KOEA.ASM:799-803 selects circles[7-(A and 7)] -- the circle2 bitmap
// pre-shifted right by that many pixels by rotate1 (KOEA.ASM:605-627) -- and
// KOEA.ASM:804-806 adds sar(A,3) to the row base. Resolving the destination
// byte (di = scrnpos, screen X = 8*zzz + bit - scrnposl) against that source
// leaves overlay column = overx + power0[...] + X - 7: the two scrnposl terms
// cancel, the seven-pixel pre-shift does not.
const OVERLAY_PRESHIFT = 7;

// do_interference updates the CRTC start only at its end (KOEA.ASM:876-886),
// so its first page uses KOEB's window at virtual row 100, column 160
// (KOEB.ASM:519-540,573). KOEA's zero-initialised offsets place its plane-3
// copy at rows 0..199, columns 0..351; only screen rows 0..99, columns 0..191
// intersect. resetmode13 cleared plane 3 and neither initializer rewrites it.
const KOEA_FIRST_OVERLAY_ROWS = 100;
const KOEA_FIRST_OVERLAY_COLUMNS = 192;

function renderKoeaFirstUpdate(screen, circles) {
  for (let y = 0; y < HEIGHT; y += 1) {
    const baseRow = (y + 100) * VIRTUAL_WIDTH + 160;
    const target = y * WIDTH;
    // sinuspower is still 0, so power0 returns 0 for every row and the copy
    // reads straight down the unshifted overlay rows.
    const overlaid = y < KOEA_FIRST_OVERLAY_ROWS ? KOEA_FIRST_OVERLAY_COLUMNS : 0;
    for (let x = 0; x < overlaid; x += 1) {
      screen.pixels[target + x] = circles.base[baseRow + x]
        | circles.overlay[baseRow + x - OVERLAY_PRESHIFT];
    }
    for (let x = overlaid; x < WIDTH; x += 1) {
      screen.pixels[target + x] = circles.base[baseRow + x];
    }
  }
  screen.setPalette(koeaPalette(KOEA_START_FRAME));
}

function renderKOEA(screen, circles, frame) {
  const age = frame - KOEA_START_FRAME;
  if (age <= 0) {
    renderKoeaFirstUpdate(screen, circles);
    return;
  }
  const scrnrot = age * 5;
  const overrot = 211 + age * 7;
  const sinurot = (age + 1) * 7;
  const scrnx = 160 + floorDiv(sin1024(scrnrot), 4);
  const scrny = 100 + floorDiv(sin1024(scrnrot + 256), 4);
  const overx = 160 + floorDiv(sin1024(overrot), 4);
  const overy = 100 + floorDiv(sin1024(overrot + 256), 4);
  const sinuspower = age < 366 ? 0 : Math.min(15, floorDiv(age - 350, 16));

  for (let y = 0; y < HEIGHT; y += 1) {
    // KOEA.ASM:785 advances sinurot by 7 before the row loop and KOEA.ASM:791
    // adds 9 at the TOP of every row iteration, so row 0 runs at 7*(age+1)+9.
    const wave = floorDiv(sin1024(sinurot + (y + 1) * 9), 8) & 255;
    const displacement = powerValue(sinuspower, wave);
    const baseRow = (y + scrny) * VIRTUAL_WIDTH + scrnx;
    const overRow = (y + overy) * VIRTUAL_WIDTH
      + overx + displacement - OVERLAY_PRESHIFT;
    const target = y * WIDTH;
    for (let x = 0; x < WIDTH; x += 1) {
      screen.pixels[target + x] = circles.base[baseRow + x] | circles.overlay[overRow + x];
    }
  }
  screen.setPalette(koeaPalette(frame));
}

// flash(256) completes on local retrace 929 and KOE.C:229-266's mode/page
// switch runs before the next wait, so this page is already the 16-colour one.
function renderPanelMode(screen) {
  screen.pixels.fill(PANEL_MODE_COLOR);
  screen.setPalette(WHITE16_PALETTE);
}

const PANEL_PALETTE = new Uint8ClampedArray(PALETTE_BYTES);
const PANEL_FADE_LEVELS = Object.freeze([32, 64, 192, 256]);

// KOE.C:283-315 clears each 10-byte (80-pixel) column in a triangular sweep
// while flash() steps the DAC from 256 down to 0 in steps of 32.
function renderPanels(screen, frame) {
  screen.clear(15);
  // Only one DAC upload happens per retrace, so the last panel the loop reaches
  // owns the whole bank; -1 stands for the all-white bank flash(256) left.
  let level = -1;
  for (const cue of TECHNO_PANEL_CUES) {
    if (frame < cue.startFrame) break;
    const clearAge = frame - cue.startFrame;
    if (clearAge <= 20) {
      const height = Math.min(200, truncDiv((clearAge + 1) * (clearAge + 2), 2));
      screen.fillRect(cue.panel * 80, 0, 80, height, 0);
      level = clearAge <= 8 ? 256 - clearAge * 32 : 0;
    } else {
      screen.fillRect(cue.panel * 80, 0, 80, HEIGHT, 0);
      level = 0;
    }
    if (frame >= cue.fadeFrame) {
      level = PANEL_FADE_LEVELS[Math.min(3, frame - cue.fadeFrame)];
    }
  }
  if (level < 0) {
    screen.setPalette(WHITE16_PALETTE);
    return;
  }
  screen.setPalette(paletteTowardWhite(PANEL_BASE_PALETTE, level, PANEL_PALETTE));
}

// Cache bounded 6/12/14-second stage integrations reused by renderBoxes.
const BOX_PARAMETER_CACHE = [null, new Map(), new Map(), new Map()];

function boxParameters(stage, targetFrame) {
  const cache = BOX_PARAMETER_CACHE[stage];
  const cached = cache.get(targetFrame);
  if (cached) return cached;
  const state = integrateBoxParameters(stage, targetFrame);
  cache.set(targetFrame, state);
  return state;
}

function integrateBoxParameters(stage, targetFrame) {
  let rot = stage === 2 ? 50 : 45;
  let rota = 10;
  let rot2 = 0;
  let vm = stage === 1 ? 50 : 100 * 64;
  let vma = 0;
  let xpos = 320;
  let xposa = 0;
  for (let frame = 0; frame < targetFrame; frame += 1) {
    if (stage === 1) {
      rot += 2;
      vm += vma;
      if (vm < 25) {
        vm -= vma;
        vma = -vma;
      }
      vma -= 1;
    } else {
      rot += truncDiv(rota, 10);
      vm += vma;
      if (vm < 0) {
        vm -= vma;
        vma = -vma;
      }
      vma -= 1;
      rota += 1;
      if (stage === 3) rot2 += 17;
    }
  }
  if (stage === 3 && targetFrame >= 648) {
    for (let frame = 648; frame <= targetFrame; frame += 1) {
      xpos -= truncDiv(xposa, 4);
      if (xpos < 0) xpos = 0;
      else xposa += 1;
    }
  }
  return Object.freeze({ rot, rota, rot2, vm, vma, xpos });
}

// POLYCLIP.ASM clips each original edge, Y then X, dropping edges wholly beyond
// one boundary. Unlike Sutherland-Hodgman, it adds no border run and clips the
// second endpoint against the already-clipped first. The shifted intersections
// materially change XOR-parity wedges, so preserve the literal algorithm.
const WMINX = 0;
const WMAXX = 319;
const WMINY = 0;
const WMAXY = 199;
// clipanypoly walks 4-gons, so the Y stage emits at most 8 points and the X
// stage at most 16. One edge at a time lives in CLIP_EDGE as (x1,y1,x2,y2).
const CLIP_EDGE = new Int32Array(4);
const CLIP_STAGE = new Int32Array(8 * 2);
const CLIP_OUTPUT = new Int32Array(16 * 2);
// edx starts as 80008000h in both dedup loops: an (x,y) pair no point reaches.
const CLIP_SENTINEL = -32_768;

// clipmacro, POLYCLIP.ASM:195-215. Slide (w1,v1) onto the boundary along the
// line towards (w2,v2); idiv truncates the interpolation toward zero, and a
// zero denominator leaves v1 alone while still snapping w1.
function clipTo(v1, v2, w1, w2, boundary) {
  if (w2 === w1) return v1;
  return v1 + truncDiv((v2 - v1) * (boundary - w1), w2 - w1);
}

/** cliplinex, POLYCLIP.ASM:216-244. True when the edge is rejected outright. */
function clipEdgeX(edge) {
  let first = 0;
  let second = 0;
  if (edge[0] < WMINX) first |= 1;
  if (edge[0] > WMAXX) first |= 2;
  if (edge[2] < WMINX) second |= 1;
  if (edge[2] > WMAXX) second |= 2;
  if (first & second) return true;
  if (first & 1) {
    edge[1] = clipTo(edge[1], edge[3], edge[0], edge[2], WMINX);
    edge[0] = WMINX;
  }
  if (first & 2) {
    edge[1] = clipTo(edge[1], edge[3], edge[0], edge[2], WMAXX);
    edge[0] = WMAXX;
  }
  if (second & 1) {
    edge[3] = clipTo(edge[3], edge[1], edge[2], edge[0], WMINX);
    edge[2] = WMINX;
  }
  if (second & 2) {
    edge[3] = clipTo(edge[3], edge[1], edge[2], edge[0], WMAXX);
    edge[2] = WMAXX;
  }
  return false;
}

/** clipliney, POLYCLIP.ASM:245-272. True when the edge is rejected outright. */
function clipEdgeY(edge) {
  let first = 0;
  let second = 0;
  if (edge[1] < WMINY) first |= 4;
  if (edge[1] > WMAXY) first |= 8;
  if (edge[3] < WMINY) second |= 4;
  if (edge[3] > WMAXY) second |= 8;
  if (first & second) return true;
  if (first & 4) {
    edge[0] = clipTo(edge[0], edge[2], edge[1], edge[3], WMINY);
    edge[1] = WMINY;
  }
  if (first & 8) {
    edge[0] = clipTo(edge[0], edge[2], edge[1], edge[3], WMAXY);
    edge[1] = WMAXY;
  }
  if (second & 4) {
    edge[2] = clipTo(edge[2], edge[0], edge[3], edge[1], WMINY);
    edge[3] = WMINY;
  }
  if (second & 8) {
    edge[2] = clipTo(edge[2], edge[0], edge[3], edge[1], WMAXY);
    edge[3] = WMAXY;
  }
  return false;
}

// POLYCLIP.ASM:63-116 and :128-181: clip every edge of the ring that starts on
// the last point, keep each surviving endpoint that differs from the one
// appended before it, and drop a trailing point equal to the first.
function clipEdgePass(source, count, target, clipEdge) {
  let written = 0;
  let previousX = CLIP_SENTINEL;
  let previousY = CLIP_SENTINEL;
  for (let index = 0; index < count; index += 1) {
    const start = (index === 0 ? count : index) - 1;
    CLIP_EDGE[0] = source[start * 2];
    CLIP_EDGE[1] = source[start * 2 + 1];
    CLIP_EDGE[2] = source[index * 2];
    CLIP_EDGE[3] = source[index * 2 + 1];
    if (clipEdge(CLIP_EDGE)) continue;
    for (let end = 0; end < 4; end += 2) {
      const x = CLIP_EDGE[end];
      const y = CLIP_EDGE[end + 1];
      if (x === previousX && y === previousY) continue;
      target[written * 2] = x;
      target[written * 2 + 1] = y;
      written += 1;
      previousX = x;
      previousY = y;
    }
  }
  if (written && target[0] === previousX && target[1] === previousY) written -= 1;
  return written;
}

/** clipanypoly's polygon path, POLYCLIP.ASM:63-183. Returns the side count. */
function clipPolygon(source, count, target) {
  const yCount = clipEdgePass(source, count, CLIP_STAGE, clipEdgeY);
  if (yCount === 0) return 0;
  if (yCount <= 2) {
    // cap2r, POLYCLIP.ASM:118-126: reclip the remnant as a line. A single
    // surviving point remains degenerate; authored polygons never take it.
    const last = yCount - 1;
    CLIP_EDGE[0] = CLIP_STAGE[0];
    CLIP_EDGE[1] = CLIP_STAGE[1];
    CLIP_EDGE[2] = CLIP_STAGE[last * 2];
    CLIP_EDGE[3] = CLIP_STAGE[last * 2 + 1];
    if (clipEdgeY(CLIP_EDGE) || clipEdgeX(CLIP_EDGE)) return 0;
    target[0] = CLIP_EDGE[0];
    target[1] = CLIP_EDGE[1];
    target[2] = CLIP_EDGE[2];
    target[3] = CLIP_EDGE[3];
    return CLIP_EDGE[0] === CLIP_EDGE[2] && CLIP_EDGE[1] === CLIP_EDGE[3] ? 1 : 2;
  }
  return clipEdgePass(CLIP_STAGE, yCount, target, clipEdgeX);
}

function xorYMajorLine(screen, x0, y0, x1, y1, mask) {
  if (y0 === y1) return;
  if (y0 > y1) {
    [x0, x1] = [x1, x0];
    [y0, y1] = [y1, y0];
  }
  const rows = y1 - y0;
  const direction = x1 < x0 ? -1 : 1;
  const columns = Math.abs(x1 - x0);
  let error = -floorDiv(rows, 2);
  let x = x0;
  for (let y = y0; y < y1; y += 1) {
    if (x >= 0 && x < WIDTH && y >= 0 && y < HEIGHT) screen.pixels[y * WIDTH + x] ^= mask;
    error += columns;
    while (error >= 0) {
      x += direction;
      error -= rows;
    }
  }
}

// _asmbox, KOEA.ASM:391-413: draw every side, then close the ring. A two-point
// result draws the same segment in both directions and so XORs itself away,
// exactly as drawline's endpoint normalisation makes it in the original.
function xorPolygon(screen, points, count, mask) {
  const sides = clipPolygon(points, count, CLIP_OUTPUT);
  if (sides < 2) return;
  for (let index = 0; index < sides; index += 1) {
    const next = index + 1 === sides ? 0 : index + 1;
    xorYMajorLine(
      screen,
      CLIP_OUTPUT[index * 2], CLIP_OUTPUT[index * 2 + 1],
      CLIP_OUTPUT[next * 2], CLIP_OUTPUT[next * 2 + 1],
      mask,
    );
  }
}

const BOX_POLYGON = new Int32Array(4 * 2);

function drawBoxPlane(screen, stage, frame, mask) {
  const state = boxParameters(stage, frame);
  const rot = state.rot & 1023;
  const hx = truncDiv(sin1024(rot) * 16 * 6, 5);
  const hy = sin1024(rot + 256) * 16;
  let vx = truncDiv(sin1024(rot + 256) * 6, 5);
  let vy = sin1024(rot + 512);
  if (stage === 1) {
    vx = truncDiv(vx * state.vm, 100);
    vy = truncDiv(vy * state.vm, 100);
  } else {
    const scale = truncDiv(state.vm, 64);
    vx = truncDiv(vx * scale, 100);
    vy = truncDiv(vy * scale, 100);
  }
  let wx = 160;
  let wy = 100;
  if (stage === 3) {
    if (state.rot2 < 32) {
      wx = truncDiv(sin1024(state.rot2) * state.rot2, 8) + 160;
      wy = truncDiv(sin1024(state.rot2 + 256) * state.rot2, 8) + 100;
    } else {
      wx = truncDiv(sin1024(state.rot2), 4) + 160;
      wy = truncDiv(sin1024(state.rot2 + 256), 4) + 100;
    }
  }
  // CRTC scrolling follows rasterization; clipping uses the original page coordinates.
  for (let c = -10; c < 11; c += 2) {
    const cx = vx * c * 2;
    const cy = vy * c * 2;
    BOX_POLYGON[0] = truncDiv(-hx - vx + cx, 16) + wx;
    BOX_POLYGON[1] = truncDiv(-hy - vy + cy, 16) + wy;
    BOX_POLYGON[2] = truncDiv(-hx + vx + cx, 16) + wx;
    BOX_POLYGON[3] = truncDiv(-hy + vy + cy, 16) + wy;
    BOX_POLYGON[4] = truncDiv(hx + vx + cx, 16) + wx;
    BOX_POLYGON[5] = truncDiv(hy + vy + cy, 16) + wy;
    BOX_POLYGON[6] = truncDiv(hx - vx + cx, 16) + wx;
    BOX_POLYGON[7] = truncDiv(hy - vy + cy, 16) + wy;
    xorPolygon(screen, BOX_POLYGON, 4, mask);
  }
}

function fillBoxEdgePlanes(screen) {
  // asmbox writes one XOR edge bit per crossed scanline into the 1-bpp
  // scratch buffer. blit16 (KOEA.ASM:116-141) then carries the parity across
  // every row before copying the selected bitplane to VGA. Keeping the four
  // reconstructed page-history planes in one indexed byte makes the same
  // operation a prefix XOR over their combined edge masks.
  for (let y = 0; y < HEIGHT; y += 1) {
    const row = y * WIDTH;
    let parity = 0;
    for (let x = 0; x < WIDTH; x += 1) {
      const offset = row + x;
      parity ^= screen.pixels[offset];
      screen.pixels[offset] = parity;
    }
  }
}

function renderBoxes(screen, stage, age, frame, scrollShift = null) {
  screen.clear(0);
  const current = boxParameters(stage, age);
  const shift = scrollShift ?? (stage === 3 ? 320 - current.xpos : 0);
  if (stage === 2) {
    // doit2 resets plv/pl but neither clears VGA nor resets the global vram
    // pointer. doit1 leaves that pointer on page 4: stage-2 age 0 writes page
    // 4 while displaying the untouched page 0, then ages 1.. follow plv.
    // Reconstruct each displayed page plane from its most recent real write.
    const page = age & 7;
    const stage1LastAge = 70 * 6 - 1;
    for (let plane = 0; plane < 4; plane += 1) {
      let stage2Age = -1;
      for (let cycle = plane; ; cycle += 4) {
        const candidate = page + cycle * 8;
        if (candidate > age) break;
        if (candidate !== 0) stage2Age = candidate; // age 0 writes page 4.
      }
      if (page === 4 && plane === 0 && age >= 0) stage2Age = Math.max(stage2Age, 0);
      if (stage2Age >= 0) {
        drawBoxPlane(screen, 2, stage2Age, 1 << plane);
        continue;
      }
      const maximumCycle = floorDiv(stage1LastAge - page, 8);
      const stage1Cycle = maximumCycle - positiveModulo(maximumCycle - plane, 4);
      if (stage1Cycle >= 0) {
        drawBoxPlane(screen, 1, page + stage1Cycle * 8, 1 << plane);
      }
    }
  } else {
    // doit1 steps plv by one (KOE.C:390), so its eight pages give a page cycle
    // of 8 and pl advances once per cycle: the visible page carries the writes
    // from ages n, n-8, n-16 and n-24. doit3 steps plv by TWO (KOE.C:578),
    // because its 80-byte rows make every page 16,000 bytes wide, so it only
    // ever uses pages 0,2,4,6 - a page cycle of 4, pl advancing every fourth
    // iteration and a trail spanning ages n, n-4, n-8 and n-12.
    const cycle = stage === 3 ? 4 : 8;
    const trail = cycle * 4;
    for (let history = age; history >= 0 && history > age - trail; history -= cycle) {
      const plane = floorDiv(history, cycle) & 3;
      drawBoxPlane(screen, stage, history, 1 << plane);
    }
  }
  fillBoxEdgePlanes(screen);
  // asmdoit2 writes the clipped 320-pixel page into the right half of a
  // 640-pixel VGA row. Moving the display origin exposes the black left half;
  // translating vertices before clipping would change the edge parity.
  if (shift > 0) {
    for (let y = 0; y < HEIGHT; y += 1) {
      const row = y * WIDTH;
      screen.pixels.copyWithin(row + shift, row, row + WIDTH - shift);
      screen.pixels.fill(0, row, row + shift);
    }
  }
  screen.setPalette(BOX_PALETTES[latestBoxPaletteBank(frame)]);
}

function trollRevealPosition(age) {
  let position = 0;
  let acceleration = 0;
  for (let frame = 0; frame <= age && position < 320; frame += 1) {
    position += truncDiv(acceleration, 4);
    if (position > 320) position = 320;
    else acceleration += 1;
  }
  return position;
}

function trollRippleState(age) {
  let ripple = 0;
  let divisor = 8;
  let position = 320;
  for (let frame = 0; frame <= age; frame += 1) {
    divisor = divisor > 1023 ? 1024 : truncDiv(divisor * 5, 4);
    position = 320 + truncDiv(sin1024(ripple), divisor);
    ripple += divisor + 100;
  }
  return { position, palette: Math.min(15, age) };
}

// inittwk produces 400 unchained scanlines with a 640-pixel virtual pitch
// (KOEA.ASM:962-1006; KOE.C:591-596). lineblit writes all 400 decoded rows at
// virtual columns 320..639 (KOE.C:617-620; KOEA.ASM:1008-1038), and xpos is the
// reveal window's left edge. Adjacent row pairs genuinely differ, so the
// presentation raster remains 320x400; render() publishes its even rows to the
// shared 320x200 logical page.
function blitTroll(pixels, height, troll, position) {
  pixels.fill(0);
  const scroll = Math.trunc(position);
  const first = Math.max(0, WIDTH - scroll);
  const last = Math.min(WIDTH, 2 * WIDTH - scroll);
  if (last <= first) return;
  const rowStep = truncDiv(VIRTUAL_HEIGHT, height);
  const sourceX = first + scroll - WIDTH;
  for (let y = 0; y < height; y += 1) {
    const source = y * rowStep * WIDTH + sourceX;
    pixels.set(troll.pixels.subarray(source, source + last - first), y * WIDTH + first);
  }
}

function renderTroll(screen, troll, position, palette) {
  blitTroll(screen.pixels, HEIGHT, troll, position);
  screen.setPalette(palette);
}

// KOE.C:623-633 builds all sixteen palfade banks once, before the reveal.
function trollFadePalette(base, index) {
  const addition = 45 - index * 3;
  const output = new Uint8Array(PALETTE_BYTES);
  for (let component = 0; component < PALETTE_BYTES; component += 1) {
    output[component] = Math.min(63, base[component] + addition);
  }
  return output;
}

// Nothing writes this buffer; the pre-reveal retraces present a cleared 400-row
// page because inittwk zeroes the whole segment (KOEA.ASM:991-999).
const TROLL_BLACK_PAGE = new Uint8Array(WIDTH * VIRTUAL_HEIGHT);

function drawInherited(effect, screen) {
  effect.renderInherited(screen);
}

function drawResetBlack(effect, screen) {
  effect.renderInherited(screen);
  screen.setPalette(BLACK_PALETTE);
}

function drawKoebInit(effect, screen) {
  renderKOEB(screen, effect.circles, 0);
}

function drawKoeb(effect, screen, frame, timing) {
  const earlyFrame = frame - timing.koebTimelineOffset;
  renderKOEB(
    screen, effect.circles, Math.min(KOEB_UPDATE_FRAMES, earlyFrame - KOEB_START_FRAME + 1),
  );
}

function drawKoea(effect, screen, frame, timing) {
  renderKOEA(screen, effect.circles, KOEA_START_FRAME + frame - timing.koeaStartFrame);
}

const INTERFERENCE_FLASH_LEVELS = Object.freeze([32, 64, 192]);

function drawInterferenceFlash(effect, screen, frame, timing) {
  const flashStart = timing.panelModeFrame - 3;
  drawKoea(effect, screen, flashStart - 1, timing);
  screen.setPalette(paletteTowardWhite(
    screen.palette, INTERFERENCE_FLASH_LEVELS[frame - flashStart], FLASH_PALETTE,
  ));
}

function drawPanelMode(effect, screen) {
  renderPanelMode(screen);
}

function drawPanels(effect, screen, frame) {
  renderPanels(screen, frame);
}

// doit2 and doit3 each open with a bare waitborder() (KOE.C:407, KOE.C:469)
// before their own first page, so the outgoing phase's last page is displayed
// for one extra retrace.
function drawBoxes1(effect, screen, frame) {
  const age = technoBoxAgeAt(Math.min(frame, TECHNO_BOX2_START_FRAME - 2), 1, effect.pacing);
  renderBoxes(screen, 1, age, frame);
}

function drawBoxes2(effect, screen, frame) {
  const age = technoBoxAgeAt(Math.min(frame, TECHNO_BOX3_START_FRAME - 2), 2, effect.pacing);
  renderBoxes(screen, 2, age, frame);
}

function drawBoxes3(effect, screen, frame) {
  renderBoxes(screen, 3, technoBoxAgeAt(frame, 3, effect.pacing), frame);
}

function drawTrollLoadBlack(effect, screen) {
  screen.clear(0);
  screen.setPalette(BLACK_PALETTE);
}

function drawTrollWait(effect, screen) {
  screen.clear(0);
  screen.setPalette(effect.trollPalette);
}

function drawTrollReveal(effect, screen, frame, timing) {
  const position = trollRevealPosition(frame - timing.trollStartFrame);
  renderTroll(screen, effect.troll, position, effect.trollPalette);
}

function drawTrollRipple(effect, screen, frame, timing) {
  const state = trollRippleState(frame - timing.trollStartFrame - TROLL_REVEAL_FRAMES);
  renderTroll(screen, effect.troll, state.position, effect.trollFades[state.palette]);
}

function drawTrollHold(effect, screen) {
  renderTroll(screen, effect.troll, 320, effect.trollPalette);
}

function presentBlack() {
  return TROLL_BLACK_PAGE;
}

function presentTrollReveal(effect, frame, timing) {
  const position = trollRevealPosition(frame - timing.trollStartFrame);
  blitTroll(effect.physicalPage, VIRTUAL_HEIGHT, effect.troll, position);
  return effect.physicalPage;
}

function presentTrollRipple(effect, frame, timing) {
  const state = trollRippleState(frame - timing.trollStartFrame - TROLL_REVEAL_FRAMES);
  blitTroll(effect.physicalPage, VIRTUAL_HEIGHT, effect.troll, state.position);
  return effect.physicalPage;
}

function presentTrollHold(effect) {
  blitTroll(effect.physicalPage, VIRTUAL_HEIGHT, effect.troll, 320);
  return effect.physicalPage;
}

// One ordered table maps phases to pages. `present` begins after inittwk selects
// the 400-scanline mode.
function buildPhaseLadder(timing) {
  const early = timing.koebTimelineOffset;
  const revealFrame = timing.trollStartFrame;
  const rippleFrame = revealFrame + TROLL_REVEAL_FRAMES;
  const holdFrame = rippleFrame + TROLL_RIPPLE_FRAMES;
  return Object.freeze([
    { frame: 0, phase: 'inherited-tunnel', draw: drawInherited },
    { frame: early + RESET_BLACK_FRAME, phase: 'reset-black', draw: drawResetBlack },
    { frame: early + KOEB_INIT_FRAME, phase: 'koeb-init', draw: drawKoebInit },
    { frame: early + KOEB_START_FRAME, phase: 'koeb-interference', draw: drawKoeb },
    { frame: timing.koeaStartFrame, phase: 'koea-interference', draw: drawKoea },
    {
      frame: timing.panelModeFrame - 3,
      phase: 'interference-flash',
      draw: drawInterferenceFlash,
    },
    { frame: timing.panelModeFrame, phase: 'panel-wait', draw: drawPanelMode },
    { frame: TECHNO_PANEL_CUES[0].startFrame, phase: 'panels', draw: drawPanels },
    { frame: TECHNO_BOX1_START_FRAME, phase: 'boxes-1', draw: drawBoxes1 },
    { frame: TECHNO_BOX2_START_FRAME, phase: 'boxes-2', draw: drawBoxes2 },
    { frame: TECHNO_BOX3_START_FRAME, phase: 'boxes-3', draw: drawBoxes3 },
    {
      frame: timing.box3ExitFrame,
      phase: 'troll-load-black',
      draw: drawTrollLoadBlack,
      present: presentBlack,
    },
    {
      frame: timing.box3ExitFrame + 3,
      phase: 'troll-wait',
      draw: drawTrollWait,
      present: presentBlack,
    },
    {
      frame: revealFrame, phase: 'troll-reveal', draw: drawTrollReveal, present: presentTrollReveal,
    },
    {
      frame: rippleFrame, phase: 'troll-ripple', draw: drawTrollRipple, present: presentTrollRipple,
    },
    {
      frame: holdFrame, phase: 'troll-hold', draw: drawTrollHold, present: presentTrollHold,
    },
    // Holding the last hardware page past the cue keeps the handoff to
    // PANICEND.EXE seam-free, and answers callers sampling just beyond it.
    {
      frame: TECHNO_DURATION_FRAMES,
      phase: 'handoff-hold',
      draw: drawTrollHold,
      present: presentTrollHold,
    },
  ].map(Object.freeze));
}

/**
 * Exact binary constructor inputs:
 *   circle: data/TECHNO/_CIRCLE.OBK
 *   circle2: data/TECHNO/_CIRCLE2.OBK
 *   troll: data/TECHNO/TROLL.UP
 */
export class TechnoEffect {
  constructor({
    circle, circle2, troll, inherited = null, successor = null, pacing = 'ideal',
    normal486Scanout = false,
  } = {}) {
    if (!circle || !circle2 || !troll) {
      throw new Error('TechnoEffect requires circle, circle2 and troll assets');
    }
    this.circles = decodeTechnoCircles(circle, circle2);
    this.troll = decodeTechnoTroll(troll);
    this.inherited = inherited ?? new TunnelEffect();
    this.successor = successor;
    this.pacing = getPacingProfile(pacing);
    this.normal486Scanout = normal486Scanout && this.pacing.id === '486dx33';
    this.timing = technoTiming(this.pacing);
    this.ladder = technoPhaseLadder(this.pacing);
    // Cache KOE.C:616,623-636's base palette and sixteen palfade banks.
    this.trollPalette = linkedTrollPalette(this.troll.palette6);
    this.trollFades = Object.freeze(Array.from({ length: 16 }, (_, index) => (
      linkedTrollPalette(trollFadePalette(this.troll.palette6, index))
    )));
    this.physicalPage = new Uint8Array(WIDTH * VIRTUAL_HEIGHT);
  }

  // The successor's authored lead-in owns the final retraces, excluding both
  // the logical page and presentation raster.
  successorLeadRetrace(localTime) {
    // Wired successors declare preHandoffRetraces; falsy also covers absence.
    const leadRetraces = this.successor?.preHandoffRetraces;
    if (!leadRetraces) return -1;
    const leadStart = TECHNO_DURATION - leadRetraces / TECHNO_FRAME_RATE;
    if (localTime < leadStart || localTime >= TECHNO_DURATION) return -1;
    return Math.min(
      leadRetraces - 1,
      Math.max(0, Math.floor((localTime - leadStart) * TECHNO_FRAME_RATE + 1e-7)),
    );
  }

  renderSuccessorLead(screen, localTime) {
    const authoredRetrace = this.successorLeadRetrace(localTime);
    if (authoredRetrace < 0) return false;
    if (typeof this.successor.renderAuthoredRetrace !== 'function') {
      throw new TypeError('TechnoEffect successor must provide renderAuthoredRetrace()');
    }
    this.successor.renderAuthoredRetrace(screen, authoredRetrace);
    return true;
  }

  renderInherited(screen) {
    if (!this.inherited || (typeof this.inherited.renderFinal !== 'function'
        && typeof this.inherited.render !== 'function')) {
      throw new TypeError('TechnoEffect inherited renderer must provide render() or renderFinal()');
    }
    if (typeof this.inherited.renderFinal === 'function') {
      // Calibrated TUN10 runs finish on different wall retraces. Ask the
      // shared renderer for its actual final source page instead of seeking a
      // paced instance back to the ideal-only 1062-retrace endpoint.
      this.inherited.renderFinal(screen);
      return;
    }
    // TUN10 is already clamped; injected renderers may require an explicit tick.
    this.inherited.render(screen, TUNNEL_FIXED_WAIT_RETRACES / TECHNO_FRAME_RATE);
  }

  render(screen, localTime) {
    if (!screen || screen.width !== WIDTH || screen.height !== HEIGHT
        || !(screen.pixels instanceof Uint8Array) || typeof screen.setPalette !== 'function') {
      throw new TypeError('TechnoEffect requires a 320x200 indexed framebuffer');
    }
    if (this.renderSuccessorLead(screen, Number(localTime) || 0)) return;
    const frame = technoLocalFrame(localTime);
    technoPhaseEntry(this.ladder, frame).draw(this, screen, frame, this.timing);
  }

  presentationFrame(localTime, state = {}) {
    if (this.normal486Scanout) {
      const timing = state.processLocalMs === undefined
        ? technoNormal486StateAtFrame(technoLocalFrame(localTime))
        : technoNormal486StateAt(state.processLocalMs);
      this.normalScreen ??= new IndexedFramebuffer();
      const physical = renderNormalScanout(this, this.normalScreen, timing);
      const pixels = physical ?? this.normalScreen.pixels;
      if (this.normalRgb6?.length !== pixels.length * 3) {
        this.normalRgb6 = new Uint8Array(pixels.length * 3);
      }
      for (let i = 0; i < pixels.length; i += 1) {
        for (let channel = 0; channel < 3; channel += 1) {
          this.normalRgb6[i * 3 + channel] = this.normalScreen.palette[pixels[i] * 3 + channel] >> 2;
        }
      }
      return { pixels, width: WIDTH, height: physical ? VIRTUAL_HEIGHT : HEIGHT,
        resolvedRgb6: this.normalRgb6 };
    }
    const time = Number(localTime) || 0;
    if (this.successorLeadRetrace(time) >= 0) return null;
    const frame = technoLocalFrame(time);
    const entry = technoPhaseEntry(this.ladder, frame);
    if (!entry.present) return null;
    return Object.freeze({
      pixels: entry.present(this, frame, this.timing),
      width: WIDTH,
      height: VIRTUAL_HEIGHT,
    });
  }
}

// Normal-route guest waits and VGA latches determine these states. Completed
// render() output remains independent of the physical presentation raster.
function renderNormalScanout(effect, screen, state) {
  switch (state.kind) {
    case 'inherited': effect.renderInherited(screen); break;
    case 'black': screen.clear(0); screen.setPalette(BLACK_PALETTE); break;
    case 'koeb': renderKOEB(screen, effect.circles, state.age); break;
    case 'koea':
      renderKOEA(screen, effect.circles, KOEA_START_FRAME + state.age);
      // patdir starts at zero and waits for the first observed row 0/4.
      screen.setPalette(koeaPalette(KOEA_START_FRAME + state.palette));
      break;
    case 'flash': {
      const step = state.age;
      if (step <= 3) {
        renderFinalKoeaScanout(effect, screen, state);
        screen.setPalette(paletteTowardWhite(
          koeaPalette(KOEA_START_FRAME + state.palette), INTERFERENCE_FLASH_LEVELS[step - 1],
        ));
      } else if (step === 4) {
        renderPanelMode(screen);
      } else {
        const panel = Math.min(3, Math.floor((step - 5) / 25));
        const age = (step - 5) % 25;
        const cue = TECHNO_PANEL_CUES[panel];
        renderPanels(screen, age <= 20 ? cue.startFrame + age : cue.fadeFrame + age - 21);
        if (age < 20) {
          // The next triangular clear precedes flash()'s wait; its palette
          // upload follows that wait, leaving drawing one iteration ahead.
          const palette = screen.palette.slice();
          renderPanels(screen, cue.startFrame + age + 1);
          screen.setPalette(palette);
        }
      }
      break;
    }
    case 'boxes1': case 'boxes2': case 'boxes3': {
      let stage = Number(state.kind.slice(-1));
      let age = state.cut ? 0 : state.age;
      if (age < 0) {
        if (stage === 2) { stage = 1; age = 419; }
        else { screen.clear(0); screen.setPalette(BOX_PALETTES[state.palette]); break; }
      }
      const shift = stage === 3 ? 320 - ((state.start & 255) * 8 + state.latchedPan) : 0;
      renderBoxes(screen, stage, age, 0, shift);
      if (state.cut) screen.pixels.fill(0, 0, state.cut * WIDTH);
      if (state.blankFrom !== undefined) {
        // INT10 clears VRAM after the first interval. The mode switch then
        // aborts this DOSBox scanout; its untouched tail is the prior frame.
        screen.pixels.fill(0, state.blankFrom * WIDTH, state.reuseFrom * WIDTH);
        effect.previousNormalScreen ??= new IndexedFramebuffer();
        renderNormalScanout(effect, effect.previousNormalScreen, state.previous);
        screen.pixels.set(effect.previousNormalScreen.pixels.subarray(state.reuseFrom * WIDTH),
          state.reuseFrom * WIDTH);
      }
      screen.setPalette(BOX_PALETTES[state.palette]);
      break;
    }
    case 'troll': {
      const palette = state.age < 4 ? BLACK_PALETTE
        : state.age >= 58 && state.age < 107 ? effect.trollFades[Math.min(15, state.age - 58)]
          : effect.trollPalette;
      screen.setPalette(palette);
      const position = state.start * 4 + state.pan;
      blitTroll(screen.pixels, HEIGHT, effect.troll, position);
      blitTroll(effect.physicalPage, VIRTUAL_HEIGHT, effect.troll, position);
      return effect.physicalPage;
    }
    default: throw new Error(`Unknown traced TECHNO phase ${state.kind}`);
  }
  return null;
}

function renderFinalKoeaScanout(effect, screen, state) {
  if (!effect.finalKoeaPlane) {
    const overlay = new Uint8Array(VIRTUAL_WIDTH * VIRTUAL_HEIGHT);
    // The final page latch moves the view once more after the last overlay
    // copy. Replaying writes preserves the old rows newly exposed by that move.
    for (let age = 0; age < TECHNO_NORMAL_486_PROVENANCE.counts.koea; age += 1) {
      const scrnx = age ? 160 + floorDiv(sin1024(age * 5), 4) : 0;
      const scrny = age ? 100 + floorDiv(sin1024(age * 5 + 256), 4) : 0;
      const overx = age ? 160 + floorDiv(sin1024(211 + age * 7), 4) : 0;
      const overy = age ? 100 + floorDiv(sin1024(211 + age * 7 + 256), 4) : 0;
      const power = age < 366 ? 0 : Math.min(15, floorDiv(age - 350, 16));
      for (let y = 0; y < HEIGHT; y += 1) {
        const wave = floorDiv(sin1024((age + 1) * 7 + (y + 1) * 9), 8) & 255;
        const displacement = powerValue(power, wave);
        const target = (scrny + y) * VIRTUAL_WIDTH + (scrnx & ~7);
        const from = (overy + y) * VIRTUAL_WIDTH + overx + displacement - (scrnx & 7) - 7;
        for (let x = 0; x < 352; x += 1) {
          // The pre-shifted bitmap's initial seven-bit prefix is zero.
          overlay[target + x] = from + x < 0 ? 0 : effect.circles.overlay[from + x];
        }
      }
    }
    effect.finalKoeaPlane = overlay;
  }
  const y0 = Math.floor(state.start / 80);
  const x0 = (state.start % 80) * 8 + state.pan;
  for (let y = 0; y < HEIGHT; y += 1) {
    for (let x = 0; x < WIDTH; x += 1) {
      const offset = (y + y0) * VIRTUAL_WIDTH + x + x0;
      screen.pixels[y * WIDTH + x] = effect.circles.base[offset] | effect.finalKoeaPlane[offset];
    }
  }
}
