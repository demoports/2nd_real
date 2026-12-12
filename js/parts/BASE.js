// Shared retrace clocks, palette mixing, glyph-atlas parsing, 400-line blits,
// and fades for the still and near-still executables.

import { clamp } from '../runtime/MATH.js';

// Integer 70 Hz retraces make direct seeks match uninterrupted playback.
export const STILL_FRAME_RATE = 70;
export const VGA_WHITE = 63;
export const PALETTE_BYTES = 256 * 3;
// BEG, END and JPLOGO all clear CRTC register 9 and display 400 distinct
// scanlines from a 320-pixel-wide page.
export const TALL_PHYSICAL_HEIGHT = 400;

export function pacingProfileId(pacing, label) {
  const value = typeof pacing === 'string' ? pacing : pacing?.id;
  if (typeof value !== 'string') {
    throw new TypeError(`${label} pacing must be a profile name or resolved profile`);
  }
  const key = value.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (key === 'ideal' || key === 'default') return 'ideal';
  if (key === '486dx33' || key === 'calibrated486dx33') return '486dx33';
  if (key === '386dx33' || key === 'calibrated386dx33') return '386dx33';
  throw new RangeError(`unknown ${label} pacing profile: ${value}`);
}

export function retraceAt(time) {
  return Math.max(0, Math.floor(Math.max(0, time) * STILL_FRAME_RATE + 1e-7));
}

// FC's LBM converters reduced CMAP bytes with integer `/ 4`, yielding legal
// 0..63 DAC components. Palette length is validated by the caller.
export function component6(value) {
  return value >> 2;
}

function paletteFromVgaMixer(source, mixer, colorCount = 256) {
  const limit = Math.min(colorCount * 3, PALETTE_BYTES);
  if (!source || source.length < limit) {
    throw new RangeError(`VGA palette source needs ${limit} components`);
  }
  const output = new Uint8ClampedArray(PALETTE_BYTES);
  for (let index = 0; index < limit; index += 1) {
    // Every mixer below already truncates to a 0..63 DAC component.
    const mixed = mixer(component6(source[index]), index);
    if (!Number.isInteger(mixed) || mixed < 0 || mixed > VGA_WHITE) {
      throw new RangeError(`VGA mixer produced ${mixed} outside 0..${VGA_WHITE}`);
    }
    output[index] = mixed * 4;
  }
  return output;
}

export function paletteToward(source, target6, targetWeight, denominator = 64, colorCount = 256) {
  const weight = clamp(Math.trunc(targetWeight), 0, denominator);
  return paletteFromVgaMixer(source, (base) => (
    Math.trunc((target6 * weight + base * (denominator - weight)) / denominator)
  ), colorCount);
}

export function paletteAmount(source, sourceWeight, denominator, colorCount = 256) {
  const weight = clamp(Math.trunc(sourceWeight), 0, denominator);
  return paletteFromVgaMixer(source, (base) => Math.trunc(base * weight / denominator), colorCount);
}

export function vgaPalette(source, colorCount = 256) {
  return paletteFromVgaMixer(source, (base) => base, colorCount);
}

// CREDITS/MAIN.C:250-271 and ENDSCRL/MAIN.C:103-124 map consecutive nonblank
// atlas spans through an order string, then add a blank space glyph. The
// released atlases also have a blank span at their right edge.
export function makeGlyphAtlas(asset, order, spaceWidth) {
  if (!asset?.pixels || !asset.width || !asset.height) return null;
  const glyphs = new Map();
  let x = 0;
  for (const character of order) {
    while (x < asset.width && columnEmpty(asset, x)) x += 1;
    const start = x;
    while (x < asset.width && !columnEmpty(asset, x)) x += 1;
    if (x > start) glyphs.set(character, [start, x - start]);
  }
  glyphs.set(' ', [Math.max(0, asset.width - spaceWidth), spaceWidth]);
  return Object.freeze({ asset, glyphs, spaceWidth });
}

function columnEmpty(asset, x) {
  for (let y = 0; y < asset.height; y += 1) {
    if (asset.pixels[y * asset.width + x]) return false;
  }
  return true;
}

export function tallFadePalette(source, pictureAmount, denominator = 128) {
  const amount = clamp(Math.trunc(pictureAmount), 0, denominator);
  const output = paletteFromVgaMixer(source, (base) => Math.trunc(
    ((denominator - amount) * VGA_WHITE + base * amount) / denominator,
  ), 255);
  // BEG and END deliberately leave hardware color 255 black.
  output.fill(0, 255 * 3);
  return output;
}

export function partialDacWrite(palette, componentCount, lastColorBlack = false) {
  const output = new Uint8ClampedArray(PALETTE_BYTES).fill(VGA_WHITE << 2);
  if (lastColorBlack) output.fill(0, 255 * 3);
  output.set(palette.subarray(0, componentCount), 0);
  return output;
}

// BEG.C:40-78 and END.C:67-99 clear CRTC register 9 and blit all 400 rows.
// `rowStep` is 2 for the inherited 320x200 page and 1 for physical presentation.
export function centeredTallImage(screen, asset, rowStep = 2) {
  for (let y = 0; y < screen.height; y += 1) {
    const sourceLine = clamp(y * rowStep, 0, asset.height - 1);
    const sourceOffsetPixels = sourceLine * asset.width;
    const targetOffset = y * screen.width;
    if (asset.width === screen.width) {
      screen.pixels.set(asset.pixels.subarray(sourceOffsetPixels, sourceOffsetPixels + screen.width), targetOffset);
    } else {
      for (let x = 0; x < screen.width; x += 1) {
        const sx = clamp(Math.floor(x - screen.width / 2 + asset.width / 2), 0, asset.width - 1);
        screen.pixels[targetOffset + x] = asset.pixels[sourceOffsetPixels + sx];
      }
    }
  }
}

export class TallStillEffect {
  constructor(asset, {
    fromWhite = true,
    fadeIn = 128 / STILL_FRAME_RATE,
    fadeOut = 0,
    // BEG waits 32 retraces, then its c=0 palette iteration waits once more
    // and remains white. c=1 is the first non-white page at retrace 34.
    fadeDelay = fromWhite ? 33 / STILL_FRAME_RATE : 0,
  } = {}) {
    this.asset = asset;
    this.fromWhite = fromWhite;
    this.fadeInFrames = Math.round(fadeIn * STILL_FRAME_RATE);
    this.fadeOutFrames = Math.round(fadeOut * STILL_FRAME_RATE);
    this.fadeDelayFrames = Math.round(fadeDelay * STILL_FRAME_RATE);
    // Settled DAC shared by every fade of this asset.
    this.assetPalette = vgaPalette(asset.palette);
    // Both fades are pure in (asset palette, iteration).
    this.fadeInPalettes = new Map();
    this.fadeOutPalettes = new Map();
    // BEG.C:74-78 and END.C:95-99 present 320x400 while retaining the
    // even-scanline 320x200 page inherited by later parts.
    this.presentation = Object.freeze({
      pixels: new Uint8Array(asset.width * TALL_PHYSICAL_HEIGHT),
      width: asset.width,
      height: TALL_PHYSICAL_HEIGHT,
    });
    centeredTallImage(this.presentation, asset, 1);
  }

  presentationFrame() {
    return this.presentation;
  }

  /** The DAC this retrace uploads, before any partial-write truncation. */
  paletteAt(localTime, state = {}) {
    const frame = retraceAt(localTime);
    let palette = this.assetPalette;
    if (this.fadeInFrames > 0 && frame <= this.fadeDelayFrames + this.fadeInFrames) {
      const fadeFrame = clamp(frame - this.fadeDelayFrames, 0, this.fadeInFrames);
      palette = this.fadeInPalettes.get(fadeFrame);
      if (!palette) {
        palette = this.fromWhite
          ? tallFadePalette(this.asset.palette, fadeFrame, this.fadeInFrames)
          : paletteAmount(this.asset.palette, fadeFrame, this.fadeInFrames);
        this.fadeInPalettes.set(fadeFrame, palette);
      }
    }
    const explicitFadeStart = Number.isSafeInteger(state.fadeOutStartRetrace)
      ? Math.max(0, state.fadeOutStartRetrace) : null;
    if (this.fadeOutFrames > 0
        && (explicitFadeStart !== null || Number.isFinite(state.duration))) {
      // END polls after a wait, then each fade iteration waits before its DAC
      // write. Thus c=63 appears one retrace after the poll and c=0 at CRED.
      // Partial starts supply their process-local boundary; duration is the fallback.
      const fadeStart = explicitFadeStart ?? Math.max(
        0, Math.round(state.duration * STILL_FRAME_RATE) - this.fadeOutFrames + 1,
      );
      if (frame >= fadeStart) {
        const sourceWeight = clamp(this.fadeOutFrames - 1 - (frame - fadeStart), 0, this.fadeOutFrames);
        palette = this.fadeOutPalettes.get(sourceWeight);
        if (!palette) {
          palette = paletteAmount(this.asset.palette, sourceWeight, this.fadeOutFrames, 255);
          // END leaves hardware colour 255 out of both partial DAC writes.
          palette.fill(0, 255 * 3);
          this.fadeOutPalettes.set(sourceWeight, palette);
        }
      }
    }
    return palette;
  }

  render(screen, localTime, state = {}) {
    centeredTallImage(screen, this.asset);
    screen.setPalette(this.paletteAt(localTime, state));
  }
}
