// Future Crew's hidden DDSTARS part (KOE.ASM/STARS.ASM). resetmode13 selects
// decimal mode 13 (0Dh), then clears double scan for a 320x400 four-plane
// display. Stars occupy even scanlines and rising captions occupy odd ones;
// collapsing pairs would merge independent layers.

import { signed16 } from '../runtime/MATH.js';
import { asBytes, decodeLBM } from '../runtime/ASSETS.js';
import { getPacingProfile } from '../runtime/PACING.js';

export const DDSTARS_FRAME_RATE = 70;
export const DDSTARS_WIDTH = 320;
export const DDSTARS_HEIGHT = 200;
export const DDSTARS_PHYSICAL_HEIGHT = 400;
export const DDSTARS_INITIAL_STARS = 512;
export const DDSTARS_EXPANDED_STARS = 1024;
export const DDSTARS_TEXT1_FRAME = 1200;
export const DDSTARS_EXPANSION_RESET_FRAME = 1500;
export const DDSTARS_TEXT2_FRAME = 3200;
// clearsbu (STARS.ASM:232-247) zeroes 128 conceptual 8 KiB pages; every
// runtime fetch then masks the page number with 63 (:253, :263, :728), so only
// the first 64 are ever addressed. STARS.ASM:269-276's starfetch2 would have
// used a third, +43 page, but nothing in the released source calls it.
// DDSTARS_EMS_PAGES records clearsbu's full conceptual extent.
export const DDSTARS_EMS_PAGES = 128;
export const DDSTARS_ACTIVE_TEMPORAL_PAGES = 64;
export const DDSTARS_DUPLICATE_PAGE_OFFSET = 17;
export const DDSTARS_MIRROR_PAGE_OFFSET = 32;
// Checkpoints include the observable 512 KiB EMS field and four VGA planes.
// Eight reusable snapshots bound cached-window seeks to 255 replayed pages and
// memory to a fixed 29.3-second horizon.
export const DDSTARS_CHECKPOINT_INTERVAL = 256;
export const DDSTARS_CHECKPOINT_LIMIT = 8;

// Silent DOSBox-X ET4000/GUS calibration proxies. Only the CPU/EMS
// precomputation before the first page is machine-dependent; subsequent pages
// advance once per canonical tracker retrace.
export const DDSTARS_FIRST_VISIBLE_TICKS = Object.freeze({
  '486dx33': 9,
  '386dx33': 17,
});
export const DDSTARS_FIRST_VISIBLE_LOGICAL_FRAME = 2;

const PLANE_ROW_BYTES = DDSTARS_WIDTH / 8;
const VGA_PLANE_BYTES = 65536;
const VGA_SECOND_PAGE = 0x4000;
const EMS_PAGE_BYTES = 8192;
const EMS_COLOR_PLANE_BYTES = 4096;
const TEXT_HEADER_BYTES = 64;
const TEXT_ROW_BYTES = PLANE_ROW_BYTES * 2;
const TEXT_RUNTIME_BYTES = TEXT_HEADER_BYTES + DDSTARS_HEIGHT * TEXT_ROW_BYTES;
const RANDOM_MULTIPLIER = 0x343fd;
const RANDOM_INCREMENT = 0x269ec3;
const UINT32_RANGE = 0x100000000;

export const DDSTARS_CHECKPOINT_STATE_BYTES =
  DDSTARS_EXPANDED_STARS // depths
  + DDSTARS_EXPANDED_STARS * Int16Array.BYTES_PER_ELEMENT * 2 // starX + starY
  + DDSTARS_ACTIVE_TEMPORAL_PAGES * EMS_PAGE_BYTES
  + 4 * VGA_PLANE_BYTES
  + 256 * 3; // palette
export const DDSTARS_CHECKPOINT_MEMORY_LIMIT =
  DDSTARS_CHECKPOINT_STATE_BYTES * DDSTARS_CHECKPOINT_LIMIT;

function bytesOf(source) {
  const bytes = asBytes(source);
  if (!bytes) throw new TypeError('DDSTARS text data must be an indexed image or byte array');
  return bytes;
}

function readU16LE(bytes, offset) {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function writeU16LE(bytes, offset, value) {
  bytes[offset] = value & 255;
  bytes[offset + 1] = (value >>> 8) & 255;
}

function isForm(bytes) {
  return bytes.length >= 4
    && bytes[0] === 0x46 && bytes[1] === 0x4f
    && bytes[2] === 0x52 && bytes[3] === 0x4d;
}

function omfIndex(bytes, cursor, end) {
  if (cursor.offset >= end) throw new Error('DDSTARS OMF has a truncated index');
  const first = bytes[cursor.offset];
  cursor.offset += 1;
  if (!(first & 0x80)) return first;
  if (cursor.offset >= end) throw new Error('DDSTARS OMF has a truncated index');
  const result = ((first & 0x7f) << 8) | bytes[cursor.offset];
  cursor.offset += 1;
  return result;
}

// DOOBJ stores TEXTS.16 as a sequence of 16-bit LEDATA records.  Rebuilding
// the segment also validates every record checksum, so the browser consumes
// the same runtime bytes that the released executable was linked against.
export function extractDDStarsOmfText(source) {
  const bytes = bytesOf(source);
  const chunks = [];
  let maximum = 0;
  let offset = 0;

  while (offset < bytes.length) {
    if (offset + 3 > bytes.length) throw new Error('DDSTARS OMF record is truncated');
    const type = bytes[offset];
    const length = readU16LE(bytes, offset + 1);
    const recordEnd = offset + 3 + length;
    if (!length || recordEnd > bytes.length) throw new Error('DDSTARS OMF record is truncated');

    // DOOBJ writes the OMF-defined zero checksum sentinel.  Non-zero checksum
    // bytes still receive the normal modulo-256 validation.
    if (bytes[recordEnd - 1] !== 0) {
      let checksum = 0;
      for (let index = offset; index < recordEnd; index += 1) checksum += bytes[index];
      if ((checksum & 255) !== 0) throw new Error('DDSTARS OMF record checksum is invalid');
    }

    if (type === 0xa0) {
      const dataEnd = recordEnd - 1;
      const cursor = { offset: offset + 3 };
      const segment = omfIndex(bytes, cursor, dataEnd);
      if (segment !== 1) throw new Error(`DDSTARS OMF uses unexpected segment ${segment}`);
      if (cursor.offset + 2 > dataEnd) throw new Error('DDSTARS OMF LEDATA is truncated');
      const dataOffset = readU16LE(bytes, cursor.offset);
      cursor.offset += 2;
      const data = bytes.slice(cursor.offset, dataEnd);
      chunks.push({ offset: dataOffset, data });
      maximum = Math.max(maximum, dataOffset + data.length);
    }
    offset = recordEnd;
  }

  if (!chunks.length) throw new Error('DDSTARS OMF contains no LEDATA');
  const output = new Uint8Array(maximum);
  const written = new Uint8Array(maximum);
  for (const chunk of chunks) {
    for (let index = 0; index < chunk.data.length; index += 1) {
      const target = chunk.offset + index;
      if (written[target]) throw new Error('DDSTARS OMF contains overlapping LEDATA');
      output[target] = chunk.data[index];
      written[target] = 1;
    }
  }
  if (written.some((value) => value === 0)) throw new Error('DDSTARS OMF LEDATA has gaps');
  return output;
}

function encodeTextImage(image) {
  if (image.width !== DDSTARS_WIDTH || image.height !== DDSTARS_HEIGHT) {
    throw new RangeError('DDSTARS TEXTS must be the original 320x200 image');
  }
  if (!image.pixels || image.pixels.length !== DDSTARS_WIDTH * DDSTARS_HEIGHT) {
    throw new Error('DDSTARS TEXTS has invalid indexed pixels');
  }

  const runtime = new Uint8Array(TEXT_RUNTIME_BYTES);
  runtime[0] = 0xfc;
  runtime[1] = 0xfc;
  writeU16LE(runtime, 2, DDSTARS_WIDTH);
  writeU16LE(runtime, 4, DDSTARS_HEIGHT);
  writeU16LE(runtime, 6, 16);
  writeU16LE(runtime, 8, TEXT_HEADER_BYTES / 16);

  // Indexed assets always carry a full 768-byte 8-bit palette
  // (js/runtime/ASSETS.js), so the first sixteen entries are always present.
  for (let index = 0; index < 16 * 3; index += 1) {
    runtime[16 + index] = image.palette[index] >>> 2;
  }

  for (let y = 0; y < DDSTARS_HEIGHT; y += 1) {
    const row = TEXT_HEADER_BYTES + y * TEXT_ROW_BYTES;
    for (let x = 0; x < DDSTARS_WIDTH; x += 1) {
      const color = image.pixels[y * DDSTARS_WIDTH + x];
      if (color > 3) throw new Error('DDSTARS TEXTS contains colors outside its two bitplanes');
      const mask = 0x80 >>> (x & 7);
      if (color & 1) runtime[row + (x >>> 3)] |= mask;
      if (color & 2) runtime[row + PLANE_ROW_BYTES + (x >>> 3)] |= mask;
    }
  }
  return runtime;
}

function validateTextRuntime(runtime) {
  if (runtime.length !== TEXT_RUNTIME_BYTES) {
    throw new Error(`DDSTARS TEXTS runtime is ${runtime.length} bytes, expected ${TEXT_RUNTIME_BYTES}`);
  }
  if (runtime[0] !== 0xfc || runtime[1] !== 0xfc
      || readU16LE(runtime, 2) !== DDSTARS_WIDTH
      || readU16LE(runtime, 4) !== DDSTARS_HEIGHT
      || readU16LE(runtime, 6) !== 16
      || readU16LE(runtime, 8) * 16 !== TEXT_HEADER_BYTES) {
    throw new Error('DDSTARS TEXTS runtime header does not match TEXTS.16');
  }
  return runtime;
}

export function decodeDDStarsText(source) {
  if (!source) throw new Error('DDSTARS requires TEXTS.LBM or _TEXTPIC.OBK');
  if (source.width !== undefined && source.height !== undefined) {
    return encodeTextImage(source);
  }

  const bytes = bytesOf(source);
  if (isForm(bytes)) return encodeTextImage(decodeLBM(bytes));
  if (bytes[0] === 0x80) return validateTextRuntime(extractDDStarsOmfText(bytes));
  return validateTextRuntime(Uint8Array.from(bytes));
}

// STARS.ASM uses Microsoft's LCG constants, but deliberately returns DX from
// the 32x32 multiplication before the low-word increment instead of the usual
// `(seed >> 16) & 0x7fff` result.
export class DDStarsRandom {
  constructor(seed = 0) {
    this.seed = seed >>> 0;
  }

  next() {
    // RANDOM_MULTIPLIER * 0xffffffff is below 2^53, so this product remains an
    // exact JavaScript integer and both halves match the 386 MUL instruction.
    const product = this.seed * RANDOM_MULTIPLIER;
    const high = Math.floor(product / UINT32_RANGE) >>> 0;
    this.seed = (product + RANDOM_INCREMENT) >>> 0;
    return high & 0xffff;
  }
}

function createProjectionTables() {
  const x = new Uint16Array(256);
  const y = new Uint16Array(256);
  for (let index = 0, divisor = 150; index < 256; index += 1, divisor += 4) {
    // DIV consumes DX:AX.  AX starts at zero and the quotient is shifted once.
    y[index] = Math.floor(Math.floor((108 * 65536) / divisor) / 2);
    x[index] = Math.floor(Math.floor((144 * 65536) / divisor) / 2);
  }
  return Object.freeze({ x, y });
}

export const DDSTARS_PROJECTION_TABLES = createProjectionTables();

function createState() {
  return {
    random: new DDStarsRandom(0),
    depths: new Uint8Array(DDSTARS_EXPANDED_STARS),
    starX: new Int16Array(DDSTARS_EXPANDED_STARS),
    starY: new Int16Array(DDSTARS_EXPANDED_STARS),
    // STARS.ASM:100 calls clearsbu once, during init, and nothing zeroes the
    // EMS field again; staradd only ORs new stars in, so the field accumulates
    // towards noise.
    // Only pages 0..63 are ever addressed, so the upper half of clearsbu's
    // DDSTARS_EMS_PAGES range is neither read nor written and is not allocated.
    temporal: new Uint8Array(DDSTARS_ACTIVE_TEMPORAL_PAGES * EMS_PAGE_BYTES),
    vram: Array.from({ length: 4 }, () => new Uint8Array(VGA_PLANE_BYTES)),
    emsPage: 0,
    starLimit: DDSTARS_INITIAL_STARS,
    starFrame: 0,
    paletteFade: 0,
    palette: new Uint8ClampedArray(256 * 3),
    textOpen: -9999,
    textClose: 10000,
    textOffset: 0,
    drawBase: 0,
    displayBase: 0,
    frame: 0,
  };
}

function randomCoordinate(state) {
  return signed16((state.random.next() & 1023) - 512);
}

function initializeState() {
  const state = createState();
  for (let index = 0; index < DDSTARS_EXPANDED_STARS; index += 1) {
    state.depths[index] = (255 - index) & 255;
    state.starX[index] = randomCoordinate(state);
    state.starY[index] = randomCoordinate(state);
  }

  // The released code pre-rolls 100 star pages before displaying the first
  // retrace.  This advances both the depth field and the 64-page EMS ring.
  for (let count = 0; count < 100; count += 1) {
    state.emsPage = (state.emsPage + 1) & (DDSTARS_ACTIVE_TEMPORAL_PAGES - 1);
    addStars(state, DDSTARS_INITIAL_STARS, false);
  }
  return state;
}

const CHECKPOINT_SCALARS = Object.freeze([
  'emsPage',
  'starLimit',
  'starFrame',
  'paletteFade',
  'textOpen',
  'textClose',
  'textOffset',
  'drawBase',
  'displayBase',
  'frame',
]);

function createCheckpoint() {
  return {
    randomSeed: 0,
    depths: new Uint8Array(DDSTARS_EXPANDED_STARS),
    starX: new Int16Array(DDSTARS_EXPANDED_STARS),
    starY: new Int16Array(DDSTARS_EXPANDED_STARS),
    temporal: new Uint8Array(DDSTARS_ACTIVE_TEMPORAL_PAGES * EMS_PAGE_BYTES),
    vram: Array.from({ length: 4 }, () => new Uint8Array(VGA_PLANE_BYTES)),
    palette: new Uint8ClampedArray(256 * 3),
  };
}

function captureCheckpoint(checkpoint, state) {
  checkpoint.randomSeed = state.random.seed;
  checkpoint.depths.set(state.depths);
  checkpoint.starX.set(state.starX);
  checkpoint.starY.set(state.starY);
  checkpoint.temporal.set(state.temporal);
  for (let plane = 0; plane < state.vram.length; plane += 1) {
    checkpoint.vram[plane].set(state.vram[plane]);
  }
  checkpoint.palette.set(state.palette);
  for (const field of CHECKPOINT_SCALARS) checkpoint[field] = state[field];
  return checkpoint;
}

function restoreCheckpoint(state, checkpoint) {
  state.random.seed = checkpoint.randomSeed;
  state.depths.set(checkpoint.depths);
  state.starX.set(checkpoint.starX);
  state.starY.set(checkpoint.starY);
  state.temporal.set(checkpoint.temporal);
  for (let plane = 0; plane < state.vram.length; plane += 1) {
    state.vram[plane].set(checkpoint.vram[plane]);
  }
  state.palette.set(checkpoint.palette);
  for (const field of CHECKPOINT_SCALARS) state[field] = checkpoint[field];
}

function projectedCoordinate(value, multiplier, center, maximum) {
  const product = signed16(value) * multiplier;
  // SHLD DX,AX,2 leaves bits 14..29 of the signed 32-bit IMUL product in DX.
  const shifted = (product >> 14) & 0xffff;
  const coordinate = (shifted + center) & 0xffff;
  return coordinate <= maximum ? coordinate : -1;
}

function plotStar(state, offset, bit, depth, duplicate) {
  const base = state.emsPage * EMS_PAGE_BYTES + offset;
  const secondary = (
    (state.emsPage + DDSTARS_DUPLICATE_PAGE_OFFSET)
      & (DDSTARS_ACTIVE_TEMPORAL_PAGES - 1)
  ) * EMS_PAGE_BYTES + offset;
  if (depth >= 180) {
    state.temporal[base] |= bit;
    if (duplicate) state.temporal[secondary] |= bit;
  } else if (depth >= 110) {
    state.temporal[base + EMS_COLOR_PLANE_BYTES] |= bit;
    if (duplicate) state.temporal[secondary + EMS_COLOR_PLANE_BYTES] |= bit;
  } else {
    state.temporal[base] |= bit;
    state.temporal[base + EMS_COLOR_PLANE_BYTES] |= bit;
    if (duplicate) {
      state.temporal[secondary] |= bit;
      state.temporal[secondary + EMS_COLOR_PLANE_BYTES] |= bit;
    }
  }
}

function addStars(state, count, duplicate) {
  if (state.starLimit !== 0) {
    state.starLimit = duplicate
      ? (state.starLimit - 4) & 0xffff
      : state.starLimit - 1;
  }

  let bp = count;
  for (let index = 0; index < count; index += 1, bp -= 1) {
    const oldDepth = state.depths[index];
    const depth = (oldDepth - 2) & 255;
    state.depths[index] = depth;
    if (oldDepth < 2) {
      state.starX[index] = randomCoordinate(state);
      state.starY[index] = randomCoordinate(state);
      continue;
    }
    if (bp < state.starLimit) continue;

    const y = projectedCoordinate(
      state.starY[index], DDSTARS_PROJECTION_TABLES.y[depth], 100, 99,
    );
    if (y < 0) continue;
    const x = projectedCoordinate(
      state.starX[index], DDSTARS_PROJECTION_TABLES.x[depth], 160, 319,
    );
    if (x < 0) continue;

    const offset = y * PLANE_ROW_BYTES + (x >>> 3);
    plotStar(state, offset, 0x80 >>> (x & 7), depth, duplicate);
  }
}

function setDacColor(palette, color, red, green, blue) {
  const offset = color * 3;
  palette[offset] = (red & 63) << 2;
  palette[offset + 1] = (green & 63) << 2;
  palette[offset + 2] = (blue & 63) << 2;
}

function updatePalette(state) {
  if (state.paletteFade > 32) return;
  const next = (state.paletteFade + 1) & 255;
  state.paletteFade = next;
  // CF after SHL BL,3 is the original bit 5.
  const factor = next & 0x20 ? 255 : (next << 3) & 255;
  const scaled = (component) => Math.floor(component * factor / 256);

  setDacColor(state.palette, 0, 0, 0, 0);
  setDacColor(state.palette, 1, scaled(17), scaled(21), scaled(26));
  setDacColor(state.palette, 2, scaled(25), scaled(32), scaled(38));
  setDacColor(state.palette, 3, scaled(42), scaled(53), scaled(63));
  setDacColor(state.palette, 4, 0, 0, 0);
  setDacColor(state.palette, 5, 10, 20, 35);
  setDacColor(state.palette, 6, 20, 30, 45);
  setDacColor(state.palette, 7, 30, 40, 60);
}

function clearVram(state, base, offset, length) {
  const start = base + offset;
  const end = start + length;
  for (const plane of state.vram) plane.fill(0, start, end);
}

function writeTextRow(state, textRuntime, base, destination, source) {
  const address = base + destination;
  state.vram[0].set(textRuntime.subarray(source, source + PLANE_ROW_BYTES), address);
  state.vram[1].set(
    textRuntime.subarray(source + PLANE_ROW_BYTES, source + TEXT_ROW_BYTES), address,
  );
  state.vram[2].fill(255, address, address + PLANE_ROW_BYTES);
  state.vram[3].fill(0, address, address + PLANE_ROW_BYTES);
}

function riseText(state, textRuntime) {
  if (state.textOpen < 99) state.textOpen += 1;
  if (state.textClose > 0) state.textClose -= 1;
  let use = Math.min(state.textOpen, state.textClose);
  if (use <= 0) return;
  if (use <= 1) use = 2;

  let destination = (150 - use) * 80;
  let source = TEXT_HEADER_BYTES + state.textOffset;
  let count = use - 1;

  destination -= PLANE_ROW_BYTES;
  clearVram(state, state.displayBase, destination, PLANE_ROW_BYTES);
  destination += 80;
  count -= 1;
  if (count === 0) {
    clearVram(state, state.displayBase, destination, 80);
    return;
  }

  clearVram(state, state.displayBase, destination, PLANE_ROW_BYTES);
  destination += 80;
  count -= 1;
  if (count === 0) return;
  count -= 1;
  if (count === 0) {
    clearVram(state, state.displayBase, destination, PLANE_ROW_BYTES);
    return;
  }

  while (true) {
    writeTextRow(state, textRuntime, state.displayBase, destination, source);
    source += TEXT_ROW_BYTES;
    destination += 80;
    count -= 1;
    if (count === 0) {
      clearVram(state, state.displayBase, destination, PLANE_ROW_BYTES);
      return;
    }
  }
}

function copyTemporalPage(state, page, drawBase, destinationRow, reversed) {
  const sourceBase = page * EMS_PAGE_BYTES;
  for (let row = 0; row < 100; row += 1) {
    const sourceRow = reversed ? 99 - row : row;
    const source = sourceBase + sourceRow * PLANE_ROW_BYTES;
    const destination = drawBase + (destinationRow + row) * 80;
    state.vram[0].set(
      state.temporal.subarray(source, source + PLANE_ROW_BYTES), destination,
    );
    state.vram[1].set(
      state.temporal.subarray(
        source + EMS_COLOR_PLANE_BYTES,
        source + EMS_COLOR_PLANE_BYTES + PLANE_ROW_BYTES,
      ),
      destination,
    );
  }
}

function drawStarPage(state) {
  copyTemporalPage(state, state.emsPage, state.drawBase, 0, false);
  copyTemporalPage(
    state,
    (state.emsPage + DDSTARS_MIRROR_PAGE_OFFSET)
      & (DDSTARS_ACTIVE_TEMPORAL_PAGES - 1),
    state.drawBase,
    100,
    true,
  );
}

function advanceFrame(state, textRuntime) {
  // The new draw page is selected while the preceding draw page becomes the
  // visible page.  RISETEXT intentionally keeps ES pointing at that visible
  // page; only the subsequent star copy loads ES with the hidden draw page.
  if (state.drawBase === 0) {
    state.drawBase = VGA_SECOND_PAGE;
    state.displayBase = 0;
  } else {
    state.drawBase = 0;
    state.displayBase = VGA_SECOND_PAGE;
  }

  updatePalette(state);
  state.starFrame = (state.starFrame + 1) & 0xffff;
  if (state.starFrame === DDSTARS_TEXT1_FRAME) {
    state.textOffset = TEXT_ROW_BYTES;
    state.textOpen = -256;
    state.textClose = 1500;
  }
  if (state.starFrame === DDSTARS_TEXT2_FRAME) {
    state.textOffset = 101 * TEXT_ROW_BYTES;
    state.textOpen = -256;
    state.textClose = 1500;
  }
  if (state.starFrame === DDSTARS_EXPANSION_RESET_FRAME) {
    state.starLimit = DDSTARS_EXPANDED_STARS;
  }
  riseText(state, textRuntime);

  state.emsPage = (state.emsPage + 1) & (DDSTARS_ACTIVE_TEMPORAL_PAGES - 1);
  if (state.starFrame > DDSTARS_TEXT1_FRAME) {
    addStars(state, DDSTARS_EXPANDED_STARS, true);
  } else if (state.starFrame <= 900) {
    addStars(state, DDSTARS_INITIAL_STARS, false);
  }
  drawStarPage(state);
  state.frame += 1;
}

function planarPixel(vram, base, physicalY, x) {
  const address = base + physicalY * PLANE_ROW_BYTES + (x >>> 3);
  const bit = 0x80 >>> (x & 7);
  let color = 0;
  if (vram[0][address] & bit) color |= 1;
  if (vram[1][address] & bit) color |= 2;
  if (vram[2][address] & bit) color |= 4;
  if (vram[3][address] & bit) color |= 8;
  return color;
}

function copyPhysicalPixels(state, output) {
  for (let y = 0; y < DDSTARS_PHYSICAL_HEIGHT; y += 1) {
    const row = y * DDSTARS_WIDTH;
    for (let x = 0; x < DDSTARS_WIDTH; x += 1) {
      output[row + x] = planarPixel(state.vram, state.displayBase, y, x);
    }
  }
}

function frameAt(localTime) {
  const seconds = Number.isFinite(localTime) ? Math.max(0, localTime) : 0;
  return Math.floor(seconds * DDSTARS_FRAME_RATE + 1e-7);
}

export function ddStarsPresentationFrameAt(tick, pacing = 'ideal') {
  const sourceTick = Math.max(0, Math.floor(Number(tick) || 0));
  const profile = getPacingProfile(pacing);
  if (profile.identity) return sourceTick;
  const firstVisibleTick = DDSTARS_FIRST_VISIBLE_TICKS[profile.id];
  if (!Number.isSafeInteger(firstVisibleTick)) {
    throw new RangeError(`DDSTARS has no calibrated schedule for ${profile.id}`);
  }
  if (sourceTick < firstVisibleTick) return 0;
  return sourceTick - firstVisibleTick + DDSTARS_FIRST_VISIBLE_LOGICAL_FRAME;
}

export class DDStarsEffect {
  constructor(assets, { pacing = 'ideal' } = {}) {
    // Accept the manifest object and the underlying TEXTS.16/OBK byte forms.
    const source = assets?.textObject ?? assets?.texts ?? assets;
    this.textRuntime = decodeDDStarsText(source);
    this.pacing = getPacingProfile(pacing);
    this.checkpoints = new Map();
    this.reset();
  }

  reset() {
    this.checkpoints.clear();
    this.state = initializeState();
    this.lastRestoreFrame = 0;
    this.lastReplayFrames = 0;
    return this;
  }

  // Preserve checkpoints across transport rewinds; advanceTo() restores them.
  rewind() {
    return this;
  }

  get checkpointMemoryBytes() {
    return this.checkpoints.size * DDSTARS_CHECKPOINT_STATE_BYTES;
  }

  storeCheckpoint() {
    const frame = this.state.frame;
    const retained = this.checkpoints.get(frame);
    if (retained) {
      // Map insertion order is the LRU order. Reaching the same deterministic
      // page again makes it the newest seek anchor without copying ~792 KB.
      this.checkpoints.delete(frame);
      this.checkpoints.set(frame, retained);
      return;
    }

    let checkpoint = null;
    if (this.checkpoints.size >= DDSTARS_CHECKPOINT_LIMIT) {
      const oldestFrame = this.checkpoints.keys().next().value;
      checkpoint = this.checkpoints.get(oldestFrame);
      this.checkpoints.delete(oldestFrame);
    }
    checkpoint ??= createCheckpoint();
    captureCheckpoint(checkpoint, this.state);
    this.checkpoints.set(frame, checkpoint);
  }

  nearestCheckpoint(target) {
    let frame = this.state.frame <= target ? this.state.frame : -1;
    let checkpoint = null;
    for (const [candidateFrame, candidate] of this.checkpoints) {
      if (candidateFrame <= target && candidateFrame > frame) {
        frame = candidateFrame;
        checkpoint = candidate;
      }
    }
    return { frame, checkpoint };
  }

  advanceTo(targetFrame) {
    const target = Math.max(0, Math.floor(targetFrame));
    if (!Number.isSafeInteger(target)) {
      throw new RangeError('DDSTARS target frame must be a safe integer');
    }

    const selected = this.nearestCheckpoint(target);
    if (selected.frame !== this.state.frame) {
      if (selected.checkpoint) {
        restoreCheckpoint(this.state, selected.checkpoint);
        // A restored page becomes most recently used. Keep the same snapshot
        // object immutable while the separate live state advances away.
        this.checkpoints.delete(selected.frame);
        this.checkpoints.set(selected.frame, selected.checkpoint);
      } else {
        // Targets older than the fixed cache horizon rebuild from init.
        this.state = initializeState();
      }
    }

    this.lastRestoreFrame = this.state.frame;
    this.lastReplayFrames = 0;
    while (this.state.frame < target) {
      advanceFrame(this.state, this.textRuntime);
      this.lastReplayFrames += 1;
      if (this.state.frame % DDSTARS_CHECKPOINT_INTERVAL === 0) {
        this.storeCheckpoint();
      }
    }
  }

  physicalPixels() {
    const output = new Uint8Array(DDSTARS_WIDTH * DDSTARS_PHYSICAL_HEIGHT);
    copyPhysicalPixels(this.state, output);
    return output;
  }

  render(screen, localTime) {
    if (screen.width !== DDSTARS_WIDTH || screen.height !== DDSTARS_PHYSICAL_HEIGHT) {
      throw new RangeError('DDStarsEffect requires the original 320x400 indexed framebuffer');
    }
    this.advanceTo(ddStarsPresentationFrameAt(frameAt(localTime), this.pacing));
    copyPhysicalPixels(this.state, screen.pixels);
    screen.setPalette(this.state.palette);
  }
}
