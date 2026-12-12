// The precomputed mountain and water scrollers from FOREST/READ2.PAS and
// WATER/DEMO.PAS. The original POS*.DAT / WAT*.DAT mapping streams contain,
// for every source cell, a LE16 count followed by that many LE16 Mode 13h
// destination offsets.

import { asBytes } from '../runtime/ASSETS.js';
import { getPacingProfile } from '../runtime/PACING.js';
import { waterNormal486StateAt } from '../runtime/WATER_PACING.js';
import { forestNormal486StateAt, FOREST_NORMAL_486_PROVENANCE } from '../runtime/FOREST_PACING.js';
import { IndexedFramebuffer } from '../runtime/VGA.js';

const VGA_FRAME_RATE = 70;
const SCREEN_WIDTH = 320;
const SCREEN_HEIGHT = 200;
const SCREEN_SIZE = SCREEN_WIDTH * SCREEN_HEIGHT;
const RIX_PALETTE_OFFSET = 10;
const RIX_PIXEL_OFFSET = 778;

const FOREST_WIDTH = 237;
const FOREST_HEIGHT = 31;
const FOREST_STRIP_WIDTH = 640;
const FOREST_INITIAL_COLUMN = 133;
const FOREST_INITIAL_LEFT = FOREST_WIDTH - FOREST_INITIAL_COLUMN;

const WATER_WIDTH = 158;
const WATER_HEIGHT = 34;
const WATER_SIZE = WATER_WIDTH * WATER_HEIGHT;
const WATER_STRIP_WIDTH = 400;

// Raw Purple Motion positions relative to each process anchor. FOREST's normal
// path enters at strict-positive 42:01; `SECOND 3` enters at 42:00 and supplies
// its 45:53 fade gate explicitly. Its 64-wait base fade precedes scr(0). WATER
// zero is 86:61; the 88:00 gate yields waits at retraces 13 and 14, the latter
// being its first aliased DAC pass. Scroll starts at 89:16 and fade at 91:53.
export const SCROLLER_TIMING = Object.freeze({
  forest: Object.freeze({
    scrollStart: 65 / VGA_FRAME_RATE,
    // The tracker predicate becomes true partway through retrace 1970, but
    // READ2.PAS checks it only after waitr().  Keep the exact audio cue for
    // provenance and start the first DAC write on the following retrace.
    fadeGateAudioFrames: 1241472,
    fadeStart: 1971 / VGA_FRAME_RATE,
  }),
  water: Object.freeze({
    fadeInGateAudioFrames: 7632,
    fadeInStart: 14 / VGA_FRAME_RATE,
    scrollGateAudioFrames: 414672,
    // The raw 89:16 predicate becomes true partway through local retrace 658;
    // the repeat loop's leading waitr returns on integer retrace 659 and then
    // calls scr(0).
    scrollStart: 659 / VGA_FRAME_RATE,
    fadeGateAudioFrames: 1254192,
    // raw 91:53 likewise arrives partway through retrace 1990. The first
    // fadeout setrgb pass happens after waitr returns on retrace 1991.
    fadeStart: 1991 / VGA_FRAME_RATE,
  }),
});

function forestSchedule(profileId, standalone, {
  clearRetrace,
  backgroundClockRetrace,
  firstNonBlackRetrace,
  fullyLitRetrace,
  baseDoneRetrace,
  firstScrollRetrace,
  retracesPerPage,
  fadeGateRetrace,
  firstFadePageRetrace,
  fadeRetracesPerPage = retracesPerPage,
}) {
  return Object.freeze({
    profileId,
    standalone,
    clearRetrace,
    backgroundClockRetrace,
    firstNonBlackRetrace,
    fullyLitRetrace,
    baseDoneRetrace,
    firstScrollRetrace,
    retracesPerPage,
    fadeGateRetrace,
    firstFadePageRetrace,
    fadeRetracesPerPage,
  });
}

const FOREST_IDEAL_START = Object.freeze({
  clearRetrace: 0,
  backgroundClockRetrace: 0,
  firstNonBlackRetrace: 2,
  fullyLitRetrace: 25,
  baseDoneRetrace: 64,
  firstScrollRetrace: 65,
  retracesPerPage: 1,
});

// Tracker-aligned completed-page observations from silent normal-run and
// `SECOND 3` DOSBox-X captures. Mode setup, loading and the music-poll loop
// remain real presentation states; collapsing them would make FOREST appear
// too early even though its soundtrack clock is correct. The 386 capture is
// a representative proxy, while 486dx33 is the calibrated target profile.
export const FOREST_PACING_SCHEDULES = Object.freeze({
  normal: Object.freeze({
    ideal: forestSchedule('ideal', false, {
      ...FOREST_IDEAL_START,
      fadeGateRetrace: 1971,
      firstFadePageRetrace: 1971,
    }),
    '486dx33': forestSchedule('486dx33', false, {
      clearRetrace: 8,
      backgroundClockRetrace: 9,
      firstNonBlackRetrace: 11,
      fullyLitRetrace: 34,
      baseDoneRetrace: 73,
      firstScrollRetrace: 146,
      retracesPerPage: 1,
      fadeGateRetrace: 1942,
      firstFadePageRetrace: 1942,
      fadeRetracesPerPage: 1,
    }),
    '386dx33': forestSchedule('386dx33', false, {
      clearRetrace: 17,
      backgroundClockRetrace: 20,
      firstNonBlackRetrace: 22,
      fullyLitRetrace: 45,
      baseDoneRetrace: 84,
      firstScrollRetrace: 157,
      retracesPerPage: 2,
      fadeGateRetrace: 1943,
      firstFadePageRetrace: 1943,
      // READ2.PAS:205-218 adds 256 setrgb calls and 768 compares to scr(), so a
      // fade page cannot complete faster than the two-retrace steady page.
      fadeRetracesPerPage: 2,
    }),
  }),
  start3: Object.freeze({
    ideal: forestSchedule('ideal', true, {
      ...FOREST_IDEAL_START,
      fadeGateRetrace: 1979,
      firstFadePageRetrace: 1979,
    }),
    '486dx33': forestSchedule('486dx33', true, {
      clearRetrace: 13,
      backgroundClockRetrace: 14,
      firstNonBlackRetrace: 16,
      fullyLitRetrace: 39,
      baseDoneRetrace: 78,
      firstScrollRetrace: 151,
      retracesPerPage: 1,
      // START 3 captures quantize to tick 1954 with +/-1 tracker-tick uncertainty.
      fadeGateRetrace: 1954,
      firstFadePageRetrace: 1954,
      fadeRetracesPerPage: 1,
    }),
    '386dx33': forestSchedule('386dx33', true, {
      clearRetrace: 20,
      backgroundClockRetrace: 23,
      firstNonBlackRetrace: 25,
      fullyLitRetrace: 48,
      baseDoneRetrace: 87,
      firstScrollRetrace: 160,
      retracesPerPage: 2,
      fadeGateRetrace: 1954,
      firstFadePageRetrace: 1954,
      // Same READ2.PAS:205-218 argument as the normal 386 path.
      fadeRetracesPerPage: 2,
    }),
  }),
});

// READ2.PAS presents 64 fade pages and then one duplicate black page before
// returning.  `firstFadePageRetrace` names pass zero, so pass 64 completes at
// this process-local retrace.  TIMELINE uses the result to prevent the serial
// loader from starting LENS before FOREST has returned on a slow profile.
export function forestReturnRetrace(pacing = 'ideal', standalone = false) {
  const profile = getPacingProfile(pacing);
  const schedule = FOREST_PACING_SCHEDULES[standalone ? 'start3' : 'normal'][profile.id];
  return schedule.firstFadePageRetrace + 64 * schedule.fadeRetracesPerPage;
}

// Completed DAC passes recovered from silent DOSBox-X captures by quantizing
// the captured RGB values back to VGA6 and matching only complete palette
// states. Intermediate, partially uploaded DAC frames are intentionally not
// represented: Canvas2D presents the source's completed states atomically.
export const WATER_FADE_IN_PASS_START_TICKS = Object.freeze({
  '486dx33': Object.freeze([
    14, 17, 20, 23, 25, 27, 30, 32, 34, 37, 39, 41, 44, 47, 49, 52,
    55, 57, 60, 62, 64, 67, 69, 71, 74, 76, 78, 81, 83, 85, 88, 90,
    92, 94, 96, 98, 101, 103, 105, 108, 110, 112, 115, 117, 119, 122,
    124, 126, 129, 131, 133, 136, 138, 140, 143, 145, 147, 150, 152,
    154, 157, 159, 161,
  ]),
  '386dx33': Object.freeze([
    26, 30, 34, 39, 43, 47, 52, 56, 60, 65, 69, 73, 78, 82, 86, 91,
    95, 99, 104, 108, 112, 117, 121, 125, 130, 134, 138, 143, 147, 151,
    156, 160, 164, 169, 173, 176, 181, 185, 189, 194, 198, 202, 207,
    211, 215, 220, 224, 228, 233, 237, 241, 246, 250, 254, 259, 263,
    267, 272, 276, 280, 285, 289, 293,
  ]),
});

export const WATER_SCROLL_PACING = Object.freeze({
  // DEMO.PAS cannot call scr(0) before raw 89:16 and the repeat loop's leading
  // waitr return at process-local tick 659.
  '486dx33': Object.freeze({ firstTick: 659, retracesPerIteration: 1 }),
  // The 386 proxy completes one scr() every two tracker ticks from that gate.
  '386dx33': Object.freeze({ firstTick: 659, retracesPerIteration: 2 }),
});

// Fade-out does substantially more CPU work than the steady scroller because
// every outer iteration also uploads and mutates all 256 DAC entries. These
// are the completed pass starts fitted to clean VGA6 states and constrained by
// the capture's exact black handoff (486 tick 2075, 386 tick 2137).
export const WATER_FADE_OUT_PASS_START_TICKS = Object.freeze({
  '486dx33': Object.freeze(Array.from(
    { length: 64 }, (_value, pass) => 1991 + Math.floor((1 + pass * 4) / 3),
  )),
  '386dx33': Object.freeze(Array.from(
    { length: 64 }, (_value, pass) => (
      Math.max(1991, 1990 + Math.floor((1 + pass * 7) / 3))
    ),
  )),
});

// DEMO.PAS likewise executes a final fp==64 black DAC/scr pass before the
// repeat-until condition releases.  The calibrated values are the completed
// process-return ticks, one step beyond the 64 captured pass-start entries.
export const WATER_RETURN_RETRACES = Object.freeze({
  ideal: 2_055,
  '486dx33': 2_076,
  '386dx33': 2_139,
});

export function waterReturnRetrace(pacing = 'ideal') {
  return WATER_RETURN_RETRACES[getPacingProfile(pacing).id];
}

function fail(message) {
  throw new Error(`Scroller: ${message}`);
}

function bytesOf(source, label) {
  return asBytes(source) ?? fail(`${label} must be an ArrayBuffer or typed-array view`);
}

function u16le(bytes, offset, label) {
  if (offset < 0 || offset + 2 > bytes.length) fail(`truncated ${label}`);
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function rixSource(source, label, width, rows) {
  const bytes = bytesOf(source, label);
  if (bytes.length < RIX_PIXEL_OFFSET) fail(`truncated ${label} RIX3 header`);
  if (String.fromCharCode(...bytes.subarray(0, 4)) !== 'RIX3') {
    fail(`${label} is not a RIX3 image`);
  }
  const storedWidth = u16le(bytes, 4, `${label} width`);
  if (storedWidth !== width) fail(`${label} width is ${storedWidth}, expected ${width}`);
  const payloadLength = width * rows;
  if (RIX_PIXEL_OFFSET + payloadLength > bytes.length) fail(`truncated ${label} pixels`);
  return {
    palette6: new Uint8Array(bytes.subarray(RIX_PALETTE_OFFSET, RIX_PIXEL_OFFSET)),
    pixels: new Uint8Array(bytes.subarray(RIX_PIXEL_OFFSET, RIX_PIXEL_OFFSET + payloadLength)),
  };
}

/** Parse one original POS*.DAT or WAT*.DAT destination stream. */
export function decodeScrollerMap(source, cellCount) {
  const bytes = bytesOf(source, 'mapping stream');
  if (!Number.isInteger(cellCount) || cellCount <= 0) fail('invalid mapping cell count');
  const maximumCells = Math.floor(bytes.length / 2);
  if (cellCount > maximumCells) {
    fail(`mapping cell count ${cellCount} exceeds ${maximumCells} available headers`);
  }
  const starts = new Uint32Array(cellCount + 1);
  const destinations = [];
  let offset = 0;

  for (let cell = 0; cell < cellCount; cell += 1) {
    starts[cell] = destinations.length;
    const count = u16le(bytes, offset, `mapping count for cell ${cell}`);
    offset += 2;
    if (offset + count * 2 > bytes.length) fail(`truncated destinations for cell ${cell}`);
    for (let index = 0; index < count; index += 1) {
      const destination = u16le(bytes, offset, `destination for cell ${cell}`);
      if (destination >= SCREEN_SIZE) fail(`destination ${destination} is outside Mode 13h`);
      destinations.push(destination);
      offset += 2;
    }
  }
  starts[cellCount] = destinations.length;
  if (offset !== bytes.length) fail(`${bytes.length - offset} trailing mapping bytes`);
  return Object.freeze({ starts, destinations: Uint16Array.from(destinations) });
}

function validateScreen(screen) {
  if (screen?.width !== SCREEN_WIDTH || screen?.height !== SCREEN_HEIGHT
      || !(screen.pixels instanceof Uint8Array) || screen.pixels.length !== SCREEN_SIZE
      || typeof screen.setPalette !== 'function') {
    fail('render target must be a 320×200 IndexedFramebuffer');
  }
}

function displayFrame(elapsed) {
  if (!(elapsed >= 0)) return -1;
  // The slop only corrects decimal/rational round trips at an exact frame.
  return Math.floor(elapsed * VGA_FRAME_RATE + 1e-9);
}

function completedPassAt(tick, starts) {
  let low = 0;
  let high = starts.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (starts[middle] <= tick) low = middle + 1;
    else high = middle;
  }
  return low;
}

function calibratedWaterScrollIteration(tick, profileId) {
  const schedule = WATER_SCROLL_PACING[profileId];
  if (!schedule) throw new RangeError(`WATER has no calibrated schedule for ${profileId}`);
  if (tick < schedule.firstTick) return -1;
  return Math.floor((tick - schedule.firstTick) / schedule.retracesPerIteration);
}

/**
 * Return WATER's last complete atomic state at an integer process-local tick.
 * Calibrated profiles only; WaterEffect.render computes the ideal path.
 * Music time stays canonical, while ignored waits delay only completed scr()
 * pages. Fade-out belongs to the same heavy iteration and advances with them.
 */
export function waterPresentationAt(tick, pacing) {
  if (!Number.isSafeInteger(tick) || tick < 0) {
    throw new RangeError('WATER tick must be a safe integer >= 0');
  }
  const profile = getPacingProfile(pacing);
  const starts = WATER_FADE_IN_PASS_START_TICKS[profile.id];
  if (!starts) throw new RangeError(`WATER has no calibrated schedule for ${profile.id}`);
  const fadeInPass = completedPassAt(tick, starts);
  let scrollIteration = calibratedWaterScrollIteration(tick, profile.id);
  let fadeOutPass = null;

  const fadeOutStartTick = displayFrame(SCROLLER_TIMING.water.fadeStart);
  if (tick >= fadeOutStartTick) {
    const fadeStarts = WATER_FADE_OUT_PASS_START_TICKS[profile.id];
    if (!fadeStarts) throw new RangeError(`WATER has no fade schedule for ${profile.id}`);
    const startIteration = calibratedWaterScrollIteration(fadeOutStartTick, profile.id);
    fadeOutPass = Math.max(0, completedPassAt(tick, fadeStarts) - 1);
    // Palette upload and scr() belong to one ignored-wait outer iteration.
    // Once fading starts, their completed ordinals must stay locked together.
    scrollIteration = startIteration + fadeOutPass;
  }

  return Object.freeze({
    profileId: profile.id,
    tick,
    fadeInPass,
    scrollIteration,
    fadeOutPass,
  });
}

function expandedPalette(palette6, valueAt) {
  const palette = new Uint8Array(256 * 3);
  for (let index = 0; index < palette.length; index += 1) {
    palette[index] = Math.max(0, Math.min(63, valueAt(palette6[index], index))) << 2;
  }
  return palette;
}

function fadeToBlack(palette6, frame) {
  return expandedPalette(palette6, (value) => value - frame);
}

function phaseUpdates(frame) {
  const updates = [];
  for (let phase = 0; phase < 3; phase += 1) {
    if (frame < phase) continue;
    const cycle = Math.floor((frame - phase) / 3);
    updates.push({ phase, cycle, frame: phase + cycle * 3 });
  }
  // Chronological order also defines behavior for overlapping mappings.
  return updates.sort((a, b) => a.frame - b.frame);
}

function applyForestMap(target, background, map, font) {
  const { starts, destinations } = map;
  for (let cell = 0; cell < font.length; cell += 1) {
    const value = font[cell];
    for (let index = starts[cell]; index < starts[cell + 1]; index += 1) {
      const destination = destinations[index];
      target[destination] = background[destination] + value;
    }
  }
}

function applyWaterMap(target, background, map, window) {
  const { starts, destinations } = map;
  for (let cell = 0; cell < WATER_SIZE; cell += 1) {
    const value = window[cell];
    for (let index = starts[cell]; index < starts[cell + 1]; index += 1) {
      const destination = destinations[index];
      target[destination] = value || background[destination];
    }
  }
}

function forestPaletteAt(palette6, sourceFrame, fadePass = null) {
  if (fadePass !== null) return fadeToBlack(palette6, fadePass);

  const initialFrame = sourceFrame;
  // READ2.PAS writes the current accumulator after each wait and increments it
  // afterward. Thus local retrace 1 is still black, local 2 shows level 1,
  // and local 64 reaches the complete non-text palette. The loader, not this
  // inner loop, has already synchronized the process call to the plus gate.
  if (initialFrame < 65) {
    const level = Math.max(0, initialFrame - 1);
    return expandedPalette(palette6, (value, index) => {
      const color = Math.floor(index / 3);
      const target = color < 32 || (color >= 128 && color < 160) ? 0 : value;
      return Math.min(target, level);
    });
  }

  // The two text banks start black and advance every second wait in the
  // source's 127-retrace loop; scr(0) lands on process-local retrace 65 in
  // both the normal and `SECOND 3` loader paths.
  const mappingFrame = sourceFrame - 65;
  const reveal = mappingFrame < 0 ? 0 : Math.min(62, Math.max(0, Math.floor((mappingFrame - 1) / 2)));
  return expandedPalette(palette6, (value, index) => {
    const color = Math.floor(index / 3);
    const base = color < 32 || (color >= 128 && color < 160) ? 0 : value;
    return base + Math.min(value - base, reveal);
  });
}

/**
 * Return FOREST's last complete source page at an integer process-local tick.
 * Tracker time stays canonical; setup, DAC work, polling, and ignored waits
 * delay only completed pages. Fade-out couples each scr() page to one DAC pass,
 * so both ordinals stop together at black.
 */
export function forestPresentationAt(tick, pacing = 'ideal', { standalone = false } = {}) {
  if (!Number.isSafeInteger(tick) || tick < 0) {
    throw new RangeError('FOREST tick must be a safe integer >= 0');
  }
  const profile = getPacingProfile(pacing);
  const path = standalone ? 'start3' : 'normal';
  const schedule = FOREST_PACING_SCHEDULES[path][profile.id];
  if (!schedule) throw new RangeError(`FOREST has no calibrated schedule for ${profile.id}`);

  if (tick < schedule.clearRetrace) {
    return Object.freeze({
      profileId: profile.id,
      standalone: Boolean(standalone),
      tick,
      phase: standalone ? 'black' : 'inherited',
      sourceFrame: null,
      fadePass: null,
    });
  }
  if (tick < schedule.backgroundClockRetrace) {
    return Object.freeze({
      profileId: profile.id,
      standalone: Boolean(standalone),
      tick,
      phase: 'black',
      sourceFrame: null,
      fadePass: null,
    });
  }

  let sourceFrame;
  if (tick <= schedule.baseDoneRetrace) {
    sourceFrame = tick - schedule.backgroundClockRetrace;
  } else if (tick < schedule.firstScrollRetrace) {
    sourceFrame = 64;
  } else {
    sourceFrame = 65 + Math.floor(
      (tick - schedule.firstScrollRetrace) / schedule.retracesPerPage,
    );
  }

  let fadePass = null;
  if (tick >= schedule.firstFadePageRetrace) {
    fadePass = Math.min(64, Math.floor(
      (tick - schedule.firstFadePageRetrace) / schedule.fadeRetracesPerPage,
    ));
    const firstFadeSourceFrame = 65 + Math.floor(
      (schedule.firstFadePageRetrace - schedule.firstScrollRetrace)
        / schedule.retracesPerPage,
    );
    sourceFrame = firstFadeSourceFrame + fadePass;
  }

  return Object.freeze({
    profileId: profile.id,
    standalone: Boolean(standalone),
    tick,
    phase: 'forest',
    sourceFrame,
    fadePass,
  });
}

const WATER_PALETTE_PROGRAMS = new WeakMap();

function expandPaletteState(palette6) {
  return Uint8Array.from(palette6.subarray(0, 768), (value) => value << 2);
}

function waterPaletteProgram(palette6) {
  let program = WATER_PALETTE_PROGRAMS.get(palette6);
  if (program) return program;

  // DEMO.PAS declares both arrays as [0..768] and deliberately iterates
  // pf=0..3 for each RGB triplet. The fourth component aliases the following
  // colour's red byte. Because setrgb happens before those increments, colour
  // 0's red advances once per pass while colours 1..255 can advance twice.
  const target = new Uint8Array(769);
  target.set(palette6);
  const current = new Uint8Array(769);
  const dac = new Uint8Array(768);
  const fadeIn = [expandPaletteState(dac)];

  const step = (direction) => {
    for (let color = 0; color < 256; color += 1) {
      const offset = color * 3;
      dac[offset] = current[offset];
      dac[offset + 1] = current[offset + 1];
      dac[offset + 2] = current[offset + 2];
      for (let component = 0; component <= 3; component += 1) {
        const index = offset + component;
        if (direction > 0 && current[index] < target[index]) current[index] += 1;
        if (direction < 0 && current[index] > 0) current[index] -= 1;
      }
    }
  };

  // `for y := 0 to 63*2` is inclusive: 127 waits, with palette work on the
  // 63 odd values 1..125. The even waits retain the preceding DAC state.
  for (let pass = 0; pass < 63; pass += 1) {
    step(1);
    fadeIn.push(expandPaletteState(dac));
  }

  const fadeOut = [];
  // fp is tested before being incremented, and the fp==64 iteration still
  // writes/decrements the DAC, yielding 65 visible fade-out palette passes.
  for (let pass = 0; pass < 65; pass += 1) {
    step(-1);
    fadeOut.push(expandPaletteState(dac));
  }

  program = Object.freeze({ fadeIn: Object.freeze(fadeIn), fadeOut: Object.freeze(fadeOut) });
  WATER_PALETTE_PROGRAMS.set(palette6, program);
  return program;
}

function waterPalette(palette6, localTime) {
  const { fadeInStart, fadeStart } = SCROLLER_TIMING.water;
  const program = waterPaletteProgram(palette6);
  if (localTime >= fadeStart) {
    const frame = displayFrame(localTime - fadeStart);
    return program.fadeOut[Math.min(64, Math.max(0, frame))];
  }
  const frame = displayFrame(localTime - fadeInStart);
  const passes = frame < 0 ? 0 : Math.min(63, Math.floor(frame / 2) + 1);
  return program.fadeIn[passes];
}

function pacedWaterPalette(palette6, presentation) {
  const program = waterPaletteProgram(palette6);
  if (presentation.fadeOutPass !== null) {
    return program.fadeOut[presentation.fadeOutPass];
  }
  return program.fadeIn[presentation.fadeInPass];
}

export class ForestEffect {
  constructor(assets, {
    pacing = 'ideal', inherited = null, standalone = false, successor = null,
    normal486Scanout = false,
  } = {}) {
    const source = assets?.scrollers?.forest;
    if (!source || !Array.isArray(source.maps) || source.maps.length !== 3) {
      fail('FOREST requires scrollers.forest.background, strip, and three maps');
    }

    const background = rixSource(
      source.background, 'FOREST background', SCREEN_WIDTH, SCREEN_HEIGHT,
    );
    const strip = rixSource(
      source.strip, 'FOREST strip', FOREST_STRIP_WIDTH, FOREST_HEIGHT,
    );
    this.background = background.pixels;
    this.palette6 = background.palette6;
    this.strip = strip.pixels;
    for (let index = 0; index < this.strip.length; index += 1) {
      if (this.strip[index]) this.strip[index] = (this.strip[index] + 128) & 255;
    }
    this.maps = source.maps.map((map) => (
      decodeScrollerMap(map, FOREST_WIDTH * FOREST_HEIGHT)
    ));
    this.windows = new Map();
    this.pacing = getPacingProfile(pacing);
    this.inherited = inherited;
    this.standalone = Boolean(standalone);
    this.normal486Scanout = normal486Scanout && !this.standalone && this.pacing.id === '486dx33';
    this.successor = successor;
    if (inherited !== null && typeof inherited?.renderAuthoredRetrace !== 'function') {
      fail('FOREST inherited PANIC renderer must expose renderAuthoredRetrace()');
    }
    if (successor !== null && (
      typeof successor?.renderWallRetrace !== 'function'
      || !Number.isSafeInteger(successor?.firstVisibleWallRetrace)
    )) {
      fail('FOREST successor LENS renderer must expose its completed-page clock');
    }
  }

  // READ2.PAS:150-151 seeds font columns 104..236 from strip columns 0..132
  // and sets scp := 133; :86-88 then shift font left one column per phase-2
  // scr() call and refill column 236 from strip column scp.
  windowAt(shiftCount) {
    let window = this.windows.get(shiftCount);
    if (window) return window;
    window = new Uint8Array(FOREST_WIDTH * FOREST_HEIGHT);
    for (let row = 0; row < FOREST_HEIGHT; row += 1) {
      for (let column = 0; column < FOREST_WIDTH; column += 1) {
        const sourceColumn = column - FOREST_INITIAL_LEFT + shiftCount;
        // Released MNTSCRL image010F..013B advances scp to640, then clears
        // every incoming column. The surviving READ2.PAS instead pins639.
        if (sourceColumn < 0 || sourceColumn >= FOREST_STRIP_WIDTH) continue;
        window[row * FOREST_WIDTH + column] = this.strip[
          row * FOREST_STRIP_WIDTH + sourceColumn
        ];
      }
    }
    this.windows.set(shiftCount, window);
    return window;
  }

  render(screen, localTime, state = {}) {
    validateScreen(screen);
    const time = Math.max(0, Number(localTime) || 0);
    const tick = displayFrame(time);
    if (this.successor && Number.isFinite(state.duration) && state.duration > 0) {
      // Scene durations are rational tracker times. Quantize their shared
      // boundary to the nearest 70 Hz tick, matching the capture clock fit.
      const boundaryRetrace = Math.round(state.duration * VGA_FRAME_RATE);
      const successorTick = tick - boundaryRetrace;
      // Nearest-tick quantization can assign wall tick zero to the fractional
      // tail just before the exact audio boundary. Let LENS own that page too;
      // an exact-boundary call still belongs to the successor scene itself.
      if (time < state.duration
          && successorTick >= this.successor.firstVisibleWallRetrace) {
        this.successor.renderWallRetrace(screen, successorTick);
        return;
      }
    }
    const presentation = forestPresentationAt(
      tick, this.pacing, { standalone: this.standalone },
    );

    if (presentation.phase === 'inherited') {
      if (this.inherited) this.inherited.renderAuthoredRetrace(screen, 120);
      else {
        screen.clear(0);
        screen.setPalette(new Uint8Array(256 * 3));
      }
      return;
    }
    if (presentation.phase === 'black') {
      screen.clear(0);
      screen.setPalette(new Uint8Array(256 * 3));
      return;
    }

    screen.pixels.set(this.background);

    const frame = presentation.sourceFrame - 65;
    if (frame >= 0) {
      for (const update of phaseUpdates(frame)) {
        applyForestMap(
          screen.pixels,
          this.background,
          this.maps[update.phase],
          this.windowAt(update.cycle),
        );
      }
    }
    screen.setPalette(forestPaletteAt(
      this.palette6, presentation.sourceFrame, presentation.fadePass,
    ));
  }

  presentationFrame(_localTime, state = {}) {
    if (!this.normal486Scanout || state.processLocalMs === undefined) return null;
    const scanout = forestNormal486StateAt(state.processLocalMs);
    this.normalScreen ??= new IndexedFramebuffer();
    this.normalRgb6 ??= new Uint8Array(SCREEN_SIZE * 3);
    this.normalPalette ??= new Uint8Array(768);
    this.normalLimits ??= new Uint16Array(SCREEN_HEIGHT);
    this.normalPalettes ??= normalForestPalettes(this.palette6);
    const pixels = this.normalScreen.pixels;
    if (scanout.inherited) {
      if (this.inherited) this.inherited.renderAuthoredRetrace(this.normalScreen, 120);
      else { this.normalScreen.clear(0); this.normalScreen.palette.fill(0); }
      for (let i = 0; i < SCREEN_SIZE; i += 1) {
        for (let channel = 0; channel < 3; channel += 1) {
          this.normalRgb6[i * 3 + channel] = this.normalScreen.palette[pixels[i] * 3 + channel] >> 2;
        }
      }
      return { pixels, width: SCREEN_WIDTH, height: SCREEN_HEIGHT, resolvedRgb6: this.normalRgb6 };
    }
    pixels.set(this.background);
    if (scanout.age >= 0) {
      for (const update of phaseUpdates(scanout.age - 1)) {
        applyForestMap(pixels, this.background, this.maps[update.phase], this.windowAt(update.cycle));
      }
      let firstRow = 0;
      for (const [endRow, limit] of scanout.limits) {
        this.normalLimits.fill(limit, firstRow, endRow);
        firstRow = endRow;
      }
      const map = this.maps[scanout.age % 3];
      const font = this.windowAt(Math.floor(scanout.age / 3));
      for (let cell = 0; cell < font.length; cell += 1) {
        for (let store = map.starts[cell]; store < map.starts[cell + 1]; store += 1) {
          const destination = map.destinations[store];
          if (store < this.normalLimits[Math.floor(destination / SCREEN_WIDTH)]) {
            pixels[destination] = this.background[destination] + font[cell];
          }
        }
      }
    }
    const palette = this.normalPalette;
    let firstColor = 0;
    for (const [endColor, pass] of scanout.palette) {
      palette.set(this.normalPalettes[pass].subarray(firstColor * 3, endColor * 3), firstColor * 3);
      firstColor = endColor;
    }
    let update = 0;
    for (let y = 0; y < SCREEN_HEIGHT; y += 1) {
      while (update < scanout.updates.length && scanout.updates[update][0] <= y) {
        const [, first, end, pass] = scanout.updates[update++];
        palette.set(this.normalPalettes[pass].subarray(first * 3, end * 3), first * 3);
      }
      for (let x = 0; x < SCREEN_WIDTH; x += 1) {
        const offset = y * SCREEN_WIDTH + x, color = pixels[offset] * 3;
        this.normalRgb6[offset * 3] = palette[color];
        this.normalRgb6[offset * 3 + 1] = palette[color + 1];
        this.normalRgb6[offset * 3 + 2] = palette[color + 2];
      }
    }
    return { pixels, width: SCREEN_WIDTH, height: SCREEN_HEIGHT, resolvedRgb6: this.normalRgb6 };
  }
}

function normalForestPalettes(target) {
  const current = new Uint8Array(768);
  const base = target.map((value, i) => i < 32 * 3 || (i >= 128 * 3 && i < 160 * 3) ? 0 : value);
  const palettes = [current.slice()];
  for (let pass = 0; pass < 64; pass += 1) {
    palettes.push(current.slice());
    for (let i = 0; i < 768; i += 1) if (current[i] < base[i]) current[i] += 1;
  }
  current.set(base);
  palettes.push(current.slice());
  for (let pass = 0; pass < 63; pass += 1) {
    palettes.push(current.slice());
    for (let i = 0; i < 177 * 3; i += 1) if (current[i] < target[i]) current[i] += 1;
  }
  for (const elapsed of FOREST_NORMAL_486_PROVENANCE.fadeWaitCounts) {
    palettes.push(current.slice());
    // Released image06EC/071A/0747 tests value > frames. Unlike the stale
    // Pascal source, it leaves value1 at1 when the returned wait count is1.
    for (let i = 0; i < 768; i += 1) if (current[i] > elapsed) current[i] -= elapsed;
  }
  return palettes;
}

export class WaterEffect {
  constructor(assets, { pacing = 'ideal', normal486Scanout = false } = {}) {
    const source = assets?.scrollers?.water;
    const background = assets?.images?.waterBackground;
    if (!source || !Array.isArray(source.maps) || source.maps.length !== 3) {
      fail('WATER requires scrollers.water.strip and three maps');
    }
    if (background?.width !== SCREEN_WIDTH || background?.height !== SCREEN_HEIGHT
        || !(background.pixels instanceof Uint8Array)) {
      fail('WATER requires images.waterBackground at 320×200');
    }

    const strip = rixSource(source.strip, 'WATER strip', WATER_STRIP_WIDTH, WATER_HEIGHT);
    this.background = new Uint8Array(background.pixels);
    this.palette6 = strip.palette6;
    this.strip = strip.pixels;
    this.maps = source.maps.map((map) => decodeScrollerMap(map, WATER_SIZE));
    // DEMO.PAS:39 declares `fbuf : array[0..158*34] of byte`, i.e. 5373 bytes,
    // one more than the 158*34 cells ROUTINES.ASM:21 displays (`mov dx,158*34`
    // walks fbuf[0..5371]). That extra cell is row 33's staging slot.
    this.windows = [new Uint8Array(WATER_SIZE + 1)];
    this.pacing = getPacingProfile(pacing);
    this.normal486Scanout = normal486Scanout && this.pacing.id === '486dx33';
  }

  windowAt(shiftCount) {
    while (this.windows.length <= shiftCount) {
      const window = this.windows.at(-1).slice();
      // DEMO.PAS:183 `move(fbuf[1],fbuf,sizeof(fbuf))` shifts all 5373 bytes,
      // then :184 `for x := 0 to 33 do fbuf[158+x*158] := font[x*400+scp]`
      // stages row x's incoming column at (x+1, col 0). One shift later that
      // byte is (x, col 157). For x=33 the staging slot is fbuf[5372], which
      // is inside the array but outside the displayed 5372 cells; it becomes
      // the visible cell 5371 on the next shift, so row 33 does scroll.
      window.copyWithin(0, 1);
      // scp starts at 0 (DEMO.PAS:150) and :185 `if scp < 390 then inc(scp)`
      // pins it at the strip's last mapped column thereafter.
      const sourceColumn = Math.min(390, this.windows.length - 1);
      for (let row = 0; row < WATER_HEIGHT; row += 1) {
        window[WATER_WIDTH + row * WATER_WIDTH] = (
          this.strip[row * WATER_STRIP_WIDTH + sourceColumn]
        );
      }
      this.windows.push(window);
    }
    return this.windows[shiftCount];
  }

  render(screen, localTime) {
    validateScreen(screen);
    const time = Math.max(0, Number(localTime) || 0);
    screen.pixels.set(this.background);

    if (this.pacing.identity) {
      const frame = displayFrame(time - SCROLLER_TIMING.water.scrollStart);
      if (frame >= 0) {
        for (const update of phaseUpdates(frame)) {
          applyWaterMap(
            screen.pixels,
            this.background,
            this.maps[update.phase],
            this.windowAt(update.cycle),
          );
        }
      }
      screen.setPalette(waterPalette(this.palette6, time));
      return;
    }

    const presentation = waterPresentationAt(displayFrame(time), this.pacing);
    if (presentation.scrollIteration >= 0) {
      for (const update of phaseUpdates(presentation.scrollIteration)) {
        applyWaterMap(
          screen.pixels,
          this.background,
          this.maps[update.phase],
          this.windowAt(update.cycle),
        );
      }
    }
    screen.setPalette(pacedWaterPalette(this.palette6, presentation));
  }

  presentationFrame(_localTime, state = {}) {
    if (!this.normal486Scanout || state.processLocalMs === undefined) return null;
    const scanout = waterNormal486StateAt(state.processLocalMs);
    this.normalPixels ??= new Uint8Array(SCREEN_SIZE);
    this.normalRgb6 ??= new Uint8Array(SCREEN_SIZE * 3);
    this.normalPalette ??= new Uint8Array(768);
    this.normalLimits ??= new Uint16Array(SCREEN_HEIGHT);
    if (!this.normalPalettes) {
      const program = waterPaletteProgram(this.palette6);
      this.normalPalettes = [...program.fadeIn, ...program.fadeOut];
    }
    const pixels = this.normalPixels;
    pixels.set(this.background);
    if (scanout.age >= 0) {
      // Restore the fully completed preceding page, then replay only stores
      // that occurred before their destination row was sampled by VGA.
      for (const update of phaseUpdates(scanout.age - 1)) {
        applyWaterMap(pixels, this.background, this.maps[update.phase], this.windowAt(update.cycle));
      }
      let firstRow = 0;
      for (const [endRow, limit] of scanout.limits) {
        this.normalLimits.fill(limit, firstRow, endRow);
        firstRow = endRow;
      }
      const map = this.maps[scanout.age % 3];
      const window = this.windowAt(Math.floor(scanout.age / 3));
      for (let cell = 0; cell < WATER_SIZE; cell += 1) {
        const value = window[cell];
        for (let store = map.starts[cell]; store < map.starts[cell + 1]; store += 1) {
          const destination = map.destinations[store];
          if (store < this.normalLimits[Math.floor(destination / SCREEN_WIDTH)]) {
            pixels[destination] = value || this.background[destination];
          }
        }
      }
    }
    const palette = this.normalPalette;
    let firstColor = 0;
    for (const [endColor, pass] of scanout.palette) {
      palette.set(this.normalPalettes[pass].subarray(firstColor * 3, endColor * 3), firstColor * 3);
      firstColor = endColor;
    }
    let update = 0;
    for (let y = 0; y < SCREEN_HEIGHT; y += 1) {
      while (update < scanout.updates.length && scanout.updates[update][0] <= y) {
        const [, first, end, pass] = scanout.updates[update++];
        palette.set(this.normalPalettes[pass].subarray(first * 3, end * 3), first * 3);
      }
      for (let x = 0; x < SCREEN_WIDTH; x += 1) {
        const offset = y * SCREEN_WIDTH + x;
        const color = pixels[offset] * 3;
        for (let channel = 0; channel < 3; channel += 1) {
          this.normalRgb6[offset * 3 + channel] = palette[color + channel] >> 2;
        }
      }
    }
    return { pixels, width: SCREEN_WIDTH, height: SCREEN_HEIGHT, resolvedRgb6: this.normalRgb6 };
  }
}
