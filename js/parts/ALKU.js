// ALKU's cards and 704-pixel Mode-X panorama, translated from MAIN.C,
// ASMYT.ASM, TWEAK.ASM and COPPER.ASM. The panorama retains four VGA planes,
// alternating 352-pixel pages, XOR text deltas and 70 Hz copper palette state.
// Presentation publishes the authored 320x400 raster; inherited effects use
// its even-row 320x200 subsample.

import { INTRO_SYNC_CUES, introSyncCuesForPacing } from '../TIMELINE.js';
import { getPacingProfile } from '../runtime/PACING.js';
import {
  ALKU_NORMAL_486_OPERATIONS, ALKU_NORMAL_486_PALETTES,
  alkuNormal486StateAt,
} from '../runtime/ALKU_PACING.js';

const SOURCE_RATE = 70;
const WIDTH = 320;
const HEIGHT = 200;
const PHYSICAL_HEIGHT = 400;
const PLANE_BYTES = 65536;
const VIRTUAL_PITCH = 176;
const PAGE_OFFSET = 88;
const SCROLL_RETRACES = 9;
const TBUF_WIDTH = 352;
const TBUF_HEIGHT = 186;
const TBUF_CLEAR_BYTES = 186 * 320; // Deliberate source bug: not sizeof(tbuf).
const PICTURE_FADE_RETRACES = 128;
const TEXT_FADE_RETRACES = 64;
const CARD_FADE_RETRACES = 64;
const CARD_HOLD_RETRACES = 300;
const CARD_RETRACES = CARD_FADE_RETRACES * 2 + CARD_HOLD_RETRACES;
// MAIN.C:40's exact fonaorder ends `* = '`, assigning the 9px/3px spans to
// `=`/`'`. CP437 bytes 8f/99 also name two 215px wordmarks used by card 3.
// Byte 8f occurs three times; C's repeated `fonap[*fonaorder]=b` leaves its
// final assignment on the wordmark rather than the 3px spans at 937/943.
const FONT_ORDER = 'ABCDEFGHIJKLMNOPQRSTUVWXabcdefghijklmnopqrstuvwxyz0123456789!?,.:\u008f\u008f()+-*=\'\u008f\u0099';
// HOI.IN0, which INCLUDE.ASM links into hzpic, deliberately replaces the
// first three HOI.LBM colours with these grayscale font-bank anchors. The
// picture pixels and every other palette component remain identical to the
// LBM; using its unpatched CMAP makes all three title shades almost black.
const LINKED_FONT_BANK_ANCHORS_6 = Object.freeze([
  10, 10, 10,
  30, 30, 30,
  63, 63, 63,
]);

const CARD_SPECS = Object.freeze([
  Object.freeze({ cue: 1, lines: [['A', 120], ['Future Crew', 160], ['Production', 200]] }),
  Object.freeze({ cue: 2, lines: [['First Presented', 160], ['at Assembly 93', 200]] }),
  Object.freeze({ cue: 3, lines: [['in', 120], ['\u008f', 160], ['\u0099', 179]] }),
]);

// `capturePerSource` maps soundtrack time to the observed machine clock.
const DOSBOX_CAPTURE_RATE = 2_190_197 / 31_250;
const I486_VGA_RATE = 99_999_999 / 1_436_800;

export const ALKU_PACING_SCHEDULES = Object.freeze({
  ideal: Object.freeze({ identity: true }),
  '486dx33': Object.freeze({
    identity: false,
    captureRate: I486_VGA_RATE,
    capturePerSource: 28_799 / 28_600,
    captureOffset: 0,
    cardStartFrames: Object.freeze([1130, 1690, 2148]),
    panoramaStartFrame: 2655,
  }),
  '386dx33': Object.freeze({
    identity: false,
    captureRate: DOSBOX_CAPTURE_RATE,
    capturePerSource: 1.0033296703296706,
    captureOffset: -0.5151355311355439,
    cardStartFrames: Object.freeze([1110, 1671, 2131]),
    panoramaStartFrame: 2632,
  }),
});

function calibratedCaptureFrame(localTime, timing) {
  return Math.floor(
    (Math.max(0, localTime) * timing.capturePerSource + timing.captureOffset)
      * timing.captureRate + 1e-7,
  );
}

export function alkuPresentationAt(localTime, pacing = 'ideal') {
  const profile = getPacingProfile(typeof pacing === 'string' ? pacing : pacing?.id ?? pacing);
  const timing = ALKU_PACING_SCHEDULES[profile.id];
  if (timing.identity) {
    let available = 0;
    for (let cardIndex = 0; cardIndex < CARD_SPECS.length; cardIndex += 1) {
      const start = Math.max(INTRO_SYNC_CUES[CARD_SPECS[cardIndex].cue].time, available);
      const end = start + CARD_RETRACES / SOURCE_RATE;
      if (localTime >= start && localTime < end) {
        return Object.freeze({
          profileId: profile.id,
          phase: 'card',
          cardIndex,
          sourceRetrace: retraceAt(localTime - start),
        });
      }
      available = end;
    }
    if (localTime < INTRO_SYNC_CUES[4].time) {
      return Object.freeze({ profileId: profile.id, phase: 'blank' });
    }
    return Object.freeze({
      profileId: profile.id,
      phase: 'panorama',
      sourceRetrace: retraceAt(localTime - INTRO_SYNC_CUES[4].time),
    });
  }

  const captureFrame = calibratedCaptureFrame(localTime, timing);
  for (let cardIndex = 0; cardIndex < timing.cardStartFrames.length; cardIndex += 1) {
    const sourceRetrace = captureFrame - timing.cardStartFrames[cardIndex];
    if (sourceRetrace >= 0 && sourceRetrace < CARD_RETRACES) {
      return Object.freeze({
        profileId: profile.id,
        phase: 'card',
        cardIndex,
        sourceRetrace,
        captureFrame,
      });
    }
  }
  if (captureFrame < timing.panoramaStartFrame) {
    return Object.freeze({ profileId: profile.id, phase: 'blank', captureFrame });
  }
  return Object.freeze({
    profileId: profile.id,
    phase: 'panorama',
    sourceRetrace: captureFrame - timing.panoramaStartFrame,
    captureFrame,
  });
}

const CAPTIONS = Object.freeze([
  Object.freeze([['Graphics', 50], ['Marvel', 90], ['Pixel', 130]]),
  Object.freeze([['Music', 50], ['Purple Motion', 90], ['Skaven', 130]]),
  Object.freeze([['Code', 30], ['Psi', 70], ['Trug', 110], ['Wildfire', 148]]),
  Object.freeze([['Additional Design', 50], ['Abyss', 90], ['Gore', 130]]),
  Object.freeze([]),
]);

function retraceAt(time) {
  return Math.max(0, Math.floor(Math.max(0, time) * SOURCE_RATE + 1e-7));
}

// Indexed assets always carry a full 768-byte 8-bit palette
// (js/runtime/ASSETS.js emptyPalette), so every component is defined here.
function component6(value) {
  return Math.max(0, Math.min(63, Math.floor(value / 4)));
}

function expand6(source) {
  const palette = new Uint8ClampedArray(768);
  for (let index = 0; index < palette.length; index += 1) palette[index] = source[index] << 2;
  return palette;
}

function makePalettes(source) {
  const original = new Uint8Array(768);
  for (let index = 0; index < original.length; index += 1) {
    original[index] = component6(source[index]);
  }
  original.set(LINKED_FONT_BANK_ANCHORS_6, 3);
  const base = Uint8Array.from(original);
  const text = new Uint8Array(768);
  const card = new Uint8Array(768);
  text.set(original.subarray(0, 64 * 3), 0);
  for (let bank = 1; bank <= 3; bank += 1) {
    for (let color = 0; color < 64; color += 1) {
      for (let component = 0; component < 3; component += 1) {
        const anchor = original[bank * 3 + component];
        const low = original[color * 3 + component];
        const target = (bank * 64 + color) * 3 + component;
        text[target] = Math.trunc((anchor * 63 + low * (63 - anchor)) / 64);
        card[target] = anchor;
      }
    }
  }
  for (let index = 64 * 3; index < 768; index += 1) base[index] = base[index - 64 * 3];
  return Object.freeze({
    base6: base,
    text6: text,
    card6: card,
    base: expand6(base),
    text: expand6(text),
    card: expand6(card),
  });
}

function makeCopperFade(from, to, frames) {
  const integer = Uint8Array.from(from);
  const fraction = new Uint8Array(768);
  const delta = Int16Array.from({ length: 768 }, (_value, index) => (
    Math.trunc((to[index] - from[index]) * 256 / frames)
  ));
  const output = [expand6(integer)];
  for (let frame = 0; frame < frames; frame += 1) {
    for (let component = 0; component < 768; component += 1) {
      const word = delta[component] & 0xffff;
      const fractional = fraction[component] + (word & 0xff);
      fraction[component] = fractional & 0xff;
      integer[component] = (integer[component] + (word >>> 8) + (fractional > 255 ? 1 : 0)) & 0xff;
    }
    output.push(expand6(integer));
  }
  return Object.freeze(output);
}

function makeDofade(from, to) {
  return Object.freeze(Array.from({ length: 64 }, (_value, amount) => {
    const palette6 = new Uint8Array(768);
    for (let component = 0; component < 768; component += 1) {
      palette6[component] = (from[component] * (64 - amount) + to[component] * amount) >> 6;
    }
    return expand6(palette6);
  }));
}

// Palette arithmetic used by the released dofade/copper callbacks. Kind8
// retains the signed net copper steps during the terminal busy loop, including
// byte wrapping before the VGA DAC masks each component to six bits.
export function alkuPaletteFromRecipe(palettes, kind, amount) {
  const output = new Uint8Array(768);
  const base = palettes.base6, text = palettes.text6, card = palettes.card6;
  for (let component = 0; component < 768; component += 1) {
    let value;
    switch (kind) {
      case 0: value = 0; break;
      case 1: value = base[component]; break;
      case 2: value = card[component] * amount / 64; break;
      case 3: value = card[component] * (64 - amount) / 64; break;
      case 4: value = base[component] * amount / 128; break;
      case 5: case 8: value = base[component] + (text[component] - base[component]) * amount / 64; break;
      case 6: value = text[component] + (base[component] - text[component]) * amount / 64; break;
      case 7: value = (text[component] * (64 - amount) + base[component] * amount) / 64; break;
      default: throw new RangeError('Unknown ALKU palette recipe');
    }
    output[component] = Math.floor(value) & 63;
  }
  return output;
}

function fontPixels(asset) {
  const pixels = new Uint8Array(32 * 1500);
  for (let y = 0; y < Math.min(32, asset.height); y += 1) {
    for (let x = 0; x < Math.min(1500, asset.width); x += 1) {
      const value = asset.pixels[y * asset.width + x] & 3;
      pixels[y * 1500 + x] = value << 6;
    }
  }
  return pixels;
}

function makeGlyphs(font) {
  const positions = new Int16Array(256);
  const widths = new Int16Array(256);
  let x = 0;
  for (const character of FONT_ORDER) {
    while (x < 1500) {
      let found = false;
      for (let y = 0; y < 32; y += 1) if (font[y * 1500 + x]) { found = true; break; }
      if (found) break;
      x += 1;
    }
    const start = x;
    while (x < 1500) {
      let found = false;
      for (let y = 0; y < 32; y += 1) if (font[y * 1500 + x]) { found = true; break; }
      if (!found) break;
      x += 1;
    }
    const code = character.charCodeAt(0) & 255;
    positions[code] = start;
    widths[code] = x - start;
  }
  positions[32] = 1480;
  widths[32] = 16;
  return Object.freeze({ positions, widths });
}

function textWidth(glyphs, text) {
  let width = 0;
  for (const character of text) width += glyphs.widths[character.charCodeAt(0) & 255] + 2;
  return width;
}

// prtc/prt (MAIN.C:272-299) blit into the tweaked 400-line page. Only this
// physical form is authored; the 320x200 compatibility page is its
// even-scanline subsample, so one blitter plus subsampleEvenRows covers both.
function drawCardText(pixels, font, glyphs, text, centerX, physicalY) {
  let targetX = centerX - Math.trunc(textWidth(glyphs, text) / 2);
  for (const character of text) {
    const code = character.charCodeAt(0) & 255;
    const sourceX = glyphs.positions[code];
    const width = glyphs.widths[code];
    for (let gx = 0; gx < width; gx += 1) {
      for (let gy = 0; gy < 32; gy += 1) {
        const y = physicalY + gy;
        const x = targetX + gx;
        // MAIN.C:279-285 calls tw_putpixel unclipped, so an out-of-page card
        // string would corrupt memory. Reject such specifications explicitly.
        if (x < 0 || x >= WIDTH || y < 0 || y >= PHYSICAL_HEIGHT) {
          throw new RangeError(`ALKU card text leaves the page at ${x},${y}`);
        }
        pixels[y * WIDTH + x] |= font[gy * 1500 + sourceX + gx];
      }
    }
    targetX += width + 2;
  }
}

// The inherited 200-line page is the even-scanline subsample of the authored
// 400-line display, including card text.
function subsampleEvenRows(physical, target = new Uint8Array(WIDTH * HEIGHT)) {
  for (let y = 0; y < HEIGHT; y += 1) {
    const source = y * 2 * WIDTH;
    target.set(physical.subarray(source, source + WIDTH), y * WIDTH);
  }
  return target;
}

class PanoramaMachine {
  constructor(landscape, font, glyphs, palettes, pictureStart, syncCues, simulate = true) {
    this.landscape = landscape;
    this.font = font;
    this.glyphs = glyphs;
    this.palettes = palettes;
    this.pictureStart = pictureStart;
    this.syncCues = syncCues;
    this.planes = Array.from({ length: 4 }, () => new Uint8Array(PLANE_BYTES));
    this.tbuf = new Uint8Array(TBUF_WIDTH * TBUF_HEIGHT);
    this.dtau = Array.from({ length: 4 }, () => []);
    this.events = [];
    this.paletteEvents = [];
    this.time = 0;
    this.frameCount = 0;
    this.a = 1;
    this.p = 1;
    this.displayA = 0;
    this.displayP = 0;
    this.loadInitialPicture();
    this.capture();
    if (simulate) this.simulate();
  }

  // MAIN.C:165-166,407-408 outlines both 88-byte pages. ASMYT.ASM:77-79 clears
  // di-352/-176 before each plane pass; page 1 groups >=88 wrap di-176 into
  // scanline 50 at byte group-88. Its 80-byte window crosses the 176-byte pitch,
  // so scanline 49 displays those bytes. Omitting them leaves a widening blue
  // strip above odd-a pages. The stores are disjoint from the copies below.
  loadPictureGroup(group) {
    for (const dest of [
      group + 50 * VIRTUAL_PITCH,
      group + PAGE_OFFSET + 50 * VIRTUAL_PITCH,
    ]) {
      for (let plane = 0; plane < 4; plane += 1) {
        this.planes[plane][(dest - 2 * VIRTUAL_PITCH) & 0xffff] = 0;
        this.planes[plane][(dest - VIRTUAL_PITCH) & 0xffff] = 0;
      }
    }
    for (let plane = 0; plane < 4; plane += 1) {
      const sourceX = group * 4 + plane;
      for (let y = 0; y < 150; y += 1) {
        // Groups >= 160 wrap past hzpic's 640-pixel row, but neither destination
        // can enter the displayed window before the part ends; use black.
        const color = sourceX < this.landscape.width && y < this.landscape.height
          ? this.landscape.pixels[y * this.landscape.width + sourceX] : 0;
        const address = (group + (50 + y * 2) * VIRTUAL_PITCH) & 0xffff;
        this.planes[plane][address] = color;
        this.planes[plane][(address + VIRTUAL_PITCH) & 0xffff] = color;
        this.planes[plane][(address + PAGE_OFFSET) & 0xffff] = color;
        this.planes[plane][(address + PAGE_OFFSET + VIRTUAL_PITCH) & 0xffff] = color;
      }
    }
  }

  loadInitialPicture() {
    for (let group = 0; group < 88; group += 1) this.loadPictureGroup(group);
  }

  decodePhysicalDisplay() {
    const pixels = new Uint8Array(WIDTH * PHYSICAL_HEIGHT);
    const start = (Math.floor(this.displayA / 4) + this.displayP * PAGE_OFFSET) & 0xffff;
    const pan = this.displayA & 3;
    // CRTC line compare 0x170 begins the black split at physical scanline 368.
    // Preserve all 400 source scanlines here; the 200-line compatibility page
    // inherited effects read is subsampleEvenRows of this one, which is why
    // only this raster is stored per event.
    for (let y = 0; y < 368; y += 1) {
      const target = y * WIDTH;
      for (let x = 0; x < WIDTH; x += 1) {
        const shifted = pan + x;
        const address = (start + y * VIRTUAL_PITCH + (shifted >> 2)) & 0xffff;
        pixels[target + x] = this.planes[shifted & 3][address];
      }
    }
    return pixels;
  }

  capture() {
    const event = Object.freeze({
      time: this.time,
      a: this.displayA,
      p: this.displayP,
      physicalPixels: this.decodePhysicalDisplay(),
    });
    this.events.push(event);
  }

  advanceTime(retraces) {
    this.time += retraces;
    this.frameCount += retraces;
  }

  applyScrollText() {
    const scroll = this.a + this.p * 352;
    for (let group = 0; group < 4; group += 1) {
      const plane = (scroll + group) & 3;
      const addressShift = Math.floor((scroll + group) / 4);
      for (const [address, color] of this.dtau[group]) {
        this.planes[plane][(address + addressShift) & 0xffff] ^= color;
      }
    }
  }

  doScroll(mode) {
    // Released ALKU:1415 rejects only a > 320. The surviving C source's
    // outer a < 320 bound omits the final even page used by the executable.
    if (this.a > 320) return false;
    if (mode === 0 && this.frameCount < SCROLL_RETRACES) return false;
    if (this.frameCount < SCROLL_RETRACES) {
      this.advanceTime(SCROLL_RETRACES - this.frameCount);
    }
    this.frameCount -= SCROLL_RETRACES;
    if (mode === 1) this.applyScrollText();
    this.displayA = this.a;
    this.displayP = this.p;
    if ((this.a & 3) === 0) this.loadPictureGroup(Math.floor(this.a / 4) + 86);
    this.a += 1;
    this.p ^= 1;
    this.capture();
    return true;
  }

  // ffonapois, MAIN.C:471-495: a dword loop over bytes 10240-52799 of every
  // plane. The final fonapois() at MAIN.C:150 clears only 10240-51199
  // (MAIN.C:257, a byte loop over 160*64 .. 160*320 of the linear-addressed
  // page), but the wider range is a superset of it and all panorama text lives
  // at 17600-49984, so one routine models both without changing any pixel.
  clearTextMemory() {
    for (const plane of this.planes) {
      for (let address = 40 * 64 * 4; address < 40 * (64 + 256 + 10) * 4; address += 1) {
        plane[address & 0xffff] &= 63;
      }
    }
    this.capture();
  }

  clearTbufSourceBug() {
    this.tbuf.fill(0, 0, TBUF_CLEAR_BYTES);
  }

  addText(centerX, y, text) {
    let targetX = centerX - Math.trunc(textWidth(this.glyphs, text) / 2);
    for (const character of text) {
      const code = character.charCodeAt(0) & 255;
      const sourceX = this.glyphs.positions[code];
      const width = this.glyphs.widths[code];
      for (let gx = 0; gx < width; gx += 1) {
        for (let gy = 0; gy < 32; gy += 1) {
          const tx = targetX + gx;
          const ty = y + gy;
          if (tx >= 0 && tx < TBUF_WIDTH && ty >= 0 && ty < TBUF_HEIGHT) {
            this.tbuf[ty * TBUF_WIDTH + tx] = this.font[gy * 1500 + sourceX + gx];
          }
        }
      }
      targetX += width + 2;
    }
  }

  // fmaketext, MAIN.C:436-454. C's tbuf[y][x-2] with x < 2 reads the tail of
  // row y-1; the flat buffer reproduces that wrap for free, and y starts at 1
  // so the index never goes negative.
  buildDelta() {
    this.dtau = Array.from({ length: 4 }, () => []);
    for (let group = 0; group < 4; group += 1) {
      const pairs = this.dtau[group];
      for (let x = group; x < WIDTH; x += 4) {
        for (let y = 1; y < 184; y += 1) {
          const current = this.tbuf[y * TBUF_WIDTH + x];
          const previous = this.tbuf[y * TBUF_WIDTH + x - 2];
          if (current !== previous) {
            pairs.push([Math.floor(x / 4) + (y + 100) * VIRTUAL_PITCH, current ^ previous]);
          }
        }
      }
    }
  }

  insertText(scroll) {
    this.buildDelta();
    for (let x = 0; x < WIDTH; x += 1) {
      const world = x + scroll;
      const plane = world & 3;
      const addressX = Math.floor(world / 4);
      for (let y = 1; y < 184; y += 1) {
        const address = (addressX + (y + 100) * VIRTUAL_PITCH) & 0xffff;
        // Same tbuf[y][x-2] / tbuf[y][x-1] row wrap as buildDelta above.
        this.planes[plane][address] ^= this.tbuf[y * TBUF_WIDTH + x - 2];
        this.planes[plane][(address + PAGE_OFFSET) & 0xffff]
          ^= this.tbuf[y * TBUF_WIDTH + x - 1];
      }
    }
    while (this.a <= scroll) {
      if (!this.doScroll(0)) this.advanceTime(1);
    }
  }

  waitForCaption(syncIndex) {
    const cueRetrace = Math.ceil(
      (this.syncCues[syncIndex].time - this.pictureStart) * SOURCE_RATE - 1e-9,
    );
    while (((this.a & 1) || this.time < cueRetrace) && this.a < 319) {
      if (!this.doScroll(0)) this.advanceTime(1);
    }
  }

  simulate() {
    const black = new Uint8Array(768);
    const pictureFade = makeCopperFade(black, this.palettes.base6, PICTURE_FADE_RETRACES);
    const textIn = makeCopperFade(this.palettes.base6, this.palettes.text6, TEXT_FADE_RETRACES);
    const textOut = makeCopperFade(this.palettes.text6, this.palettes.base6, TEXT_FADE_RETRACES);
    this.paletteEvents.push(Object.freeze({ start: 0, palettes: pictureFade }));

    while (this.time < PICTURE_FADE_RETRACES) this.doScroll(2);

    let f = 60;
    let caption = 0;
    let fadeEnd = PICTURE_FADE_RETRACES;
    while (this.a <= 320) {
      if (f === 0) {
        this.paletteEvents.push(Object.freeze({ start: this.time, palettes: textIn }));
        fadeEnd = this.time + TEXT_FADE_RETRACES;
        f += 20;
      } else if (f === 50) {
        this.paletteEvents.push(Object.freeze({ start: this.time, palettes: textOut }));
        fadeEnd = this.time + TEXT_FADE_RETRACES;
        f += 1;
      } else if (f > 50 && this.time >= fadeEnd) {
        f += 1;
        this.clearTbufSourceBug();
        // MAIN.C:102-137's `switch(tptr++)` ends in a `default:` arm printing
        // "BUG BUG BUG" / "Timing error". CAPTIONS holds all five real cases
        // (case 4 is empty), so that arm is dead in the original too.
        const lines = CAPTIONS[caption];
        if (!lines) throw new RangeError(`ALKU caption ${caption} has no MAIN.C case`);
        for (const [text, y] of lines) this.addText(160, y, text);
        this.clearTextMemory();
        if (lines.length === 0) {
          // The terminal blank must not reapply the preceding caption delta.
          this.dtau = Array.from({ length: 4 }, () => []);
        }
        caption += 1;
        this.waitForCaption(4 + caption);
        const insertion = this.a;
        // Released ALKU:044f compares against 0x130 (304), keeping the
        // insertion's final wait within do_scroll's inclusive 320 bound.
        if (insertion < 304) this.insertText(insertion + 16);
        f = 0;
      } else {
        f += 1;
      }
      this.doScroll(1);
    }

    if (f > Math.trunc(63 / SCROLL_RETRACES)) {
      this.paletteEvents.push(Object.freeze({
        start: this.time,
        palettes: makeDofade(this.palettes.text6, this.palettes.base6),
      }));
      this.advanceTime(64);
    }
    this.clearTextMemory();
    this.finishedAt = this.time;
    this.captionCount = caption;
  }

  eventAt(retrace) {
    let low = 0;
    let high = this.events.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (this.events[middle].time <= retrace) low = middle + 1;
      else high = middle;
    }
    return this.events[Math.max(0, low - 1)];
  }

  paletteAt(retrace) {
    let selected = this.paletteEvents[0];
    for (const event of this.paletteEvents) {
      if (event.start > retrace) break;
      selected = event;
    }
    const index = Math.max(0, Math.min(selected.palettes.length - 1, retrace - selected.start));
    return selected.palettes[index];
  }
}

export const ALKU_CONSTANTS = Object.freeze({
  sourceRate: SOURCE_RATE,
  scrollRetraces: SCROLL_RETRACES,
  cardRetraces: CARD_RETRACES,
  pictureFadeRetraces: PICTURE_FADE_RETRACES,
  textFadeRetraces: TEXT_FADE_RETRACES,
  virtualPitch: VIRTUAL_PITCH,
  pageOffset: PAGE_OFFSET,
  physicalHeight: PHYSICAL_HEIGHT,
});

// Replay source memory operations, independently of display-page latching.
// Insertion completes one column at a time while the copper displays the
// other page; the timing profile records these operation boundaries only.
class Normal486Panorama extends PanoramaMachine {
  constructor(effect) {
    super(effect.landscape, effect.font, effect.glyphs, effect.palettes,
      effect.pictureStart, effect.syncCues, false);
    this.operation = 0;
    this.insertionScroll = 0;
  }

  capture() {}

  advanceTo(operation) {
    if (operation < this.operation) {
      for (const plane of this.planes) plane.fill(0);
      this.tbuf.fill(0);
      this.dtau = Array.from({ length: 4 }, () => []);
      this.loadInitialPicture();
      this.operation = 0;
      this.insertionScroll = 0;
    }
    while (this.operation < operation) {
      const [kind, value, mode] = ALKU_NORMAL_486_OPERATIONS[this.operation++];
      switch (kind) {
        case 0:
          this.clearTbufSourceBug();
          for (const [text, y] of CAPTIONS[value]) this.addText(160, y, text);
          break;
        case 1: this.clearTextMemory(); break;
        case 2:
          this.insertionScroll = value;
          this.buildDelta();
          break;
        case 3: {
          const world = value + this.insertionScroll;
          const plane = this.planes[world & 3];
          const addressX = Math.floor(world / 4);
          for (let y = 1; y < 184; y += 1) {
            const address = (addressX + (y + 100) * VIRTUAL_PITCH) & 0xffff;
            plane[address] ^= this.tbuf[y * TBUF_WIDTH + value - 2];
            plane[(address + PAGE_OFFSET) & 0xffff]
              ^= this.tbuf[y * TBUF_WIDTH + value - 1];
          }
          break;
        }
        case 4:
          this.a = value;
          this.p = value & 1;
          if (mode === 1) this.applyScrollText();
          if ((value & 3) === 0) this.loadPictureGroup(Math.floor(value / 4) + 86);
          break;
        default: throw new RangeError(`Unknown ALKU source operation ${kind}`);
      }
    }
  }
}

export class AlkuEffect {
  constructor(images, { pacing = 'ideal', normal486Scanout = false } = {}) {
    this.pacing = getPacingProfile(typeof pacing === 'string' ? pacing : pacing?.id ?? pacing);
    this.normal486Scanout = normal486Scanout && this.pacing.id === '486dx33';
    this.timing = ALKU_PACING_SCHEDULES[this.pacing.id];
    this.syncCues = introSyncCuesForPacing(this.pacing);
    this.landscape = images.introLandscape;
    this.fontAsset = images.introFont;
    this.font = fontPixels(this.fontAsset);
    this.glyphs = makeGlyphs(this.font);
    this.palettes = makePalettes(this.landscape.palette);
    this.pictureStart = this.syncCues[4].time;
    this.panorama = new PanoramaMachine(
      this.landscape, this.font, this.glyphs, this.palettes, this.pictureStart,
      this.syncCues,
    );
    this.physicalInitial = this.panorama.events[0].physicalPixels;
    this.initial = subsampleEvenRows(this.physicalInitial);
    this.cards = [];
    let available = 0;
    for (const spec of CARD_SPECS) {
      const start = Math.max(this.syncCues[spec.cue].time, available);
      const end = start + CARD_RETRACES / SOURCE_RATE;
      const physicalPixels = Uint8Array.from(this.physicalInitial);
      for (const [text, y] of spec.lines) {
        drawCardText(physicalPixels, this.font, this.glyphs, text, 160, y);
      }
      const pixels = subsampleEvenRows(physicalPixels);
      this.cards.push(Object.freeze({ ...spec, start, end, pixels, physicalPixels }));
      available = end;
    }
    this.cardFadeIn = makeDofade(new Uint8Array(768), this.palettes.card6);
    this.cardFadeOut = makeDofade(this.palettes.card6, new Uint8Array(768));
    this.normalPalettes = new Map();
  }

  // Card and panorama pages are immutable after construction.
  reset() {}

  normalFrameAt(processLocalMs) {
    const state = alkuNormal486StateAt(processLocalMs);
    if (this.normalFrame?.frame === state.frame) return this.normalFrame;
    this.normalPanorama ??= new Normal486Panorama(this);
    const machine = this.normalPanorama;
    machine.advanceTo(state.operation);
    let pixels, height = PHYSICAL_HEIGHT;
    if (state.phase < 4) {
      pixels = state.phase ? this.cards[state.phase - 1].physicalPixels : this.physicalInitial;
    } else {
      machine.displayA = state.a;
      machine.displayP = state.a & 1;
      pixels = machine.decodePhysicalDisplay();
      if (state.phase >= 5) {
        pixels = subsampleEvenRows(pixels);
        height = HEIGHT;
        if (state.phase >= 6) {
          for (let index = 0; index < pixels.length; index += 1) pixels[index] |= 192;
          if (state.phase === 6) {
            // Released MAIN:0795-0813 leaves map mask 8 while copying from
            // 9FFF:C000 (VGA BFF0), then changes CRTC09. Until the next
            // vertical latch the old line compare resets row184 to address0,
            // exposing the 16 prefix bytes copied into plane3. Keep the
            // source memory, including this visible cleanup side effect.
            pixels.fill(0, 184 * WIDTH);
            for (let x = 0; x < 16; x += 1) {
              pixels[184 * WIDTH + x * 4 + 3] = (machine.planes[3][0xbff0 + x] & 63) | 192;
            }
          }
        }
      }
    }
    if (!this.normalPalettes.has(state.palette)) {
      this.normalPalettes.set(state.palette, expand6(alkuPaletteFromRecipe(
        this.palettes, ...ALKU_NORMAL_486_PALETTES[state.palette],
      )));
    }
    this.normalFrame = Object.freeze({
      frame: state.frame, pixels, width: WIDTH, height,
      palette: this.normalPalettes.get(state.palette),
    });
    return this.normalFrame;
  }

  presentationFrame(localTime, state = {}) {
    if (this.normal486Scanout && Number.isFinite(state.processLocalMs)) {
      return this.normalFrameAt(state.processLocalMs);
    }
    const presentation = alkuPresentationAt(localTime, this.pacing);
    if (presentation.phase !== 'panorama') {
      const card = presentation.phase === 'card'
        ? this.cards[presentation.cardIndex] : null;
      return Object.freeze({
        pixels: card?.physicalPixels ?? this.physicalInitial,
        width: WIDTH,
        height: PHYSICAL_HEIGHT,
      });
    }
    return Object.freeze({
      pixels: this.panorama.eventAt(presentation.sourceRetrace).physicalPixels,
      width: WIDTH,
      height: PHYSICAL_HEIGHT,
    });
  }

  render(screen, localTime, state = {}) {
    if (screen.width !== WIDTH || screen.height !== HEIGHT) {
      throw new Error(`ALKU requires a ${WIDTH}x${HEIGHT} indexed framebuffer`);
    }
    if (this.normal486Scanout && Number.isFinite(state.processLocalMs)) {
      const frame = this.normalFrameAt(state.processLocalMs);
      if (frame.height === HEIGHT) screen.pixels.set(frame.pixels);
      else subsampleEvenRows(frame.pixels, screen.pixels);
      screen.setPalette(frame.palette);
      return;
    }
    const presentation = alkuPresentationAt(localTime, this.pacing);
    if (presentation.phase !== 'panorama') {
      const card = presentation.phase === 'card'
        ? this.cards[presentation.cardIndex] : null;
      screen.pixels.set(card?.pixels ?? this.initial);
      if (!card) {
        screen.setPalette(new Uint8ClampedArray(768));
        return;
      }
      const frame = presentation.sourceRetrace;
      if (frame < CARD_FADE_RETRACES) screen.setPalette(this.cardFadeIn[frame]);
      else if (frame < CARD_FADE_RETRACES + CARD_HOLD_RETRACES) {
        screen.setPalette(this.cardFadeIn[CARD_FADE_RETRACES - 1]);
      } else {
        screen.setPalette(this.cardFadeOut[frame - CARD_FADE_RETRACES - CARD_HOLD_RETRACES]);
      }
      return;
    }

    const event = this.panorama.eventAt(presentation.sourceRetrace);
    subsampleEvenRows(event.physicalPixels, screen.pixels);
    screen.setPalette(this.panorama.paletteAt(presentation.sourceRetrace));
  }
}

export const IntroEffect = AlkuEffect;
