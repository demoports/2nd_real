// Generated from original VGA scanout starts, split resets and card uploads.
// Source memory addresses and frame clocks only; no captured image pixels.
export const CREDITS_NORMAL_486_PROVENANCE = Object.freeze(PROVENANCE_PLACEHOLDER);
const DATA = 'PACKED_PLACEHOLDER';
let decoded;
function decode() {
  const bytes = Uint8Array.from(atob(DATA), c => c.charCodeAt(0)); let offset = 0;
  const integer = () => { let value = 0, scale = 1, byte;
    do { byte = bytes[offset++]; value += (byte & 127) * scale; scale *= 128; } while (byte & 128);
    return value;
  };
  const frames = []; let cycle = 0;
  for (let count = integer(); count > 0; count--) {
    cycle += integer(); const card = integer() - 1, height = integer() ? 400 : 200;
    const address = integer(), pitch = integer(), resets = Array.from({ length: integer() }, integer);
    frames.push({ index: frames.length, cycle, card, height, address, pitch, resets });
  }
  if (offset !== bytes.length || frames.length !== CREDITS_NORMAL_486_PROVENANCE.frames) throw new Error('Malformed credits source schedule');
  return frames;
}

export function creditsNormal486StateAt(processLocalMs) {
  if (!Number.isFinite(processLocalMs) || processLocalMs < 0) throw new RangeError('Invalid CREDITS process time');
  decoded ??= decode(); const cycle = processLocalMs * 12019 + 1e-5;
  let low = 0, high = decoded.length;
  while (low < high) { const middle = (low + high) >>> 1;
    if (decoded[middle].cycle <= cycle) low = middle + 1; else high = middle;
  }
  return decoded[Math.max(0, low - 1)];
}
