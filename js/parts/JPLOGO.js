// JPLOGO.EXE (JP.C, with DOL.C's generated @zoom table): the Ice Kingdom
// picture scrolls in, then bounces as a jelly slab until it settles for U2E.

import { clamp } from '../runtime/MATH.js';
import { IndexedFramebuffer, expandPalette6 } from '../runtime/VGA.js';
import { JPLOGO_NORMAL_486_BOUNCE_FRAMES } from '../runtime/JPLOGO_HISTORY.js';
import { jpLogoNormal486StateAt, jpLogoNormal486RowDescriptor } from '../runtime/JPLOGO_TIMING.js';
import {
  JPLOGO_BOUNCE_FIRST_RETRACES,
  JPLOGO_PROCESS_LEAD_AUDIO_FRAMES,
  LOADER_SAMPLE_RATE,
} from '../runtime/LOADER_TIMING.js';
import {
  pacingProfileId,
  PALETTE_BYTES,
  retraceAt,
  TALL_PHYSICAL_HEIGHT,
  vgaPalette,
} from './BASE.js';

export function jpLogoPalette(asset) {
  const source = vgaPalette(asset?.palette ?? new Uint8Array(PALETTE_BYTES));
  const palette = new Uint8ClampedArray(PALETTE_BYTES);
  // JPLOGO's inittwk clears the complete DAC, then its linked _setpalarea
  // computes `2 * count + start` instead of `3 * count`. With start=0 and
  // count=256, only components 0..511 are copied from ICEKNGDM: color 170's
  // red/green survive, its blue and every color from 171 onward stay black.
  // State-faithful but visually inert: ICEKNGDM.LBM's highest used index is
  // 58, and JP.C's own remaps (64, 65) are written explicitly below.
  palette.set(source.subarray(0, 512));
  // JP.C additionally reserves index 64 as the replacement for transparent
  // source pixels and explicitly makes it black.
  palette.fill(0, 64 * 3, 65 * 3);
  return palette;
}

// JP.C:205 scrolls the finished 400-row page fully off, then :211-219 walks
// it back with an acceleration that grows by six each retrace.
const JELLY_SCROLL_OFFSETS = Object.freeze((() => {
  const offsets = [400];
  let acceleration = 64;
  let position = 400 * 64;
  while (position > 0) {
    position = Math.max(0, position - acceleration);
    acceleration += 6;
    offsets.push(Math.trunc(position / 64));
  }
  return offsets;
})());
const JELLY_STATIC_END_RETRACE = 2 + JELLY_SCROLL_OFFSETS.length;
export const JPLOGO_FIRST_BOUNCE_RETRACE = JELLY_STATIC_END_RETRACE + 1;
export const JPLOGO_SETTLED_SOURCE_RETRACE = 463;

function jellySchedule(profileId, firstVisibleRetrace, finalSettledRetrace, missingRanges) {
  return Object.freeze({
    profileId,
    firstVisibleRetrace,
    // 83 accelerated-scroll pages: starts 0..81 are consecutive; the final
    // page follows one missed retrace. The following tick is bounce frame 1.
    scrollLastRetrace: firstVisibleRetrace + 83,
    bounceFirstRetrace: firstVisibleRetrace + 84,
    finalSettledRetrace,
    bounceMissingRanges: Object.freeze(missingRanges.map((range) => Object.freeze([...range]))),
  });
}

// Completed-page ticks from tracker-aligned silent `SECOND 3` captures. JP.C
// ignores dis_waitb's return during the accelerated scroll, but its bounce
// adds the return value to `frame`; gaps therefore hold the last complete page
// and then skip the corresponding logical bounce frames. Raster tearing while
// a 400-line page is being built is intentionally outside this frame model.
export const JPLOGO_PACING_SCHEDULES = Object.freeze({
  '486dx33': jellySchedule('486dx33', JPLOGO_BOUNCE_FIRST_RETRACES['486dx33'] - 84, 486, [
    [115, 115], [119, 119], [121, 123], [127, 127], [200, 200],
    [202, 203], [207, 207], [352, 353], [355, 355], [371, 373],
    [375, 375], [387, 387], [395, 395], [421, 423], [431, 431],
    [435, 435], [441, 441], [452, 453], [455, 457], [459, 459],
    [463, 463], [469, 477], [480, 483],
  ]),
  '386dx33': jellySchedule('386dx33', JPLOGO_BOUNCE_FIRST_RETRACES['386dx33'] - 84, 513, [
    [149, 149], [226, 226], [229, 229], [379, 379], [399, 399],
    [482, 483], [498, 503], [507, 509],
  ]),
});

// JP.C:117-163 integrates the slab's top and bottom edges over 200 frames
// entirely in 16ths of a scanline, with `mika` as the bounce restitution and
// the sign-flip test at :142 damping y1. :164-171 then interpolates that into
// the 800-entry framey1t/framey2t tables doit() indexes per frame.
function jellyBounds() {
  const y1Frames = [];
  const y2Frames = [];
  let y1 = 0;
  let y1Velocity = 500;
  let y2 = 399 * 16;
  let y2Velocity = 500;
  let previousError = 0;
  let bounce = 1;
  let halted = false;
  for (let frame = 0; frame <= 200; frame += 1) {
    if (!halted) {
      y1 += y1Velocity;
      y2 += y2Velocity;
      y2Velocity += 16;
      if (y2 > 400 * 16) {
        y2 -= y2Velocity;
        y2Velocity = Math.trunc(-y2Velocity * bounce / 8);
        if (bounce < 4) bounce += 3;
      }
      y1Velocity += 16;
      const error = (y2 - y1) - 400 * 16;
      if ((error < 0) !== (previousError < 0)) y1Velocity = Math.trunc(y1Velocity * 7 / 8);
      previousError = error;
      y1Velocity += Math.trunc(error / 8);
      y2Velocity -= Math.trunc(error / 8);
    }
    if (frame > 90) {
      if (y2 >= 399 * 16) {
        y2 = 400 * 16;
        halted = true;
      } else {
        y2Velocity = 8;
      }
      y1 = y2 - 400 * 16;
    }
    y1Frames.push(y1);
    y2Frames.push(y2);
  }
  const interpolate = (values, frame) => {
    const base = Math.floor(frame / 4);
    const fraction = frame & 3;
    return Math.trunc((values[base] * (3 - fraction) + values[base + 1] * fraction) / 3);
  };
  return Object.freeze({ y1Frames, y2Frames, interpolate });
}

const JELLY_BOUNDS = jellyBounds();

// Regenerate JPLOGO/SIN1024.INC, the table indexed at JP.C:94.
export const JP_SINE_1024 = Int16Array.from({ length: 1024 }, (_value, index) => (
  clamp(Math.trunc(Math.sin(index * Math.PI * 2 / 1024) * 256), -255, 255)
));

function sine1024(index) {
  return JP_SINE_1024[index & 1023];
}

function jellyBounceGeometry(frame) {
  const bounceFrame = Math.min(511, frame - (JPLOGO_FIRST_BOUNCE_RETRACE - 1));
  const y1 = Math.trunc(JELLY_BOUNDS.interpolate(JELLY_BOUNDS.y1Frames, bounceFrame) / 16);
  const y2 = Math.trunc(JELLY_BOUNDS.interpolate(JELLY_BOUNDS.y2Frames, bounceFrame) / 16);
  const height = Math.max(1, y2 - y1);
  return { y1, y2, height, xScale: Math.trunc((400 - height) / 8) };
}

function jellyRowWidth(sourceY, xScale) {
  return (184 + Math.trunc((sine1024(Math.trunc(sourceY * 32 / 25)) * xScale + 32) / 64)) & ~1;
}

const JELLY_CLEARED_ROWS = new Map();

function clearedJellyRows(effect, observedFrames = null) {
  const key = observedFrames ? `${effect.pacingId}:normal` : effect.pacingId;
  if (JELLY_CLEARED_ROWS.has(key)) return JELLY_CLEARED_ROWS.get(key);
  const frames = observedFrames ?? (effect.timing
    ? Array.from(
      { length: effect.timing.finalSettledRetrace - effect.timing.bounceFirstRetrace + 1 },
      (_, age) => effect.sourceFrameAt((effect.timing.bounceFirstRetrace + age) / 70),
    )
    : Array.from({ length: 511 }, (_, age) => JPLOGO_FIRST_BOUNCE_RETRACE + age));
  const lastSourceY = new Int16Array(TALL_PHYSICAL_HEIGHT).fill(-1);
  const lastWidth = new Int16Array(TALL_PHYSICAL_HEIGHT).fill(-1);
  const cleared = new Uint8Array(TALL_PHYSICAL_HEIGHT);
  const rowsByFrame = new Map();
  let previousFrame = -1;
  for (const frame of frames) {
    if (frame === previousFrame) continue;
    previousFrame = frame;
    const { y1, y2, height, xScale } = jellyBounceGeometry(frame);
    const rows = new Uint8Array(TALL_PHYSICAL_HEIGHT);
    let hasClearedRow = false;
    for (let y = 0; y < TALL_PHYSICAL_HEIGHT; y += 1) {
      if (y < y1 || y >= y2) {
        // JP.C:85-103 clears this row without invalidating lasty/lasts.
        // When the same source row/width returns, the cache skips its redraw.
        cleared[y] = 1;
        continue;
      }
      const sourceY = Math.trunc((y - y1) * 400 / height);
      const width = jellyRowWidth(sourceY, xScale);
      if (lastSourceY[y] !== sourceY || lastWidth[y] !== width) {
        cleared[y] = 0;
        lastSourceY[y] = sourceY;
        lastWidth[y] = width;
      } else if (cleared[y]) {
        rows[y] = 1;
        hasClearedRow = true;
      }
    }
    if (hasClearedRow) rowsByFrame.set(frame, rows);
  }
  JELLY_CLEARED_ROWS.set(key, rowsByFrame);
  return rowsByFrame;
}

function drawJellyRow(target, asset, targetY, sourceY, width) {
  const requestedWidth = width & ~1;
  if (requestedWidth <= 0) return;
  // DOL.C:9-10,31-38 clamps generated @zoom widths to 140..244. Even width y
  // writes 160-y/2..160+y/2 inclusively and samples 185 entries, including the
  // sentinel color 65 at entry 184. Authored widths remain 164..224.
  const outputWidth = clamp(requestedWidth, 140, 244);
  const span = outputWidth + 1;
  const left = 160 - Math.trunc(outputWidth / 2);
  const sourceRow = clamp(sourceY, 0, asset.height - 1) * asset.width;
  for (let x = 0; x < span; x += 1) {
    const sourceIndex = Math.trunc((x * 185 + Math.trunc(span / 2)) / span);
    const value = sourceIndex === 184 ? 65 : asset.pixels[sourceRow + 70 + sourceIndex];
    target.setPixel(left + x, targetY, value === 0 ? 64 : value);
  }
}

const JELLY_ROW_STORES = new Map();

// DOL.C emits black margin stores first, followed by four planar passes.
// A source prefix therefore needs this ordering when scanout crosses a row.
function jellyRowStores(width) {
  if (JELLY_ROW_STORES.has(width)) return JELLY_ROW_STORES.get(width);
  const stores = [];
  const store = (offset, mask, ...sources) => stores.push({ offset, mask, sources });
  if (width === 0) {
    for (let x = 32; x < 288; x += 8) store(x / 4, 15, -1, -1);
  } else {
    const span = width + 1;
    const left = 160 - width / 2;
    const indices = Array.from({ length: 320 }, (_, x) => (
      x < left || x > 160 + width / 2 ? -1
        : Math.trunc(((x - left) * 185 + Math.trunc(span / 2)) / span)
    ));
    indices.fill(-2, 0, 32);
    indices.fill(-2, 288);
    for (const step of [8, 4]) {
      for (let x = 0; x < 320; x += step) {
        if (indices.slice(x, x + step).every(value => value === -1)) {
          store(x / 4, 15, ...Array(step / 4).fill(-1));
          indices.fill(-2, x, x + step);
        }
      }
    }
    for (let plane = 0; plane < 4; plane += 1) {
      for (let x = plane; x < 320; x += 8) {
        const a = indices[x], b = indices[x + 4];
        if (a === -2 && b === -2) continue;
        if (a === -2) store(Math.trunc(x / 4) + 1, 1 << plane, b);
        else if (b === -2) store(Math.trunc(x / 4), 1 << plane, a);
        else store(Math.trunc(x / 4), 1 << plane, a, b);
      }
    }
  }
  JELLY_ROW_STORES.set(width, stores);
  return stores;
}

// JP.C:85-103 and :207-210 always write all 400 physical rows. `rowStep` is 1
// for 320x400 presentation and 2 for the even-scanline 320x200 inheritance page.
function drawJellyPage(target, asset, frame, clearedRows = null) {
  const rowStep = Math.max(1, Math.round(TALL_PHYSICAL_HEIGHT / target.height));
  // JPLOGO's mode setup clears the full VGA page to index 0. Only zeroes
  // copied from inside the 184-pixel artwork crop are remapped to index 64;
  // the untouched margins remain index 0 for U2E to inherit.
  target.clear(0);
  if (frame < 2) {
    // JP.C performs two setup waits before the accelerated hardware scroll.
    // The mode has been cleared, so neither wait displays the full crop.
    return;
  }
  if (frame < 2 + JELLY_SCROLL_OFFSETS.length - 1) {
    // The whole picture is already in the buffer (:207-210); scrolly() only
    // moves the display start, so physical row y shows picture row y+offset.
    const offset = JELLY_SCROLL_OFFSETS[frame - 1];
    for (let y = 0; y < target.height; y += 1) {
      const sourceY = y * rowStep + offset;
      if (sourceY < asset.height) drawJellyRow(target, asset, y, sourceY, 184);
    }
    return;
  }
  if (frame <= JELLY_STATIC_END_RETRACE) {
    for (let y = 0; y < target.height; y += 1) {
      drawJellyRow(target, asset, y, y * rowStep, 184);
    }
    return;
  }
  if (frame < JPLOGO_FIRST_BOUNCE_RETRACE) return;
  // doit() (JP.C:72-104) holds y1/y2 at frame 511 once `frame>511`.
  const { y1, y2, height, xScale } = jellyBounceGeometry(frame);
  for (let y = 0; y < target.height; y += 1) {
    // JP.C:93 evaluates `b=(y-y1)*400/(y2-y1)` per physical row.
    const physicalY = y * rowStep;
    if (physicalY < y1 || physicalY >= y2 || clearedRows?.[physicalY]) continue;
    const sourceY = Math.trunc((physicalY - y1) * 400 / height);
    const width = jellyRowWidth(sourceY, xScale);
    drawJellyRow(target, asset, y, sourceY, width);
  }
}

export class JellyEffect {
  constructor(asset, { pacing = 'ideal', normal486Scanout = false } = {}) {
    this.asset = asset;
    this.palette = jpLogoPalette(asset);
    this.pacingId = pacingProfileId(pacing, 'JPLOGO');
    this.normal486Scanout = normal486Scanout && this.pacingId === '486dx33';
    this.normalRowCache = new Map();
    this.normalCaptureFrame = -1;
    this.timing = this.pacingId === 'ideal' ? null : JPLOGO_PACING_SCHEDULES[this.pacingId];
    this.presentationPage = new IndexedFramebuffer(asset.width, TALL_PHYSICAL_HEIGHT);
    this.presentation = Object.freeze({
      pixels: this.presentationPage.pixels,
      width: this.presentationPage.width,
      height: this.presentationPage.height,
    });
    this.presentationSourceFrame = null;
    // Sparse row masks reconstruct the release's cache history during seeks.
    // Build once per profile, accounting for source frames skipped by waitb.
    this.clearedRowsByFrame = clearedJellyRows(this);
  }

  /** JP.C's source retrace index, or -1 while the part is not yet visible. */
  sourceFrameAt(localTime) {
    const processTime = Math.max(0, Number(localTime) || 0);
    let activeTime = processTime - JPLOGO_PROCESS_LEAD_AUDIO_FRAMES / LOADER_SAMPLE_RATE;
    let frame = retraceAt(activeTime);
    if (this.timing) {
      const trackerRetrace = retraceAt(processTime);
      activeTime = trackerRetrace < this.timing.firstVisibleRetrace ? -1 : processTime;
      if (activeTime >= 0 && trackerRetrace < this.timing.bounceFirstRetrace) {
        const elapsed = trackerRetrace - this.timing.firstVisibleRetrace;
        const scrollIndex = elapsed <= 81 ? elapsed
          : trackerRetrace < this.timing.scrollLastRetrace ? 81 : 82;
        frame = 2 + scrollIndex;
      } else if (activeTime >= 0) {
        if (trackerRetrace >= this.timing.finalSettledRetrace) {
          frame = JPLOGO_SETTLED_SOURCE_RETRACE;
        } else {
          let completedRetrace = Math.min(trackerRetrace, this.timing.finalSettledRetrace);
          for (const [first, last] of this.timing.bounceMissingRanges) {
            if (completedRetrace >= first && completedRetrace <= last) {
              completedRetrace = first - 1;
              break;
            }
          }
          const bounceFrame = Math.min(
            511,
            completedRetrace - (this.timing.bounceFirstRetrace - 1),
          );
          frame = JPLOGO_FIRST_BOUNCE_RETRACE - 1 + bounceFrame;
          // The in-place 400-line render does not expose a fully completed
          // settled page before the capture's final-settled boundary.
          frame = Math.min(frame, JPLOGO_SETTLED_SOURCE_RETRACE - 1);
        }
      }
    }
    return activeTime < 0 ? -1 : frame;
  }

  presentationFrame(localTime, state = null) {
    if (this.normal486Scanout) {
      this.renderNormal486(state?.processLocalMs ?? localTime * 1000);
      return this.normalPresentation;
    }
    const frame = this.sourceFrameAt(localTime);
    if (this.presentationSourceFrame !== frame) {
      drawJellyPage(this.presentationPage, this.asset, frame, this.clearedRowsByFrame.get(frame));
      this.presentationSourceFrame = frame;
    }
    return this.presentation;
  }

  // U2E inherits the completed VGA page after JPLOGO returns. The normal
  // route skips different bounce frames from START 3, which changes the
  // stale row cache even after the slab settles. Replay that observed source
  // history instead of borrowing the partial-start terminal page.
  terminalPresentationFrame({ normal486 = false } = {}) {
    if (!normal486 || this.pacingId !== '486dx33') {
      const retrace = this.timing?.finalSettledRetrace
        ?? JPLOGO_FIRST_BOUNCE_RETRACE + 510;
      const lead = this.timing ? 0 : JPLOGO_PROCESS_LEAD_AUDIO_FRAMES / LOADER_SAMPLE_RATE;
      return this.presentationFrame(retrace / 70 + lead);
    }
    if (!this.normalTerminalPresentation) {
      const frames = JPLOGO_NORMAL_486_BOUNCE_FRAMES.map(
        frame => JPLOGO_FIRST_BOUNCE_RETRACE - 1 + frame,
      );
      const page = new IndexedFramebuffer(this.asset.width, TALL_PHYSICAL_HEIGHT);
      const frame = frames.at(-1);
      drawJellyPage(page, this.asset, frame, clearedJellyRows(this, frames).get(frame));
      this.normalTerminalPresentation = Object.freeze({
        pixels: page.pixels, width: page.width, height: page.height,
      });
    }
    return this.normalTerminalPresentation;
  }

  normalRowPixels(index) {
    if (this.normalRowCache.has(index)) return this.normalRowCache.get(index);
    const row = jpLogoNormal486RowDescriptor(index);
    const pixels = new Uint8Array(320);
    if (row[1] > 0) {
      drawJellyRow({ setPixel(x, _y, color) { pixels[x] = color; } }, this.asset, 0, row[0], row[1]);
    }
    if (row.length === 5) {
      const [, , sourceY, width, prefix] = row;
      const stores = jellyRowStores(width);
      for (let instruction = 0; instruction < prefix; instruction += 1) {
        const { offset, mask, sources } = stores[instruction];
        for (let byte = 0; byte < sources.length; byte += 1) {
          const source = sources[byte];
          const color = source < 0 ? 0 : source === 184 ? 65
            : this.asset.pixels[sourceY * this.asset.width + 70 + source] || 64;
          for (let plane = 0; plane < 4; plane += 1) {
            if (mask & (1 << plane)) pixels[(offset + byte) * 4 + plane] = color;
          }
        }
      }
    }
    this.normalRowCache.set(index, pixels);
    return pixels;
  }

  renderNormal486(processLocalMs) {
    const state = jpLogoNormal486StateAt(processLocalMs);
    if (state.captureFrame !== this.normalCaptureFrame) {
      for (let y = 0; y < 400; y += 1) {
        this.presentationPage.pixels.set(this.normalRowPixels(state.rowIds[y]), y * 320);
      }
      this.normalPalette = expandPalette6(state.palette6);
      this.normalPresentation = {
        pixels: this.presentationPage.pixels, width: 320, height: 400,
        paletteEvents: state.paletteEvents,
      };
      this.normalCaptureFrame = state.captureFrame;
    }
  }

  render(screen, localTime, state = null) {
    if (this.normal486Scanout) {
      this.renderNormal486(state?.processLocalMs ?? localTime * 1000);
      const step = Math.max(1, Math.round(400 / screen.height));
      for (let y = 0; y < screen.height; y += 1) {
        screen.pixels.set(this.presentationPage.pixels.subarray(y * step * 320, y * step * 320 + 320), y * 320);
      }
      screen.setPalette(this.normalPalette);
      return;
    }
    const frame = this.sourceFrameAt(localTime);
    drawJellyPage(screen, this.asset, frame, this.clearedRowsByFrame.get(frame));
    screen.setPalette(this.palette);
  }
}
