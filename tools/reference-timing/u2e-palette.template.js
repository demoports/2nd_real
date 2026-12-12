// Generated from original U2E DAC writes and actual already-sampled row counts.
// Palette events preserve complete RGB commits during scanout, without image fitting.
export const U2E_NORMAL_486_PALETTE_PROVENANCE = Object.freeze(__PROVENANCE__);
const PACKED = '__PACKED__';
let decoded;
const EMPTY = Object.freeze([]);
function decode() {
  const bytes = Uint8Array.from(atob(PACKED), character => character.charCodeAt(0));
  let offset = 0, startCycle = 0;
  const integer = () => {
    let value = 0, scale = 1, byte;
    do {
      if (offset >= bytes.length) throw new Error('Truncated U2E DAC timing');
      byte = bytes[offset++]; value += (byte & 127) * scale; scale *= 128;
    } while (byte & 128);
    return value;
  };
  const frames = [];
  while (offset < bytes.length) {
    startCycle += integer();
    const endCycle = startCycle + integer();
    const count = integer();
    const events = [];
    for (let entry = 0; entry < count; entry++) {
      const row = integer(), startIndex = integer(), colors = integer();
      const rgb = Object.freeze([integer(), integer(), integer()]);
      for (let index = startIndex; index < startIndex + colors; index++) {
        events.push(Object.freeze({ pixelOffset: row * 320, index, component: 2, value: rgb[2], committedRgb: rgb }));
      }
    }
    frames.push(Object.freeze({ startCycle, endCycle, events: Object.freeze(events) }));
  }
  return Object.freeze(frames);
}
export function u2eNormal486PaletteEventsAt(processLocalMs) {
  decoded ??= decode();
  const cycle = processLocalMs * 12019 + 0.00001;
  let low = 0, high = decoded.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (decoded[middle].startCycle <= cycle) low = middle + 1;
    else high = middle;
  }
  const frame = decoded[low - 1];
  return frame && cycle < frame.endCycle ? frame.events : EMPTY;
}
