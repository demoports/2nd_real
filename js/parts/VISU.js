// Software translation of Future Crew's public-domain VISU renderer and of the
// two parts built on it: U2A (the intro ship) and U2E (the closing city).
//
// Meshes use FC blocks; camera and object animation is a cumulative stream of
// variable-width integer deltas. Expanded snapshots make render() random-access.

import { asBytes } from '../runtime/ASSETS.js';
import { secondRealityTrackerEventFrame } from '../audio/SecondRealityClock.js';
import { clamp, signed16 } from '../runtime/MATH.js';
import { IndexedFramebuffer } from '../runtime/VGA.js';
import {
  AUDIO_FRAMES_PER_RETRACE,
  JPLOGO_FIXED_RETRACES,
  JPLOGO_PROCESS_LEAD_AUDIO_FRAMES,
} from '../TIMELINE.js';
import {
  getPacingProfile,
  u2aPacingAt,
  u2eEndActiveTick,
  u2ePacingAt,
} from '../runtime/PACING.js';
import { JellyEffect, jpLogoPalette } from './STILLS.js';
import {
  u2eNormal486StateAt, U2E_NORMAL_486_TERMINAL_PAGES,
} from '../runtime/U2E_PACING.js';
import { u2eNormal486PaletteEventsAt } from '../runtime/U2E_PALETTE.js';
import { ALKU_NORMAL_486_PROVENANCE } from '../runtime/ALKU_PACING.js';
import { U2A_NORMAL_486_PROVENANCE, u2aNormal486StateAt } from '../runtime/U2A_PACING.js';

const SCREEN_WIDTH = 320;
const SCREEN_HEIGHT = 200;
const WINDOW_TOP = 25;
const WINDOW_BOTTOM = 174;
// _vid_window (AVID.ASM:92-109) centres the projection with `sar edx,1` over
// x1+x2 and y1+y2.  vid_window(0,319,25,174,...) at VISU/C/U2A.C:247 makes both
// sums odd (319 and 199), so the arithmetic halving rounds down to the lower
// middle pixel.  vid_cameraangle then takes the half width as
// _projclipx[CLIPMAX] - _projaddx (AVID.ASM:62-63).
const PROJECTION_CENTER_X = 159;
const PROJECTION_CENTER_Y = 99;
const PROJECTION_HALF_WIDTH = SCREEN_WIDTH - 1 - PROJECTION_CENTER_X;
const NEAR_Z = 512;
const FIXED_UNIT = 16384;
const VGA_RATE = 70;
const AUDIO_RATE = 44100;
// U2A.C:229-240 holds the loader until raw Skaven 11:47 (`if(a>10 && b>46)`).
// MAIN keeps ALKU's last page visible while U2A prepares its first queued page.
//
// U2A.C:276's `if(a>11 && b>54)` gate lands 629 retraces after entry, beyond
// the 521-frame stream's 537-tick end; the stream terminator always wins.
const U2A_GATE_AUDIO_FRAME = 4_136_508;
const U2A_DISPLAY_DELAY_FRAMES = 16;
// MAIN/U2.ASM restarts raw Skaven order 18 before U2E. U2E.C performs its
// deterministic 100-retrace transition, then waits for raw order 19.
const U2E_ANIMATION_AUDIO_FRAME = 176_256;
const U2E_TRANSITION_FRAMES = 100;
// U2E inherits JPLOGO's mode because its BIOS query makes jellywas=1 and skips
// vid_init (U2E.C:198-205,273-278). JPLOGO's CRTC 09=0 displays 400 distinct
// rows through U2E's 33 palette waits, 16 hold waits, fadeset, and following
// wait. Only U2E.C:305-308 restores double scan for the 200-row city vectors
// (JPLOGO/ASM.ASM:41-42).
const U2E_PHYSICAL_HEIGHT = 400;
// U2E does not use AVIDM1's three-address m1_switch cycle. Its render loop
// calls vid_setswitch(clw,-1) (U2E.C:394), and AVID.ASM:341-358 maps clw 0..3
// to A000/A400/A800/AC00: four 16 KiB-spaced regions in each 64 KiB VGA plane.
// m1_clear writes only 200*80 = 16,000 bytes in each region, leaving a
// 384-byte gap before the next one. END's start-address reset exposes that
// retained gap, so it belongs in the explicit terminal-memory handoff.
const U2E_VGA_PLANE_COUNT = 4;
const U2E_VGA_PLANE_SIZE = 0x10000;
const U2E_VGA_ROW_BYTES = SCREEN_WIDTH / U2E_VGA_PLANE_COUNT;
const U2E_VGA_PAGE_STRIDE = 0x4000;
const U2E_VGA_PAGE_BYTES = SCREEN_HEIGHT * U2E_VGA_ROW_BYTES;
// 33 palette waits + 16 hold waits, so fadeset(0xA000) is the work done right
// after wait 49 and the CRTC 09 rewrite the work done right after wait 50 --
// the same "tick N carries the code that follows wait N" convention render()
// already uses for the palette ramps.
const U2E_FADESET_TICK = 49;
const U2E_DOUBLE_SCAN_TICK = 50;
// JPLOGO's local time at the retrace it hands the display over on, so
// JellyEffect resolves the same settled 400-row page U2E finds in VRAM.
const U2E_JPLOGO_HANDOFF_TIME = (
  JPLOGO_PROCESS_LEAD_AUDIO_FRAMES + JPLOGO_FIXED_RETRACES * AUDIO_FRAMES_PER_RETRACE
) / AUDIO_RATE;
const VGA_WHITE = 63 << 2;
// Bound snapshot arrays against malformed object-count/frame-count products.
// The released scenes retain about 5.1 MB and 151 KB.
const MAX_ANIMATION_SNAPSHOT_BYTES = 16 * 1024 * 1024;

// AD.INC:69-73.  F_SHADE32 is F_SHADE8|F_SHADE16|F_SHADE32 orred together --
// the mask calclight uses to recover the shade count, not just the 32-shade bit.
const F_2SIDE = 0x0200;
const F_SHADE32 = 0x0c00;
const F_GOURAUD = 0x1000;

// `newlight` (ADRAW.ASM:20): the fixed light vector normallight dots against.
const LIGHT_X = 12118;
const LIGHT_Y = 10603;
const LIGHT_Z = 3030;

// VISU/AVISTAN.INC.  _vid_cameraangle (AVID.ASM:60-85) quantises the half angle
// to 1/256 of a right angle and indexes this reciprocal-tangent table; using
// Math.tan instead moves projected edges by several pixels in both scenes.
const AVISTAN = Object.freeze([
  32767, 32767, 20859, 13905, 10428, 8341, 6950, 5956, 5210, 4631, 4166, 3787,
  3470, 3202, 2972, 2773, 2599, 2445, 2308, 2185, 2075, 1975, 1884, 1801,
  1725, 1655, 1591, 1531, 1475, 1423, 1374, 1329, 1286, 1246, 1209, 1173,
  1140, 1108, 1077, 1049, 1022, 996, 971, 947, 925, 903, 882, 862,
  843, 825, 808, 791, 774, 759, 744, 729, 715, 701, 688, 675,
  663, 651, 640, 628, 618, 607, 597, 587, 577, 568, 558, 549,
  541, 532, 524, 516, 508, 500, 493, 486, 478, 471, 465, 458,
  451, 445, 439, 433, 427, 421, 415, 409, 404, 398, 393, 388,
  383, 378, 373, 368, 363, 358, 354, 349, 345, 340, 336, 332,
  328, 323, 319, 315, 311, 308, 304, 300, 296, 293, 289, 285,
  282, 278, 275, 272, 268, 265, 262, 259, 256, 252, 249, 246,
  243, 240, 237, 234, 232, 229, 226, 223, 220, 218, 215, 212,
  210, 207, 204, 202, 199, 197, 194, 192, 189, 187, 185, 182,
  180, 177, 175, 173, 171, 168, 166, 164, 162, 159, 157, 155,
  153, 151, 149, 147, 145, 142, 140, 138, 136, 134, 132, 130,
  128, 126, 124, 123, 121, 119, 117, 115, 113, 111, 109, 107,
  106, 104, 102, 100, 98, 96, 95, 93, 91, 89, 88, 86,
  84, 82, 81, 79, 77, 75, 74, 72, 70, 69, 67, 65,
  64, 62, 60, 59, 57, 55, 54, 52, 50, 49, 47, 46,
  44, 42, 41, 39, 37, 36, 34, 33, 31, 29, 28, 26,
  25, 23, 22, 20, 18, 17, 15, 14, 12, 11, 9, 7,
  6, 4, 3, 1,
]);

function fail(kind, message) {
  throw new Error(`VISU ${kind}: ${message}`);
}

function bytesOf(source, kind = 'data') {
  return asBytes(source) ?? fail(kind, 'expected an ArrayBuffer or typed array');
}

function checkRange(bytes, offset, length, kind, description) {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length)
      || offset < 0 || length < 0 || offset + length > bytes.length) {
    fail(kind, `truncated ${description}`);
  }
}

function u16(bytes, offset, kind = 'data', description = '16-bit field') {
  checkRange(bytes, offset, 2, kind, description);
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function i16(bytes, offset, kind = 'data', description = '16-bit field') {
  return (u16(bytes, offset, kind, description) << 16) >> 16;
}

function u32(bytes, offset, kind = 'data', description = '32-bit field') {
  checkRange(bytes, offset, 4, kind, description);
  return (bytes[offset]
    + bytes[offset + 1] * 0x100
    + bytes[offset + 2] * 0x10000
    + bytes[offset + 3] * 0x1000000) >>> 0;
}

function i32(bytes, offset, kind = 'data', description = '32-bit field') {
  return u32(bytes, offset, kind, description) | 0;
}

function ascii(bytes, offset, length) {
  let output = '';
  for (let index = 0; index < length; index += 1) {
    output += String.fromCharCode(bytes[offset + index]);
  }
  return output;
}

function asciiz(bytes) {
  const end = bytes.indexOf(0);
  return ascii(bytes, 0, end < 0 ? bytes.length : end);
}

function fixed(value) {
  // `shrd ebx,ecx,unitshr` over a 64-bit accumulator (ACALC.ASM:432, :533, :605;
  // unitshr=14 at AD.INC:42): an arithmetic shift, so floor and not truncation.
  return Math.floor(value / FIXED_UNIT);
}

// U2A.C:245-246 uploads .00M directly to the 6-bit DAC; released components
// already lie within 0..63.
function vgaPalette(bytes) {
  const palette = new Uint8ClampedArray(256 * 3);
  for (let index = 0; index < palette.length; index += 1) {
    // No `?? 0` guard: the only caller has already range-checked all 768 bytes.
    palette[index] = Math.min(63, bytes[index]) << 2;
  }
  return palette;
}

function parseBlocks(source, label) {
  const bytes = bytesOf(source, `${label} object`);
  const blocks = [];
  let offset = 0;
  let foundEnd = false;
  while (offset < bytes.length) {
    checkRange(bytes, offset, 8, `${label} object`, 'block header');
    const id = ascii(bytes, offset, 4);
    const length = u32(bytes, offset + 4, `${label} object`, `${id} block length`);
    const dataOffset = offset + 8;
    checkRange(bytes, dataOffset, length, `${label} object`, `${id} block`);
    blocks.push({ id, data: bytes.subarray(dataOffset, dataOffset + length) });
    offset = dataOffset + length;
    if (id === 'END ') {
      foundEnd = true;
      break;
    }
  }
  if (!foundEnd) fail(`${label} object`, 'missing END block');
  if (offset !== bytes.length) fail(`${label} object`, 'data follows END block');
  return blocks;
}

function parseOrderList(data, label) {
  if (data.length < 6 || (data.length & 1)) fail(label, 'invalid polygon order list');
  const wordCount = u16(data, 0, label, 'order word count');
  if (wordCount < 3 || wordCount * 2 > data.length) {
    fail(label, `invalid polygon order length ${wordCount}`);
  }
  const offsets = [];
  let terminated = false;
  for (let word = 2; word < wordCount; word += 1) {
    const offset = u16(data, word * 2, label, 'polygon offset');
    if (!offset) {
      terminated = true;
      break;
    }
    offsets.push(offset);
  }
  if (!terminated) fail(label, 'unterminated polygon order list');
  return {
    sortVertex: u16(data, 2, label, 'sort vertex'),
    offsets: Uint16Array.from(offsets),
  };
}

function parseFace(polyData, offset, vertexCount, normalCount, label) {
  checkRange(polyData, offset, 6, label, `polygon at ${offset}`);
  const sides = polyData[offset];
  // AD.INC:51 MAXSIDES=16, the vertex count reserved in each of the two
  // POLYSIZE clipping buffers poly1/poly2 (ADRAW.ASM:97-102).
  if (sides < 3 || sides > 16) fail(label, `invalid ${sides}-sided polygon at ${offset}`);
  checkRange(polyData, offset + 6, sides * 2, label, `polygon vertices at ${offset}`);
  const colorWord = u16(polyData, offset + 2, label, 'polygon color');
  const normal = u16(polyData, offset + 4, label, 'polygon normal');
  if (normal >= normalCount) fail(label, `polygon normal ${normal} is outside the normal list`);
  const vertices = new Uint16Array(sides);
  for (let side = 0; side < sides; side += 1) {
    const vertex = u16(polyData, offset + 6 + side * 2, label, 'polygon vertex');
    if (vertex >= vertexCount) fail(label, `polygon vertex ${vertex} is outside the vertex list`);
    vertices[side] = vertex;
  }
  return {
    sides,
    flags: polyData[offset + 1] << 8,
    color: colorWord & 255,
    skipped: colorWord === 0xffff,
    normal,
    vertices,
  };
}

/** Parse one FC VERS/NAME/VERT/NORM/POLY/ORD object file. */
export function parseVisuObject(source, label = 'object') {
  const blocks = parseBlocks(source, label);
  const singletonBlocks = new Set(['VERS', 'NAME', 'VERT', 'NORM', 'POLY', 'ORD0']);
  const seenSingletons = new Set();
  let version = null;
  let name = '';
  let vertices = null;
  let normals = null;
  let basicNormalCount = 0;
  let polyData = null;
  const orderLists = [];

  for (const block of blocks) {
    if (singletonBlocks.has(block.id)) {
      if (seenSingletons.has(block.id)) fail(label, `duplicate ${block.id} block`);
      seenSingletons.add(block.id);
    }
    const kind = `${label} ${block.id.trim() || 'block'}`;
    switch (block.id) {
      case 'VERS':
        version = u16(block.data, 0, kind, 'version');
        break;
      case 'NAME':
        name = asciiz(block.data);
        break;
      case 'VERT': { // int16 count/reserved, then { int32 x,y,z; int16 normal,reserved }
        const count = u16(block.data, 0, kind, 'vertex count');
        checkRange(block.data, 4, count * 16, kind, 'vertex records');
        vertices = new Int32Array(count * 4);
        for (let index = 0; index < count; index += 1) {
          const input = 4 + index * 16;
          const output = index * 4;
          vertices[output] = i32(block.data, input, kind, 'vertex x');
          vertices[output + 1] = i32(block.data, input + 4, kind, 'vertex y');
          vertices[output + 2] = i32(block.data, input + 8, kind, 'vertex z');
          vertices[output + 3] = i16(block.data, input + 12, kind, 'vertex normal');
        }
        break;
      }
      case 'NORM': { // int16 count/basicCount, then four int16 values
        const count = u16(block.data, 0, kind, 'normal count');
        basicNormalCount = u16(block.data, 2, kind, 'basic normal count');
        if (basicNormalCount > count) fail(kind, 'basic normal count exceeds normal count');
        checkRange(block.data, 4, count * 8, kind, 'normal records');
        normals = new Int16Array(count * 3);
        for (let index = 0; index < count; index += 1) {
          const input = 4 + index * 8;
          const output = index * 3;
          normals[output] = i16(block.data, input, kind, 'normal x');
          normals[output + 1] = i16(block.data, input + 2, kind, 'normal y');
          normals[output + 2] = i16(block.data, input + 4, kind, 'normal z');
        }
        break;
      }
      case 'POLY':
        polyData = block.data;
        break;
      case 'ORD0':
        orderLists.unshift(parseOrderList(block.data, kind));
        break;
      case 'ORDE':
        orderLists.push(parseOrderList(block.data, kind));
        break;
      default:
        break;
    }
  }

  if (version !== 0x0100) fail(label, `unsupported object version 0x${(version ?? 0).toString(16)}`);
  if (!vertices || !normals || !polyData || !orderLists.length) {
    fail(label, 'missing VERT, NORM, POLY, or ORD0 data');
  }

  const vertexCount = vertices.length / 4;
  const normalCount = normals.length / 3;
  const faces = new Map();
  for (const list of orderLists) {
    if (list.sortVertex >= vertexCount) fail(label, `sort vertex ${list.sortVertex} is invalid`);
    for (const offset of list.offsets) {
      if (!faces.has(offset)) {
        faces.set(offset, parseFace(polyData, offset, vertexCount, normalCount, label));
      }
    }
  }
  // The converter leaves -1 in vertices that are never Gouraud shaded.  Only
  // the per-vertex calclight loop (ADRAW.ASM:545-556) dereferences that field,
  // and only for a Gouraud polygon, so -1 elsewhere is data, not corruption.
  for (const face of faces.values()) {
    if (!(face.flags & F_GOURAUD)) continue;
    for (const vertex of face.vertices) {
      const normal = vertices[vertex * 4 + 3];
      if (normal < 0 || normal >= normalCount) {
        fail(label, `Gouraud vertex normal ${normal} is invalid`);
      }
    }
  }

  return {
    name,
    version,
    vertexCount,
    normalCount,
    basicNormalCount,
    vertices,
    normals,
    orderLists,
    // Key by the POLY offset used by ORD lists; parsed faces own their data.
    faces,
    faceCount: faces.size,
  };
}

function readDelta(bytes, cursor, format) {
  switch (format & 3) {
    case 0:
      return 0;
    case 1:
      checkRange(bytes, cursor.offset, 1, 'animation', 'signed byte delta');
      return (bytes[cursor.offset++] << 24) >> 24;
    case 2: {
      const value = i16(bytes, cursor.offset, 'animation', 'signed word delta');
      cursor.offset += 2;
      return value;
    }
    case 3: {
      const value = i32(bytes, cursor.offset, 'animation', 'signed long delta');
      cursor.offset += 4;
      return value;
    }
    default:
      return 0;
  }
}

/** Decode the cumulative .0AB transform stream into random-access snapshots. */
export function decodeVisuAnimation(source, objectCount) {
  const bytes = bytesOf(source, 'animation');
  if (!Number.isInteger(objectCount) || objectCount < 1 || objectCount > 4096) {
    fail('animation', `invalid object count ${objectCount}`);
  }
  const matrixStride = objectCount * 12;
  const workingBytes = matrixStride * Int32Array.BYTES_PER_ELEMENT + objectCount;
  const bytesPerSnapshot = matrixStride * Int32Array.BYTES_PER_ELEMENT
    + objectCount + Uint16Array.BYTES_PER_ELEMENT;
  const maxCapacity = Math.floor(
    (MAX_ANIMATION_SNAPSHOT_BYTES - workingBytes) / bytesPerSnapshot,
  );
  if (maxCapacity < 2) fail('animation', 'decoded snapshot data is too large');
  let capacity = Math.min(maxCapacity, Math.max(64, Math.ceil(bytes.length / 32) + 1));
  let matrices = new Int32Array(capacity * matrixStride);
  let enabled = new Uint8Array(capacity * objectCount);
  let fovs = new Uint16Array(capacity);
  const currentMatrices = new Int32Array(matrixStride);
  const currentEnabled = new Uint8Array(objectCount);
  const cursor = { offset: 0 };
  let frameCount = 0;
  let currentFov = 0;
  let commandCount = 0;
  let ended = false;

  function grow() {
    if (frameCount >= maxCapacity) fail('animation', 'decoded snapshot data is too large');
    capacity = Math.min(maxCapacity, capacity * 2);
    const nextMatrices = new Int32Array(capacity * matrixStride);
    const nextEnabled = new Uint8Array(capacity * objectCount);
    const nextFovs = new Uint16Array(capacity);
    nextMatrices.set(matrices);
    nextEnabled.set(enabled);
    nextFovs.set(fovs);
    matrices = nextMatrices;
    enabled = nextEnabled;
    fovs = nextFovs;
  }

  function snapshot() {
    // Pre-increment: the first stream frame lands at index 1 and index 0 stays
    // the all-zero reset state. That deliberately leaves fovs[0] at zero; the
    // projection path below preserves the source's clamp for that first frame.
    frameCount += 1;
    if (frameCount >= capacity) grow();
    matrices.set(currentMatrices, frameCount * matrixStride);
    enabled.set(currentEnabled, frameCount * objectCount);
    fovs[frameCount] = currentFov;
  }

  while (cursor.offset < bytes.length && !ended) {
    let object = 0;
    let frameEnded = false;
    while (!frameEnded && !ended) {
      checkRange(bytes, cursor.offset, 1, 'animation', 'command');
      let command = bytes[cursor.offset++];
      if (command === 0xff) {
        checkRange(bytes, cursor.offset, 1, 'animation', 'escaped command');
        command = bytes[cursor.offset++];
        if (command <= 0x7f) {
          currentFov = command << 8;
          snapshot();
          frameEnded = true;
          continue;
        }
        if (command === 0xff) {
          ended = true;
          continue;
        }
      }

      if ((command & 0xc0) === 0xc0) {
        object = (command & 0x3f) << 4;
        checkRange(bytes, cursor.offset, 1, 'animation', 'extended object command');
        command = bytes[cursor.offset++];
      }
      object = (object & 0xff0) | (command & 0x0f);
      if (object >= objectCount) fail('animation', `object ${object} exceeds count ${objectCount}`);
      if ((command & 0xc0) === 0x80) currentEnabled[object] = 1;
      else if ((command & 0xc0) === 0x40) currentEnabled[object] = 0;

      const flagBytes = (command >> 4) & 3;
      checkRange(bytes, cursor.offset, flagBytes, 'animation', 'parameter flags');
      let flags = 0;
      for (let index = 0; index < flagBytes; index += 1) {
        flags |= bytes[cursor.offset++] << (index * 8);
      }

      const matrix = object * 12;
      currentMatrices[matrix + 9] = (currentMatrices[matrix + 9] + readDelta(bytes, cursor, flags)) | 0;
      currentMatrices[matrix + 10] = (currentMatrices[matrix + 10] + readDelta(bytes, cursor, flags >> 2)) | 0;
      currentMatrices[matrix + 11] = (currentMatrices[matrix + 11] + readDelta(bytes, cursor, flags >> 4)) | 0;
      const matrixFormat = flags & 0x40 ? 2 : 1;
      for (let element = 0; element < 9; element += 1) {
        if (flags & (0x80 << element)) {
          currentMatrices[matrix + element] = (
            currentMatrices[matrix + element] + readDelta(bytes, cursor, matrixFormat)
          ) | 0;
        }
      }
      commandCount += 1;
    }
  }

  if (!ended) fail('animation', 'missing end marker');
  if (cursor.offset !== bytes.length) fail('animation', 'data follows end marker');
  const snapshotCount = frameCount + 1; // Snapshot zero is the reset state.
  return {
    frameCount,
    objectCount,
    matrixStride,
    commandCount,
    byteLength: bytes.length,
    matrices: matrices.slice(0, snapshotCount * matrixStride),
    enabled: enabled.slice(0, snapshotCount * objectCount),
    fovs: fovs.slice(0, snapshotCount),
  };
}

// U2E.C:253-263 and U2A.C:209-219 terminate on 0 or -1; scenelist holds at
// most 64 stream IDs.
function parseAnimationManifest(source) {
  const bytes = bytesOf(source, 'animation manifest');
  if (bytes.length < 4 || (bytes.length & 3)) fail('animation manifest', 'invalid length');
  const ids = [];
  let ended = false;
  for (let offset = 0; offset < bytes.length; offset += 4) {
    const id = i16(bytes, offset, 'animation manifest', 'stream id');
    if (id === 0 || id === -1) {
      ended = true;
      break;
    }
    if (id < 0) fail('animation manifest', `invalid stream id ${id}`);
    if (ids.length >= 64) fail('animation manifest', 'more than 64 animation streams');
    ids.push(id);
  }
  if (!ended) fail('animation manifest', 'missing terminator');
  return ids;
}

/** Parse a complete ASSETS.js scene map (`manifest`, `animation`, `frames`, `001`...). */
export function parseVisuScene(assetMap, id = 'VISU') {
  if (!assetMap || typeof assetMap !== 'object') fail(id, 'scene asset map is required');
  const manifest = bytesOf(assetMap.manifest, `${id} manifest`);
  if (manifest.length < 16 + 768
      || ascii(manifest, 0, 2) !== 'FC'
      || manifest[2] !== 0xfc || manifest[3] !== 0x1a) {
    fail(`${id} manifest`, 'invalid FC scene header');
  }
  const objectOffset = u32(manifest, 4, `${id} manifest`, 'object table offset');
  const objectCount = i16(manifest, objectOffset, `${id} manifest`, 'object count');
  if (objectCount < 1 || objectCount > 4096) fail(`${id} manifest`, `invalid object count ${objectCount}`);
  checkRange(manifest, objectOffset + 2, (objectCount - 1) * 2, `${id} manifest`, 'object table');
  const objectIds = new Uint16Array(objectCount - 1);
  const meshes = new Map();
  let faceCount = 0;
  let vertexCount = 0;
  let normalCount = 0;
  for (let instance = 1; instance < objectCount; instance += 1) {
    const objectId = u16(manifest, objectOffset + instance * 2, `${id} manifest`, 'object id');
    objectIds[instance - 1] = objectId;
    if (!meshes.has(objectId)) {
      const key = String(objectId).padStart(3, '0');
      if (!assetMap[key]) fail(id, `missing object ${key}`);
      const mesh = parseVisuObject(assetMap[key], `${id}.${key}`);
      meshes.set(objectId, mesh);
      faceCount += mesh.faceCount;
      vertexCount += mesh.vertexCount;
      normalCount += mesh.normalCount;
    }
  }
  const animationIds = parseAnimationManifest(assetMap.animation);
  // Both shipped .0AA files list exactly stream 1, so resetscene()'s cycling
  // through scenelist[0..scl-1] is never observable.  Refuse anything else
  // rather than silently rendering only the first stream of a multi-stream
  // scene.
  if (animationIds.length !== 1 || animationIds[0] !== 1) {
    fail(id, `unsupported animation stream list ${animationIds.join(',')}`);
  }
  const animation = decodeVisuAnimation(assetMap.frames, objectCount);
  return {
    id,
    // U2A.C:168-169 maps .00M byte 15's C/R markers to city modes. Released
    // scenes store zero.
    cityMode: manifest[15] === 67 ? 1 : manifest[15] === 82 ? 2 : 0,
    objectCount,
    meshCount: meshes.size,
    objectIds,
    meshes,
    faceCount,
    vertexCount,
    normalCount,
    palette: vgaPalette(manifest.subarray(16, 16 + 768)),
    animation,
  };
}

function applyMatrix(objectMatrix, objectOffset, cameraMatrix, cameraOffset, output) {
  for (let row = 0; row < 3; row += 1) {
    for (let column = 0; column < 3; column += 1) {
      // mulmacro (ACALC.ASM:52-63) keeps only the low 32 bits of each signed
      // multiply and then does a 32-bit SAR -- not a widening multiply.
      let sum = 0;
      for (let element = 0; element < 3; element += 1) {
        sum = (sum + Math.imul(
          cameraMatrix[cameraOffset + row * 3 + element],
          objectMatrix[objectOffset + element * 3 + column],
        )) | 0;
      }
      output[row * 3 + column] = sum >> 14;
    }
  }
  // The translation goes through rotatesingle (ACALC.ASM:415-468) instead,
  // which keeps the full 64-bit product before the shift -- hence fixed().
  for (let row = 0; row < 3; row += 1) {
    const value = fixed(
      cameraMatrix[cameraOffset + row * 3] * objectMatrix[objectOffset + 9]
      + cameraMatrix[cameraOffset + row * 3 + 1] * objectMatrix[objectOffset + 10]
      + cameraMatrix[cameraOffset + row * 3 + 2] * objectMatrix[objectOffset + 11],
    );
    output[9 + row] = (value + cameraMatrix[cameraOffset + 9 + row]) | 0;
  }
  return output;
}

function transformMesh(mesh, matrix, output, rotation) {
  // calc_rotate and calc_nrotate (ACALC.ASM:512-578, :621-681) read the
  // rotation matrix with `movsx ...,word ptr` even though rmatrix stores longs,
  // while calc_applyrmatrix (:388-413) and calc_singlez (:585-612) use the
  // complete longs.  `rotation` is the Int16Array view that preserves the split.
  for (let index = 0; index < rotation.length; index += 1) rotation[index] = matrix[index];
  const vertices = output.vertices;
  for (let index = 0; index < mesh.vertexCount; index += 1) {
    const source = index * 4;
    const target = index * 3;
    const x = mesh.vertices[source];
    const y = mesh.vertices[source + 1];
    const z = mesh.vertices[source + 2];
    vertices[target] = fixed(x * rotation[0] + y * rotation[1] + z * rotation[2]) + matrix[9];
    vertices[target + 1] = fixed(x * rotation[3] + y * rotation[4] + z * rotation[5]) + matrix[10];
    vertices[target + 2] = fixed(x * rotation[6] + y * rotation[7] + z * rotation[8]) + matrix[11];
  }
  const normals = output.normals;
  for (let index = 0; index < mesh.normalCount; index += 1) {
    const source = index * 3;
    const x = mesh.normals[source];
    const y = mesh.normals[source + 1];
    const z = mesh.normals[source + 2];
    normals[source] = fixed(x * rotation[0] + y * rotation[1] + z * rotation[2]);
    normals[source + 1] = fixed(x * rotation[3] + y * rotation[4] + z * rotation[5]);
    normals[source + 2] = fixed(x * rotation[6] + y * rotation[7] + z * rotation[8]);
  }
  return output;
}

// VISU.C:113-124 selects the ORDE list with smallest rotated Z; strict `bl<al`
// leaves the first list selected on ties.
function chooseOrderList(mesh, vertices) {
  let selected = mesh.orderLists[0];
  let closest = Infinity;
  for (let index = 1; index < mesh.orderLists.length; index += 1) {
    const list = mesh.orderLists[index];
    const z = vertices[list.sortVertex * 3 + 2];
    if (z < closest) {
      closest = z;
      selected = list;
    }
  }
  return selected;
}

// calclight (ADRAW.ASM:24-44) over normallight (:46-72).
function light(normal, normalIndex, flags) {
  const shades = flags & F_SHADE32;
  // `@@nc` zeroes AX and jumps INTO the shared 1..30 clamp instead of past it,
  // so an unshaded polygon is base colour + 1, never base colour.
  if (!shades) return 1;
  const offset = normalIndex * 3;
  // normallight accumulates the three products in a 32-bit pair, so the sum
  // wraps at 32 bits.
  const sum = (
    normal[offset] * LIGHT_X
    + normal[offset + 1] * LIGHT_Y
    + normal[offset + 2] * LIGHT_Z
  ) | 0;
  // `mov ax,dx / sar ax,2*unitshr-7-16` is one 21-bit arithmetic shift.
  const amount = clamp(
    (sum >> 21) + 128,
    0,
    255,
  );
  // `shr ax,cl` with cl = 6 - (flags>>10): 0400=5, 0800=4, 0C00=3.
  const shift = 6 - (shades >> 10);
  return clamp(amount >> shift, 1, 30);
}

const VF_UP = 1;
const VF_DOWN = 2;
const VF_LEFT = 4;
const VF_RIGHT = 8;
const VF_NEAR = 16;
const VF_FAR = 32;
const FAR_Z = 9_999_999;

function unsigned16(value) {
  return value & 0xffff;
}

function idiv(numerator, denominator) {
  return Math.trunc(numerator / denominator);
}

function projectionForFov(fov) {
  let halfAngle = (fov & 0xffff) >>> 1;
  halfAngle = clamp(halfAngle, 8 * 64, 16383);
  const reciprocalTangent = AVISTAN[halfAngle >>> 6];
  const x = Math.floor(PROJECTION_HALF_WIDTH * reciprocalTangent / 256);
  return { x, y: Math.floor(x * 225 / 256) };
}

function newPoint() {
  return { x: 0, y: 0, z: 0, px: 0, py: 0, visibility: 0, color: 0 };
}

// _calc_project (ACALC.ASM:759-816).  The clip comparisons see the full 32-bit
// quotient; only the stored coordinate is truncated to a signed word.
// Writes into `target` rather than returning a fresh object: a U2E page
// projects ~1800 vertices per frame.
function projectInto(target, x, y, z, color, projectionX, projectionY) {
  let divisor = z;
  let visibility = 0;
  if (divisor < NEAR_Z) {
    visibility |= VF_NEAR;
    divisor = NEAR_Z;
  } else if (divisor > FAR_Z) {
    visibility |= VF_FAR;
  }
  const fullY = idiv(y * projectionY, divisor) + PROJECTION_CENTER_Y;
  const fullX = idiv(x * projectionX, divisor) + PROJECTION_CENTER_X;
  if (fullY > WINDOW_BOTTOM) visibility |= VF_DOWN;
  if (fullY < WINDOW_TOP) visibility |= VF_UP;
  if (fullX > SCREEN_WIDTH - 1) visibility |= VF_RIGHT;
  if (fullX < 0) visibility |= VF_LEFT;
  target.x = x;
  target.y = y;
  target.z = z;
  target.color = color;
  target.px = signed16(fullX);
  target.py = signed16(fullY);
  target.visibility = visibility;
  return target;
}

// Allocating form for ZCLIPCLIP's near-plane intersections; color is required.
function projectVertex(vertex, projectionX, projectionY) {
  return projectInto(
    newPoint(), vertex.x, vertex.y, vertex.z, vertex.color, projectionX, projectionY,
  );
}

function sameProjectedPoint(a, b) {
  return a && a.px === b.px && a.py === b.py;
}

function pushProjected(output, point) {
  if (!sameProjectedPoint(output.at(-1), point)) output.push(point);
}

// ZCLIPCLIP (ADRAWCLP.ASM:123-194), with truncating IDIV at :132-155.
// ZCLIPADDVX copies Gouraud color from the previously emitted vertex.
function nearIntersection(a, b, projectionX, projectionY, previousColor) {
  let farther = a;
  let nearer = b;
  if (farther.z < nearer.z) [farther, nearer] = [nearer, farther];
  const divisor = farther.z - nearer.z;
  const multiplier = farther.z - NEAR_Z;
  const x = idiv((nearer.x - farther.x) * multiplier, divisor) + farther.x;
  const y = idiv((nearer.y - farther.y) * multiplier, divisor) + farther.y;
  const point = projectVertex({ x, y, z: NEAR_Z, color: previousColor }, projectionX, projectionY);
  point.visibility &= ~VF_NEAR;
  return point;
}

function clipNear(points, projectionX, projectionY) {
  if (!points.some((point) => point.z < NEAR_Z)) return points;
  const output = [];
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index];
    const next = points[(index + 1) % points.length];
    if (current.z >= NEAR_Z) pushProjected(output, current);
    if ((current.z >= NEAR_Z) !== (next.z >= NEAR_Z)) {
      pushProjected(output, nearIntersection(
        current,
        next,
        projectionX,
        projectionY,
        // ZCLIPADDVX (ADRAWCLP.ASM:229-242) copies POLYGR from ds:[di-4], the
        // slot before the output cursor.  With nothing emitted yet that lands
        // in the destination buffer's POLYVX area (POLYGR-4 is POLYVX[15],
        // which only ADRAW.ASM:521 writes, and only into poly1), so it reads a
        // permanent 0 out of a `db POLYSIZE dup(0)` buffer (ADRAW.ASM:97-102).
        // This predecessor read is live for the first emitted vertex.
        output.at(-1)?.color ?? 0,
      ));
    }
  }
  if (output.length > 1 && sameProjectedPoint(output[0], output.at(-1))) output.pop();
  return output;
}

function clipRatio(low, high, boundary) {
  return signed16(idiv(
    signed16(boundary - low) * FIXED_UNIT,
    signed16(high - low),
  ));
}

// newclip_grd (ADRAWCLP.ASM:24-34): `imul cx / shld dx,ax,2` floors the signed
// product by FIXED_UNIT.  The original installs it only for a Gouraud polygon
// (ADRAWCLP.ASM:493-496); here it always runs and rasterize simply ignores the
// interpolated colour on a flat face.
function interpolateClippedColor(low, high, ratio) {
  const difference = signed16(high.color - low.color);
  return signed16(low.color + Math.floor(difference * ratio / FIXED_UNIT));
}

// NEWCLIPCALC (ADRAWCLP.ASM:36-93) sorts the endpoints by the clipped
// coordinate, derives a 0..16384 multiplier with IDIV, and takes the high word
// of a signed product for every other field.
function screenIntersection(a, b, coordinate, boundary) {
  let low = a;
  let high = b;
  if (low[coordinate] > high[coordinate]) [low, high] = [high, low];
  const ratio = clipRatio(low[coordinate], high[coordinate], boundary);
  return {
    px: coordinate === 'px'
      ? boundary
      : signed16(low.px + Math.floor(signed16(high.px - low.px) * ratio / FIXED_UNIT)),
    py: coordinate === 'py'
      ? boundary
      : signed16(low.py + Math.floor(signed16(high.py - low.py) * ratio / FIXED_UNIT)),
    color: interpolateClippedColor(low, high, ratio),
  };
}

// ADRAWCLP.ASM:300-482 walks v0..v(n-1),v0, processing the closing edge last.
// NEWCLIPCALC dedupes only against the preceding output, leaving a trailing v0.
// If entry and exit round to one pixel, this order retains the exit vertex;
// closing first and removing the head/tail duplicate retains the entry instead.
// Their Gouraud colours differ (ADRAWCLP.ASM:24-33,72-76), changing shade but
// not span geometry. Preserve both order and predecessor-only deduplication.
function clipOneScreenEdge(points, coordinate, boundary, keepGreater) {
  if (!points.length) return points;
  const inside = (point) => keepGreater
    ? point[coordinate] >= boundary : point[coordinate] <= boundary;
  // The hidden-state loop uses JLE/JGE, so a point exactly on the clip line
  // stays hidden until the edge reaches the strict interior. The visible
  // loop uses JGE/JLE and retains boundary points. Treating equality alike
  // in both states preserves extra boundary vertices with different shades.
  const strictInside = (point) => keepGreater
    ? point[coordinate] > boundary : point[coordinate] < boundary;
  const output = [];
  let previous = points[0];
  let previousInside = inside(previous);
  if (previousInside) pushProjected(output, previous);
  for (let step = 1; step <= points.length; step += 1) {
    const current = points[step % points.length];
    const currentInside = previousInside ? inside(current) : strictInside(current);
    if (currentInside !== previousInside) {
      pushProjected(output, screenIntersection(previous, current, coordinate, boundary));
    }
    if (currentInside) pushProjected(output, current);
    previous = current;
    previousInside = currentInside;
  }
  return output;
}

function clipProjected(points, visibility) {
  let output = points;
  if (visibility & VF_UP) output = clipOneScreenEdge(output, 'py', WINDOW_TOP, true);
  if (visibility & VF_DOWN) output = clipOneScreenEdge(output, 'py', WINDOW_BOTTOM, false);
  if (visibility & VF_LEFT) output = clipOneScreenEdge(output, 'px', 0, true);
  if (visibility & VF_RIGHT) output = clipOneScreenEdge(output, 'px', SCREEN_WIDTH - 1, false);
  return output;
}

// One POLYSIDECALC / POLYSIDECALC_GRD reload (ADRAW.ASM:121-148, :261-299) plus
// the vertex walk around it (:206-239): step from startIndex in `direction`,
// skip vertices at the same Y, and stop at the first one that turns back upward
// (`sub ax,.. / jc @@d0`).  x is 16.16 with the 32768 half-pixel bias the macro
// writes as NOOVERSAMPLECENTER; both adders are truncating IDIVs.
function edgeFor(points, startIndex, direction) {
  const count = points.length;
  let fromIndex = startIndex;
  for (let tries = 0; tries < count; tries += 1) {
    const toIndex = (fromIndex + direction + count) % count;
    const from = points[fromIndex];
    const to = points[toIndex];
    if (to.py < from.py) return null;
    if (to.py === from.py) {
      fromIndex = toIndex;
      continue;
    }
    const height = to.py - from.py;
    return {
      index: toIndex,
      remaining: height,
      x: (from.px * 0x10000 + 0x8000) | 0,
      xAdd: idiv((to.px - from.px) * 0x10000, height) | 0,
      color: signed16(from.color),
      colorAdd: signed16(idiv(signed16(to.color - from.color), height)),
    };
  }
  return null;
}

// One mode-X byte store: `out dx,al` to the Sequencer map mask followed by
// `mov es:[di],al`, which touches the selected planes of a four-pixel group.
function writeMasked(screen, y, address, mask, color) {
  const baseX = address * 4;
  for (let plane = 0; plane < 4; plane += 1) {
    if (!(mask & (1 << plane))) continue;
    const x = baseX + plane;
    // AVIDFILL.ASM:150-176 has no bounds test; newclip must keep stores on-row.
    // Throw rather than masking a broken clipper as a neighboring-row write.
    if (x < 0 || x >= screen.width) fail('raster', `plane write escaped row ${y} at x=${x}`);
    screen.pixels[y * screen.width + x] = color & 255;
  }
}

// `call fastmovsb` (AVIDFILL.ASM:588-619): count consecutive byte stores through
// a single map-mask setting.
function copyPlanar(screen, y, address, mask, source, offset, count) {
  for (let index = 0; index < count; index += 1) {
    writeMasked(screen, y, address + index, mask, source[offset + index]);
  }
}

function highColor(color) {
  return (unsigned16(color) >>> 8) & 255;
}

// AVIDFILL.ASM:302-316: `ax = vdfg_color1 - vdfg_color2`, negate if negative,
// multiply by the reciprocal table _afilldiv[blocks], keep DX, negate back.
function gouraudStep(leftColor, rightColor, blocks) {
  // The delta is left-minus-right because the generated store block starts at
  // the right-hand colour and runs backwards through the shade buffer; the
  // reversed store order is what restores a left-to-right gradient on screen.
  let difference = signed16(leftColor - rightColor);
  const negative = difference < 0;
  let magnitude = unsigned16(negative ? -difference : difference);
  const reciprocal = Math.min(0xffff, Math.floor(0x10000 / blocks));
  magnitude = Math.floor(magnitude * reciprocal / 0x10000);
  return signed16(negative ? -magnitude : magnitude);
}

// AVIDFILL.ASM:71 defines one static 640-byte shade buffer shared by all
// precision modes; every byte read is written during the same call.
const gouraudBuffer = new Uint8Array(640);

function generatedColors(count, initialColor, step, indexOf) {
  const buffer = gouraudBuffer;
  let color = unsigned16(initialColor);
  // Each generated pair is ADD (2 bytes), MOV (5 bytes), followed by the
  // two-byte `mov ax,bx` filler before the dispatch target. target-count*7
  // therefore enters the first MOV, skipping its ADD. The first stored
  // sample is the unadvanced right-hand color (AVIDFILL.ASM:333-481;
  // released U2E load-image tails 0x5d83, 0x6fa7, 0x8196).
  for (let index = count - 1; index >= 0; index -= 1) {
    buffer[indexOf(index)] = color >>> 8;
    color = unsigned16(color + step);
  }
  return buffer;
}

// drawfill_grd's row body (AVIDFILL.ASM:229-523).  The @@d0 dispatch
// (:318-329) picks 1-, 2-, or 4-pixel precision from the colour delta, and each
// generated block runs from the end of its unrolled run toward index zero -- a
// reversal of the nominal interpolation order that is visible on screen and is
// preserved here.
function fillGouraudSpan(screen, y, left, right, leftColor, rightColor) {
  if (right < left) return;
  // The two endpoint dots: @@ef2 writes vdfg_color2 at an even `right`
  // (:259-269) and @@ef1 writes vdfg_color1 at an odd `left` (:270-281).
  // color1 always belongs to the smaller x, color2 to the larger, because
  // `xchg bx,cx / xchg ax,dx` (:249-250) moves them together with the two
  // coordinates. Do not exchange the endpoints.
  if (!(right & 1)) writeMasked(screen, y, right >> 2, 1 << (right & 3), highColor(rightColor));
  if (left & 1) writeMasked(screen, y, left >> 2, 1 << (left & 3), highColor(leftColor));

  const leftBlock = unsigned16(left + 1) >>> 1;
  const lastBlock = unsigned16(right - 1) >>> 1;
  const blocks = signed16(lastBlock - leftBlock + 1);
  if (blocks <= 0) return;
  let step = gouraudStep(leftColor, rightColor, blocks);
  let address = leftBlock >>> 1;

  if (step >= 400 || step <= -400) {
    step = signed16(step >> 1);
    const pixels = blocks * 2;
    const buffer = generatedColors(
      pixels,
      rightColor,
      step,
      (index) => (index & 3) * 160 + (index >>> 2),
    );
    let work = pixels + 3;
    let mask = leftBlock & 1 ? 0x44 : 0x11;
    for (let plane = 0; plane < 4; plane += 1) {
      const count = work >>> 2;
      if (count) copyPlanar(screen, y, address, mask, buffer, plane * 160, count);
      work -= 1;
      const carry = mask >>> 7;
      mask = ((mask << 1) | carry) & 255;
      address += carry;
    }
    return;
  }

  if (step >= 128 || step <= -128 || blocks < 4) {
    const buffer = generatedColors(
      blocks,
      rightColor,
      step,
      (index) => (index & 1) * 320 + (index >>> 1),
    );
    let mask = leftBlock & 1 ? 0xcc : 0x33;
    copyPlanar(screen, y, address, mask, buffer, 0, (blocks + 1) >>> 1);
    const carry = (mask >>> 6) & 1;
    mask = ((mask << 2) | (mask >>> 6)) & 255;
    address += carry;
    copyPlanar(screen, y, address, mask, buffer, 320, blocks >>> 1);
    return;
  }

  step = signed16(step << 1);
  const bytes = (blocks >>> 1) + 1;
  const buffer = generatedColors(bytes, signed16(rightColor - step), step, (index) => index);
  let source = 0;
  if (leftBlock & 1) {
    writeMasked(screen, y, address, 0x0c, buffer[source]);
    source += 1;
    address += 1;
    if (blocks & 1) {
      copyPlanar(screen, y, address, 0x0f, buffer, source, blocks >>> 1);
    } else {
      const full = (blocks >>> 1) - 1;
      copyPlanar(screen, y, address, 0x0f, buffer, source, full);
      source += full;
      address += full;
      writeMasked(screen, y, address, 0x03, buffer[source]);
    }
  } else if (blocks & 1) {
    const full = (blocks - 1) >>> 1;
    copyPlanar(screen, y, address, 0x0f, buffer, source, full);
    source += full;
    address += full;
    writeMasked(screen, y, address, 0x03, buffer[source]);
  } else {
    copyPlanar(screen, y, address, 0x0f, buffer, source, blocks >>> 1);
  }
}

// poly_nrm/poly_grd walk left edges backward and right edges forward, reloading
// exhausted edges in spans; their strict top search keeps the first minimum
// (ADRAW.ASM:150-410). Despite U2A.C:242's stale "oversample x 4" comment,
// m1o_init sets `_projoversampleshr,0` (AVIDM1.ASM:38,71-96). This also avoids
// POLYSIDECALC_GRD's latent oversampling bug: :292 treats bp+0 as Xstart, but
// its Gouraud layout stores COLORstart there and Xstart at bp+4 (:270,281).
function rasterize(screen, points, flatColor = null) {
  if (points.length < 3) return;
  let topIndex = 0;
  let top = points[0].py;
  let bottom = top;
  for (let index = 1; index < points.length; index += 1) {
    if (points[index].py > bottom) bottom = points[index].py;
    if (points[index].py < top) {
      top = points[index].py;
      topIndex = index;
    }
  }
  // poly_nrm/poly_grd rely on newclip (ADRAWCLP.ASM:484-551) to enforce
  // _projclipy=[25,174]. Throw rather than hiding a broken clipper.
  if (top < WINDOW_TOP || bottom > WINDOW_BOTTOM) {
    fail('raster', `polygon rows ${top}..${bottom} escaped the window`);
  }
  if (top === bottom) return; // `cmp dx,cx / je @@d0`, height zero.

  let y = top;
  let leftIndex = topIndex;
  let rightIndex = topIndex;
  let leftEdge = null;
  let rightEdge = null;
  let chunks = 0;
  while (y < bottom) {
    // Each reload consumes a vertex and each side visits the list at most once.
    chunks += 1;
    if (chunks > points.length * 2 + 4) break;
    if (!leftEdge || leftEdge.remaining === 0) {
      leftEdge = edgeFor(points, leftIndex, -1);
      if (!leftEdge) break;
      leftIndex = leftEdge.index;
    }
    if (!rightEdge || rightEdge.remaining === 0) {
      rightEdge = edgeFor(points, rightIndex, 1);
      if (!rightEdge) break;
      rightIndex = rightEdge.index;
    }
    const rows = Math.min(leftEdge.remaining, rightEdge.remaining);
    // Both fill loops advance the edges BEFORE using them, so the first row of
    // a chunk already carries one adder (AVIDFILL.ASM:116-119, :231-238).
    for (let row = 0; row < rows; row += 1) {
      leftEdge.x = (leftEdge.x + leftEdge.xAdd) | 0;
      rightEdge.x = (rightEdge.x + rightEdge.xAdd) | 0;
      leftEdge.color = signed16(leftEdge.color + leftEdge.colorAdd);
      rightEdge.color = signed16(rightEdge.color + rightEdge.colorAdd);
      let left = leftEdge.x >> 16;
      let right = rightEdge.x >> 16;
      let leftColor = leftEdge.color;
      let rightColor = rightEdge.color;
      if (right < left) {
        [left, right] = [right, left];
        [leftColor, rightColor] = [rightColor, leftColor];
      }
      if (right !== left) {
        right -= 1; // `dec dx`, AVIDFILL never fills the rightmost pixel.
        if (flatColor !== null) {
          // AVIDFILL.ASM:121-136 relies on newclip's _projclipx=[0,319]. Throw
          // rather than letting TypedArray negative offsets repaint another row.
          if (left < 0 || right >= screen.width) {
            fail('raster', `flat span ${left}..${right} escaped row ${y}`);
          }
          const row = y * screen.width;
          screen.pixels.fill(flatColor & 255, row + left, row + right + 1);
        } else {
          // writeMasked asserts that each of its plane writes stays on the row.
          fillGouraudSpan(screen, y, left, right, leftColor, rightColor);
        }
      }
      y += 1;
    }
    leftEdge.remaining -= rows;
    rightEdge.remaining -= rows;
  }
}

// calc_project returns the AND of every vertex's visibility flags; a non-zero
// result means vis_drawobject (VISU.C:111-112) drops the whole object.
function projectMesh(transformed, projectionX, projectionY, projected) {
  let visibilityAnd = 0xffff;
  for (let index = 0; index < projected.length; index += 1) {
    const offset = index * 3;
    const point = projectInto(
      projected[index],
      transformed.vertices[offset],
      transformed.vertices[offset + 1],
      transformed.vertices[offset + 2],
      0,
      projectionX,
      projectionY,
    );
    visibilityAnd &= point.visibility;
  }
  return visibilityAnd !== 0;
}

const facePool = [];
const facePoints = [];

function drawFace(screen, mesh, transformed, projected, face, projectionX, projectionY) {
  if (face.skipped) return;
  const flags = face.flags;
  const vertex0 = face.vertices[0] * 3;
  const normal = face.normal * 3;
  if (!(flags & F_2SIDE)) {
    // checkculling (ADRAW.ASM:74-95) accumulates int16 normal x int32 vertex in
    // a 64-bit pair and looks only at the sign: `rcl ecx,1 / cmc`, visible when
    // the dot product is negative.  The magnitudes stay under 2^48, so a double
    // reproduces that sign exactly.
    const dot = transformed.normals[normal] * transformed.vertices[vertex0]
      + transformed.normals[normal + 1] * transformed.vertices[vertex0 + 1]
      + transformed.normals[normal + 2] * transformed.vertices[vertex0 + 2];
    if (dot >= 0) return;
  }

  const gouraud = Boolean(flags & F_GOURAUD);
  // ADRAW.ASM:494-503.  For a FLAT polygon POLYCOLOR is calclight on the face
  // normal added to the base colour; for a Gouraud one the `@@nosh` branch
  // (:502-503) stores the base colour with NO light added, because calclight is
  // then run per vertex (:545-556) and added to that unlit base.  So flatColor
  // is deliberately NOT the Gouraud base.  It is computed unconditionally and
  // simply goes unused on the Gouraud path; that is dead arithmetic, not a
  // shared value -- reusing it below would light every Gouraud vertex twice.
  const flatColor = (face.color + light(transformed.normals, face.normal, flags)) & 255;
  let visibilityAnd = 0xff;
  let visibilityOr = 0;
  // MAXSIDES=16 permits one reusable poly1-style pool (ADRAW.ASM:97-99).
  facePoints.length = 0;
  for (let side = 0; side < face.vertices.length; side += 1) {
    const vertexIndex = face.vertices[side];
    const vertex = vertexIndex * 3;
    const normalIndex = mesh.vertices[vertexIndex * 4 + 3];
    const point = projected[vertexIndex];
    visibilityAnd &= point.visibility;
    visibilityOr |= point.visibility;
    const target = facePool[side] || (facePool[side] = newPoint());
    target.x = transformed.vertices[vertex];
    target.y = transformed.vertices[vertex + 1];
    target.z = transformed.vertices[vertex + 2];
    target.px = point.px;
    target.py = point.py;
    target.visibility = point.visibility;
    // ADRAW.ASM:545-556: calclight on the VERTEX normal, added to the unlit
    // POLYCOLOR with an 8-bit `add al,...`, then `shl ax,8`.
    target.color = gouraud
      ? signed16(((face.color + light(transformed.normals, normalIndex, flags)) & 255) << 8)
      : flatColor;
    facePoints.push(target);
  }
  let points = facePoints;
  if (visibilityAnd) return;
  if (visibilityOr & VF_NEAR) {
    points = clipNear(points, projectionX, projectionY);
    // No `?? 0`: clipNear returns pooled face points and projected
    // intersections, and both always carry a visibility word.
    for (const point of points) visibilityOr |= point.visibility;
  }
  if (points.length < 3) return;
  // Visible input vertices already contain calc_project's signed-word output;
  // near-plane intersections were projected by ZCLIPCLIP.
  points = clipProjected(points, visibilityOr);
  rasterize(screen, points, gouraud ? null : flatColor);
}

// U2E.C:408-416 contains two city-only depth overrides. NAME includes its quote,
// so name[1] is the typed first character: `_` props go far and ground slabs
// draw first. currframe advances by repeat*2 half-frames (U2E.C:444), making
// source bounds 900*2..1100*2 animation frames 900..1100; `s01` goes near and
// draws over buildings within that interval. U2A has neither override.
function objectDistance(sceneId, name, distance, animationFrame) {
  if (sceneId !== 'U2E') return distance;
  let result = distance;
  if (name[1] === '_') result = 1_000_000_000;
  if (animationFrame > 900 && animationFrame < 1100 && name.slice(1, 4) === 's01') result = 1;
  return result;
}

// U2E.C:418-424 (and the identical U2A.C:311-317) sorts the enabled objects
// back-to-front with a hand-written insertion sort. Its inner test is a strict
// `dis>co[order[b]].dist`, so the sort is stable and equal distances keep the
// ascending object index produced by the enable scan. The literal C order also
// prevents city-scene Z-fighting.
function sortObjectsByDistance(objects) {
  for (let a = 0; a < objects.length; a += 1) {
    const current = objects[a];
    let b = a - 1;
    for (; b >= 0 && current.distance > objects[b].distance; b -= 1) {
      objects[b + 1] = objects[b];
    }
    objects[b + 1] = current;
  }
  return objects;
}

// Per-instance reusable buffers.  A U2E page transforms 58 instances of up to
// ~1800 vertices; without this every page allocated four typed arrays and one
// object literal per vertex.  Keyed by instance (not mesh) because instances
// that share a mesh still hold their own transformed copy for the whole frame.
function instanceScratch(scratch, instance, mesh) {
  let entry = scratch.get(instance);
  if (!entry || entry.mesh !== mesh) {
    const projected = new Array(mesh.vertexCount);
    for (let index = 0; index < projected.length; index += 1) projected[index] = newPoint();
    entry = {
      mesh,
      matrix: new Int32Array(12),
      rotation: new Int16Array(9),
      transformed: {
        vertices: new Int32Array(mesh.vertexCount * 3),
        normals: new Int16Array(mesh.normalCount * 3),
      },
      projected,
    };
    scratch.set(instance, entry);
  }
  return entry;
}

function drawSnapshot(screen, scene, snapshot, animationFrame, scratch) {
  const animation = scene.animation;
  const frame = clamp(snapshot, 0, animation.frameCount);
  const matrixBase = frame * animation.matrixStride;
  const enabledBase = frame * scene.objectCount;
  // Use the streamed FOV, including snapshot zero's unwritten value 0.
  // AVID.ASM:67-69 clamps it to the three-degree minimum; substituting another
  // frame's FOV would be non-source behavior. Snapshot zero is blank.
  const fov = animation.fovs[frame];
  const projection = projectionForFov(fov);
  const projectionX = projection.x;
  const projectionY = projection.y;
  const objects = [];

  for (let instance = 1; instance < scene.objectCount; instance += 1) {
    if (!animation.enabled[enabledBase + instance]) continue;
    const mesh = scene.meshes.get(scene.objectIds[instance - 1]);
    const matrixOffset = matrixBase + instance * 12;
    const cameraOffset = matrixBase;
    const buffers = instanceScratch(scratch, instance, mesh);
    const matrix = applyMatrix(
      animation.matrices, matrixOffset, animation.matrices, cameraOffset, buffers.matrix,
    );
    const transformed = transformMesh(mesh, matrix, buffers.transformed, buffers.rotation);
    if (projectMesh(transformed, projectionX, projectionY, buffers.projected)) continue;
    const order = chooseOrderList(mesh, transformed.vertices);
    const center = mesh.orderLists[0].sortVertex * 4;
    let distance = fixed(
      mesh.vertices[center] * matrix[6]
      + mesh.vertices[center + 1] * matrix[7]
      + mesh.vertices[center + 2] * matrix[8],
    ) + matrix[11];
    distance = objectDistance(scene.id, mesh.name, distance, animationFrame);
    objects.push({
      mesh,
      transformed,
      projected: buffers.projected,
      order,
      distance,
      instance,
    });
  }

  // U2A.C:301-310 pushes CITY/R slots to the far plane before sorting. Released
  // scenes store zero at .00M offset 15, so this path is inactive.
  if (scene.id === 'U2A' && scene.cityMode) {
    const forced = scene.cityMode === 1 ? [2, 7, 13] : [14];
    for (const object of objects) {
      if (forced.includes(object.instance)) object.distance = 1_000_000_000;
    }
  }

  sortObjectsByDistance(objects);
  for (const object of objects) {
    for (const offset of object.order.offsets) {
      const face = object.mesh.faces.get(offset);
      if (face) drawFace(
        screen,
        object.mesh,
        object.transformed,
        object.projected,
        face,
        projectionX,
        projectionY,
      );
    }
  }
}

function copyBackground(screen, background) {
  if (background?.pixels && background.width === screen.width && background.height === screen.height) {
    screen.pixels.set(background.pixels);
    return;
  }
  if (!background?.pixels || !background.width || !background.height) {
    screen.clear(0);
    return;
  }
  for (let y = 0; y < screen.height; y += 1) {
    const sourceY = Math.min(background.height - 1, Math.floor(y * background.height / screen.height));
    for (let x = 0; x < screen.width; x += 1) {
      const sourceX = Math.min(background.width - 1, Math.floor(x * background.width / screen.width));
      screen.pixels[y * screen.width + x] = background.pixels[sourceY * background.width + sourceX];
    }
  }
}

function visualFrame(localTime, state) {
  return Math.floor(audioFrame(localTime, state) * VGA_RATE / AUDIO_RATE);
}

function audioFrame(localTime, state) {
  if (Number.isSafeInteger(state?.localFrame) && state.localFrame >= 0) return state.localFrame;
  const time = Number.isFinite(localTime) ? Math.max(0, localTime) : 0;
  return Math.floor(time * AUDIO_RATE + 1e-9);
}

function copyJellyFinal(screen, asset) {
  if (!asset?.pixels || !asset.width || !asset.height) {
    screen.clear(0);
    return;
  }
  // JPLOGO clears the page to index 0. Its draw wrapper maps transparent
  // pixels inside the 184-pixel crop to 64, but never changes the margins.
  screen.clear(0);
  for (let y = 0; y < screen.height; y += 1) {
    const sourceY = Math.min(asset.height - 1, y * 2);
    const sourceRow = sourceY * asset.width;
    for (let x = 0; x <= 184; x += 1) {
      const color = x === 184 ? 65 : asset.pixels[sourceRow + 70 + x];
      screen.pixels[y * screen.width + 68 + x] = color === 0 ? 64 : color;
    }
  }
}

function u2eInitialPalette(jelly) {
  if (jelly?.palette?.length >= 768) {
    return jpLogoPalette(jelly);
  }
  const palette = new Uint8ClampedArray(768);
  palette.fill(VGA_WHITE, 3, 64 * 3);
  return palette;
}

function paletteStep(source, brighten, start, end) {
  const output = Uint8ClampedArray.from(source);
  for (let index = start; index < end; index += 1) {
    const dac = source[index] >>> 2;
    output[index] = clamp(dac + brighten, 0, 63) << 2;
  }
  return output;
}

// The two 33-step palette ramps around the fadeset hold (U2E.C:285-335): first
// +2 per tick over components [3,762), then -2 over [3,759) with +2 on
// components 759..764, which are colours 253 and 254.
function transitionPalette(source, tick) {
  const first = Math.min(33, tick);
  let palette = paletteStep(source, first * 2, 3, 768 - 6);
  if (tick >= 68) {
    const second = Math.min(33, tick - 67);
    const output = Uint8ClampedArray.from(palette);
    for (let index = 3; index < 768 - 9; index += 1) {
      output[index] = Math.max(0, (palette[index] >>> 2) - second * 2) << 2;
    }
    for (let index = 768 - 9; index < 768 - 3; index += 1) {
      output[index] = Math.min(63, (palette[index] >>> 2) + second * 2) << 2;
    }
    palette = output;
  }
  return palette;
}

// fadeset (U2E.C:145-183) painted over an already-populated page.  Every one of
// its three loops indexes `vram+y*80` with y < 200, so it repaints exactly 200
// rows however many the CRTC is currently scanning: on the inherited 400-row
// page that leaves JPLOGO's bottom half standing on physical rows 200..399.
// `stride` is the raster's width, 320 for both the logical page and that one.
function paintFadeSet(pixels, stride) {
  const span = (y, x, count, color) => {
    pixels.fill(color, y * stride + x, y * stride + x + count);
  };
  for (let y = 0; y < 25; y += 1) {
    span(y, 0, 68, 0);
    span(y, 68, 185, 252);
    span(y, 253, 3, 0);
    // U2E.C:159, in fadeset's first loop, writes the final 16 bytes at +252
    // instead of the +64 the other two loops use (:170, :181), so x=256..319
    // keep the prior JPLOGO page on these 25 rows.
  }
  for (let y = WINDOW_TOP; y <= WINDOW_BOTTOM; y += 1) {
    span(y, 0, 68, 254);
    span(y, 68, 185, 253);
    span(y, 253, 67, 254);
  }
  for (let y = WINDOW_BOTTOM + 1; y < SCREEN_HEIGHT; y += 1) {
    span(y, 0, 68, 0);
    span(y, 68, 185, 252);
    span(y, 253, 67, 0);
  }
}

// fadeset over the 320x200 inheritance page.
function drawFadeSet(screen, jelly) {
  copyJellyFinal(screen, jelly);
  paintFadeSet(screen.pixels, screen.width);
}

// The 16-step white-out that closes the part (U2E.C:541-555).
function u2eFinalFadePalette(source, step) {
  const fpal = new Uint8Array(768);
  for (let index = 0; index < 768; index += 1) {
    fpal[index] = Math.min(63, (source[index] >>> 2) + step * 4) << 2;
  }
  // U2E.C:553 sets the DAC write index to 255, so the 768-byte stream wraps and
  // rotates the palette by one entry instead of starting at colour zero.
  const output = new Uint8ClampedArray(768);
  for (let sourceColor = 0; sourceColor < 256; sourceColor += 1) {
    const targetColor = (sourceColor + 255) & 255;
    output.set(fpal.subarray(sourceColor * 3, sourceColor * 3 + 3), targetColor * 3);
  }
  return output;
}

// Copy a packed index raster into the four contiguous plane images used by
// terminalVramState(). VGA byte N in plane P owns packed pixel N*4+P.
function writePlanarRaster(planeMemory, pixels, height, startAddress = 0) {
  if (!(planeMemory instanceof Uint8Array)
      || planeMemory.length !== U2E_VGA_PLANE_COUNT * U2E_VGA_PLANE_SIZE) {
    throw new TypeError('U2E planar target must contain four complete 64 KiB planes');
  }
  if (!(pixels instanceof Uint8Array) || pixels.length !== SCREEN_WIDTH * height) {
    throw new TypeError(`U2E planar source must be a complete ${SCREEN_WIDTH}x${height} raster`);
  }
  for (let y = 0; y < height; y += 1) {
    const sourceRow = y * SCREEN_WIDTH;
    const targetRow = startAddress + y * U2E_VGA_ROW_BYTES;
    for (let byte = 0; byte < U2E_VGA_ROW_BYTES; byte += 1) {
      const source = sourceRow + byte * U2E_VGA_PLANE_COUNT;
      const target = targetRow + byte;
      for (let plane = 0; plane < U2E_VGA_PLANE_COUNT; plane += 1) {
        planeMemory[plane * U2E_VGA_PLANE_SIZE + target] = pixels[source + plane];
      }
    }
  }
}

// Recover which completed city page last occupied each of clw's four physical
// slots. U2E.C:371-374 starts clw at zero and :440-441 advances it modulo four
// for every queued page. u2ePacingAt exposes those completed page boundaries;
// intervening held retraces and the palette-only final fade add no VRAM write.
function u2eTerminalPageState(pacing) {
  const snapshots = new Array(U2E_VGA_PLANE_COUNT).fill(null);
  let completedPageCount = 0;
  let previousStartTick = null;
  const finalTick = u2eEndActiveTick(pacing);
  for (let tick = 0; tick <= finalTick; tick += 1) {
    const state = u2ePacingAt(tick, pacing);
    if (state.visibleStartTick === null || state.visibleStartTick === previousStartTick) continue;
    previousStartTick = state.visibleStartTick;
    snapshots[completedPageCount & 3] = state.snapshot;
    completedPageCount += 1;
  }
  if (completedPageCount < U2E_VGA_PLANE_COUNT
      || snapshots.some((snapshot) => !Number.isSafeInteger(snapshot))) {
    throw new Error('U2E pacing did not populate all four terminal VGA pages');
  }
  return Object.freeze({
    completedPageCount,
    pageSnapshots: Object.freeze(snapshots),
  });
}

class VisuEffect {
  constructor(sceneAssets, id, background = null) {
    this.scene = parseVisuScene(sceneAssets, id);
    this.background = background;
    this.palette = Uint8ClampedArray.from(this.scene.palette);
    if (id === 'U2A' && background?.palette) {
      this.palette.set(background.palette.subarray(0, 64 * 3), 192 * 3);
    }
    if (id === 'U2E') {
      this.palette.fill(0, 252 * 3, 253 * 3);
      this.palette.fill(VGA_WHITE, 253 * 3, 255 * 3);
      this.palette.fill(0, 255 * 3, 256 * 3);
    }
    this.cacheKey = null;
    this.cachePixels = null;
    this.cachePalette = null;
    this.scratch = new Map();
  }

  reset() {
    this.cacheKey = null;
  }

  restoreCache(screen, key) {
    if (this.cacheKey !== key || !this.cachePixels
        || this.cachePixels.length !== screen.pixels.length) return false;
    screen.pixels.set(this.cachePixels);
    screen.setPalette(this.cachePalette);
    return true;
  }

  saveCache(screen, key) {
    this.cacheKey = key;
    if (!this.cachePixels || this.cachePixels.length !== screen.pixels.length) {
      this.cachePixels = new Uint8Array(screen.pixels.length);
    }
    if (!this.cachePalette || this.cachePalette.length !== screen.palette.length) {
      this.cachePalette = new Uint8ClampedArray(screen.palette.length);
    }
    this.cachePixels.set(screen.pixels);
    this.cachePalette.set(screen.palette);
  }
}

// ALKU remaps each terminal-page index with `(value & 0x3f) + 0xc0`, then copies
// the page into all four VGA regions. Since ALKU uses only 0..63, this is +192.
// U2A likewise keeps scene colours in 0..63 and copies U2ABG's palette into
// 192..255; its first 64 entries match ALKU's final palette. Bank 3 therefore
// preserves the inherited image through U2A's sixteen-retrace lead-in, unlike
// bank 0, and explains vid_clearbg's predominantly bank-3 pages.
function remapToBank3(pixels) {
  for (let index = 0; index < pixels.length; index += 1) {
    pixels[index] = (pixels[index] & 0x3f) | 0xc0;
  }
}

export class U2AEffect extends VisuEffect {
  constructor(sceneAssets, introShipBackground, inherited = null, {
    pacing = 'ideal', normal486Scanout = false,
  } = {}) {
    super(sceneAssets, 'U2A', introShipBackground);
    this.inherited = inherited;
    this.pacing = getPacingProfile(pacing);
    this.normal486Scanout = normal486Scanout && this.pacing.id === '486dx33';
    this.gateAudioFrame = secondRealityTrackerEventFrame(
      'skaven', U2A_GATE_AUDIO_FRAME, this.pacing,
    );
    this.inheritedPixels = null;
    this.inheritedPresentation = null;
  }

  reset() {
    super.reset();
    this.inheritedPixels = null;
    this.inheritedPresentation = null;
  }

  presentationFrame(localTime, state = {}) {
    // ALKU has completed its mode switch before the normal U2A dispatch.
    // The entire normal process therefore scans the ordinary 320x200 page.
    if (this.normal486Scanout && Number.isFinite(state.processLocalMs)) return null;
    const pacing = u2aPacingAt(visualFrame(localTime, state), this.pacing);
    if (pacing.phase !== 'inherited' || typeof this.inherited?.presentationFrame !== 'function') {
      return null;
    }
    if (!this.inheritedPresentation) {
      const source = this.inherited.presentationFrame(this.gateAudioFrame / AUDIO_RATE);
      if (source?.width !== SCREEN_WIDTH || source?.height !== U2E_PHYSICAL_HEIGHT) return null;
      const pixels = Uint8Array.from(source.pixels);
      remapToBank3(pixels);
      this.inheritedPresentation = Object.freeze({
        pixels,
        width: SCREEN_WIDTH,
        height: U2E_PHYSICAL_HEIGHT,
      });
    }
    return this.inheritedPresentation;
  }

  restoreInheritedPage(screen) {
    if (!this.inheritedPixels || this.inheritedPixels.length !== screen.pixels.length) {
      let handedOver = false;
      if (typeof this.inherited?.render === 'function') {
        this.inherited.render(screen, this.gateAudioFrame / AUDIO_RATE);
        handedOver = true;
      } else if (this.inherited?.pixels?.length === screen.pixels.length) {
        screen.pixels.set(this.inherited.pixels);
        handedOver = true;
      }
      if (handedOver) remapToBank3(screen.pixels);
      this.inheritedPixels = Uint8Array.from(screen.pixels);
    } else {
      screen.pixels.set(this.inheritedPixels);
    }
  }

  render(screen, localTime, state = {}) {
    if (this.normal486Scanout && Number.isFinite(state.processLocalMs)) {
      const timing = u2aNormal486StateAt(state.processLocalMs);
      const key = `u2a:normal486:${timing.phase}:${timing.snapshot}:${timing.scenePalette}`;
      if (this.restoreCache(screen, key)) return;
      if (timing.phase === 0) {
        this.nativeInherited ??= this.inherited.normalFrameAt(
          ALKU_NORMAL_486_PROVENANCE.processDurationMs,
        );
        screen.pixels.set(this.nativeInherited.pixels);
        screen.setPalette(timing.scenePalette ? this.palette : this.nativeInherited.palette);
      } else {
        copyBackground(screen, this.background);
        if (timing.phase !== 3) {
          drawSnapshot(screen, this.scene, timing.snapshot, timing.snapshot, this.scratch);
          if (timing.phase === 2) {
            // The released cleanup overwrites the visible page in four
            // background-copy passes. Row watches bracket every store before
            // or after the actual VGA sample; no row straddles that callback.
            const rows = U2A_NORMAL_486_PROVENANCE.cleanupPlaneFirstNewRows;
            for (let plane = 0; plane < 4; plane += 1) {
              for (let y = rows[plane]; y < SCREEN_HEIGHT; y += 1) {
                for (let x = plane; x < SCREEN_WIDTH; x += 4) {
                  screen.pixels[y * SCREEN_WIDTH + x] = this.background.pixels[y * SCREEN_WIDTH + x];
                }
              }
            }
          }
        }
        screen.setPalette(this.palette);
      }
      this.saveCache(screen, key);
      return;
    }
    const tick = visualFrame(localTime, state);
    const pacing = u2aPacingAt(tick, this.pacing);
    // copperdelay starts at 16.  Until its sixteenth interrupt the CRTC keeps
    // displaying the page inherited from ALKU, although U2A has already
    // installed its palette.  Capture that page so reverse seeks within this
    // short lead reproduce the same history-dependent VRAM contents.
    if (pacing.phase === 'inherited') {
      this.restoreInheritedPage(screen);
      screen.setPalette(this.palette);
      return;
    }
    // Once getframe() consumes the stream terminator, U2A.C removes its
    // copper program and vid_clearbg(bg) restores U2ABG to every page before
    // returning to the loader.  Snapshot 521 is presented at tick 537 in the
    // no-missed-retrace model; proxy pipelines have their own measured cleanup
    // ticks. u2aPacingAt keeps every schedule explicit and seek-pure.
    if (pacing.phase === 'cleanup') {
      const key = `u2a:${this.pacing.id}:cleanup-background`;
      if (this.restoreCache(screen, key)) return;
      copyBackground(screen, this.background);
      screen.setPalette(this.palette);
      this.saveCache(screen, key);
      return;
    }
    const snapshot = Math.min(pacing.snapshot, this.scene.animation.frameCount);
    const key = `u2a:${this.pacing.id}:${snapshot}`;
    if (this.restoreCache(screen, key)) return;
    copyBackground(screen, this.background);
    screen.setPalette(this.palette);
    drawSnapshot(screen, this.scene, snapshot, pacing.snapshot, this.scratch);
    this.saveCache(screen, key);
  }
}

export class U2EEffect extends VisuEffect {
  constructor(sceneAssets, jelly = null, { pacing = 'ideal', normal486Scanout = false } = {}) {
    super(sceneAssets, 'U2E');
    this.jelly = jelly;
    this.pacing = getPacingProfile(pacing);
    this.normal486Scanout = normal486Scanout && this.pacing.id === '486dx33';
    this.animationAudioFrame = secondRealityTrackerEventFrame(
      'skaven', U2E_ANIMATION_AUDIO_FRAME, this.pacing,
    );
    this.transitionSourcePalette = u2eInitialPalette(jelly);
    this.tallPages = null;
    this.terminalVram = null;
  }

  // Immutable 400-row pages scanned before U2E.C:305-308. Use JellyEffect's
  // presentation raster: copyJellyFinal samples only even rows, while calibrated
  // handoff can retain a distinct odd row. Requesting the previously published
  // page preserves both row parity and handoff timing.
  inheritedTallPages() {
    if (!this.tallPages) {
      const jelly = new JellyEffect(this.jelly, { pacing: this.pacing });
      const source = this.normal486Scanout
        ? jelly.terminalPresentationFrame({ normal486: true })
        : jelly.presentationFrame(U2E_JPLOGO_HANDOFF_TIME);
      if (source.width !== SCREEN_WIDTH || source.height !== U2E_PHYSICAL_HEIGHT) return null;
      const inherited = Uint8Array.from(source.pixels);
      const faded = Uint8Array.from(inherited);
      paintFadeSet(faded, SCREEN_WIDTH);
      const page = (pixels) => Object.freeze({
        pixels, width: SCREEN_WIDTH, height: U2E_PHYSICAL_HEIGHT,
      });
      this.tallPages = Object.freeze({ inherited: page(inherited), faded: page(faded) });
    }
    return this.tallPages;
  }

  /**
   * Return the four VGA planes inherited by ENDLOGO.EXE. JPLOGO clears each
   * 64 KiB plane and writes offsets 0..31,999; U2E overwrites four 16,000-byte
   * page bodies but leaves their 384-byte gaps. Preserve the backing memory so
   * END's CRTC start reset scans the original cross-page composite.
   */
  terminalVramState() {
    if (this.terminalVram) return this.terminalVram;

    const planeMemory = new Uint8Array(U2E_VGA_PLANE_COUNT * U2E_VGA_PLANE_SIZE);
    if (this.jelly) {
      const inherited = this.inheritedTallPages()?.inherited;
      if (!inherited) throw new Error('U2E could not reconstruct JPLOGO terminal VGA memory');
      writePlanarRaster(planeMemory, inherited.pixels, U2E_PHYSICAL_HEIGHT);
    }

    const { completedPageCount, pageSnapshots } = this.normal486Scanout
      ? U2E_NORMAL_486_TERMINAL_PAGES : u2eTerminalPageState(this.pacing);
    const page = new IndexedFramebuffer(SCREEN_WIDTH, SCREEN_HEIGHT);
    for (let pageIndex = 0; pageIndex < U2E_VGA_PLANE_COUNT; pageIndex += 1) {
      page.clear(255);
      const snapshot = pageSnapshots[pageIndex];
      drawSnapshot(page, this.scene, snapshot, snapshot, this.scratch);
      writePlanarRaster(
        planeMemory,
        page.pixels,
        SCREEN_HEIGHT,
        pageIndex * U2E_VGA_PAGE_STRIDE,
      );
    }

    this.terminalVram = Object.freeze({
      planeMemory,
      planeCount: U2E_VGA_PLANE_COUNT,
      planeSize: U2E_VGA_PLANE_SIZE,
      rowBytes: U2E_VGA_ROW_BYTES,
      pageStride: U2E_VGA_PAGE_STRIDE,
      pageBytes: U2E_VGA_PAGE_BYTES,
      completedPageCount,
      pageSnapshots,
    });
    return this.terminalVram;
  }

  // Publish the inherited 400-row raster for as long as the CRTC is still in
  // JPLOGO's mode.  Without this the canvas would halve mid-fade, while the
  // same jelly picture is still on screen, because jplogo publishes 320x400 and
  // U2E's logical page is 320x200.
  presentationFrame(localTime, state = {}) {
    // Started as U2E.EXE the BIOS mode is the DOS text mode, so jellywas stays
    // 0, U2E.C:273-278 runs its own vid_init(1) and there is nothing inherited
    // to present -- the 320x200 page is the whole truth.
    if (!this.jelly) return null;
    if (this.normal486Scanout) {
      const processLocalMs = state.processLocalMs ?? localTime * 1000;
      const timing = u2eNormal486StateAt(processLocalMs);
      const paletteEvents = u2eNormal486PaletteEventsAt(processLocalMs);
      if (timing.physicalHeight !== U2E_PHYSICAL_HEIGHT) {
        return paletteEvents.length && this.normalFramePixels
          ? { pixels: this.normalFramePixels, width: SCREEN_WIDTH, height: SCREEN_HEIGHT, paletteEvents }
          : null;
      }
      const pages = this.inheritedTallPages();
      const page = timing.transitionTick < U2E_FADESET_TICK ? pages?.inherited : pages?.faded;
      return page && paletteEvents.length ? { ...page, paletteEvents } : page;
    }
    const tick = Math.floor(audioFrame(localTime, state) * VGA_RATE / AUDIO_RATE);
    if (tick >= U2E_DOUBLE_SCAN_TICK) return null;
    const pages = this.inheritedTallPages();
    if (!pages) return null;
    return tick < U2E_FADESET_TICK ? pages.inherited : pages.faded;
  }

  render(screen, localTime, state = {}) {
    if (this.normal486Scanout) {
      this.normalFramePixels = screen.pixels;
      const timing = u2eNormal486StateAt(state.processLocalMs ?? localTime * 1000);
      const key = `u2e:normal486:${timing.phase}:${timing.transitionTick}:${timing.snapshot}:${timing.fadeStep}`;
      if (this.restoreCache(screen, key)) return;
      if (timing.snapshot === null) {
        if (timing.transitionTick < U2E_FADESET_TICK) copyJellyFinal(screen, this.jelly);
        else drawFadeSet(screen, this.jelly);
        screen.setPalette(timing.transitionTick >= U2E_TRANSITION_FRAMES
          ? this.palette : transitionPalette(this.transitionSourcePalette, timing.transitionTick));
      } else {
        screen.clear(255);
        drawSnapshot(screen, this.scene, timing.snapshot, timing.snapshot, this.scratch);
        screen.setPalette(timing.fadeStep > 0
          ? u2eFinalFadePalette(this.palette, timing.fadeStep) : this.palette);
      }
      this.saveCache(screen, key);
      return;
    }
    const localAudioFrame = audioFrame(localTime, state);
    const tick = Math.floor(localAudioFrame * VGA_RATE / AUDIO_RATE);
    const activeAudioFrame = Math.max(0, localAudioFrame - this.animationAudioFrame);
    const activeTick = Math.floor(activeAudioFrame * VGA_RATE / AUDIO_RATE);
    const pacing = u2ePacingAt(activeTick, this.pacing);
    const snapshot = Math.min(pacing.snapshot, this.scene.animation.frameCount);
    const lead = localAudioFrame < this.animationAudioFrame;
    const key = lead
      ? `u2e:${this.pacing.id}:lead:${tick}`
      : pacing.phase === 'pre-page'
        ? `u2e:${this.pacing.id}:pre-page`
        : pacing.fadeStep > 0
        ? `u2e:${this.pacing.id}:${pacing.phase}:${pacing.fadeStep}:${snapshot}`
        : `u2e:${this.pacing.id}:${snapshot}`;
    if (this.restoreCache(screen, key)) return;

    if (lead) {
      // fadeset(A000) runs immediately after the sixteenth hold wait returns:
      // 33 palette waits + 16 holds = retrace 49.  Its following two waits
      // change CRTC/page state, not the already-visible A000 pixels.
      if (tick < U2E_FADESET_TICK) copyJellyFinal(screen, this.jelly);
      else drawFadeSet(screen, this.jelly);
      screen.setPalette(tick >= U2E_TRANSITION_FRAMES
        ? this.palette : transitionPalette(this.transitionSourcePalette, tick));
      this.saveCache(screen, key);
      return;
    }

    screen.setPalette(this.palette);
    if (activeTick === 0 || pacing.phase === 'pre-page') {
      drawFadeSet(screen, this.jelly);
      this.saveCache(screen, key);
      return;
    }
    screen.clear(255);
    drawSnapshot(screen, this.scene, snapshot, pacing.snapshot, this.scratch);
    if (pacing.fadeStep > 0) {
      screen.setPalette(u2eFinalFadePalette(this.palette, pacing.fadeStep));
    }
    this.saveCache(screen, key);
  }
}

// Export fixed geometry and music-handoff constants as source observables.
export const VISU_CONSTANTS = Object.freeze({
  screenWidth: SCREEN_WIDTH,
  screenHeight: SCREEN_HEIGHT,
  windowTop: WINDOW_TOP,
  windowBottom: WINDOW_BOTTOM,
  projectionCenterX: PROJECTION_CENTER_X,
  projectionCenterY: PROJECTION_CENTER_Y,
  projectionHalfWidth: PROJECTION_HALF_WIDTH,
  nearZ: NEAR_Z,
  fixedUnit: FIXED_UNIT,
  vgaRate: VGA_RATE,
  projectionTable: AVISTAN,
  u2aGateAudioFrame: U2A_GATE_AUDIO_FRAME,
  u2aDisplayDelayFrames: U2A_DISPLAY_DELAY_FRAMES,
  u2eAnimationAudioFrame: U2E_ANIMATION_AUDIO_FRAME,
  u2eTransitionFrames: U2E_TRANSITION_FRAMES,
  u2ePhysicalHeight: U2E_PHYSICAL_HEIGHT,
  u2eFadeSetTick: U2E_FADESET_TICK,
  u2eDoubleScanTick: U2E_DOUBLE_SCAN_TICK,
});

// Export source-level geometry routines for independent validation.
export const VISU_INTERNALS = Object.freeze({
  fillGouraudSpan,
  gouraudStep,
  sortObjectsByDistance,
  objectDistance,
  projectVertex,
  clipNear,
  clipOneScreenEdge,
  projectionForFov,
});
