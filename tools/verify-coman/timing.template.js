// Generated from released source controls, hidden-page copy completion and VGA
// scanout clocks. Contains source rise values and page identities, no pixels.
export const COMAN_NORMAL_486_PROVENANCE = Object.freeze(PROVENANCE_PLACEHOLDER);
const DATA = 'PACKED_PLACEHOLDER';
let decoded;
function decode() {
  const bytes = Uint8Array.from(atob(DATA), c => c.charCodeAt(0)); let cursor = 0;
  const integer = () => { let value = 0, scale = 1, byte;
    do { byte = bytes[cursor++]; value += (byte & 127) * scale; scale *= 128; } while (byte & 128);
    return value;
  };
  const rises = Array.from({ length: integer() }, integer), frames = []; let cycle = 0;
  for (let count = integer(); count > 0; count--) {
    cycle += integer(); frames.push({ cycle, geometryFrame: integer() - 1 });
  }
  if (cursor !== bytes.length || frames.length !== COMAN_NORMAL_486_PROVENANCE.frames) throw new Error('Malformed COMAN source profile');
  return { rises, frames };
}

export function comanNormal486StateAt(processLocalMs) {
  if (!Number.isFinite(processLocalMs) || processLocalMs < 0) throw new RangeError('Invalid COMAN process time');
  decoded ??= decode(); const cycle = processLocalMs * 12019 + 1e-5;
  let low = 0, high = decoded.frames.length;
  while (low < high) { const middle = (low + high) >>> 1;
    if (decoded.frames[middle].cycle <= cycle) low = middle + 1; else high = middle;
  }
  return decoded.frames[Math.max(0, low - 1)];
}

export function comanNormal486RiseAt(geometryFrame) {
  decoded ??= decode();
  if (!Number.isSafeInteger(geometryFrame) || geometryFrame < 0 || geometryFrame >= decoded.rises.length) throw new RangeError('Invalid COMAN geometry frame');
  return decoded.rises[geometryFrame];
}
