// Indexed-image loaders for Second Reality assets. Returned palettes contain
// 256 RGB triplets; packed six-bit DAC values expand with source-authored << 2.

import { decodeFLI } from './FLI.js';

export { decodeFLI };

const RGB_PALETTE_BYTES = 256 * 3;
const IFF_HEADER_BYTES = 12;
const FC_HEADER_BYTES = 16;
// Bound dimensions before allocation; released images are at most 128,000 pixels.
const MAX_INDEXED_PIXELS = 32 * 1024 * 1024;
const SINGLETON_IFF_CHUNKS = new Set(['BMHD', 'BODY', 'CMAP']);

function fail(message) {
  throw new Error(`Indexed image: ${message}`);
}

// Return null so callers can add format-specific context to type errors.
export function asBytes(source) {
  if (source instanceof Uint8Array) return source;
  if (source instanceof ArrayBuffer) return new Uint8Array(source);
  if (ArrayBuffer.isView(source)) {
    return new Uint8Array(source.buffer, source.byteOffset, source.byteLength);
  }
  return null;
}

function bytesOf(source) {
  return asBytes(source) ?? fail('expected an ArrayBuffer or typed-array view');
}

function text(bytes, offset, length) {
  if (offset < 0 || length < 0 || offset + length > bytes.length) {
    fail('truncated text field');
  }
  let result = '';
  for (let index = offset; index < offset + length; index += 1) {
    result += String.fromCharCode(bytes[index]);
  }
  return result;
}

function checkRange(bytes, offset, length, description) {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length)
      || offset < 0 || length < 0 || offset + length > bytes.length) {
    fail(`truncated ${description}`);
  }
}

function checkedPixelCount(width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height)
      || width <= 0 || height <= 0) {
    fail(`invalid dimensions ${width}×${height}`);
  }
  const count = width * height;
  if (!Number.isSafeInteger(count) || count > MAX_INDEXED_PIXELS) {
    fail('image dimensions are too large');
  }
  return count;
}

function readU16BE(bytes, offset, description = '16-bit field') {
  checkRange(bytes, offset, 2, description);
  return (bytes[offset] << 8) | bytes[offset + 1];
}

function readU16LE(bytes, offset, description = '16-bit field') {
  checkRange(bytes, offset, 2, description);
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readU32BE(bytes, offset, description = '32-bit field') {
  checkRange(bytes, offset, 4, description);
  return ((bytes[offset] * 0x1000000)
    + (bytes[offset + 1] << 16)
    + (bytes[offset + 2] << 8)
    + bytes[offset + 3]);
}

function emptyPalette() {
  return new Uint8Array(RGB_PALETTE_BYTES);
}

function copyPalette(palette) {
  if (palette === undefined || palette === null) return emptyPalette();
  const source = bytesOf(palette);
  if (source.length !== RGB_PALETTE_BYTES) {
    fail(`palette must contain ${RGB_PALETTE_BYTES} bytes`);
  }
  return new Uint8Array(source);
}

// Future Crew packed palettes use six-bit DAC values expanded as value << 2.
function expandVgaPalette(source, colorCount) {
  const palette = emptyPalette();
  for (let index = 0; index < colorCount * 3; index += 1) {
    palette[index] = Math.min(source[index], 63) << 2;
  }
  return palette;
}

function decodeByteRun1(bytes, cursor, outputLength, limit, description) {
  const output = new Uint8Array(outputLength);
  let written = 0;

  while (written < outputLength) {
    if (cursor.offset >= limit) fail(`truncated ByteRun1 ${description}`);
    const controlByte = bytes[cursor.offset];
    cursor.offset += 1;
    const control = controlByte < 128 ? controlByte : controlByte - 256;

    if (control >= 0) {
      const count = control + 1;
      if (written + count > outputLength) {
        fail(`ByteRun1 literal overruns ${description}`);
      }
      checkRange(bytes, cursor.offset, count, `ByteRun1 literal in ${description}`);
      if (cursor.offset + count > limit) fail(`truncated ByteRun1 ${description}`);
      output.set(bytes.subarray(cursor.offset, cursor.offset + count), written);
      cursor.offset += count;
      written += count;
    } else if (control !== -128) {
      const count = 1 - control;
      if (written + count > outputLength) {
        fail(`ByteRun1 repeat overruns ${description}`);
      }
      if (cursor.offset >= limit) fail(`truncated ByteRun1 repeat in ${description}`);
      output.fill(bytes[cursor.offset], written, written + count);
      cursor.offset += 1;
      written += count;
    }
    // -128 is the ByteRun1 no-op marker.
  }

  return output;
}

function decodeIFFRow(bytes, cursor, length, compression, limit, description) {
  if (compression === 1) {
    return decodeByteRun1(bytes, cursor, length, limit, description);
  }
  if (compression !== 0) fail(`unsupported IFF compression ${compression}`);
  checkRange(bytes, cursor.offset, length, description);
  if (cursor.offset + length > limit) fail(`truncated ${description}`);
  const row = bytes.slice(cursor.offset, cursor.offset + length);
  cursor.offset += length;
  return row;
}

function iffChunks(bytes) {
  if (bytes.length < IFF_HEADER_BYTES || text(bytes, 0, 4) !== 'FORM') {
    fail('not an IFF FORM');
  }

  const formLength = readU32BE(bytes, 4, 'FORM length');
  const formEnd = 8 + formLength;
  if (formEnd > bytes.length) fail('truncated IFF FORM');
  if (formLength < 4) fail('invalid IFF FORM length');

  const chunks = new Map();
  let offset = IFF_HEADER_BYTES;
  while (offset < formEnd) {
    if (offset + 8 > formEnd) fail('truncated IFF chunk header');
    const id = text(bytes, offset, 4);
    const length = readU32BE(bytes, offset + 4, `${id} length`);
    const dataOffset = offset + 8;
    if (dataOffset + length > formEnd) fail(`truncated IFF ${id} chunk`);
    if (chunks.has(id) && SINGLETON_IFF_CHUNKS.has(id)) {
      fail(`duplicate IFF ${id} chunk`);
    }
    if (!chunks.has(id)) chunks.set(id, { offset: dataOffset, length });
    offset = dataOffset + length + (length & 1);
  }
  if (offset !== formEnd) fail('invalid IFF chunk padding');
  if (formEnd !== bytes.length) fail('bytes outside IFF FORM');

  return { formType: text(bytes, 8, 4), chunks };
}

/** Decode a standard indexed IFF ILBM or PBM image. */
export function decodeLBM(source) {
  const bytes = bytesOf(source);
  const { formType, chunks } = iffChunks(bytes);
  if (formType !== 'ILBM' && formType !== 'PBM ') {
    fail(`unsupported IFF form type ${JSON.stringify(formType)}`);
  }

  const bmhd = chunks.get('BMHD');
  const body = chunks.get('BODY');
  if (!bmhd || bmhd.length < 20) fail('missing or truncated BMHD chunk');
  if (!body) fail('missing BODY chunk');

  const width = readU16BE(bytes, bmhd.offset, 'BMHD width');
  const height = readU16BE(bytes, bmhd.offset + 2, 'BMHD height');
  const pixelCount = checkedPixelCount(width, height);
  const planeCount = bytes[bmhd.offset + 8];
  const masking = bytes[bmhd.offset + 9];
  const compression = bytes[bmhd.offset + 10];
  const transparentColor = readU16BE(bytes, bmhd.offset + 12, 'transparent color');

  if (planeCount < 1 || planeCount > 8) {
    fail(`unsupported indexed plane count ${planeCount}`);
  }
  if (masking > 2) fail(`unsupported IFF masking mode ${masking}`);

  const palette = emptyPalette();
  const cmap = chunks.get('CMAP');
  if (cmap) {
    let colorBytes = cmap.length;
    // Some Deluxe Paint files count one padding byte after an odd CMAP payload.
    if (colorBytes % 3 === 1 && (colorBytes & 1) === 0) colorBytes -= 1;
    if (colorBytes % 3 !== 0 || colorBytes > palette.length) {
      fail(`invalid CMAP length ${cmap.length}`);
    }
    palette.set(bytes.subarray(cmap.offset, cmap.offset + colorBytes));
  }

  const pixels = new Uint8Array(pixelCount);
  let mask;
  if (masking === 1 || masking === 2) mask = new Uint8Array(pixelCount);

  const cursor = { offset: body.offset };
  const bodyEnd = body.offset + body.length;
  if (formType === 'PBM ') {
    const storedWidth = width + (width & 1);
    const maskRowBytes = ((width + 15) >> 4) * 2;
    for (let y = 0; y < height; y += 1) {
      const row = decodeIFFRow(
        bytes, cursor, storedWidth, compression, bodyEnd, `PBM row ${y}`,
      );
      pixels.set(row.subarray(0, width), y * width);
      if (masking === 1) {
        const maskRow = decodeIFFRow(
          bytes, cursor, maskRowBytes, compression, bodyEnd, `PBM row ${y} mask`,
        );
        for (let x = 0; x < width; x += 1) {
          mask[y * width + x] = maskRow[x >> 3] & (0x80 >> (x & 7)) ? 255 : 0;
        }
      }
    }
  } else {
    const rowBytes = ((width + 15) >> 4) * 2;
    const planes = Array.from({ length: planeCount });
    for (let y = 0; y < height; y += 1) {
      for (let plane = 0; plane < planeCount; plane += 1) {
        planes[plane] = decodeIFFRow(
          bytes, cursor, rowBytes, compression, bodyEnd, `ILBM row ${y} plane ${plane}`,
        );
      }
      const maskPlane = masking === 1
        ? decodeIFFRow(bytes, cursor, rowBytes, compression, bodyEnd, `ILBM row ${y} mask`)
        : null;

      const rowOffset = y * width;
      for (let x = 0; x < width; x += 1) {
        const byteOffset = x >> 3;
        const bit = 0x80 >> (x & 7);
        let color = 0;
        for (let plane = 0; plane < planeCount; plane += 1) {
          if (planes[plane][byteOffset] & bit) color |= 1 << plane;
        }
        pixels[rowOffset + x] = color;
        if (maskPlane) mask[rowOffset + x] = maskPlane[byteOffset] & bit ? 255 : 0;
      }
    }
  }

  const trailingBodyBytes = bodyEnd - cursor.offset;
  // Accept the Deluxe Paint convention that counts one alignment byte inside BODY.
  const hasInternalWordPadding = trailingBodyBytes === 1 && (cursor.offset & 1) === 1;
  if (trailingBodyBytes !== 0 && !hasInternalWordPadding) {
    fail('IFF BODY has trailing encoded data');
  }

  if (masking === 2) {
    for (let index = 0; index < pixels.length; index += 1) {
      mask[index] = pixels[index] === transparentColor ? 0 : 255;
    }
  }

  const result = { width, height, pixels, palette };
  if (mask) result.mask = mask;
  return result;
}

// Decode LBM2U/LBM2P FCFC (raw) and FCFD (row-packed) images. TECHNO and
// DDSTARS use distinct linked layouts with specialized unpackers.
export function decodeFCImage(source) {
  const bytes = bytesOf(source);
  checkRange(bytes, 0, FC_HEADER_BYTES, 'Future Crew image header');
  const magic = readU16LE(bytes, 0, 'Future Crew image magic');
  if (magic !== 0xfcfc && magic !== 0xfcfd) {
    fail(`unsupported Future Crew image magic 0x${magic.toString(16)}`);
  }

  const width = readU16LE(bytes, 2, 'Future Crew image width');
  const height = readU16LE(bytes, 4, 'Future Crew image height');
  const pixelCount = checkedPixelCount(width, height);
  const colorCount = readU16LE(bytes, 6, 'Future Crew color count');
  const dataOffset = readU16LE(bytes, 8, 'Future Crew data paragraph') * 16;
  if (colorCount < 1 || colorCount > 256) fail(`invalid color count ${colorCount}`);
  checkRange(bytes, FC_HEADER_BYTES, colorCount * 3, 'Future Crew palette');
  if (dataOffset < FC_HEADER_BYTES + colorCount * 3) fail('image data overlaps its palette');
  if (dataOffset > bytes.length) fail('image data offset is outside the file');

  const palette = expandVgaPalette(
    bytes.subarray(FC_HEADER_BYTES, FC_HEADER_BYTES + colorCount * 3), colorCount,
  );
  const pixels = new Uint8Array(pixelCount);

  if (magic === 0xfcfc) {
    checkRange(bytes, dataOffset, pixelCount, 'FCFC pixel data');
    if (dataOffset + pixelCount !== bytes.length) fail('bytes after FCFC pixel data');
    pixels.set(bytes.subarray(dataOffset, dataOffset + pixelCount));
    return { width, height, pixels, palette };
  }

  let offset = dataOffset;
  for (let y = 0; y < height; y += 1) {
    const rowLength = readU16LE(bytes, offset, `FCFD row ${y} length`);
    offset += 2;
    checkRange(bytes, offset, rowLength, `FCFD row ${y}`);
    const rowEnd = offset + rowLength;
    let x = 0;
    while (offset < rowEnd) {
      const token = bytes[offset];
      offset += 1;
      if (token & 0x80) {
        const count = token & 0x7f;
        if (count === 0) fail(`invalid zero-length repeat in FCFD row ${y}`);
        if (offset >= rowEnd) fail(`truncated repeat in FCFD row ${y}`);
        if (x + count > width) fail(`repeat overruns FCFD row ${y}`);
        pixels.fill(bytes[offset], y * width + x, y * width + x + count);
        offset += 1;
        x += count;
      } else {
        if (x >= width) fail(`literal overruns FCFD row ${y}`);
        pixels[y * width + x] = token;
        x += 1;
      }
    }
    if (x !== width) fail(`FCFD row ${y} decoded to ${x} pixels, expected ${width}`);
  }
  if (offset !== bytes.length) fail('bytes after FCFD row data');

  return { width, height, pixels, palette };
}

// Decode Future Crew UH (pixels only) or Uh (palette plus pixels) files.
export function decodeUH(source, options = {}) {
  const bytes = bytesOf(source);
  checkRange(bytes, 0, FC_HEADER_BYTES, 'UH header');
  const magic = readU16LE(bytes, 0, 'UH magic');
  if (magic !== 0x4855 && magic !== 0x6855) {
    fail(`unsupported UH magic 0x${magic.toString(16)}`);
  }

  const width = readU16LE(bytes, 4, 'UH width');
  const height = readU16LE(bytes, 6, 'UH height');
  const pixelCount = checkedPixelCount(width, height);
  let dataOffset = FC_HEADER_BYTES;
  let palette;

  if (magic === 0x6855) {
    dataOffset = readU16LE(bytes, 2, 'Uh data paragraph') * 16;
    checkRange(bytes, FC_HEADER_BYTES, RGB_PALETTE_BYTES, 'Uh palette');
    if (dataOffset < FC_HEADER_BYTES + RGB_PALETTE_BYTES) {
      fail('Uh image data overlaps its palette');
    }
    palette = expandVgaPalette(
      bytes.subarray(FC_HEADER_BYTES, FC_HEADER_BYTES + RGB_PALETTE_BYTES), 256,
    );
  } else {
    palette = copyPalette(options.palette);
  }

  checkRange(bytes, dataOffset, pixelCount, 'UH pixel data');
  if (dataOffset + pixelCount !== bytes.length) fail('bytes after UH pixel data');
  const pixels = new Uint8Array(bytes.subarray(dataOffset, dataOffset + pixelCount));
  return { width, height, pixels, palette };
}

/** Detect and decode any indexed format supported by this module. */
export function decodeIndexedAsset(source, options = {}) {
  const bytes = bytesOf(source);
  if (bytes.length >= 4 && text(bytes, 0, 4) === 'FORM') return decodeLBM(bytes);
  if (bytes.length >= 2) {
    const magic = readU16LE(bytes, 0);
    if (magic === 0xfcfc || magic === 0xfcfd) return decodeFCImage(bytes);
    if (magic === 0x4855 || magic === 0x6855) return decodeUH(bytes, options);
  }
  fail('unrecognized indexed-image format');
}

/** Fetch a resource as an ArrayBuffer with useful HTTP error reporting. */
export async function fetchArrayBuffer(resource, options = {}) {
  const { fetch: fetchImplementation = globalThis.fetch, ...requestInit } = options;
  if (typeof fetchImplementation !== 'function') fail('Fetch API is unavailable');
  const response = await fetchImplementation(resource, requestInit);
  if (!response || typeof response.arrayBuffer !== 'function') {
    fail('fetch did not return a Response-like object');
  }
  if ('ok' in response && !response.ok) {
    const status = response.status ? ` ${response.status}` : '';
    const statusText = response.statusText ? ` ${response.statusText}` : '';
    fail(`failed to fetch ${String(resource)}:${status}${statusText}`);
  }
  return response.arrayBuffer();
}

/** Fetch and decode an indexed image. */
export async function loadIndexedAsset(resource, options = {}) {
  const { palette, ...fetchOptions } = options;
  const buffer = await fetchArrayBuffer(resource, fetchOptions);
  return decodeIndexedAsset(buffer, { palette });
}

/** Fetch and decode an Autodesk Animator FLI animation. */
export async function loadFLI(resource, options = {}) {
  return decodeFLI(await fetchArrayBuffer(resource, options));
}
