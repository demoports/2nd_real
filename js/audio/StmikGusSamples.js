// Source sample preparation: MAIN/STARTEMS.C checkins/xloadins/loads3mems;
// released STMIK.300 48AB/48BE, 71D8/71EE/723C. Playback uses global GUS RAM.
// No captured sample/PCM bytes are imported by this module.
import { GF1_RAM_BYTES } from './GravisUltrasound.js';

export const STMIK_GUS_UNKNOWN_BYTE_POLICY = Object.freeze({
  id: 'uninitialized-heap-signed-zero',
  unsignedFill: 128,
  signedFill: 0,
  // Verified for the two Second Reality modules: unknown bytes are outside
  // normal/offset reads; the seven partial-address states reaching them mute.
  evidence: 'verification/native-stmik-gus-address-transients.json',
});
export const STMIK_GUS_RUNTIME_HEADER_OFFSETS = Object.freeze([14, 15]);

function bytesOf(source) {
  if (source instanceof Uint8Array) return source;
  if (source instanceof ArrayBuffer) return new Uint8Array(source);
  throw new TypeError('STMIK samples require an S3M Uint8Array or ArrayBuffer');
}
function range(bytes, offset, length, label) {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length)
    || offset < 0 || length < 0 || offset + length > bytes.length) {
    throw new RangeError(`Truncated S3M ${label}`);
  }
}
function u16(bytes, offset) { return bytes[offset] | (bytes[offset + 1] << 8); }
function u32(bytes, offset) {
  return bytes[offset] + bytes[offset + 1] * 256
    + bytes[offset + 2] * 65536 + bytes[offset + 3] * 16777216;
}
function put16(bytes, offset, value) { bytes[offset] = value; bytes[offset + 1] = value >>> 8; }
function put32(bytes, offset, value) { put16(bytes, offset, value); put16(bytes, offset + 2, value >>> 16); }
function text(bytes, start, length) {
  let value = '';
  for (let i = start; i < start + length && bytes[i]; i++) value += String.fromCharCode(bytes[i]);
  return value;
}
function unknownRanges(mask, address) {
  const result = [];
  for (let i = 0; i < mask.length;) {
    if (mask[i]) { i++; continue; }
    const start = i;
    while (i < mask.length && !mask[i]) i++;
    result.push({ offset: start, length: i - start, address: address + start });
  }
  return result;
}

/** Prepare uploads without touching hardware RAM or mutating the S3M.
 * Accepts raw or pattern-decoded unsigned mono8 S3M data. The byte policy is
 * explicit; knownMask marks source-derived bytes and excludes heap fill.
 */
export function prepareStmikGusSamples(source) {
  const module = bytesOf(source);
  range(module, 0, 96, 'header');
  if (text(module, 44, 4) !== 'SCRM' || u16(module, 42) !== 2) {
    throw new TypeError('STMIK sample loading requires unsigned S3M format2');
  }
  const count = u16(module, 34), table = 96 + u16(module, 32);
  range(module, table, count * 2, 'instrument pointers');
  const instruments = Array(count + 1).fill(null), uploads = [];
  let cursor = 1, knownBytes = 0, unknownBytes = 0;
  for (let index = 0; index < count; index++) {
    const offset = u16(module, table + index * 2) * 16;
    range(module, offset, 80, `instrument${index + 1}`);
    const rawHeader = new Uint8Array(module.subarray(offset, offset + 80)), header = rawHeader.slice();
    const metadata = {
      instrument: index + 1, type: header[0], name: text(header, 48, 28),
      rawHeader, header, runtimeHeaderOffsets: STMIK_GUS_RUNTIME_HEADER_OFFSETS,
      rawVolume: header[28], rawC2Speed: u32(header, 32),
      rawLength: u32(header, 16), rawLoopStart: u32(header, 20), rawLoopEnd: u32(header, 24),
      rawMemoryParagraph: u16(header, 14) + header[13] * 65536,
      upload: null,
    };
    instruments[index + 1] = metadata;
    // loads3mems checks the LOW paragraph word, even if the high byte is set.
    if (header[0] !== 1 || !u16(header, 14)) continue;
    if (header[30] !== 0 || (header[31] & 6)) {
      throw new RangeError('STMIK sample loader supports unpacked mono8 samples only');
    }
    if (metadata.rawLength > 65535 || metadata.rawLoopStart > 0x7fffffff
      || metadata.rawLoopEnd > 0x7fffffff || metadata.rawC2Speed > 0x7fffffff) {
      throw new RangeError('Unsupported oversized or negative STMIK sample metadata');
    }
    const length = Math.min(metadata.rawLength, 64000);
    const start = Math.min(metadata.rawLoopStart, length);
    const end = Math.min(metadata.rawLoopEnd, length);
    let loop = !!(header[31] & 1) && metadata.rawLoopEnd > metadata.rawLoopStart;
    const size = Math.max(length, 512) + 64;
    const sampleOffset = metadata.rawMemoryParagraph * 16;
    range(module, sampleOffset, metadata.rawLength, `sample${index + 1}`);
    // xloadins allocates rawLength+512 and reads only rawLength bytes. A very
    // short upload can overread that allocation; those bytes stay unknown too.
    const prepared = new Uint8Array(Math.max(metadata.rawLength + 512, size));
    prepared.fill(STMIK_GUS_UNKNOWN_BYTE_POLICY.unsignedFill);
    const known = new Uint8Array(prepared.length);
    prepared.set(module.subarray(sampleOffset, sampleOffset + metadata.rawLength));
    known.fill(1, 0, metadata.rawLength);
    const copy = (destination, sourceIndex) => {
      prepared[destination] = prepared[sourceIndex]; known[destination] = known[sourceIndex];
    };
    header.set([83, 67, 82, 83], 76); // SCRS
    if (length === 0) {
      loop = false; header[31] &= 254; // checkins returns before any padding.
    } else {
      // The loader's char volume is signed; negative bytes reach the tracker
      // unchanged and are clamped there, not silently converted here.
      if (header[28] <= 127 && header[28] > 64) header[28] = 64;
      put32(header, 32, Math.min(metadata.rawC2Speed, 65535));
      put32(header, 16, length); put32(header, 20, start); put32(header, 24, end);
      if (!loop) header[31] &= 254;
      const previousContinuation = u16(header, 42);
      for (let i = previousContinuation; previousContinuation && i < length; i++) copy(i, i + 512);
      if (loop) {
        if (end <= start) throw new RangeError('Degenerate STMIK loop after source length clamp');
        for (let i = length - 1; i >= end; i--) copy(i + 512, i);
        // This MUST be a forward copy. For a short loop later iterations read
        // bytes written by earlier ones; typed-array slice/set changes it.
        for (let i = 0; i < 512; i++) copy(end + i, start + i);
        put16(header, 42, end);
      } else {
        prepared.fill(128, length, length + 512); known.fill(1, length, length + 512);
        put16(header, 42, 0);
      }
    }
    const block = cursor, address = block * 32;
    cursor += Math.ceil(size / 32);
    if (address + size > GF1_RAM_BYTES || cursor > 65535) throw new RangeError('STMIK samples exceed GUS RAM');
    put16(header, 40, block);
    let playbackEnd = length + 32;
    if (loop) {
      playbackEnd = end;
      if (end <= 500) {
        // Released48B0 is a do/while, including when END is exactly500.
        do { playbackEnd += end - start; } while (playbackEnd < 500);
        playbackEnd -= end - start;
      }
    }
    const bytes = new Uint8Array(size), knownMask = known.slice(0, size);
    for (let i = 0; i < size; i++) bytes[i] = prepared[i] ^ 128;
    const unknown = unknownRanges(knownMask, address);
    const unknownNormalReadRanges = unknown.filter(r => r.offset <= playbackEnd + 1);
    if (unknownNormalReadRanges.length) {
      throw new RangeError('Uninitialized sample bytes reach the normal GF1 read range');
    }
    const upload = { instrument: index + 1, block, address, byteLength: size, bytes, knownMask,
      unknownRanges: unknown, unknownNormalReadRanges };
    const unknownCount = unknown.reduce((total, r) => total + r.length, 0);
    knownBytes += size - unknownCount; unknownBytes += unknownCount;
    Object.assign(metadata, { length, loopStart: start, loopEnd: end, loop,
      volume: header[28], c2Speed: u16(header, 32),
      sampleBase: block, sampleEnd: playbackEnd, sampleLoop: loop ? start : 0xffff,
      playbackEnd, upload });
    uploads.push(upload);
  }
  return { instruments, uploads, nextBlock: cursor, knownBytes, unknownBytes,
    unknownBytePolicy: STMIK_GUS_UNKNOWN_BYTE_POLICY };
}

/** Upload only declared ranges; allocator reset is not a RAM clear. */
export function uploadStmikGusSamples(gf1, prepared) {
  if (!gf1 || typeof gf1.loadRAM !== 'function' || !Array.isArray(prepared?.uploads)) {
    throw new TypeError('STMIK upload requires a GF1 RAM target and prepared samples');
  }
  // Check all destinations before the first mutation.
  for (const upload of prepared.uploads) {
    if (!(upload.bytes instanceof Uint8Array) || !Number.isSafeInteger(upload.address)
      || upload.address < 0 || upload.address + upload.bytes.length > GF1_RAM_BYTES) {
      throw new RangeError('Invalid prepared GUS upload range');
    }
  }
  for (const upload of prepared.uploads) gf1.loadRAM(upload.address, upload.bytes);
  return { uploadedBytes: prepared.uploads.reduce((n, upload) => n + upload.bytes.length, 0),
    unknownFilledBytes: prepared.unknownBytes };
}
