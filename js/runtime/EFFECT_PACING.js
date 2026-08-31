// Completed-page schedules for DOS loops that miss 70 Hz retraces. They never
// rescale tracker time; they select the visible page and any wait-aware state.

import { getPacingProfile } from './PACING.js';

// DOSBox-X captures with ET4000 VGA and Gravis UltraSound.
// 486: cputype=486, fixed 12019 cycles (the documented 486DX/33 proxy).
// 386: cputype=386, fixed 6075 cycles (a representative, non-authored proxy).
// Capture rate: 2190197 / 31250 = 70.086304 frames/s. Capture timestamps were
// fitted to Purple Motion tracker time with slope 0.998851. Manifest hashes
// bind the compact tables to their source events.
export const EFFECT_PACING_PROVENANCE = Object.freeze({
  captureRate: Object.freeze({ numerator: 2_190_197, denominator: 31_250 }),
  trackerFitSlope: 0.998851,
  '486dx33': Object.freeze({
    eventManifestSha256: 'b77a97946ef17838978a8c4a7092ffe342dad07e351d3589d2407cbd2368d228',
    trackerFitInterceptSeconds: 110.2314480952381,
  }),
  '386dx33': Object.freeze({
    eventManifestSha256: '930517963dc6ad697bdcb60f4cfbe98b6198402d0ee076fed55c87d692255169',
    trackerFitInterceptSeconds: 110.743353,
  }),
});

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function decodeBase64(source) {
  const bytes = [];
  let accumulator = 0;
  let bitCount = 0;
  for (const character of source) {
    if (character === '=') break;
    const value = BASE64_ALPHABET.indexOf(character);
    if (value < 0) throw new Error('invalid effect pacing calibration base64');
    accumulator = (accumulator << 6) | value;
    bitCount += 6;
    if (bitCount >= 8) {
      bitCount -= 8;
      bytes.push((accumulator >>> bitCount) & 255);
      accumulator &= (1 << bitCount) - 1;
    }
  }
  return bytes;
}

function readVarints(source) {
  const bytes = decodeBase64(source);
  const values = [];
  let value = 0;
  let shift = 0;
  for (const byte of bytes) {
    value += (byte & 127) * 2 ** shift;
    if (byte & 128) {
      shift += 7;
      if (shift > 42) throw new Error('effect pacing varint exceeds safe range');
    } else {
      values.push(value);
      value = 0;
      shift = 0;
    }
  }
  if (shift) throw new Error('truncated effect pacing varint');
  return values;
}

function decodeTicks(source, expectedCount, expectedLast, label) {
  const deltas = readVarints(source);
  const ticks = [];
  let tick = 0;
  for (const delta of deltas) {
    tick += delta;
    ticks.push(tick);
  }
  if (ticks.length !== expectedCount || (ticks.length && ticks.at(-1) !== expectedLast)) {
    throw new Error(`invalid ${label} effect pacing calibration`);
  }
  return Object.freeze(ticks);
}

function decodeSpans(source, expectedCount, expectedLast, expectedExtras, label) {
  const values = readVarints(source);
  if (values.length !== expectedCount * 2) {
    throw new Error(`invalid ${label} effect pacing calibration length`);
  }
  const spans = [];
  let tick = 0;
  let extras = 0;
  for (let index = 0; index < values.length; index += 2) {
    tick += values[index];
    const length = values[index + 1];
    if (length < 2) throw new Error(`invalid ${label} effect pacing hold`);
    spans.push(Object.freeze([tick, length]));
    extras += length - 1;
  }
  if (tick !== expectedLast || extras !== expectedExtras) {
    throw new Error(`invalid ${label} effect pacing calibration endpoint`);
  }
  return Object.freeze(spans);
}

// GLENZ MAIN.C advances vector state by dis_waitb()'s elapsed retraces, then
// draws once. These spans describe repeated completed pages.
const GLENZ_486_HOLDS = decodeSpans(
  'qhICAgICAg==', 3, 2350, 3, 'GLENZ 486DX-33',
);
const GLENZ_386_HOLDS = decodeSpans(
  '9QkCAwIDAgMCAwIDAgMCAwIDAgMCAwIDAgMCAwIEAgQCBAIEAgQCBAIFAgUCBQIFAgUCBQIFAgUCBQIEAgQCBAIEAgQCBAIEAgQCBAIEAgQCBAIEAgQCBAIEAgQCBAIEAgQCBAIEAgQCBAIEAgQCCAIEAgQCGAISAgUCBQIFAgUCBQIFAwUCBQIFAgUCBQMFAgUCBQIFAgUCBQIFAgQCBAIEAgQCBAIEAgQCBAIEAgQCBAIEAgQCBAIEAgQCBAIFAgUCBQIFAgUCBQIFAwUCBQIFAwUCBQIFAgUCBQIFAgUCBQIFAgQCBAIEAgQCBAIEAgQCBAIEAgQCBAIEAgQCBAIEAgUCBQIFAgUCBQIFAgUCCgIFAgUCDwIFAg8CBQIFAgUCBQIFAgUCBQIFAgUCBQIFAgUCBQIFAgUCBQIFAgUCBQIFAgUCBQIFAgUDBQIFAgUCBQIFAwUCCwIJAgUCDwIEAgQCBAIEAgQCBAIEAgQCBAIEAgQCBAIEAgQCBAIEAgQCBAIEAgQCBAIEAgQCBAIEAgQCBAIEAgQCBAIFAwUCBQIFAwUCRQICAwMDBAIDAgMCAwIDAgMCAwIDAiUC',
  223, 2413, 233, 'GLENZ 386DX-33',
);

// VECT.C advances `frames` by frame_count but swaps/draws once per iteration.
// The 486 trace has no holds; the 386 trace has 317 double holds through age
// 1928 of RATA.INC's 1,999 retraces. Retain the full authored tail so longer
// cube spans do not silently become identity-mapped.
const PLZ_386_CUBE_HOLD_TICKS = decodeTicks(
  'FgkIEBAHCw1aiQEjBwcHEAkJBwQFBAUFBAUECAcGBg0LCgUEBAMEAwQDAwQDBAUFBQQEBQQFBAMDAwMDBAMDAwMEAwQEBAMDBAMDAwMDAwMEAwMDAwMDBAMDAwMDAwQDAwMEAwQDAwQDBAQFBQUFBQUFCAoJCAkIBwgHCAcHBwcHBwcHBgcGBwgICAoFBAQEBAMFAwQEBAQEBAQEBAQEBAQEBAQFBQQGBgYHBwsIBwcHCAgKBwUEBQUEBQQEBQQFBQUFBQUGBgUKCQoEBAQEAwQEBAQFBAUEAwQGBQQEBAQEBAQEBAMDBAMDBAMEBQUFBAQEBQYFBQUFBQUEAwMEAwMCAwMDAwQDBAQEBAQEBQQEBQQEBAQDBAQEBAQFBAQDAwMEAwMDBAMEAwQDBAQFBQUFBAUGBQggCAgQEAY7',
  317, 1928, 'PLZ cube 386DX-33',
);

// TECHNO line boxes decrement wall time by waitborder() but update geometry
// once per completed page, so holds create persistent per-phase lag.
const TECHNO_386_BOX_HOLDS = Object.freeze({
  1: decodeTicks('pAsQmgEQEQ8YIQ==', 8, 1719, 'TECHNO box 1 386DX-33'),
  2: decodeTicks(
    'mg8HCAICAgICAgICDgICAgTKAQcCBwIGAgLQAQYFBgXCAQgIBAQEBAIEAwI=',
    40, 2698, 'TECHNO box 2 386DX-33',
  ),
  3: decodeTicks('6BUICRjHAQjNARsF', 9, 3277, 'TECHNO box 3 386DX-33'),
});

const PLZ_386_CUBE_HOLDS = Object.freeze(
  PLZ_386_CUBE_HOLD_TICKS.map((start) => Object.freeze([start, 2])),
);

export const TECHNO_MACHINE_TIMING = Object.freeze({
  '486dx33': Object.freeze({
    koebTimelineOffset: 2,
    koeaStartFrame: 265,
    panelModeFrame: 1247,
    box3ExitFrame: 3391,
    trollStartFrame: 3462,
  }),
  '386dx33': Object.freeze({
    koebTimelineOffset: 14,
    koeaStartFrame: 282,
    panelModeFrame: 1255,
    box3ExitFrame: 3399,
    trollStartFrame: 3462,
  }),
});

function checkedTick(tick, label = 'tick') {
  if (!Number.isSafeInteger(tick) || tick < 0) {
    throw new RangeError(`${label} must be a safe integer >= 0`);
  }
  return tick;
}

function holdsForGlenz(profileId) {
  if (profileId === '486dx33') return GLENZ_486_HOLDS;
  if (profileId === '386dx33') return GLENZ_386_HOLDS;
  return null;
}

function heldTickAt(tick, spans) {
  // A span [s,n] exposes state s on ticks s..s+n-1.
  let low = 0;
  let high = spans.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (spans[middle][0] <= tick) low = middle + 1;
    else high = middle;
  }
  if (!low) return tick;
  const [start, length] = spans[low - 1];
  return tick < start + length ? start : tick;
}

/** Map a tracker-local GLENZ tick to the source timeline frame it displays. */
export function glenzTimelineFrameAt(tick, pacing = 'ideal') {
  checkedTick(tick);
  const profile = getPacingProfile(pacing);
  if (profile.identity) return tick;

  // Frames share GLENZ/MAIN.C:291's dis_setmframe(0) origin, so no offset is
  // needed. MAIN.C:353/:400 use STMIK dis_getmframe(), placing their gates at
  // local retraces 404 and 449/450 rather than retrace-counter values 301 and
  // 334/335. Both profiles are hold-free through these gates.
  return heldTickAt(tick, holdsForGlenz(profile.id));
}

/** Map cube wall age to VECT.C's logical `frames` value on the visible page. */
export function plzCubeFrameAt(age, pacing = 'ideal') {
  checkedTick(age, 'cube age');
  const profile = getPacingProfile(pacing);
  if (profile.id !== '386dx33') return age;
  // Every calibrated cube hold spans exactly two retraces.
  return heldTickAt(age, PLZ_386_CUBE_HOLDS);
}

/** Return the measured phase boundaries for a calibrated TECHNO profile. */
export function technoMachineTiming(pacing = 'ideal') {
  const profile = getPacingProfile(pacing);
  return profile.identity ? null : TECHNO_MACHINE_TIMING[profile.id];
}

/** Geometry/page iteration age inside one TECHNO line-box phase. */
export function technoBoxAgeAt(frame, stage, pacing = 'ideal') {
  checkedTick(frame, 'TECHNO frame');
  if (stage !== 1 && stage !== 2 && stage !== 3) {
    throw new RangeError('TECHNO box stage must be 1, 2 or 3');
  }
  const profile = getPacingProfile(pacing);
  const starts = [0, 1439, 1860, 2701];
  const wallAge = Math.max(0, frame - starts[stage]);
  if (profile.id !== '386dx33') return wallAge;
  const holds = TECHNO_386_BOX_HOLDS[stage];
  let low = 0;
  let high = holds.length;
  // A page is new at hold tick s and repeated at s+1; lag begins after s.
  while (low < high) {
    const middle = (low + high) >> 1;
    if (holds[middle] < frame) low = middle + 1;
    else high = middle;
  }
  return Math.max(0, wallAge - low);
}

export const EFFECT_PACING_COUNTS = Object.freeze({
  glenz: Object.freeze({
    '486dx33': Object.freeze({ holds: 3, heldRetraces: 3 }),
    '386dx33': Object.freeze({ holds: 223, heldRetraces: 233 }),
  }),
  plzCube: Object.freeze({
    '486dx33': Object.freeze({ holds: 0, heldRetraces: 0 }),
    '386dx33': Object.freeze({ holds: 317, heldRetraces: 317 }),
  }),
  technoBoxes: Object.freeze({
    '486dx33': Object.freeze({ holds: 0, heldRetraces: 0 }),
    '386dx33': Object.freeze({ holds: 57, heldRetraces: 57 }),
  }),
});
