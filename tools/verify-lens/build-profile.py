#!/usr/bin/env python3
"""Pack LENS source ages, per-row store limits, and palette boundaries."""
import argparse
import base64
import hashlib
import json
from pathlib import Path
ROOT = Path(__file__).resolve().parents[2]
p = argparse.ArgumentParser(description=__doc__)
p.add_argument('--states', type=Path, required=True)
p.add_argument('--output', type=Path, default=ROOT / 'js/runtime/LENS_PACING.js')
p.add_argument('--report', type=Path, default=ROOT / 'verification/lens-profile.json')
o = p.parse_args()
data = json.loads(o.states.read_text())
provenance = data['provenance']
packed = bytearray()

def integer(value):
    assert value >= 0
    while value >= 128:
        packed.append((value & 127) | 128)
        value >>= 7
    packed.append(value)

def ranges(values):
    integer(len(values))
    previous = 0
    for end, value in values:
        integer(end - previous)
        integer(value)
        previous = end

previous = 0
for frame in data['frames']:
    cycle = round((frame['picMs'] - provenance['dispatchPicMs']) * 12019)
    integer(cycle - previous)
    previous = cycle
    integer(['setup', 'reveal', 'move', 'zoom'].index(frame['phase']))
    integer(frame['age'] + 1)
    integer(int(frame['inherited']))
    integer(frame['linesDone'])
    integer((frame['modeClearRow'] or -1) + 1)
    ranges(frame['limits'])
    ranges(frame['palette'])
    integer(len(frame['updates']))
    for row, first, end, source_pass in frame['updates']:
        for value in [row, first, end - first, source_pass]:
            integer(value)
provenance.update(packedBytes=len(packed), packedSha256=hashlib.sha256(packed).hexdigest())
encoded = base64.b64encode(packed).decode()
source = '// Generated from original LENS instruction/DAC execution; contains no image pixels.\n'
source += 'export const LENS_NORMAL_486_PROVENANCE = Object.freeze(' + json.dumps(provenance, indent=2) + ');\n'
source += 'const PACKED =\n' + '\n'.join('  ' + json.dumps(encoded[i:i + 100]) + (' +' if i + 100 < len(encoded) else ';') for i in range(0, len(encoded), 100)) + '\n'
source += '''let decoded;
function states() {
  if (decoded) return decoded;
  const bytes = Uint8Array.from(atob(PACKED), value => value.charCodeAt(0));
  let cursor = 0, cycle = 0;
  const integer = () => {
    let value = 0, scale = 1, byte;
    do {
      if (cursor >= bytes.length) throw new Error('Truncated LENS profile');
      byte = bytes[cursor++]; value += (byte & 127) * scale; scale *= 128;
    } while (byte & 128);
    return value;
  };
  const ranges = () => {
    const result = [];
    let end = 0;
    for (let count = integer(); count > 0; count -= 1) {
      end += integer(); result.push([end, integer()]);
    }
    return result;
  };
  const result = [];
  while (cursor < bytes.length) {
    cycle += integer();
    const phase = integer(), age = integer() - 1, inherited = Boolean(integer());
    const linesDone = integer(), modeClearRow = integer() - 1;
    const limits = ranges(), palette = ranges(), updates = [];
    for (let count = integer(); count > 0; count -= 1) {
      const row = integer(), first = integer(), end = first + integer(), pass = integer();
      updates.push([row, first, end, pass]);
    }
    result.push(Object.freeze({ index: result.length, cycle, phase, age, inherited, linesDone, modeClearRow, limits, palette, updates }));
  }
  if (result.length !== LENS_NORMAL_486_PROVENANCE.capturedFrames) throw new Error('Invalid LENS profile');
  decoded = Object.freeze(result);
  return decoded;
}
export function lensNormal486Previous(state) {
  return states()[Math.max(0, state.index - 1)];
}
/** Milliseconds since the original normal-route LNS&ZOOM dispatch. */
export function lensNormal486StateAt(processLocalMs) {
  if (!Number.isFinite(processLocalMs) || processLocalMs < 0) throw new RangeError('Invalid LENS process time');
  const all = states(), cycle = Math.round(processLocalMs * 12019);
  let low = 0, high = all.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (all[middle].cycle <= cycle) low = middle + 1;
    else high = middle;
  }
  return all[Math.max(0, low - 1)];
}
'''
o.output.write_text(source)
o.report.write_text(json.dumps(provenance, indent=2) + '\n')
print(json.dumps(provenance, indent=2))
