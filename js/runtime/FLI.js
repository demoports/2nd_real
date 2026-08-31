const FLI_MAGIC = 0xaf11;
const FRAME_MAGIC = 0xf1fa;
const COLOR_256 = 4;
const COLOR_64 = 11;
const LC = 12;
const BLACK = 13;
const BRUN = 15;
const COPY = 16;
const PALETTE_BYTES = 256 * 3;
const MAX_INDEXED_PIXELS = 32 * 1024 * 1024;
const MAX_DECODED_BYTES = 64 * 1024 * 1024;

function bytesOf(source) {
  if (source instanceof Uint8Array) return source;
  if (source instanceof ArrayBuffer) return new Uint8Array(source);
  if (ArrayBuffer.isView(source)) {
    return new Uint8Array(source.buffer, source.byteOffset, source.byteLength);
  }
  throw new Error('FLI: expected an ArrayBuffer or typed-array view');
}

function signed(byte) {
  return byte < 128 ? byte : byte - 256;
}

function checkedPixelCount(width, height, frameCount) {
  if (!width || !height) throw new Error(`FLI: invalid dimensions ${width}×${height}`);
  const pixelCount = width * height;
  if (!Number.isSafeInteger(pixelCount) || pixelCount > MAX_INDEXED_PIXELS) {
    throw new Error('FLI: image dimensions are too large');
  }

  // Bound aggregate working storage plus per-frame pixel/palette snapshots.
  const decodedBytes = (frameCount + 1) * (pixelCount + PALETTE_BYTES);
  if (!Number.isSafeInteger(decodedBytes) || decodedBytes > MAX_DECODED_BYTES) {
    throw new Error('FLI: decoded animation is too large');
  }
  return pixelCount;
}

function reader(bytes) {
  const require = (offset, length, label) => {
    if (offset < 0 || length < 0 || offset + length > bytes.length) {
      throw new Error(`FLI: truncated ${label}`);
    }
  };
  return {
    require,
    u16(offset, label = '16-bit value') {
      require(offset, 2, label);
      return bytes[offset] | (bytes[offset + 1] << 8);
    },
    u32(offset, label = '32-bit value') {
      require(offset, 4, label);
      return (bytes[offset] | (bytes[offset + 1] << 8)
        | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
    },
  };
}

function requireChunk(view, offset, length, end, label) {
  view.require(offset, length, label);
  if (offset + length > end) throw new Error(`FLI: ${label} exceeds its chunk`);
}

function requireContainer(view, offset, length, end, label, container) {
  view.require(offset, length, label);
  if (offset + length > end) throw new Error(`FLI: ${label} exceeds ${container}`);
}

function decodePalette(bytes, view, offset, end, palette, sixBit) {
  requireChunk(view, offset, 2, end, 'palette packet count');
  const packets = view.u16(offset, 'palette packet count');
  let cursor = offset + 2;
  let color = 0;
  for (let packet = 0; packet < packets; packet += 1) {
    requireChunk(view, cursor, 2, end, 'palette packet');
    color += bytes[cursor];
    let count = bytes[cursor + 1];
    cursor += 2;
    if (count === 0) count = 256;
    if (color + count > 256) throw new Error('FLI: palette packet exceeds 256 colors');
    requireChunk(view, cursor, count * 3, end, 'palette colors');
    for (let entry = 0; entry < count * 3; entry += 1) {
      const value = bytes[cursor + entry];
      palette[color * 3 + entry] = sixBit ? Math.min(63, value) * 4 : value;
    }
    cursor += count * 3;
    color += count;
  }
}

function decodeBrun(bytes, view, offset, end, pixels, width, height) {
  let cursor = offset;
  for (let y = 0; y < height; y += 1) {
    requireChunk(view, cursor, 1, end, `BRUN row ${y}`);
    // Autodesk marks packet count as unreliable; pixel width terminates the row.
    cursor += 1;
    let x = 0;
    while (x < width) {
      requireChunk(view, cursor, 1, end, `BRUN row ${y} packet`);
      const count = signed(bytes[cursor]);
      cursor += 1;
      if (count >= 0) {
        // A zero-length repeat still consumes its color byte to preserve alignment.
        requireChunk(view, cursor, 1, end, `BRUN row ${y} repeat`);
        if (x + count > width) throw new Error(`FLI: BRUN row ${y} overrun`);
        pixels.fill(bytes[cursor], y * width + x, y * width + x + count);
        cursor += 1;
        x += count;
      } else {
        const literal = -count;
        requireChunk(view, cursor, literal, end, `BRUN row ${y} literal`);
        if (x + literal > width) {
          throw new Error(`FLI: BRUN row ${y} literal overrun`);
        }
        pixels.set(bytes.subarray(cursor, cursor + literal), y * width + x);
        cursor += literal;
        x += literal;
      }
    }
    if (x !== width) throw new Error(`FLI: BRUN row ${y} decoded ${x} of ${width} pixels`);
  }
}

function decodeLc(bytes, view, offset, end, pixels, width, height) {
  requireChunk(view, offset, 4, end, 'LC header');
  const skipLines = view.u16(offset, 'LC skipped lines');
  const lineCount = view.u16(offset + 2, 'LC line count');
  if (skipLines + lineCount > height) throw new Error('FLI: LC lines exceed image height');
  let cursor = offset + 4;
  for (let line = 0; line < lineCount; line += 1) {
    const y = skipLines + line;
    requireChunk(view, cursor, 1, end, `LC row ${y}`);
    const packets = bytes[cursor];
    cursor += 1;
    let x = 0;
    for (let packet = 0; packet < packets; packet += 1) {
      requireChunk(view, cursor, 2, end, `LC row ${y} packet`);
      x += bytes[cursor];
      const count = signed(bytes[cursor + 1]);
      cursor += 2;
      if (x > width) throw new Error(`FLI: LC row ${y} skip overrun`);
      if (count >= 0) {
        requireChunk(view, cursor, count, end, `LC row ${y} literal`);
        if (x + count > width) {
          throw new Error(`FLI: LC row ${y} literal overrun`);
        }
        pixels.set(bytes.subarray(cursor, cursor + count), y * width + x);
        cursor += count;
        x += count;
      } else {
        const repeat = -count;
        requireChunk(view, cursor, 1, end, `LC row ${y} repeat`);
        if (x + repeat > width) throw new Error(`FLI: LC row ${y} repeat overrun`);
        pixels.fill(bytes[cursor], y * width + x, y * width + x + repeat);
        cursor += 1;
        x += repeat;
      }
    }
  }
}

/** Decode independent indexed .FLI display frames, excluding a trailing loop delta. */
export function decodeFLI(source) {
  const bytes = bytesOf(source);
  const view = reader(bytes);
  view.require(0, 128, 'header');
  const declaredSize = view.u32(0, 'file size');
  if (declaredSize < 128) throw new Error('FLI: invalid file size');
  if (declaredSize > bytes.length) throw new Error('FLI: truncated file');
  if (view.u16(4, 'magic') !== FLI_MAGIC) throw new Error('FLI: unsupported file magic');
  const frameCount = view.u16(6, 'frame count');
  const width = view.u16(8, 'width');
  const height = view.u16(10, 'height');
  const depth = view.u16(12, 'depth');
  const speed = view.u16(16, 'speed');
  if (depth !== 8) throw new Error('FLI: only 8-bit indexed animations are supported');
  if (!frameCount) throw new Error('FLI: animation has no display frames');
  if (!speed) throw new Error('FLI: invalid zero frame speed');
  const pixelCount = checkedPixelCount(width, height, frameCount);

  const pixels = new Uint8Array(pixelCount);
  const palette = new Uint8Array(PALETTE_BYTES);
  const frames = [];
  let frameOffset = 128;
  for (let frameIndex = 0; frameIndex < frameCount; frameIndex += 1) {
    requireContainer(
      view, frameOffset, 16, declaredSize, `frame ${frameIndex} header`, 'the declared file',
    );
    const frameSize = view.u32(frameOffset, `frame ${frameIndex} size`);
    const frameEnd = frameOffset + frameSize;
    if (frameSize < 16 || frameEnd > declaredSize) throw new Error(`FLI: invalid frame ${frameIndex} size`);
    if (view.u16(frameOffset + 4, `frame ${frameIndex} magic`) !== FRAME_MAGIC) {
      throw new Error(`FLI: invalid frame ${frameIndex} magic`);
    }
    const chunkCount = view.u16(frameOffset + 6, `frame ${frameIndex} chunks`);
    let chunkOffset = frameOffset + 16;
    for (let chunkIndex = 0; chunkIndex < chunkCount; chunkIndex += 1) {
      requireContainer(
        view, chunkOffset, 6, frameEnd,
        `frame ${frameIndex} chunk ${chunkIndex}`, 'its frame',
      );
      const chunkSize = view.u32(chunkOffset, 'chunk size');
      const type = view.u16(chunkOffset + 4, 'chunk type');
      const chunkEnd = chunkOffset + chunkSize;
      if (chunkSize < 6 || chunkEnd > frameEnd) throw new Error('FLI: invalid chunk size');
      const data = chunkOffset + 6;
      if (type === COLOR_64 || type === COLOR_256) {
        decodePalette(bytes, view, data, chunkEnd, palette, type === COLOR_64);
      } else if (type === LC) {
        decodeLc(bytes, view, data, chunkEnd, pixels, width, height);
      } else if (type === BLACK) {
        pixels.fill(0);
      } else if (type === BRUN) {
        decodeBrun(bytes, view, data, chunkEnd, pixels, width, height);
      } else if (type === COPY) {
        requireChunk(view, data, pixels.length, chunkEnd, 'COPY frame');
        pixels.set(bytes.subarray(data, data + pixels.length));
      }
      chunkOffset = chunkEnd;
    }
    if (chunkOffset !== frameEnd) {
      throw new Error(`FLI: frame ${frameIndex} has bytes outside its declared chunks`);
    }
    frames.push(Object.freeze({
      pixels: pixels.slice(),
      palette: palette.slice(),
      delay: speed / 70,
    }));
    frameOffset = frameEnd;
  }

  if (declaredSize < bytes.length) throw new Error('FLI: bytes outside declared file size');

  return Object.freeze({
    width,
    height,
    frameCount: frames.length,
    speedTicks: speed,
    frameDuration: speed / 70,
    speed,
    frameRate: 70 / speed,
    duration: frameCount * speed / 70,
    frames: Object.freeze(frames),
  });
}
