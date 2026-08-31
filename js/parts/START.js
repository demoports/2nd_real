import { asBytes } from '../runtime/ASSETS.js';
import { PALETTE_BYTES, retraceAt } from './BASE.js';

export const START_FRAME_RATE = 70;
export const START_WIDTH = 320;
export const START_HEIGHT = 400;
export const START_VIRTUAL_WIDTH = 640;
export const START_FADE_RETRACES = 64;
export const START_HOLD_RETRACES = 300;
export const START_CARD_RETRACES = START_FADE_RETRACES * 2 + START_HOLD_RETRACES;
export const START_BACKDROP_RETRACES = 65;
export const START_CYCLE_RETRACES = START_CARD_RETRACES * 5 + START_BACKDROP_RETRACES;

export const START_FONT_ORDER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

export const START_CARDS = Object.freeze([
  Object.freeze({
    palette: 'fade2',
    lines: Object.freeze([
      Object.freeze([160, 140, 'A']),
      Object.freeze([160, 180, 'Future Crew']),
      Object.freeze([160, 220, 'production']),
    ]),
  }),
  Object.freeze({
    palette: 'fade2',
    lines: Object.freeze([
      Object.freeze([160, 140, 'First presented at']),
      Object.freeze([160, 220, 'Assembly NoNumbers']),
    ]),
  }),
  Object.freeze({ palette: 'backdrop', lines: Object.freeze([]) }),
  Object.freeze({
    palette: 'fade1',
    lines: Object.freeze([
      Object.freeze([100, 140, 'Graphics']),
      Object.freeze([100, 200, 'Pixel']),
      Object.freeze([100, 240, 'Marvel']),
    ]),
  }),
  Object.freeze({
    palette: 'fade1',
    lines: Object.freeze([
      Object.freeze([100, 140, 'Music']),
      Object.freeze([100, 200, 'Purple Motioon']),
      Object.freeze([100, 240, 'Skaven']),
    ]),
  }),
  Object.freeze({
    palette: 'fade1',
    lines: Object.freeze([
      Object.freeze([100, 140, 'Code']),
      Object.freeze([100, 200, 'Trug']),
      Object.freeze([100, 240, 'Wildfire']),
      Object.freeze([100, 280, 'Psi']),
    ]),
  }),
]);

const PHASE_STARTS = Object.freeze([
  0,
  START_CARD_RETRACES,
  START_CARD_RETRACES * 2,
  START_CARD_RETRACES * 2 + START_BACKDROP_RETRACES,
  START_CARD_RETRACES * 3 + START_BACKDROP_RETRACES,
  START_CARD_RETRACES * 4 + START_BACKDROP_RETRACES,
]);

const PHASE_DURATIONS = Object.freeze([
  START_CARD_RETRACES,
  START_CARD_RETRACES,
  START_BACKDROP_RETRACES,
  START_CARD_RETRACES,
  START_CARD_RETRACES,
  START_CARD_RETRACES,
]);

function fail(message) {
  throw new Error(`START picture: ${message}`);
}

function readU16LE(bytes, offset, label) {
  if (offset < 0 || offset + 2 > bytes.length) fail(`truncated ${label}`);
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function expandPalette6(source) {
  const palette = new Uint8ClampedArray(PALETTE_BYTES);
  for (let index = 0; index < palette.length; index += 1) palette[index] = source[index] << 2;
  return palette;
}

// READP.C expands complete scanlines into a 640-byte temporary buffer. LBM2P
// may overrun blank rows; lineblit consumes only the first 640 bytes.
export function decodeStartPicture(source) {
  const bytes = asBytes(source);
  if (!bytes) fail('expected a byte array');
  if (readU16LE(bytes, 0, 'magic') !== 0xfcfd) fail('expected an FCFD image');
  const width = readU16LE(bytes, 2, 'width');
  const height = readU16LE(bytes, 4, 'height');
  const colorCount = readU16LE(bytes, 6, 'color count');
  const dataOffset = readU16LE(bytes, 8, 'data paragraph') * 16;
  if (width !== START_VIRTUAL_WIDTH || height !== START_HEIGHT || colorCount !== 256) {
    fail(`expected 640x400x256, got ${width}x${height}x${colorCount}`);
  }
  if (dataOffset < 16 + PALETTE_BYTES || dataOffset > bytes.length) {
    fail('invalid row-data offset');
  }
  const palette6 = new Uint8Array(bytes.subarray(16, 16 + PALETTE_BYTES));
  if (palette6.some((component) => component > 63)) fail('palette component exceeds VGA6');

  const pixels = new Uint8Array(width * height);
  const decodedRowLengths = new Uint16Array(height);
  let offset = dataOffset;
  for (let y = 0; y < height; y += 1) {
    const packedLength = readU16LE(bytes, offset, `row ${y} length`);
    offset += 2;
    const rowEnd = offset + packedLength;
    if (rowEnd > bytes.length) fail(`truncated row ${y}`);
    let decoded = 0;
    while (offset < rowEnd) {
      const token = bytes[offset];
      offset += 1;
      if (token & 0x80) {
        const count = token & 0x7f;
        if (count === 0 || offset >= rowEnd) fail(`invalid repeat in row ${y}`);
        const value = bytes[offset];
        offset += 1;
        const copy = Math.min(count, Math.max(0, width - decoded));
        if (copy) pixels.fill(value, y * width + decoded, y * width + decoded + copy);
        decoded += count;
      } else {
        if (decoded < width) pixels[y * width + decoded] = token;
        decoded += 1;
      }
    }
    if (decoded < width) fail(`row ${y} decoded to ${decoded} pixels`);
    decodedRowLengths[y] = decoded;
  }
  if (offset !== bytes.length) fail('bytes after row data');
  return Object.freeze({ width, height, pixels, palette6, decodedRowLengths });
}

function makeStartFont(picture) {
  // MAIN.C declares 31 rows but copies and renders 32; follow the executed loops.
  const pixels = new Uint8Array(START_VIRTUAL_WIDTH * 32);
  for (let y = 0; y < 32; y += 1) {
    const source = (300 + y) * START_VIRTUAL_WIDTH;
    const target = y * START_VIRTUAL_WIDTH;
    for (let x = 0; x < START_VIRTUAL_WIDTH; x += 1) {
      const value = picture.pixels[source + x];
      pixels[target + x] = value === 0x40 ? 0xc0
        : value === 0x41 ? 0x80
          : value === 0x42 ? 0x40 : 0;
    }
  }

  const glyphs = new Map();
  const columnEmpty = (x) => {
    for (let y = 0; y < 32; y += 1) {
      if (pixels[y * START_VIRTUAL_WIDTH + x]) return false;
    }
    return true;
  };
  let x = 0;
  for (const character of START_FONT_ORDER) {
    while (x < START_VIRTUAL_WIDTH && columnEmpty(x)) x += 1;
    const start = x;
    while (x < START_VIRTUAL_WIDTH && !columnEmpty(x)) x += 1;
    glyphs.set(character, Object.freeze([start, x - start]));
  }
  glyphs.set(' ', Object.freeze([START_VIRTUAL_WIDTH - 20, 16]));
  return Object.freeze({ width: START_VIRTUAL_WIDTH, height: 32, pixels, glyphs });
}

function textWidth(font, text) {
  let width = 0;
  for (const character of text) width += (font.glyphs.get(character)?.[1] ?? 0) + 2;
  return width;
}

function printText(page, font, centerX, y, text) {
  let x = centerX - Math.trunc(textWidth(font, text) / 2);
  for (const character of text) {
    const [sourceX, width] = font.glyphs.get(character) ?? [0, 0];
    for (let column = 0; column < width; column += 1) {
      const targetX = x + column;
      if (targetX < 0 || targetX >= START_WIDTH) continue;
      for (let row = 0; row < font.height; row += 1) {
        const targetY = y + row;
        if (targetY < 0 || targetY >= START_HEIGHT) continue;
        page[targetY * START_WIDTH + targetX] |= (
          font.pixels[row * font.width + sourceX + column]
        );
      }
    }
    x += width + 2;
  }
}

function makePages(picture, font) {
  const base = new Uint8Array(START_WIDTH * START_HEIGHT);
  for (let y = 0; y < 256; y += 1) {
    const source = y * START_VIRTUAL_WIDTH;
    base.set(picture.pixels.subarray(source, source + START_WIDTH), (y + 64) * START_WIDTH);
  }
  const pages = [];
  let page = base;
  for (const card of START_CARDS) {
    page = page.slice();
    for (const [x, y, text] of card.lines) printText(page, font, x, y, text);
    pages.push(page);
  }
  return Object.freeze(pages);
}

function makePalettes(source6) {
  const palette6 = source6.slice();
  const solid6 = new Uint8Array(PALETTE_BYTES);
  for (let color = 64; color < 256; color += 1) {
    const sourceColor = color < 128 ? 0x42 : color < 192 ? 0x41 : 0x40;
    solid6.set(source6.subarray(sourceColor * 3, sourceColor * 3 + 3), color * 3);
  }
  for (let index = 64 * 3; index < PALETTE_BYTES; index += 1) {
    palette6[index] = palette6[index - 64 * 3];
  }

  const fade1 = [];
  const fade2 = [];
  for (let amount = 0; amount < START_FADE_RETRACES; amount += 1) {
    const mixed1 = new Uint8Array(PALETTE_BYTES);
    const mixed2 = new Uint8Array(PALETTE_BYTES);
    for (let index = 64 * 3; index < PALETTE_BYTES; index += 1) {
      mixed1[index] = Math.trunc(
        (solid6[index] * amount + palette6[index] * (63 - amount)) / 63,
      );
      mixed2[index] = Math.trunc(solid6[index] * amount / 63);
    }
    fade1.push(expandPalette6(mixed1));
    fade2.push(expandPalette6(mixed2));
  }

  const backdrop = [];
  for (let amount = 0; amount <= 64; amount += 1) {
    const value = new Uint8Array(PALETTE_BYTES);
    for (let index = 0; index < 64 * 3; index += 1) {
      value[index] = (palette6[index] * amount) >> 6;
    }
    backdrop.push(expandPalette6(value));
  }
  return Object.freeze({
    black: new Uint8ClampedArray(PALETTE_BYTES),
    fade1: Object.freeze(fade1),
    fade2: Object.freeze(fade2),
    backdrop: Object.freeze(backdrop),
  });
}

export function startPreludePresentationAt(retrace) {
  const tick = Number.isFinite(retrace) ? Math.max(0, Math.trunc(retrace)) : 0;
  const cycle = Math.floor(tick / START_CYCLE_RETRACES);
  const cycleFrame = tick % START_CYCLE_RETRACES;
  let phase = PHASE_STARTS.length - 1;
  while (phase > 0 && cycleFrame < PHASE_STARTS[phase]) phase -= 1;
  return Object.freeze({
    tick,
    cycle,
    cycleFrame,
    phase,
    phaseFrame: cycleFrame - PHASE_STARTS[phase],
    phaseStart: cycle * START_CYCLE_RETRACES + PHASE_STARTS[phase],
    phaseEnd: cycle * START_CYCLE_RETRACES + PHASE_STARTS[phase] + PHASE_DURATIONS[phase],
    palette: START_CARDS[phase].palette,
  });
}

function forwardReversePalette(palettes, frame, previous) {
  if (frame === 0) return previous;
  if (frame <= START_FADE_RETRACES) return palettes[frame - 1];
  if (frame <= START_FADE_RETRACES + START_HOLD_RETRACES) return palettes[63];
  return palettes[Math.max(0, START_CARD_RETRACES - frame)];
}

export class StartPreludeEffect {
  constructor(source) {
    this.picture = decodeStartPicture(source);
    this.font = makeStartFont(this.picture);
    this.pages = makePages(this.picture, this.font);
    this.palettes = makePalettes(this.picture.palette6);
    this.reset();
  }

  reset() {
    this.exitRequest = null;
    this.exitFadeStart = null;
    this.exitTick = null;
    this.exitTerminal = null;
    this.lastRetrace = 0;
  }

  requestExit(retrace = this.lastRetrace) {
    if (this.exitTick !== null) return this.exitTick;
    const state = startPreludePresentationAt(retrace);
    this.exitRequest = state.tick;
    if (state.tick > 0 && state.phaseFrame === 0) {
      const previousPhase = state.phase === 0 ? START_CARDS.length - 1 : state.phase - 1;
      const previousPalette = START_CARDS[previousPhase].palette === 'fade2'
        ? this.palettes.fade2[0]
        : START_CARDS[previousPhase].palette === 'backdrop'
          ? this.palettes.backdrop[64] : this.palettes.fade1[0];
      this.exitTick = state.tick;
      this.exitTerminal = Object.freeze({
        page: state.cycle > 0 ? this.pages.length - 1 : previousPhase,
        palette: previousPalette,
      });
      return this.exitTick;
    }
    if (state.palette === 'fade2') {
      const naturalFadeStart = START_FADE_RETRACES + START_HOLD_RETRACES;
      const fadeStart = state.phaseFrame <= START_FADE_RETRACES
        ? START_FADE_RETRACES
        : Math.min(state.phaseFrame, naturalFadeStart);
      this.exitFadeStart = state.phaseStart + fadeStart;
      this.exitTick = this.exitFadeStart + START_FADE_RETRACES;
    } else {
      this.exitTick = state.phaseEnd;
    }
    return this.exitTick;
  }

  get complete() {
    return this.exitTick !== null && this.lastRetrace >= this.exitTick;
  }

  paletteAt(state) {
    const { phase, phaseFrame, phaseStart, palette } = state;
    if (palette === 'backdrop') {
      return phaseFrame === 0
        ? this.palettes.fade2[0]
        : this.palettes.backdrop[Math.min(64, phaseFrame - 1)];
    }

    const previous = phase === 0
      ? state.cycle === 0 ? this.palettes.black : this.palettes.fade1[0]
      : phase === 1 ? this.palettes.fade2[0]
        : phase === 3 ? this.palettes.backdrop[64] : this.palettes.fade1[0];
    const sequence = palette === 'fade2' ? this.palettes.fade2 : this.palettes.fade1;
    if (this.exitFadeStart !== null && phaseStart <= this.exitFadeStart
        && this.exitFadeStart < state.phaseEnd && state.tick >= this.exitFadeStart) {
      const fadeFrame = state.tick - this.exitFadeStart;
      if (fadeFrame === 0) return sequence[63];
      return sequence[Math.max(0, START_FADE_RETRACES - fadeFrame)];
    }
    return forwardReversePalette(sequence, phaseFrame, previous);
  }

  renderRetrace(screen, retrace) {
    const tick = this.exitTick === null ? Math.max(0, Math.trunc(retrace))
      : Math.min(this.exitTick, Math.max(0, Math.trunc(retrace)));
    const state = startPreludePresentationAt(tick);
    this.lastRetrace = tick;
    const pageIndex = state.cycle > 0 ? this.pages.length - 1 : state.phase;
    if (screen.width !== START_WIDTH || screen.height !== START_HEIGHT) {
      throw new RangeError(`START requires a ${START_WIDTH}x${START_HEIGHT} framebuffer`);
    }
    if (this.exitTerminal && tick >= this.exitTick) {
      screen.pixels.set(this.pages[this.exitTerminal.page]);
      screen.setPalette(this.exitTerminal.palette);
      return state;
    }
    screen.pixels.set(this.pages[pageIndex]);
    screen.setPalette(this.paletteAt(state));
    return state;
  }

  render(screen, localTime) {
    return this.renderRetrace(screen, retraceAt(localTime));
  }
}

export class StartPreludeClock {
  constructor() {
    this.reset();
  }

  reset() {
    this.started = false;
    this.paused = false;
    this.elapsed = 0;
    this.anchor = 0;
  }

  start(now = 0) {
    this.started = true;
    this.paused = false;
    this.elapsed = 0;
    this.anchor = Number(now);
    return 0;
  }

  time(now = this.anchor) {
    if (!this.started || this.paused) return this.elapsed;
    return this.elapsed + Math.max(0, Number(now) - this.anchor);
  }

  pause(now = this.anchor) {
    if (!this.started || this.paused) return this.elapsed;
    this.elapsed = this.time(now);
    this.paused = true;
    return this.elapsed;
  }

  resume(now = this.anchor) {
    if (!this.started || !this.paused) return this.time(now);
    this.anchor = Number(now);
    this.paused = false;
    return this.elapsed;
  }

  toggle(now = this.anchor) {
    return this.paused ? this.resume(now) : this.pause(now);
  }
}
