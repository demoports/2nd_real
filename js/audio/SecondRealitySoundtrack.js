// REALITY.FC soundtrack provenance and decoding. It embeds the two original
// S3Ms byte-for-byte, with pattern payloads transformed by the released player.

import { asBytes } from '../runtime/ASSETS.js';

export const SECOND_REALITY_PACK_PATH = 'data/MAIN/DATA/REALITY.FC';
// Shared worklet imports may run without URL; only the Window transport uses it.
export const SECOND_REALITY_PACK_URL = typeof globalThis.URL === 'function'
  ? new globalThis.URL(`../../${SECOND_REALITY_PACK_PATH}`, import.meta.url)
  : null;
export const SECOND_REALITY_PACK_BYTES = 992_188;
export const SECOND_REALITY_PACK_SHA256 =
  'cffb5839d0660f646c2474ff46452543997c3fc9469fa64401556c2d271aa63b';

export const SKAVEN_TEMPO_OFFSET = 50;
export const SKAVEN_SOURCE_TEMPO = 125;
export const SKAVEN_PLAYBACK_TEMPO = 120;

export const SECOND_REALITY_TRACKS = Object.freeze([
  Object.freeze({
    id: 'skaven',
    moduleIndex: 0,
    file: 'MAIN/MUSIC0.S3M',
    offset: 16,
    byteLength: 391_312,
    sha256: 'aacdb968ae9ebf07bfa02af129fb43f1b15101ab3a94c95b7f5fe69840d28fe1',
    title: 'UnreaL ][ - The 2ND Reality',
    orders: 80,
    instruments: 44,
    patterns: 77,
    speed: 6,
    tempo: SKAVEN_SOURCE_TEMPO,
    // MAIN/U2.ASM passes this to STMIK's 16-bit zpollme accumulator.
    gusPollIncrement: 45_000,
  }),
  Object.freeze({
    id: 'purple-motion',
    moduleIndex: 1,
    file: 'MAIN/MUSIC1.S3M',
    offset: 391_328,
    byteLength: 600_860,
    sha256: '3393f848a4840b53aa247c4158e414bad848879e7f6059e214631c310e8dde54',
    title: 'UnreaL ][ / PM',
    orders: 100,
    instruments: 54,
    patterns: 77,
    speed: 3,
    tempo: 130,
    gusPollIncrement: 48_700,
  }),
]);

function bytesOf(source, description = 'soundtrack data') {
  const bytes = asBytes(source);
  if (!bytes) throw new TypeError(`${description} must be an ArrayBuffer or typed array`);
  return bytes;
}

function checkRange(bytes, offset, length, description) {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length)
      || offset < 0 || length < 0 || offset + length > bytes.length) {
    throw new Error(`Truncated ${description}`);
  }
}

function u16(bytes, offset, description) {
  checkRange(bytes, offset, 2, description);
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function u32(bytes, offset, description) {
  checkRange(bytes, offset, 4, description);
  return bytes[offset] + bytes[offset + 1] * 0x100
    + bytes[offset + 2] * 0x10000 + bytes[offset + 3] * 0x1000000;
}

function text(bytes, offset, length) {
  checkRange(bytes, offset, length, 'S3M text field');
  let output = '';
  for (let index = offset; index < offset + length; index += 1) {
    output += String.fromCharCode(bytes[index]);
  }
  return output.replace(/\0+$/u, '').trimEnd();
}

function exactArrayBuffer(source) {
  const bytes = bytesOf(source);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

function assertRawModule(bytes, moduleIndex) {
  const expected = SECOND_REALITY_TRACKS[moduleIndex];
  if (!expected) throw new RangeError(`Unknown Second Reality module index ${moduleIndex}`);
  if (bytes.length !== expected.byteLength) {
    throw new Error(`${expected.file} has ${bytes.length} bytes; expected ${expected.byteLength}`);
  }
  if (text(bytes, 44, 4) !== 'SCRM') {
    throw new Error(`${expected.file} is not an S3M module`);
  }

  const actual = {
    title: text(bytes, 0, 28),
    orders: u16(bytes, 32, `${expected.file} order count`),
    instruments: u16(bytes, 34, `${expected.file} instrument count`),
    patterns: u16(bytes, 36, `${expected.file} pattern count`),
    speed: bytes[49],
    tempo: bytes[50],
  };
  for (const field of Object.keys(actual)) {
    if (actual[field] !== expected[field]) {
      throw new Error(
        `${expected.file} ${field} is ${JSON.stringify(actual[field])}; `
        + `expected ${JSON.stringify(expected[field])}`,
      );
    }
  }
  if (u16(bytes, 40, `${expected.file} tracker version`) !== 0x1300
      || u16(bytes, 42, `${expected.file} sample format`) !== 2) {
    throw new Error(`${expected.file} has unexpected tracker or sample-format metadata`);
  }
  return expected;
}

export function extractSecondRealityPack(source) {
  const pack = bytesOf(source, 'REALITY.FC');
  if (pack.length !== SECOND_REALITY_PACK_BYTES) {
    throw new Error(`REALITY.FC has ${pack.length} bytes; expected ${SECOND_REALITY_PACK_BYTES}`);
  }
  // MAIN/PACK.C:57-65 appends MUSIC0/1 after eight header words;
  // PACK.C:99-103 patches the two offsets into words 0..3.
  const expectedHeader = [16, 391_328, 0, 0x1b1c0000];
  for (let index = 0; index < expectedHeader.length; index += 1) {
    const value = u32(pack, index * 4, 'REALITY.FC header');
    if (value !== expectedHeader[index]) {
      throw new Error(`REALITY.FC header word ${index} is ${value}; expected ${expectedHeader[index]}`);
    }
  }

  return SECOND_REALITY_TRACKS.map((track, moduleIndex) => {
    const end = track.offset + track.byteLength;
    checkRange(pack, track.offset, track.byteLength, track.file);
    const module = pack.slice(track.offset, end);
    assertRawModule(module, moduleIndex);
    return exactArrayBuffer(module);
  });
}

async function sha256(source) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Web Crypto SHA-256 is required to authenticate the soundtrack');
  }
  const digest = new Uint8Array(await subtle.digest('SHA-256', bytesOf(source)));
  return Array.from(digest, (value) => value.toString(16).padStart(2, '0')).join('');
}

async function assertHash(source, expected, description) {
  const actual = await sha256(source);
  if (actual !== expected) {
    throw new Error(`${description} SHA-256 is ${actual}; expected ${expected}`);
  }
}

// Accept only the release container or its exact embedded modules; normalized
// or re-authored S3Ms must not replace the shipped score.
export async function authenticateSecondRealitySoundtrack(sources) {
  if (!Array.isArray(sources) || (sources.length !== 1 && sources.length !== 2)) {
    throw new Error('Soundtrack sources must contain REALITY.FC or its two exact embedded S3Ms');
  }
  if (sources.length === 1) {
    const modules = extractSecondRealityPack(sources[0]);
    await assertHash(sources[0], SECOND_REALITY_PACK_SHA256, 'REALITY.FC');
    return modules;
  }

  const modules = sources.map((source, moduleIndex) => {
    const bytes = bytesOf(source);
    assertRawModule(bytes, moduleIndex);
    return exactArrayBuffer(bytes);
  });
  await Promise.all(modules.map((module, moduleIndex) => assertHash(
    module,
    SECOND_REALITY_TRACKS[moduleIndex].sha256,
    SECOND_REALITY_TRACKS[moduleIndex].file,
  )));
  return modules;
}

function decodePackedPatterns(bytes, moduleIndex) {
  const track = SECOND_REALITY_TRACKS[moduleIndex];
  const orderCount = u16(bytes, 32, `${track.file} order count`);
  const instrumentCount = u16(bytes, 34, `${track.file} instrument count`);
  const patternCount = u16(bytes, 36, `${track.file} pattern count`);
  const pointerTable = 96 + orderCount + instrumentCount * 2;
  checkRange(bytes, pointerTable, patternCount * 2, `${track.file} pattern pointers`);

  for (let pattern = 0; pattern < patternCount; pattern += 1) {
    const paragraph = u16(bytes, pointerTable + pattern * 2, `${track.file} pattern pointer`);
    if (paragraph === 0) continue;
    const start = paragraph * 16;
    const packedLength = u16(bytes, start, `${track.file} pattern ${pattern} length`);
    if (packedLength < 2) throw new Error(`${track.file} pattern ${pattern} is empty or invalid`);
    // MAIN/STARTEMS.C:348-351 defines packedLength as the two-byte length word
    // plus its following payload.
    const end = start + packedLength;
    checkRange(bytes, start, packedLength, `${track.file} pattern ${pattern}`);

    let cursor = start + 2;
    let row = 0;
    const nextDecodedByte = () => {
      if (cursor >= end) {
        throw new Error(`${track.file} pattern ${pattern} ends before row 64`);
      }
      const relativeOffset = cursor - start;
      const key = ((relativeOffset & 0xff) ^ ((relativeOffset << 2) & 0xff));
      bytes[cursor] ^= key;
      cursor += 1;
      return bytes[cursor - 1];
    };

    while (row < 64) {
      const token = nextDecodedByte();
      if (token === 0) {
        row += 1;
        continue;
      }
      if (token & 0x20) {
        nextDecodedByte();
        nextDecodedByte();
      }
      if (token & 0x40) nextDecodedByte();
      if (token & 0x80) {
        nextDecodedByte();
        nextDecodedByte();
      }
    }
    if (cursor !== end) {
      throw new Error(`${track.file} pattern ${pattern} has ${end - cursor} trailing packed bytes`);
    }
  }
}

// Preserve the complete Gravis/stereo score. MAIN/STARTEMS.C:371 drops `$`-named
// instruments only when MAIN/STARTMUS.C:123-124 selects OUTPUTMONO; OUTPUTGUS
// leaves them enabled. MUSIC0 instruments 15, 16, 17, 19, and 29 use `$` names;
// MUSIC1 has none.
export function prepareSecondRealityModule(source, moduleIndex) {
  const bytes = new Uint8Array(exactArrayBuffer(source));
  assertRawModule(bytes, moduleIndex);
  decodePackedPatterns(bytes, moduleIndex);

  if (moduleIndex === 0) {
    // MAIN/STARTMUS.C patches Skaven's tempo from 125 to 120 before playback;
    // all frame arithmetic uses the patched tempo.
    bytes[SKAVEN_TEMPO_OFFSET] = SKAVEN_PLAYBACK_TEMPO;
  }
  return bytes;
}
