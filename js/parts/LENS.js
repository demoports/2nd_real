// Future Crew's lens and rotazoom, translated from LENS/MAIN.C and
// LENS/ASM.ASM. The released EX files are the renderer's authored runtime
// data: EX1..EX4 are row programs, EXP contains every displayed path value,
// and EXB contains the six-bit palette and indexed background.

import { truncDiv } from '../runtime/MATH.js';
import { getPacingProfile } from '../runtime/PACING.js';
import { lensNormal486StateAt, lensNormal486Previous } from '../runtime/LENS_PACING.js';

export const LENS_FRAME_RATE = 70;
export const LENS_REVEAL_FRAMES = 300;
export const LENS_PATH_FRAMES = 715;
export const LENS_ROTAZOOM_FRAMES = 2000;
// PART1 finishes after 300 waits, then the source holds the uncovered image
// until raw PM 48:44 and consumes one more dis_waitb before PART2. With PART1's
// first rendered frame anchored at raw order 47:00, the first lens path frame
// is local retrace 437. PART2 consumes 715 path waits plus its five authored
// hold waits; PART3's leading wait makes rotazoom frame zero local retrace
// 1158 when CPU-only setup is omitted. These tracker/process holds must not be
// compressed into 300+720.
export const LENS_MOVE_START = 437;
export const LENS_ROTAZOOM_START = 1158;
export const LENS_EFFECT_FRAMES = LENS_ROTAZOOM_START + LENS_ROTAZOOM_FRAMES;

// PART2 waits after drawing. On the 386 proxy, some draws span two tracker
// ticks: the prior page holds, the completed page follows, and the intervening
// authored state is never atomic. Starts come from VGA6 hashes against authored
// pages; START 3 differs because it enters at another CPU/audio phase.
export const LENS_386_PART2_HOLD_STARTS = Object.freeze({
  normal: Object.freeze([
    57, 61, 65, 69, 73, 77, 81, 89, 93, 113, 146, 178, 210, 275, 307, 339,
    372, 404, 436, 469, 501, 533, 565, 598,
  ]),
  start3: Object.freeze([
    56, 60, 64, 68, 73, 77, 81, 89, 93, 113, 145, 177, 210, 274, 307, 339,
    371, 404, 436, 468, 500, 533, 565, 597,
  ]),
});

function lensSchedule(profileId, standalone, {
  revealStartRetrace,
  revealSourceOffset,
  firstMoveRetrace,
  rotazoomOriginRetrace,
  part2HoldStarts = [],
}) {
  return Object.freeze({
    profileId,
    standalone,
    revealStartRetrace,
    revealSourceOffset,
    firstMoveRetrace,
    rotazoomOriginRetrace,
    part2HoldStarts,
  });
}

// Tracker-aligned completed pages from silent DOSBox-X captures. START 3 uses
// nearest-tick quantization with a +/-1 tick phase uncertainty.
export const LENS_PACING_SCHEDULES = Object.freeze({
  normal: Object.freeze({
    ideal: lensSchedule('ideal', false, {
      revealStartRetrace: 0,
      revealSourceOffset: 0,
      firstMoveRetrace: LENS_MOVE_START,
      rotazoomOriginRetrace: LENS_ROTAZOOM_START,
    }),
    '486dx33': lensSchedule('486dx33', false, {
      revealStartRetrace: -26,
      revealSourceOffset: 26,
      firstMoveRetrace: 432,
      rotazoomOriginRetrace: 1156,
    }),
    '386dx33': lensSchedule('386dx33', false, {
      revealStartRetrace: 0,
      revealSourceOffset: 0,
      firstMoveRetrace: 432,
      rotazoomOriginRetrace: 1159,
      part2HoldStarts: LENS_386_PART2_HOLD_STARTS.normal,
    }),
  }),
  start3: Object.freeze({
    ideal: lensSchedule('ideal', true, {
      revealStartRetrace: 0,
      revealSourceOffset: 0,
      firstMoveRetrace: LENS_MOVE_START,
      rotazoomOriginRetrace: LENS_ROTAZOOM_START,
    }),
    '486dx33': lensSchedule('486dx33', true, {
      revealStartRetrace: -22,
      revealSourceOffset: 22,
      firstMoveRetrace: 437,
      rotazoomOriginRetrace: 1161,
    }),
    '386dx33': lensSchedule('386dx33', true, {
      revealStartRetrace: 3,
      revealSourceOffset: -3,
      firstMoveRetrace: 436,
      rotazoomOriginRetrace: 1163,
      part2HoldStarts: LENS_386_PART2_HOLD_STARTS.start3,
    }),
  }),
});

export const LENS_ASSET_PATHS = Object.freeze({
  ex0: 'LENS/LENS.EX0',
  ex1: 'LENS/LENS.EX1',
  ex2: 'LENS/LENS.EX2',
  ex3: 'LENS/LENS.EX3',
  ex4: 'LENS/LENS.EX4',
  exb: 'LENS/LENS.EXB',
  exp: 'LENS/LENS.EXP',
});

const WIDTH = 320;
const HEIGHT = 200;
const VISIBLE_BYTES = WIDTH * HEIGHT;
const VGA_BYTES = 65536;
const PALETTE_BYTES = 256 * 3;
const BASE_COLORS = 64;
const BASE_PALETTE_BYTES = BASE_COLORS * 3;
const EXB_HEADER_BYTES = 16;
const EXB_PALETTE_BYTES = 768;
const EXB_PIXEL_OFFSET = EXB_HEADER_BYTES + EXB_PALETTE_BYTES;
const REVEAL_ITERATIONS_PER_FRAME = 6;
const REVEAL_ACTIVE_FRAMES = 80;
const ZOOM_WIDTH = 160;
const ZOOM_HEIGHT = 100;

function fail(message) {
  throw new Error(`LENS: ${message}`);
}

function bytesOf(value, name) {
  if (value instanceof Uint8Array) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  fail(`${name} must be an ArrayBuffer or typed-array view`);
}

function u16(bytes, offset, name) {
  if (offset < 0 || offset + 2 > bytes.length) fail(`truncated ${name}`);
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function i16(bytes, offset, name) {
  const value = u16(bytes, offset, name);
  return value >= 0x8000 ? value - 0x10000 : value;
}

function expandPalette6(palette6, output = new Uint8ClampedArray(PALETTE_BYTES)) {
  for (let index = 0; index < PALETTE_BYTES; index += 1) {
    output[index] = (palette6[index] & 63) << 2;
  }
  return output;
}

// IndexedFramebuffer.setPalette copies into its own DAC, so the two per-frame
// palette builders can hand back shared scratch instead of allocating.
const paletteScratch6 = new Uint8Array(PALETTE_BYTES);
const paletteScratch = new Uint8ClampedArray(PALETTE_BYTES);
const WHITE_PALETTE = new Uint8ClampedArray(PALETTE_BYTES).fill(63 << 2);

function parseEx0(value) {
  const bytes = bytesOf(value, 'EX0');
  if (bytes.length < 13) fail('EX0 is shorter than its geometry and color header');
  const width = u16(bytes, 0, 'EX0 width');
  const height = u16(bytes, 2, 'EX0 height');
  if (width !== 152 || height !== 116) {
    fail(`EX0 geometry is ${width}x${height}, expected the released 152x116 lens`);
  }
  if ((width & 1) || (height & 1)) fail('EX0 lens dimensions must be even');
  return {
    width,
    height,
    additions: new Uint8Array(bytes.subarray(4, 13)),
  };
}

function parseExb(value) {
  const bytes = bytesOf(value, 'EXB');
  const required = EXB_PIXEL_OFFSET + VISIBLE_BYTES;
  if (bytes.length < required) fail(`EXB is ${bytes.length} bytes, expected at least ${required}`);
  if (bytes[0] !== 0x55 || bytes[1] !== 0x68 || bytes[2] !== 0x31 || bytes[3] !== 0) {
    fail('EXB does not have the released Uh1\\0 signature');
  }
  const width = u16(bytes, 4, 'EXB width');
  const height = u16(bytes, 6, 'EXB height');
  if (width !== WIDTH || height !== HEIGHT) {
    fail(`EXB image is ${width}x${height}, expected ${WIDTH}x${HEIGHT}`);
  }

  const palette6 = new Uint8Array(bytes.subarray(
    EXB_HEADER_BYTES, EXB_HEADER_BYTES + EXB_PALETTE_BYTES,
  ));
  for (let index = 0; index < palette6.length; index += 1) {
    if (palette6[index] > 63) fail(`EXB palette component ${index} is not six-bit`);
  }

  // MAIN.C copies the last 1536 visible bytes to the VGA segment's otherwise
  // unused tail.  Negative/overflowing row-program samples then wrap exactly as
  // the 16-bit FS addressing in ASM.ASM did.
  const background = new Uint8Array(VGA_BYTES);
  background.set(bytes.subarray(EXB_PIXEL_OFFSET, EXB_PIXEL_OFFSET + VISIBLE_BYTES));
  background.set(background.subarray(VISIBLE_BYTES - 1536, VISIBLE_BYTES), VISIBLE_BYTES);
  return { palette6, background };
}

function parseRowProgram(value, name, paired, minimumRows) {
  const bytes = bytesOf(value, name);
  if (bytes.length < 4) fail(`${name} is too short for a row table`);
  const firstOffset = u16(bytes, 0, `${name} first row offset`);
  if ((firstOffset & 3) || firstOffset < 4 || firstOffset > bytes.length) {
    fail(`${name} has an invalid ${firstOffset}-byte row-table size`);
  }
  const rowCount = firstOffset / 4;
  if (rowCount < minimumRows) {
    fail(`${name} has ${rowCount} rows, expected at least ${minimumRows}`);
  }

  const specs = new Array(rowCount);
  const intervals = [];
  let totalEntries = 0;
  for (let row = 0; row < rowCount; row += 1) {
    const table = row * 4;
    const offset = u16(bytes, table, `${name} row ${row} offset`);
    const count = u16(bytes, table + 2, `${name} row ${row} count`);
    const active = count > 0;
    const words = active ? 1 + count * (paired ? 2 : 1) : 0;
    if (active && ((offset & 1) || offset < firstOffset || offset + words * 2 > bytes.length)) {
      fail(`${name} row ${row} points outside the retained row data`);
    }

    specs[row] = { active, offset, count };
    if (active) intervals.push({ row, offset, end: offset + words * 2 });
    totalEntries += count;
  }

  // Retained generators emit disjoint records; aliases make ownership ambiguous.
  intervals.sort((left, right) => left.offset - right.offset || left.end - right.end);
  for (let index = 1; index < intervals.length; index += 1) {
    const previous = intervals[index - 1];
    const current = intervals[index];
    if (current.offset < previous.end) {
      fail(`${name} row data overlaps between rows ${previous.row} and ${current.row}`);
    }
  }

  const rows = new Array(rowCount);
  for (let row = 0; row < rowCount; row += 1) {
    const { active, offset, count } = specs[row];
    if (!active) {
      rows[row] = Object.freeze({ start: 0, count: 0, destinations: null, sources: null });
      continue;
    }

    const start = i16(bytes, offset, `${name} row ${row} start`);
    if (paired) {
      const destinations = new Int16Array(count);
      const sources = new Int16Array(count);
      for (let entry = 0; entry < count; entry += 1) {
        destinations[entry] = i16(
          bytes, offset + 2 + entry * 4, `${name} row ${row} destination ${entry}`,
        );
        sources[entry] = i16(
          bytes, offset + 4 + entry * 4, `${name} row ${row} source ${entry}`,
        );
      }
      rows[row] = Object.freeze({ start, count, destinations, sources });
    } else {
      const sources = new Int16Array(count);
      for (let entry = 0; entry < count; entry += 1) {
        sources[entry] = i16(
          bytes, offset + 2 + entry * 2, `${name} row ${row} entry ${entry}`,
        );
      }
      rows[row] = Object.freeze({ start, count, destinations: null, sources });
    }
  }
  return Object.freeze({ name, paired, rowCount, totalEntries, rows: Object.freeze(rows) });
}

function parseExp(value) {
  const bytes = bytesOf(value, 'EXP');
  if (bytes.length < 4) fail('EXP is shorter than its header');
  if (i16(bytes, 0, 'EXP reserved word') !== 0) fail('EXP reserved word is not zero');
  const firstPathWords = u16(bytes, 2, 'EXP path split');
  if (firstPathWords & 1) fail('EXP lens path has an odd word count');
  const secondOffset = 4 + firstPathWords * 2;
  if (secondOffset > bytes.length || ((bytes.length - secondOffset) & 7)) {
    fail('EXP path split does not delimit four-word rotazoom frames');
  }
  const lensFrameCount = firstPathWords / 2;
  const rotazoomFrameCount = (bytes.length - secondOffset) / 8;
  if (lensFrameCount !== LENS_PATH_FRAMES || rotazoomFrameCount !== LENS_ROTAZOOM_FRAMES) {
    fail(`EXP has ${lensFrameCount}/${rotazoomFrameCount} frames, expected 715/2000`);
  }

  const lensPath = new Int16Array(firstPathWords);
  for (let index = 0; index < lensPath.length; index += 1) {
    lensPath[index] = i16(bytes, 4 + index * 2, `EXP lens word ${index}`);
  }
  const rotazoomPath = new Int16Array(rotazoomFrameCount * 4);
  for (let index = 0; index < rotazoomPath.length; index += 1) {
    rotazoomPath[index] = i16(bytes, secondOffset + index * 2, `EXP rotazoom word ${index}`);
  }
  return { lensPath, rotazoomPath };
}

function makeLensPalette(palette6, additions) {
  const output = new Uint8Array(palette6);
  for (let bank = 1; bank < 4; bank += 1) {
    const addition = (bank - 1) * 3;
    for (let color = 0; color < BASE_COLORS; color += 1) {
      const base = color * 3;
      const target = (bank * BASE_COLORS + color) * 3;
      output[target] = Math.min(63, palette6[base] + additions[addition]);
      output[target + 1] = Math.min(63, palette6[base + 1] + additions[addition + 1]);
      output[target + 2] = Math.min(63, palette6[base + 2] + additions[addition + 2]);
    }
  }
  return output;
}

function makeRotazoomTextures(background) {
  const normal = new Uint8Array(VGA_BYTES);
  for (let y = 0; y < 256; y += 1) {
    // MAIN.C:363-364 `a=y*10/11-36/2; if(a<0 || a>199) a=0;`. The clamp does
    // fire: y < 20 maps below the picture and repeats its top row.
    let sourceY = truncDiv(y * 10, 11) - 18;
    if (sourceY < 0 || sourceY > 199) sourceY = 0;
    for (let x = 0; x < 256; x += 1) {
      normal[y * 256 + x] = background[sourceY * WIDTH + x + 32];
    }
  }
  const rotated = new Uint8Array(VGA_BYTES);
  for (let y = 0; y < 256; y += 1) {
    for (let x = 0; x < 256; x += 1) {
      rotated[y * 256 + x] = normal[(255 - x) * 256 + y];
    }
  }
  return { normal, rotated };
}

/** Parse the seven retained runtime blobs required by LensEffect. */
export function parseLensAssets(source) {
  if (!source || typeof source !== 'object') fail('asset object is required');
  for (const key of Object.keys(LENS_ASSET_PATHS)) {
    if (source[key] === undefined || source[key] === null) fail(`missing ${key}`);
  }
  const geometry = parseEx0(source.ex0);
  const backdrop = parseExb(source.exb);
  const paths = parseExp(source.exp);
  const palette6 = makeLensPalette(backdrop.palette6, geometry.additions);
  const textures = makeRotazoomTextures(backdrop.background);
  const programs = Object.freeze([
    parseRowProgram(source.ex1, 'EX1', false, geometry.height),
    parseRowProgram(source.ex2, 'EX2', true, geometry.height),
    parseRowProgram(source.ex3, 'EX3', true, geometry.height),
    parseRowProgram(source.ex4, 'EX4', false, geometry.height),
  ]);
  return Object.freeze({
    width: geometry.width,
    height: geometry.height,
    halfWidth: geometry.width / 2,
    halfHeight: geometry.height / 2,
    additions: geometry.additions,
    background: backdrop.background,
    palette6,
    palette: expandPalette6(palette6),
    programs,
    lensPath: paths.lensPath,
    rotazoomPath: paths.rotazoomPath,
    rotpic: textures.normal,
    rotpic90: textures.rotated,
  });
}

// MAIN.C:99-100 builds firfade1a/firfade2a once, before the loop; only the two
// firfade positions change while part1 runs.
const REVEAL_ADD1 = new Int32Array(HEIGHT);
const REVEAL_ADD2 = new Int32Array(HEIGHT);
const REVEAL_POSITION1 = new Int32Array(HEIGHT);
const REVEAL_POSITION2 = new Int32Array(HEIGHT);
for (let y = 0; y < HEIGHT; y += 1) {
  REVEAL_ADD1[y] = (19 + truncDiv(y, 5) + 4) & ~7;
  REVEAL_ADD2[y] = (-(19 + truncDiv(199 - y, 5) + 4)) & ~7;
}

function revealState(background, frame, output) {
  output.fill(0);
  for (let y = 0; y < HEIGHT; y += 1) {
    REVEAL_POSITION1[y] = 170 * 64 + (100 - y) * 50;
    REVEAL_POSITION2[y] = REVEAL_POSITION1[y];
  }
  const iterations = Math.min(
    REVEAL_ACTIVE_FRAMES * REVEAL_ITERATIONS_PER_FRAME,
    (frame + 1) * REVEAL_ITERATIONS_PER_FRAME,
  );
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    for (let y = 0; y < HEIGHT; y += 1) {
      let address = (y * WIDTH + (REVEAL_POSITION1[y] >> 6)) & 0xffff;
      output[address] = background[address];
      address = (y * WIDTH + (REVEAL_POSITION2[y] >> 6)) & 0xffff;
      output[address] = background[address];
      // The compiled C arrays contain signed 16-bit positions.
      REVEAL_POSITION1[y] = (REVEAL_POSITION1[y] + REVEAL_ADD1[y]) << 16 >> 16;
      REVEAL_POSITION2[y] = (REVEAL_POSITION2[y] + REVEAL_ADD2[y]) << 16 >> 16;
    }
  }
}

function drawSequentialRow(vram, background, program, address, row, bank) {
  const data = program.rows[row];
  // DOROW's generated jump table deliberately ignores spans shorter than four.
  if (data.count < 4) return;
  const base = (address + data.start) & 0xffff;
  for (let index = 0; index < data.count; index += 1) {
    vram[(base + index) & 0xffff] = background[(base + data.sources[index]) & 0xffff] | bank;
  }
}

function drawMappedRow(vram, background, program, address, row, bank) {
  const data = program.rows[row];
  if (!data.count) return;
  const base = (address + data.start) & 0xffff;
  for (let index = 0; index < data.count; index += 1) {
    vram[(base + data.destinations[index]) & 0xffff]
      = background[(base + data.sources[index]) & 0xffff] | bank;
  }
}

function restoreRow(vram, background, program, address, row) {
  const data = program.rows[row];
  if (!data.count) return;
  const base = (address + data.start) & 0xffff;
  for (let index = 0; index < data.count; index += 1) {
    const offset = data.sources[index];
    vram[(base + offset) & 0xffff] = background[(base + offset) & 0xffff];
  }
}

function drawLens(source, vram, centerX, centerY) {
  const [layer1, layer2, layer3, layer4] = source.programs;
  let top = (centerX - source.halfWidth) + (centerY - source.halfHeight) * WIDTH;
  let bottom = (centerX - source.halfWidth)
    + (centerY + source.halfHeight - 1) * WIDTH;
  const halfRows = source.height / 2;
  for (let row = 0; row < halfRows; row += 1) {
    if (top >= 0 && top <= VISIBLE_BYTES) {
      drawSequentialRow(vram, source.background, layer1, top, row, 0x40);
      drawMappedRow(vram, source.background, layer2, top, row, 0x80);
      drawMappedRow(vram, source.background, layer3, top, row, 0xc0);
      restoreRow(vram, source.background, layer4, top, row);
    }
    top += WIDTH;

    const reflected = source.height - 1 - row;
    if (bottom >= 0 && bottom <= VISIBLE_BYTES) {
      drawSequentialRow(vram, source.background, layer1, bottom, reflected, 0x40);
      drawMappedRow(vram, source.background, layer2, bottom, reflected, 0x80);
      drawMappedRow(vram, source.background, layer3, bottom, reflected, 0xc0);
      restoreRow(vram, source.background, layer4, bottom, reflected);
    }
    bottom -= WIDTH;
  }
}

// Replay ASM.ASM stores in execution order. DOROW jumps into a suffix of
// reversed word-copy macros; its completed page equals drawLens, but the
// right-to-left word order matters when VGA samples an unfinished row.
function lensStores(source, centerX, centerY, write) {
  const row = (address, y) => {
    for (let layer = 0; layer < 4; layer += 1) {
      const data = source.programs[layer].rows[y];
      const base = (address + data.start) & 65535;
      const bank = (layer + 1) * 64;
      if (layer === 0) {
        if (data.count < 4) continue;
        const first = base & 1;
        if (first) write(base, source.background[(base + data.sources[0]) & 65535] | bank);
        const words = (data.count - first) >> 1;
        for (let word = words - 1; word >= 0; word -= 1) {
          for (let byte = 0; byte < 2; byte += 1) {
            const index = first + word * 2 + byte;
            write((base + index) & 65535, source.background[(base + data.sources[index]) & 65535] | bank);
          }
        }
        if ((data.count - first) & 1) {
          const index = data.count - 1;
          write((base + index) & 65535, source.background[(base + data.sources[index]) & 65535] | bank);
        }
      } else {
        for (let index = 0; index < data.count; index += 1) {
          const destination = (base + (layer === 3 ? data.sources[index] : data.destinations[index])) & 65535;
          write(destination, source.background[(base + data.sources[index]) & 65535] | (layer === 3 ? 0 : bank));
        }
      }
    }
  };
  let top = centerX - source.halfWidth + (centerY - source.halfHeight) * WIDTH;
  let bottom = centerX - source.halfWidth + (centerY + source.halfHeight - 1) * WIDTH;
  for (let y = 0; y < source.halfHeight; y += 1) {
    if (top >= 0 && top <= VISIBLE_BYTES) row(top, y);
    if (bottom >= 0 && bottom <= VISIBLE_BYTES) row(bottom, source.height - 1 - y);
    top += WIDTH;
    bottom -= WIDTH;
  }
}

function normalLensPalettes(source) {
  const output = [new Uint8Array(PALETTE_BYTES), source.palette6];
  for (let fade = 0; fade < 32; fade += 1) {
    const palette = source.palette6.slice();
    for (let component = 192; component < 768; component += 1) {
      palette[component] -= Math.trunc(source.palette6[component % 192] * (31 - fade) / 31);
    }
    output.push(palette);
  }
  for (let frame = 0; frame < 16; frame += 1) {
    const palette = new Uint8Array(PALETTE_BYTES);
    for (let component = 0; component < 192; component += 1) {
      palette[component] = Math.min(63, source.palette6[component] + (15 - frame) * 5);
    }
    output.push(palette);
  }
  for (let fade = 0; fade < 64; fade += 1) {
    const palette = new Uint8Array(PALETTE_BYTES);
    for (let component = 0; component < 192; component += 1) {
      palette[component] = Math.trunc((source.palette6[component] * (63 - fade) + fade * 63) / 63);
    }
    output.push(palette);
  }
  output.push(new Uint8Array(PALETTE_BYTES).fill(63));
  return output;
}

// `frame` is PART2's own `uframe` (MAIN.C:146-151), not the page index.
function movingPalette(source, frame) {
  if (frame >= 96) return source.palette;
  const fade = Math.max(0, Math.min(31, truncDiv(frame - 32, 2)));
  const palette6 = paletteScratch6;
  palette6.set(source.palette6);
  for (let component = BASE_PALETTE_BYTES; component < PALETTE_BYTES; component += 1) {
    const base = component % BASE_PALETTE_BYTES;
    palette6[component] -= truncDiv(source.palette6[base] * (31 - fade), 31);
  }
  return expandPalette6(palette6, paletteScratch);
}

function rotazoomPalette(source, frame) {
  // MAIN.C:274-275 leaves every DAC entry at 63 once PART3 returns.
  if (frame >= LENS_ROTAZOOM_FRAMES) return WHITE_PALETTE;
  // INITTWK clears all 256 DAC entries.  PART3 subsequently updates only
  // colors 0..63, so the three lens-only banks stay black throughout zooming.
  const palette6 = paletteScratch6;
  palette6.fill(0);
  palette6.set(source.palette6.subarray(0, BASE_PALETTE_BYTES));
  if (frame < 15) {
    const addition = (14 - frame) * 5;
    for (let component = 0; component < BASE_PALETTE_BYTES; component += 1) {
      palette6[component] = Math.min(63, palette6[component] + addition);
    }
  } else if (frame >= 1872) {
    const fade = Math.min(63, truncDiv(frame - 1871, 2));
    for (let component = 0; component < BASE_PALETTE_BYTES; component += 1) {
      palette6[component] = truncDiv(
        source.palette6[component] * (63 - fade) + fade * 63,
        63,
      );
    }
  }
  return expandPalette6(palette6, paletteScratch);
}

function renderRotazoom(source, pathFrame, output) {
  const path = pathFrame * 4;
  let xPosition = source.rotazoomPath[path] << 16;
  let yPosition = source.rotazoomPath[path + 1] << 16;
  let xAdd = source.rotazoomPath[path + 2] << 6;
  let yAdd = source.rotazoomPath[path + 3] << 6;
  let texture = source.rotpic;

  if (Math.abs(xAdd) > Math.abs(yAdd)) {
    texture = source.rotpic90;
    const oldXAdd = xAdd;
    xAdd = (-yAdd) | 0;
    yAdd = oldXAdd;
    const oldXPosition = xPosition;
    xPosition = (-yPosition) | 0;
    yPosition = oldXPosition;
  }

  // ROTATE self-modifies 160 texture operands from the uncorrected direction
  // vector.  The low byte is X and the high byte is Y in a 256x256 texture.
  const horizontal = new Uint16Array(ZOOM_WIDTH);
  let horizontalX = 0;
  let horizontalY = 0;
  for (let x = 0; x < ZOOM_WIDTH; x += 1) {
    horizontalX = (horizontalX + yAdd) | 0;
    horizontalY = (horizontalY - xAdd) | 0;
    horizontal[x] = (((horizontalY >> 16) & 255) << 8) | ((horizontalX >> 16) & 255);
  }

  // The original uses unsigned MUL and keeps EAX before SAR. Math.imul gives
  // the identical low 32 bits for both positive and negative fixed values.
  xAdd = Math.imul(307, xAdd) >> 8;
  yAdd = Math.imul(307, yAdd) >> 8;

  for (let row = 0; row < ZOOM_HEIGHT; row += 1) {
    yPosition = (yPosition + yAdd) | 0;
    xPosition = (xPosition + xAdd) | 0;
    const base = (((yPosition >> 16) & 255) << 8) | ((xPosition >> 16) & 255);
    const target0 = row * 2 * WIDTH;
    const target1 = target0 + WIDTH;
    for (let x = 0; x < ZOOM_WIDTH; x += 1) {
      const color = texture[(base + horizontal[x]) & 0xffff];
      const targetX = x * 2;
      output[target0 + targetX] = color;
      output[target0 + targetX + 1] = color;
      output[target1 + targetX] = color;
      output[target1 + targetX + 1] = color;
    }
  }
}

function sourceFrame(localTime) {
  const time = Number.isFinite(localTime) ? Math.max(0, localTime) : 0;
  return Math.max(0, Math.floor(time * LENS_FRAME_RATE + 1e-7));
}

function part2SourceState(age, holdStarts) {
  for (const start of holdStarts) {
    if (age < start) break;
    if (age === start || age === start + 1) return age - 1;
  }
  return age;
}

/** Return the last complete authored LENS page at one canonical wall tick. */
export function lensPresentationAt(tick, pacing = 'ideal', { standalone = false } = {}) {
  if (!Number.isSafeInteger(tick)) {
    throw new RangeError('LENS tick must be a safe integer');
  }
  const profile = getPacingProfile(pacing);
  const path = standalone ? 'start3' : 'normal';
  const schedule = LENS_PACING_SCHEDULES[path][profile.id];
  if (!schedule) throw new RangeError(`LENS has no calibrated schedule for ${profile.id}`);

  if (profile.identity) {
    return Object.freeze({
      profileId: profile.id,
      standalone: Boolean(standalone),
      tick,
      phase: tick < 0 ? 'black' : 'lens',
      sourceFrame: tick < 0 ? null : tick,
    });
  }

  if (tick < schedule.revealStartRetrace) {
    return Object.freeze({
      profileId: profile.id,
      standalone: Boolean(standalone),
      tick,
      phase: 'black',
      sourceFrame: null,
    });
  }

  let source;
  if (tick < schedule.firstMoveRetrace) {
    source = Math.min(LENS_MOVE_START - 1, tick + schedule.revealSourceOffset);
  } else if (tick < schedule.rotazoomOriginRetrace) {
    const age = tick - schedule.firstMoveRetrace;
    source = Math.min(
      LENS_ROTAZOOM_START - 1,
      LENS_MOVE_START + part2SourceState(age, schedule.part2HoldStarts),
    );
  } else if (tick === schedule.rotazoomOriginRetrace) {
    // INITTWK has cleared both page and DAC, but no complete rotate page has
    // landed yet. Do not surface the capture's torn setup page.
    return Object.freeze({
      profileId: profile.id,
      standalone: Boolean(standalone),
      tick,
      phase: 'black',
      sourceFrame: null,
    });
  } else {
    const rotazoomState = tick - schedule.rotazoomOriginRetrace - 1;
    // Complete states 0 and 1 land normally. State 2 is only ever a partial
    // scanout; the next atomic Canvas page is state 3.
    source = LENS_ROTAZOOM_START + (
      rotazoomState < 2 ? rotazoomState : rotazoomState + 1
    );
  }

  return Object.freeze({
    profileId: profile.id,
    standalone: Boolean(standalone),
    tick,
    phase: 'lens',
    sourceFrame: Math.max(0, source),
  });
}

export class LensEffect {
  constructor(assets, { pacing = 'ideal', standalone = false, normal486Scanout = false, inherited = null } = {}) {
    this.source = parseLensAssets(assets);
    this.vram = new Uint8Array(VGA_BYTES);
    this.pacing = getPacingProfile(pacing);
    this.standalone = Boolean(standalone);
    this.normal486Scanout = normal486Scanout && this.pacing.id === '486dx33' && !this.standalone;
    this.inherited = inherited;
    this.blackPalette = new Uint8Array(PALETTE_BYTES);
    this.revealComplete = null;
  }

  get firstVisibleWallRetrace() {
    const path = this.standalone ? 'start3' : 'normal';
    return LENS_PACING_SCHEDULES[path][this.pacing.id].revealStartRetrace;
  }

  validateScreen(screen) {
    if (screen?.width !== WIDTH || screen?.height !== HEIGHT
        || !(screen.pixels instanceof Uint8Array)
        || typeof screen.clear !== 'function'
        || typeof screen.setPalette !== 'function') {
      fail('render target must be a 320x200 indexed framebuffer');
    }
  }

  // MAIN.C:109 stops firfade at frame 80; frames 79 through LENS_MOVE_START
  // share the same 480-step page.
  revealPage(frame) {
    if (frame >= REVEAL_ACTIVE_FRAMES - 1) {
      if (!this.revealComplete) {
        this.revealComplete = new Uint8Array(VGA_BYTES);
        revealState(
          this.source.background, REVEAL_ACTIVE_FRAMES - 1, this.revealComplete,
        );
      }
      return this.revealComplete;
    }
    revealState(this.source.background, frame, this.vram);
    return this.vram;
  }

  renderAuthoredFrame(screen, frame) {
    // part1 runs 300 waits, then MAIN.C:380-381 holds the uncovered picture.
    if (frame < LENS_MOVE_START) {
      const page = this.revealPage(Math.min(frame, LENS_REVEAL_FRAMES - 1));
      screen.pixels.set(page.subarray(0, VISIBLE_BYTES));
      screen.setPalette(this.source.palette);
      return;
    }

    if (frame < LENS_ROTAZOOM_START) {
      const movingFrame = frame - LENS_MOVE_START;
      const pathFrame = Math.min(LENS_PATH_FRAMES - 1, movingFrame);
      this.vram.set(this.source.background);
      drawLens(
        this.source,
        this.vram,
        this.source.lensPath[pathFrame * 2],
        this.source.lensPath[pathFrame * 2 + 1],
      );
      screen.pixels.set(this.vram.subarray(0, VISIBLE_BYTES));
      // PART2's setpalarea sits at the TOP of MAIN.C's loop (MAIN.C:146-151),
      // so it runs immediately after the waitb() that completed the previous
      // page: the page scanned out at path frame N is displayed under the ramp
      // computed from uframe = N+1. PART3 already used that convention here --
      // rotazoomPalette's `(14 - frame) * 5` for MAIN.C:268-271's `(15-f)*5`.
      screen.setPalette(movingPalette(this.source, movingFrame + 1));
      return;
    }

    // MAIN.C:213 can exit PART3 at dis_musplus()>-4, but the modeled timeline
    // reaches the frame<2000 cap about 72 retraces earlier, then holds the
    // all-white DAC from :274-275.
    const rotazoomFrame = frame - LENS_ROTAZOOM_START;
    const pathFrame = Math.min(LENS_ROTAZOOM_FRAMES - 1, rotazoomFrame);
    renderRotazoom(this.source, pathFrame, screen.pixels);
    screen.setPalette(rotazoomPalette(this.source, rotazoomFrame));
  }

  renderWallRetrace(screen, tick) {
    this.validateScreen(screen);
    const presentation = lensPresentationAt(
      tick, this.pacing, { standalone: this.standalone },
    );
    if (presentation.phase === 'black') {
      screen.clear(0);
      screen.setPalette(this.blackPalette);
      return;
    }
    this.renderAuthoredFrame(screen, presentation.sourceFrame);
  }

  render(screen, localTime) {
    this.renderWallRetrace(screen, sourceFrame(localTime));
  }

  renderNormalScanout(scan) {
    this.normalPixels ??= new Uint8Array(VISIBLE_BYTES);
    this.normalRgb6 ??= new Uint8Array(VISIBLE_BYTES * 3);
    this.normalLimits ??= new Uint16Array(HEIGHT);
    this.normalPalette ??= new Uint8Array(PALETTE_BYTES);
    this.normalPalettes ??= normalLensPalettes(this.source);
    if (scan.inherited) {
      if (!this.inherited) throw new Error('Normal LENS requires the inherited FOREST page');
      if (!this.normalInherited) {
        const frame = this.inherited.presentationFrame(0, { processLocalMs: Number.MAX_SAFE_INTEGER });
        this.normalInherited = { pixels: frame.pixels.slice(), rgb: frame.resolvedRgb6.slice() };
      }
      this.normalPixels.set(this.normalInherited.pixels);
      this.normalRgb6.set(this.normalInherited.rgb);
      if (scan.modeClearRow >= 0) {
        this.normalPixels.fill(0, scan.modeClearRow * WIDTH, scan.linesDone * WIDTH);
        this.normalRgb6.fill(0, scan.modeClearRow * WIDTH * 3, scan.linesDone * WIDTH * 3);
      }
      return;
    }
    let retained;
    if (scan.linesDone < HEIGHT) {
      // A mode switch ends the current renderer update early. The uncopied
      // suffix remains the preceding completed host framebuffer.
      this.renderNormalScanout(lensNormal486Previous(scan));
      retained = this.normalRgb6.slice(scan.linesDone * WIDTH * 3);
    }
    let first = 0;
    for (const [end, limit] of scan.limits) {
      this.normalLimits.fill(limit, first, end);
      first = end;
    }
    const pixels = this.normalPixels, source = this.source;
    let ordinal = 0;
    const write = (destination, value) => {
      if (destination < VISIBLE_BYTES && ordinal < this.normalLimits[Math.floor(destination / WIDTH)]) pixels[destination] = value;
      ordinal += 1;
    };
    if (scan.phase === 0) pixels.fill(0);
    else if (scan.phase === 1) {
      if (scan.age > 0) pixels.set(this.revealPage(scan.age - 1).subarray(0, VISIBLE_BYTES));
      else pixels.fill(0);
      for (let iteration = 0; iteration < 6; iteration += 1) {
        for (let y = 0; y < HEIGHT; y += 1) {
          for (const step of [REVEAL_ADD1[y], REVEAL_ADD2[y]]) {
            const position = (170 * 64 + (100 - y) * 50 + (scan.age * 6 + iteration) * step) << 16 >> 16;
            const address = (y * WIDTH + (position >> 6)) & 65535;
            write(address, source.background[address]);
          }
        }
      }
    } else if (scan.phase === 2) {
      this.normalVram ??= new Uint8Array(VGA_BYTES);
      this.normalVram.set(source.background);
      if (scan.age > 0) drawLens(source, this.normalVram, source.lensPath[(scan.age - 1) * 2], source.lensPath[(scan.age - 1) * 2 + 1]);
      pixels.set(this.normalVram.subarray(0, VISIBLE_BYTES));
      lensStores(source, source.lensPath[scan.age * 2], source.lensPath[scan.age * 2 + 1], write);
    } else {
      if (scan.age > 0) renderRotazoom(source, scan.age - 1, pixels);
      else pixels.fill(0);
      this.normalNextPixels ??= new Uint8Array(VISIBLE_BYTES);
      renderRotazoom(source, scan.age, this.normalNextPixels);
      for (let row = 0; row < 100; row += 1) {
        for (let plane = 0; plane < 2; plane += 1) {
          for (let word = 0; word < 40; word += 1) {
            for (let dy = 0; dy < 2; dy += 1) {
              const y = row * 2 + dy;
              if (ordinal >= this.normalLimits[y]) continue;
              for (let byte = 0; byte < 2; byte += 1) {
                for (let dx = 0; dx < 2; dx += 1) {
                  const destination = y * WIDTH + word * 8 + plane * 2 + byte * 4 + dx;
                  pixels[destination] = this.normalNextPixels[destination];
                }
              }
            }
            ordinal += 1;
          }
        }
      }
    }
    const palette = this.normalPalette;
    first = 0;
    for (const [end, pass] of scan.palette) {
      palette.set(this.normalPalettes[pass].subarray(first * 3, end * 3), first * 3);
      first = end;
    }
    let update = 0;
    for (let y = 0; y < HEIGHT; y += 1) {
      while (update < scan.updates.length && scan.updates[update][0] <= y) {
        const [, start, end, pass] = scan.updates[update++];
        palette.set(this.normalPalettes[pass].subarray(start * 3, end * 3), start * 3);
      }
      for (let x = 0; x < WIDTH; x += 1) {
        const offset = y * WIDTH + x, color = pixels[offset] * 3;
        for (let channel = 0; channel < 3; channel += 1) this.normalRgb6[offset * 3 + channel] = palette[color + channel];
      }
    }
    if (retained) this.normalRgb6.set(retained, scan.linesDone * WIDTH * 3);
  }

  presentationFrame(_localTime, state = {}) {
    if (!this.normal486Scanout || state.processLocalMs === undefined) return null;
    this.renderNormalScanout(lensNormal486StateAt(state.processLocalMs));
    return { pixels: this.normalPixels, width: WIDTH, height: HEIGHT, resolvedRgb6: this.normalRgb6 };
  }
}
