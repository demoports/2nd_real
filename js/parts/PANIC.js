// PANICEND.EXE (SHUTDOWN.C): the TV-shutdown squeeze that closes TECHNO.
// It inherits TECHNO's full TROLL page, collapses it vertically, closes the
// remaining scanline horizontally, and pulses one dot before FOREST.

import { clamp } from '../runtime/MATH.js';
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

export class PanicEffect {
  constructor(troll, { pacing = 'ideal' } = {}) {
    this.troll = troll;
    const palette6 = Uint8Array.from(troll.palette, (value) => component6(value));
    this.basePalette = linkedTrollPalette(palette6);
    this.pacingId = pacingProfileId(pacing, 'PANIC');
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
      drawPanicBand(screen, this.troll, height);
      const whitening = authoredRetrace < verticalStart
        ? PANIC_LEAD_WHITENING[authoredRetrace] : 63 - height;
      // SHUTDOWN.C explicitly makes colour zero white only after the first
      // fadepals[3] write. The following fadepals[20] write restores the
      // zero-initialised DAC entry and it remains black for the squeeze.
      screen.setPalette(this.panicPaletteFor(whitening, authoredRetrace === 0));
      return;
    }

    if (authoredRetrace < pulseStart) {
      // SHUTDOWN.C:116 runs `for(x=20;x<=160;x+=3)`, so the last blanking
      // iteration is x=158 and `edge` never needs clamping. Each iteration
      // clears x..x+3 on the left and 317-x..320-x on the right (:119-126),
      // leaving the inclusive interval [x+4, 316-x] -- odd length, symmetric
      // about 160.
      const edge = 20 + (authoredRetrace - horizontalStart) * 3;
      for (let x = edge + 4; x <= 316 - edge; x += 1) {
        const sourceX = Math.trunc(x * this.troll.width / screen.width);
        screen.setPixel(
          x, 100,
          this.troll.pixels[this.closingSourceRow * this.troll.width + sourceX],
        );
      }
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

  presentationFrame(localTime) {
    // CRTC 09 remains TECHNO's 400-row mode through the inherited lead. The
    // first wait writes 0x41, after which the 200-row logical page is physical.
    if (retraceAt(localTime) >= this.timing.firstAuthoredRetrace) return null;
    return this.inheritedPresentation;
  }
}
