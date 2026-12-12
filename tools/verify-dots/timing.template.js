// Generated from independently observed guest instructions, DAC writes, and
// VGA row clocks. Healthy START3 is the selected reference for the 486 profile.
export const DOTS_HEALTHY_486_PROVENANCE = Object.freeze(PROVENANCE_PLACEHOLDER);
const DATA = 'PACKED_PLACEHOLDER';
let decoded;

function decode() {
  const bytes = Uint8Array.from(atob(DATA), c => c.charCodeAt(0));
  const view = new DataView(bytes.buffer); let offset = 0;
  const integer = () => { let value = 0, scale = 1, byte; do { byte = bytes[offset++]; value += (byte & 127) * scale; scale *= 128; } while (byte & 128); return value; };
  const double = () => { const value = view.getFloat64(offset, true); offset += 8; return value; };
  const tail = bytes.slice(offset, offset += 1536);
  const palettes = []; const paletteCount = integer();
  for (let i = 0; i < paletteCount; i++) {
    const palette = new Uint8Array(768); let component = 0;
    while (component < 768) { const run = integer(), value = bytes[offset++]; palette.fill(value, component, component + run); component += run; }
    palettes.push(palette);
  }
  const pages = []; let cycle = 0;
  for (let i = 0; i < 2450; i++) {
    cycle += integer(); const stalls = []; let instruction = 0, overhead = 0;
    const count = integer();
    for (let j = 0; j < count; j++) { instruction += integer(); overhead += integer(); stalls.push([instruction, overhead]); }
    const rowOverrides=new Map();const overrides=integer();
    for(let j=0;j<overrides;j++)rowOverrides.set(integer(),{frame:integer(),row:integer()});
    pages.push({ frame: i + 1, cycle, stalls, rowOverrides });
  }
  const frames = []; cycle = 0;
  const count = integer();
  for (let i = 0; i < count; i++) {
    cycle += integer(); const verticalCycle = double(), drawFrame = integer();
    const palette6 = palettes[integer()];
    const events = []; const changes = integer();
    for (let j = 0; j < changes; j++) {
      const pixelOffset = integer(), index = integer();
      const rgb = Array.from(bytes.subarray(offset, offset += 3));
      events.push({pixelOffset,index,component:2,value:rgb[2],committedRgb:rgb});
    }
    frames.push({captureFrame:i,cycle,verticalCycle,drawFrame,palette6,events});
  }
  if (offset !== bytes.length) throw new Error('Malformed DOTS source timing data');
  return {tail,pages,frames};
}

export function dotsHealthy486StateAt(processLocalMs) {
  if (!Number.isFinite(processLocalMs) || processLocalMs < 0) throw new RangeError('Invalid DOTS process time');
  decoded ??= decode();
  const cycle = processLocalMs * 12019 + 0.00001;
  let lo = 0, hi = decoded.frames.length;
  while (lo < hi) { const mid = (lo + hi) >>> 1; if (decoded.frames[mid].cycle <= cycle) lo = mid + 1; else hi = mid; }
  return decoded.frames[Math.max(0, lo - 1)];
}

export function dotsHealthy486BackgroundTail() { decoded ??= decode(); return decoded.tail; }

export function createDotsHealthy486Scanout(state, pixels) {
  if (!state.drawFrame) return null;
  decoded ??= decode(); const page = decoded.pages[state.drawFrame - 1];
  const rowCycle = DOTS_HEALTHY_486_PROVENANCE.rowCycle;
  const firstLineCycle = state.verticalCycle + DOTS_HEALTHY_486_PROVENANCE.firstLineCycle;
  let cursor = 0, overhead = 0;
  return {
    instructions: 0,
    write(address, value, instruction) {
      while (cursor < page.stalls.length && page.stalls[cursor][0] <= instruction) overhead = page.stalls[cursor++][1];
      const override=page.rowOverrides.get(instruction),row=Math.floor(address/320);
      const visible=override?.frame===state.captureFrame ? row>=override.row : page.cycle + instruction + overhead <= firstLineCycle + row * rowCycle;
      if (address < 64000 && visible) pixels[address] = value;
    },
  };
}
