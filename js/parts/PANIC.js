// PANICEND.EXE (SHUTDOWN.C): the TV-shutdown squeeze that closes TECHNO.
// It inherits TECHNO's full TROLL page, collapses it vertically, closes the
// remaining scanline horizontally, and pulses one dot before FOREST.

import { clamp } from '../runtime/MATH.js';
import { IndexedFramebuffer } from '../runtime/VGA.js';
import { panicNormal486StateAt } from '../runtime/PANIC_PACING.js';
import {
  component6,
  pacingProfileId,
  paletteToward,
  retraceAt,
  VGA_WHITE,
} from './BASE.js';
import { linkedTrollPalette } from './TECHNO.js';

export const PANIC_VERTICAL_SIZES = Object.freeze((() => {
  const sizes = [];
  for (let value = 32; value > 2; value = Math.trunc(value * 5 / 6)) sizes.push(value);
  return sizes;
})());
// SHUTDOWN.C:19,65-90 compiles without tw_opengraph and inherits TECHNO's
// 400-row, 160-byte-pitch raster. Wait 1 writes CRTC 09=0x41 while start
// 100*160 displays buffer rows 150..249 as a 100-row band. Wait 2 latches start
// zero and offset 0xa0, so display row r reads buffer row 2r and collapses the
// band to 50 rows (75..124). Wait 3 leaves that state unchanged.
export const PANIC_LEAD_BANDS = Object.freeze([100, 50, 50]);
// :80/:84 write fadepals[3] then fadepals[20], which the third wait holds.
const PANIC_LEAD_WHITENING = Object.freeze([3, 20, 20]);
// :116 steps x by 3 from 20 while x<=160: 47 blanking iterations ending at 158.
const PANIC_HORIZONTAL_FRAMES = 47;
// The squeeze ends at a=3 (:91). Its b=a/2=1 copyline (:101) puts picture row
// 400*1/3 on display row 100, and :104-105 then blank display rows 99 and 101,
// so that single scanline is what the horizontal close erases.
export const PANIC_CLOSING_SOURCE_ROW = (() => {
  const closing = PANIC_VERTICAL_SIZES[PANIC_VERTICAL_SIZES.length - 1];
  return Math.trunc(Math.trunc(closing / 2) * 400 / closing);
})();
export const PANIC_FIRST_AUTHORED_RETRACE = 1;
// The raster PANICEND inherits, before :67-70's CRTC 09 = 0x41 halves it:
// TECHNO's 400 single-scanline rows of 320 visible pixels.
export const PANIC_INHERITED_WIDTH = 320;
export const PANIC_INHERITED_HEIGHT = 400;
export const PANIC_PACING_SCHEDULES = Object.freeze({
  ideal: Object.freeze({ profileId: 'ideal', firstAuthoredRetrace: 1 }),
  '486dx33': Object.freeze({ profileId: '486dx33', firstAuthoredRetrace: -11 }),
  '386dx33': Object.freeze({ profileId: '386dx33', firstAuthoredRetrace: 13 }),
});

function panicPalette(source, whiten, whiteColorZero = false) {
  const output = paletteToward(source, VGA_WHITE, whiten);
  output[0] = whiteColorZero ? 252 : 0;
  output[1] = whiteColorZero ? 252 : 0;
  output[2] = whiteColorZero ? 252 : 0;
  return output;
}

// KOE.C:617-620 leaves the 400-row TROLL image at virtual columns 320..639.
// PANICPIC.LBM matches TROLL.UP; drawPanicBand's row subsampling applies only
// to the inherited 200-row logical page.
function inheritedTrollRaster(asset) {
  const pixels = new Uint8Array(PANIC_INHERITED_WIDTH * PANIC_INHERITED_HEIGHT);
  for (let y = 0; y < PANIC_INHERITED_HEIGHT; y += 1) {
    const sourceRow = clamp(y, 0, asset.height - 1) * asset.width;
    const targetRow = y * PANIC_INHERITED_WIDTH;
    for (let x = 0; x < PANIC_INHERITED_WIDTH; x += 1) {
      const sourceX = Math.trunc(x * asset.width / PANIC_INHERITED_WIDTH);
      pixels[targetRow + x] = asset.pixels[sourceRow + sourceX];
    }
  }
  return pixels;
}

function drawPanicBand(screen, asset, height) {
  const bandHeight = Math.max(1, height | 0);
  const top = 100 - Math.floor(bandHeight / 2);
  for (let y = 0; y < bandHeight; y += 1) {
    const sourceY = clamp(Math.trunc(y * 400 / bandHeight), 0, asset.height - 1);
    const sourceRow = sourceY * asset.width;
    const targetRow = (top + y) * screen.width;
    for (let x = 0; x < screen.width; x += 1) {
      const sourceX = Math.trunc(x * asset.width / screen.width);
      screen.pixels[targetRow + x] = asset.pixels[sourceRow + sourceX];
    }
  }
}

// ASMYT.ASM copies words in VGA write mode 1. Reading the second byte of a
// word replaces the latch, then BOTH destination bytes receive that latch.
// Keep all four planes: the 160-byte copies also overwrite the right-hand
// TROLL source page, so later copies must read the mutated VGA memory.
function squeezePages(asset) {
  const memory = new Uint8Array(65536 * 4);
  const source = inheritedTrollRaster(asset);
  for (let y = 0; y < 400; y += 1) {
    memory.set(source.subarray(y * 320, (y + 1) * 320), y * 640 + 320);
  }
  for (let y = 0; y < 100; y += 1) {
    memory.set(source.subarray(y * 4 * 320, (y * 4 + 1) * 320), (y + 150) * 640);
  }
  const latch = new Uint8Array(4);
  const copyline = (from, to) => {
    for (let word = 0; word < 80; word += 1) {
      const read = (from + word * 2 + 1) * 4;
      latch.set(memory.subarray(read, read + 4));
      memory.set(latch, (to + word * 2) * 4);
      memory.set(latch, (to + word * 2 + 1) * 4);
    }
  };
  const page = () => {
    const pixels = new Uint8Array(320 * 200);
    for (let y = 0; y < 200; y += 1) {
      pixels.set(memory.subarray(y * 1280, y * 1280 + 320), y * 320);
    }
    return pixels;
  };
  const pages = [];
  for (const size of PANIC_VERTICAL_SIZES) {
    for (let row = Math.trunc(size / 2); row <= size; row += 1) {
      copyline(0, 200 * 160 - row * 320);
      copyline(0, 200 * 160 + row * 320);
    }
    for (let row = 0; row < size; row += 1) {
      copyline(80 + Math.trunc(400 * row / size) * 160,
        200 * 160 + (row - Math.trunc(size / 2)) * 320);
    }
    pages.push(page());
  }
  // These two clears follow the final squeeze without an intervening wait.
  copyline(0, 202 * 160);
  copyline(0, 198 * 160);
  pages[pages.length - 1] = page();
  return pages;
}

export class PanicEffect {
  constructor(troll, { pacing = 'ideal', normal486Scanout = false } = {}) {
    this.troll = troll;
    const palette6 = Uint8Array.from(troll.palette, (value) => component6(value));
    this.basePalette = linkedTrollPalette(palette6);
    // The inherited 512-component upload commits only 170 complete RGB
    // triplets. getpal reads the committed DAC, excluding the two tail bytes.
    this.basePalette[510] = 0;
    this.basePalette[511] = 0;
    this.pacingId = pacingProfileId(pacing, 'PANIC');
    this.normal486Scanout = normal486Scanout && this.pacingId === '486dx33';
    this.timing = PANIC_PACING_SCHEDULES[this.pacingId];
    this.preHandoffRetraces = Math.max(0, -this.timing.firstAuthoredRetrace);
    this.closingSourceRow = clamp(PANIC_CLOSING_SOURCE_ROW, 0, troll.height - 1);
    // SHUTDOWN.C uses only fourteen distinct fadepals entries; cache them.
    this.panicPalettes = new Map();
    this.inheritedPresentation = Object.freeze({
      pixels: inheritedTrollRaster(troll),
      width: PANIC_INHERITED_WIDTH,
      height: PANIC_INHERITED_HEIGHT,
    });
  }

  panicPaletteFor(whiten, whiteColorZero = false) {
    const key = whiten * 2 + (whiteColorZero ? 1 : 0);
    let palette = this.panicPalettes.get(key);
    if (!palette) {
      palette = panicPalette(this.basePalette, whiten, whiteColorZero);
      this.panicPalettes.set(key, palette);
    }
    return palette;
  }

  renderInherited(screen) {
    // PANICEND begins with CPU-only preprocessing and preserves TECHNO's
    // final full TROLL page until its first explicit wait completes.
    screen.clear(0);
    drawPanicBand(screen, this.troll, 200);
    screen.setPalette(this.basePalette);
  }

  renderAuthoredRetrace(screen, authoredRetrace) {
    if (!Number.isSafeInteger(authoredRetrace) || authoredRetrace < 0) {
      throw new RangeError('PANIC authored retrace must be a safe integer >= 0');
    }
    const verticalStart = PANIC_LEAD_BANDS.length;
    const horizontalStart = verticalStart + PANIC_VERTICAL_SIZES.length;
    const pulseStart = horizontalStart + PANIC_HORIZONTAL_FRAMES;
    screen.clear(0);

    if (authoredRetrace < horizontalStart) {
      const index = clamp(authoredRetrace - verticalStart, 0, PANIC_VERTICAL_SIZES.length - 1);
      const height = authoredRetrace < verticalStart
        ? PANIC_LEAD_BANDS[authoredRetrace] : PANIC_VERTICAL_SIZES[index];
      if (authoredRetrace < verticalStart) drawPanicBand(screen, this.troll, height);
      else {
        this.squeezePages ??= squeezePages(this.troll);
        screen.pixels.set(this.squeezePages[index]);
      }
      const whitening = authoredRetrace < verticalStart
        ? PANIC_LEAD_WHITENING[authoredRetrace] : 63 - height;
      // SHUTDOWN.C explicitly makes colour zero white only after the first
      // fadepals[3] write. The following fadepals[20] write restores the
      // zero-initialised DAC entry and it remains black for the squeeze.
      screen.setPalette(this.panicPaletteFor(whitening, authoredRetrace === 0));
      return;
    }

    if (authoredRetrace < pulseStart) {
      this.squeezePages ??= squeezePages(this.troll);
      screen.pixels.set(this.squeezePages.at(-1));
      const edge = 20 + (authoredRetrace - horizontalStart) * 3;
      for (let x = 20; x <= edge; x += 3) {
        for (const column of [x, 320 - x, x + 1, 319 - x, x + 2, 318 - x, x + 3, 317 - x]) {
          screen.setPixel(column, 100, 0);
        }
      }
      // The dot write precedes the first pulse wait, so it is already present
      // in the last horizontal-close page with the preceding fade palette.
      if (authoredRetrace === pulseStart - 1) screen.setPixel(160, 100, 1);
      screen.setPalette(this.panicPaletteFor(60));
      return;
    }

    screen.setPixel(160, 100, 1);
    const pulseFrame = Math.min(59, authoredRetrace - pulseStart);
    const shade = Math.trunc(Math.cos(pulseFrame * Math.PI / 20) * 31 + 32);
    const palette = Uint8ClampedArray.from(this.panicPaletteFor(60));
    palette[3] = shade * 4;
    palette[4] = shade * 4;
    palette[5] = shade * 4;
    screen.setPalette(palette);
  }

  render(screen, localTime) {
    const frame = retraceAt(localTime);
    if (frame < this.timing.firstAuthoredRetrace) {
      this.renderInherited(screen);
      return;
    }
    this.renderAuthoredRetrace(screen, frame - this.timing.firstAuthoredRetrace);
  }

  presentationFrame(localTime, state = {}) {
    if (this.normal486Scanout && state.processLocalMs !== undefined) {
      const age = panicNormal486StateAt(state.processLocalMs);
      this.normalScreen ??= new IndexedFramebuffer();
      if (age < 0) this.renderInherited(this.normalScreen);
      else this.renderAuthoredRetrace(this.normalScreen, age);
      const raster = age < 0 ? this.inheritedPresentation : this.normalScreen;
      this.normalRgb6 ??= new Uint8Array(320 * 400 * 3);
      for (let pixel = 0; pixel < raster.pixels.length; pixel += 1) {
        const color = raster.pixels[pixel] * 3;
        for (let channel = 0; channel < 3; channel += 1) {
          this.normalRgb6[pixel * 3 + channel] = this.normalScreen.palette[color + channel] >> 2;
        }
      }
      return { pixels: raster.pixels, width: raster.width, height: raster.height,
        resolvedRgb6: this.normalRgb6.subarray(0, raster.pixels.length * 3) };
    }
    // CRTC 09 remains TECHNO's 400-row mode through the inherited lead. The
    // first wait writes 0x41, after which the 200-row logical page is physical.
    if (retraceAt(localTime) >= this.timing.firstAuthoredRetrace) return null;
    return this.inheritedPresentation;
  }
}
