// Future Crew's dot tunnel, translated from TUNNELI/TUN10.PAS. Each ring
// erases its 64 prior VGA addresses before plotting new points, preserving
// collision and off-screen sentinel artifacts that a full-frame clear removes.

import { getPacingProfile } from '../runtime/PACING.js';
import {
  tunnelNormal486TimingAt, TUNNEL_NORMAL_486_LINE_CYCLES,
} from '../runtime/TUNNEL_TIMING.js';
import { tunnelNormal486ProcessStateAt } from '../runtime/TUNNEL_PROCESS.js';
import {
  TUNNEL_EXIT_LOGICAL_FRAME,
  TUNNEL_FIXED_WAIT_RETRACES as TIMELINE_TUNNEL_FIXED_WAIT_RETRACES,
} from '../TIMELINE.js';

export const TUNNEL_FRAME_RATE = 70;
// TIMELINE derives both values from TUN10.PAS's leading wait and 1,061 loop
// waits; importing them keeps one wait-model authority.
export const TUNNEL_EXIT_FRAME = TUNNEL_EXIT_LOGICAL_FRAME;
// Export the lead and presentation mapping as timing observables.
export const TUNNEL_LEAD_RETRACES = 2;
export const TUNNEL_FIXED_WAIT_RETRACES = TIMELINE_TUNNEL_FIXED_WAIT_RETRACES;
export const TUNNEL_RING_POINTS = 64;

// TUN10 advances from the preceding waitr count. Its setup wait is overwritten
// before use, and waitb_1 clears copperframecount on return (TUN10.PAS:147-200;
// DISINT.ASM:161-181), so page k completes at load delay + 2 + k. Capture
// anchors put page 26 at retrace 31/37 and black page 1052 at 1057/1063
// (486/386). On the 386 proxy, pages 93..985 take two retraces; page 986 speeds
// up as the fade reduces the active rings.
export const TUNNEL_PACING_SCHEDULES = Object.freeze({
  ideal: Object.freeze({
    profileId: 'ideal', firstCompletionRetrace: 2, initialLogicalFrame: 0,
  }),
  '486dx33': Object.freeze({
    profileId: '486dx33', firstCompletionRetrace: 5, initialLogicalFrame: 0,
  }),
  '386dx33': Object.freeze({
    profileId: '386dx33', firstCompletionRetrace: 11, initialLogicalFrame: 0,
    doubleDrawStartFrame: 93, doubleDrawEndFrame: 986,
  }),
});

const WIDTH = 320;
const HEIGHT = 200;
const VISIBLE_BYTES = WIDTH * HEIGHT;
const VGA_SEGMENT_BYTES = 65536;
const FIRST_RING = 4;
// The released TUNNELI.EXE starts at ring 74 (image offset 0x031d).
// The surviving TUN10.PAS says 80 and is an older revision.
const LAST_RING = 74;
const ACTIVE_RING_COUNT = LAST_RING - FIRST_RING + 1;
const PIPE_RECORDS = 103;
const FADE_INSERT_FRAME = TUNNEL_EXIT_FRAME - 102;
const CHECKPOINT_INTERVAL = 64;

// Turbo Pascal's Round uses round-to-nearest, ties-to-even.  In particular,
// BALLGEN2's 25 * 1.7 radius becomes 42 rather than 43.
function pascalRound(value) {
  const lower = Math.floor(value);
  const fraction = value - lower;
  if (fraction < 0.5) return lower;
  if (fraction > 0.5) return lower + 1;
  return (lower & 1) === 0 ? lower : lower + 1;
}

function int16(value) {
  const word = value & 0xffff;
  return word >= 0x8000 ? word - 0x10000 : word;
}

// Recreate TUNNEL.DAT (BALLGEN2.PAS) and the used portion of SINIT.DAT
// (SINGEN.PAS) as exact signed 16-bit tables.
export function createTunnelTables() {
  const pointX = new Int16Array(138 * TUNNEL_RING_POINTS);
  const pointY = new Int16Array(138 * TUNNEL_RING_POINTS);
  for (let radiusIndex = 0; radiusIndex < 138; radiusIndex += 1) {
    const radius = radiusIndex + 10;
    const horizontalRadius = pascalRound(radius * 1.7);
    for (let point = 0; point < TUNNEL_RING_POINTS; point += 1) {
      const angle = point * Math.PI / 32;
      const offset = radiusIndex * TUNNEL_RING_POINTS + point;
      pointX[offset] = 160 + pascalRound(Math.sin(angle) * horizontalRadius);
      pointY[offset] = 100 + pascalRound(Math.cos(angle) * radius);
    }
  }

  const sine = new Int16Array(4097);
  for (let index = 0; index <= 4096; index += 1) {
    const amplitude = Math.floor(index * 3 / 128);
    sine[index] = pascalRound(Math.sin(index * Math.PI / 128) * amplitude);
  }

  // TUN10 copies 2048 of SINGEN's 2049 cosine words and masks every lookup
  // with 2047, so the unused duplicate endpoint is intentionally omitted.
  const cosine = new Int16Array(2048);
  for (let index = 0; index < 2048; index += 1) {
    const amplitude = Math.floor(index * 4 / 64);
    cosine[index] = pascalRound(Math.cos(index * Math.PI / 128) * amplitude);
  }

  const radiusByPipeIndex = new Uint8Array(PIPE_RECORDS);
  for (let index = 0; index <= 100; index += 1) {
    // The Pascal expression uses integer DIV before its redundant Round.
    radiusByPipeIndex[index] = Math.floor(16384 / (index * 7 + 95));
  }

  return { pointX, pointY, sine, cosine, radiusByPipeIndex };
}

function dacComponent(value) {
  // A VGA DAC consumes the low six bits.  The source writes 64 at the first
  // entry of the bright ramp, which therefore wraps to black.
  return (value & 63) * 4;
}

function createPalette() {
  const palette = new Uint8ClampedArray(256 * 3);
  const setGray = (color, component) => {
    const expanded = dacComponent(component);
    const offset = color * 3;
    palette[offset] = expanded;
    palette[offset + 1] = expanded;
    palette[offset + 2] = expanded;
  };

  for (let step = 0; step <= 64; step += 1) setGray(64 + step, 64 - step);
  for (let step = 0; step <= 64; step += 1) {
    // Released code divides by five at 0x01dc/0x01f0/0x0204; TUN10.PAS's
    // divisor four makes this entire ramp too bright.
    setGray(128 + step, Math.floor((64 - step) * 3 / 5));
  }
  setGray(68, 0);
  setGray(132, 0);
  const green = 255 * 3;
  palette[green] = 0;
  palette[green + 1] = dacComponent(63);
  palette[green + 2] = 0;
  return palette;
}

const TABLES = createTunnelTables();
export const TUNNEL_PALETTE = createPalette();

function createState() {
  return {
    // The extra 1536 bytes reproduce writes to $a000:fa00..ffff.  TUN10 uses
    // that area as its vertical clipping sink via aa1/rows/aa2.
    vram: new Uint8Array(VGA_SEGMENT_BYTES),
    // TUN10.PAS:67 over-declares `oldpos : array[0..7500] of word`, but the
    // inner loop indexes it through `ry`, a BYTE offset that starts at zero
    // each page (:152) and advances by two per plotted point (`add ax,2`).
    // With the release's 71 drawn rings (74 down to 4) of 64 points,
    // ry never passes 71*64*2, so only the first 71*64 words are reachable.
    oldPositions: new Uint16Array(ACTIVE_RING_COUNT * TUNNEL_RING_POINTS),
    pipeX: new Int16Array(PIPE_RECORDS),
    pipeY: new Int16Array(PIPE_RECORDS),
    pipeColor: new Uint8Array(PIPE_RECORDS),
    sx: 0,
    sy: 0,
    logicalFrame: 0,
  };
}

function cloneState(source) {
  return {
    vram: source.vram.slice(),
    oldPositions: source.oldPositions.slice(),
    pipeX: source.pipeX.slice(),
    pipeY: source.pipeY.slice(),
    pipeColor: source.pipeColor.slice(),
    sx: source.sx,
    sy: source.sy,
    logicalFrame: source.logicalFrame,
  };
}

function sourceRowOffset(y) {
  // rows[0..200] contains y*320.  The adjacent aa1 and aa2 arrays contain
  // 64000 and are deliberately addressed for y=-67..-1 and y=201..248.
  return y >= 0 && y <= 200 ? y * WIDTH : VISIBLE_BYTES;
}

function drawCurrentPage(state, scanout = null) {
  const {
    pointX, pointY, radiusByPipeIndex,
  } = TABLES;
  const {
    vram, oldPositions, pipeX, pipeY, pipeColor,
  } = state;

  let oldSlot = 0;
  // Released normal-core instruction counts, measured from INT FC's return
  // at CS:0048. Timing calibration adds independently observed CPU stalls.
  let instructions = 15;
  let stallCursor = 0;
  let extraCycles = 0;
  const scanoutWrite = (address, value) => {
    const { timing, pixels } = scanout;
    while (stallCursor < timing.stalls.length && timing.stalls[stallCursor] <= instructions) {
      extraCycles = timing.stalls[stallCursor + 1];
      stallCursor += 2;
    }
    if (address < VISIBLE_BYTES && timing.waitOffsetCycles + instructions + extraCycles
        <= TUNNEL_NORMAL_486_LINE_CYCLES[Math.floor(address / WIDTH)]) {
      pixels[address] = value;
    }
  };
  for (let ring = LAST_RING; ring >= FIRST_RING; ring -= 1) {
    instructions += 42; // CS:0329..039e, including the active-ring test.
    const centerX = pipeX[ring] - pipeX[5];
    const centerY = pipeY[ring] - pipeY[5];
    const radius = radiusByPipeIndex[ring];
    const color = (pipeColor[ring] + pascalRound(ring / 1.3)) & 255;
    // TUN10.PAS:161 `if bbc >= 64 then` skips the whole inline plot loop, so
    // a faded ring stops erasing its own oldpos slots as well as plotting.
    if (color < 64) {
      instructions += 2 + (ring !== FIRST_RING ? 2 : 0);
      continue;
    }

    instructions += 10; // CS:03a0..03bb, active ring setup.
    let tableOffset = radius * TUNNEL_RING_POINTS;
    for (let point = 0; point < TUNNEL_RING_POINTS; point += 1) {
      instructions += 3;
      if (scanout) scanoutWrite(oldPositions[oldSlot], 0);
      vram[oldPositions[oldSlot]] = 0;

      // The inline 8086 loop compares X as an unsigned word.  If it is out of
      // range, DI itself is retained in oldpos and erased on the next frame.
      let address = (pointX[tableOffset] + centerX) & 0xffff;
      instructions += 4;
      if (address <= 319) {
        const y = int16(pointY[tableOffset] + centerY);
        address = (address + sourceRowOffset(y)) & 0xffff;
        instructions += 5;
        if (scanout) scanoutWrite(address, color);
        vram[address] = color;
      }
      oldPositions[oldSlot] = address;
      oldSlot += 1;
      tableOffset += 1;
      instructions += 6;
    }
    instructions += 4 + (ring !== FIRST_RING ? 2 : 0);
  }
}

function advanceLogicalOnce(state) {
  const { sine, cosine } = TABLES;
  const { pipeX, pipeY, pipeColor } = state;
  // TUN10 calculates the new tail, shifts records 1..100 down to 0..99,
  // advances its counters, and only then assigns the new record's color.
  pipeX[100] = int16(
    cosine[state.sy & 2047]
      - sine[(state.sy * 3) & 4095]
      - cosine[state.sx & 2047],
  );
  pipeY[100] = int16(
    sine[(state.sx * 2) & 4095]
      - cosine[state.sx & 2047]
      + sine[0],
  );
  pipeX.copyWithin(0, 1, 101);
  pipeY.copyWithin(0, 1, 101);
  pipeColor.copyWithin(0, 1, 101);
  state.sy = (state.sy + 1) & 0xffff;
  state.sx = (state.sx + 1) & 0xffff;
  pipeColor[99] = (state.sy & 15) > 7 ? 128 : 64;
  if (state.logicalFrame >= FADE_INSERT_FRAME) pipeColor[99] = 0;
  state.logicalFrame += 1;
}

function drawDuration(logicalFrame, schedule) {
  return schedule.profileId === '386dx33'
      && logicalFrame >= schedule.doubleDrawStartFrame
      && logicalFrame < schedule.doubleDrawEndFrame
    ? 2
    : 1;
}

function createPresentationEvents(schedule) {
  const events = [];
  let drawStart = schedule.firstCompletionRetrace;
  let logicalFrame = schedule.initialLogicalFrame;
  let previousWaitCount = 1;

  while (logicalFrame <= TUNNEL_EXIT_FRAME) {
    const duration = drawDuration(logicalFrame, schedule);
    events.push(Object.freeze({
      completionRetrace: drawStart + duration - 1,
      logicalFrame,
      advanceCount: previousWaitCount,
    }));
    drawStart += duration;
    logicalFrame += previousWaitCount;
    previousWaitCount = duration;
  }
  return Object.freeze(events);
}

const PRESENTATION_EVENTS = Object.freeze(Object.fromEntries(
  Object.entries(TUNNEL_PACING_SCHEDULES).map(([profileId, schedule]) => [
    profileId, createPresentationEvents(schedule),
  ]),
));

export const TUNNEL_FINAL_PRESENTATION_RETRACES = Object.freeze(Object.fromEntries(
  Object.entries(PRESENTATION_EVENTS).map(([profileId, events]) => [
    profileId, events.at(-1).completionRetrace,
  ]),
));

function checkedRetrace(retrace) {
  if (!Number.isSafeInteger(retrace) || retrace < 0) {
    throw new RangeError('TUNNEL retrace must be a safe integer >= 0');
  }
  return retrace;
}

function eventIndexAt(retrace, events) {
  let low = 0;
  let high = events.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (events[middle].completionRetrace <= retrace) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

/** Return the last atomically completed source page visible on a wall retrace. */
export function tunnelPresentationFrameAt(retrace, pacing = 'ideal') {
  checkedRetrace(retrace);
  const profile = getPacingProfile(pacing);
  const eventIndex = eventIndexAt(retrace, PRESENTATION_EVENTS[profile.id]);
  return eventIndex < 0 ? -1 : PRESENTATION_EVENTS[profile.id][eventIndex].logicalFrame;
}

function processRetraceAt(localTime) {
  const seconds = Number.isFinite(localTime) ? Math.max(0, localTime) : 0;
  return Math.floor(seconds * TUNNEL_FRAME_RATE + 1e-7);
}

function createSimulation(initialLogicalFrame) {
  const simulation = createState();
  while (simulation.logicalFrame < initialLogicalFrame) advanceLogicalOnce(simulation);
  return simulation;
}

export class TunnelEffect {
  constructor({ pacing = 'ideal', normal486Scanout = false } = {}) {
    this.palette = TUNNEL_PALETTE;
    this.pacing = getPacingProfile(pacing);
    this.events = PRESENTATION_EVENTS[this.pacing.id];
    this.checkpoints = new Map();
    this.simulation = createSimulation(
      TUNNEL_PACING_SCHEDULES[this.pacing.id].initialLogicalFrame,
    );
    this.checkpoints.set(0, cloneState(this.simulation));
    this.lastRenderedEvent = -1;
    // The measured interrupt phases belong to the normal loader route only.
    // Completed VRAM remains independent of this optional scanout surface.
    this.normal486Scanout = normal486Scanout && this.pacing.id === '486dx33';
    this.scanoutPixels = this.normal486Scanout ? new Uint8Array(VISIBLE_BYTES) : null;
    this.blackScanout = this.normal486Scanout ? new Uint8Array(VISIBLE_BYTES) : null;
    this.lastScanoutEvent = -1;
  }

  restoreFor(targetEvent) {
    // A checkpoint at N contains the pixels displayed by event N-1 and the
    // source state ready to draw event N.
    // Scanout needs the page before the target's writes, even when the target
    // is exactly the completed page retained by a checkpoint.
    let checkpointFrame = Math.floor(
      (targetEvent + (this.normal486Scanout ? 0 : 1)) / CHECKPOINT_INTERVAL,
    )
      * CHECKPOINT_INTERVAL;
    while (!this.checkpoints.has(checkpointFrame)) checkpointFrame -= CHECKPOINT_INTERVAL;
    this.simulation = cloneState(this.checkpoints.get(checkpointFrame));
    this.lastRenderedEvent = checkpointFrame - 1;
    this.lastScanoutEvent = -1;
  }

  advanceTo(targetEvent) {
    if (targetEvent === this.lastRenderedEvent) return;
    if (targetEvent < this.lastRenderedEvent) this.restoreFor(targetEvent);

    while (this.lastRenderedEvent < targetEvent) {
      const event = this.events[this.lastRenderedEvent + 1];
      if (this.simulation.logicalFrame !== event.logicalFrame) {
        throw new Error('invalid TUNNEL pacing event sequence');
      }
      const timing = this.normal486Scanout && this.lastRenderedEvent + 1 === targetEvent
        ? tunnelNormal486TimingAt(event.logicalFrame) : null;
      if (timing) this.scanoutPixels.set(this.simulation.vram.subarray(0, VISIBLE_BYTES));
      drawCurrentPage(this.simulation, timing ? { timing, pixels: this.scanoutPixels } : null);
      for (let count = 0; count < event.advanceCount; count += 1) {
        advanceLogicalOnce(this.simulation);
      }
      this.lastRenderedEvent += 1;
      if (timing) this.lastScanoutEvent = this.lastRenderedEvent;
      const checkpointFrame = this.lastRenderedEvent + 1;
      if (checkpointFrame % CHECKPOINT_INTERVAL === 0
          && !this.checkpoints.has(checkpointFrame)) {
        this.checkpoints.set(checkpointFrame, cloneState(this.simulation));
      }
    }
  }

  writeScreen(screen, eventIndex) {
    if (eventIndex < 0) {
      screen.pixels.fill(0);
    } else {
      this.advanceTo(eventIndex);
      screen.pixels.set(this.simulation.vram.subarray(0, VISIBLE_BYTES));
    }
    screen.setPalette(this.palette);
  }

  eventAt(localTime, state) {
    const retrace = this.normal486Scanout && state?.processLocalMs !== undefined
      ? tunnelNormal486ProcessStateAt(state.processLocalMs).localRetrace
      : processRetraceAt(localTime);
    return eventIndexAt(retrace, this.events);
  }

  render(screen, localTime, state) {
    if (screen.width !== WIDTH || screen.height !== HEIGHT) {
      throw new RangeError('TunnelEffect requires the original 320x200 indexed framebuffer');
    }
    const eventIndex = this.eventAt(localTime, state);
    this.writeScreen(screen, eventIndex);
  }

  presentationFrame(localTime, state) {
    if (!this.normal486Scanout) return null;
    const eventIndex = this.eventAt(localTime, state);
    if (eventIndex < 0 && state?.processLocalMs !== undefined) {
      return { pixels: this.blackScanout, width: WIDTH, height: HEIGHT };
    }
    if (eventIndex < 0 || eventIndex !== this.lastScanoutEvent) return null;
    return { pixels: this.scanoutPixels, width: WIDTH, height: HEIGHT };
  }

  renderFinal(screen) {
    if (screen.width !== WIDTH || screen.height !== HEIGHT) {
      throw new RangeError('TunnelEffect requires the original 320x200 indexed framebuffer');
    }
    this.writeScreen(screen, this.events.length - 1);
  }
}
