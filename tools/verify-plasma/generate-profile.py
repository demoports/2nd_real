#!/usr/bin/env python3
"""Generate a 486 normal-route plasma timing profile from read-only CPU traces.

No captured image is read. The profile contains parameter ages, VGA timing and
row/column boundaries; the renderer still evaluates the original plasma tables.
"""
import argparse
import base64
import collections
import hashlib
import json
import pathlib
import struct
import subprocess

ROOT = pathlib.Path(__file__).resolve().parents[2]
p = argparse.ArgumentParser()
p.add_argument('--trace', required=True, type=pathlib.Path)
p.add_argument('--output', type=pathlib.Path, default=ROOT / 'js/runtime/PLZ_PACING.js')
p.add_argument('--report', type=pathlib.Path, default=ROOT / 'verification/plasma-scanout-profile.json')
p.add_argument('--frames', type=int, default=2591)
o = p.parse_args()

# Reuse the production source-derived palette arithmetic, not sampled RGB.
palette_data = json.loads(subprocess.check_output(['node', '--input-type=module', '-e', '''
import {createRenderer} from './tools/verify/common.mjs';
const r=await createRenderer(); const e=r.demo.effects.plz;
const unique=new Map();e.plasmaPaletteFrames.forEach((p,i)=>{const s=Buffer.from(p).toString('base64');if(!unique.has(s))unique.set(s,i)});
console.log(JSON.stringify({targets:e.plasmaPalettes.map(p=>Array.from(p,v=>v>>2)),frames:[...unique]}));
'''], cwd=ROOT, stderr=subprocess.DEVNULL))
# Palette frame arrays retain the VGA class's <<2 representation.
palette_lookup = {bytes(x >> 2 for x in base64.b64decode(b)): f for b, f in palette_data['frames']}
targets = palette_data['targets']
integer = [0] * 768
fraction = [0] * 768
hardware = bytes([63] * 768)
pending_palette = False
palette_index = 0

INITIAL = [[1000, 2000, 3000, 4000, 3500, 2300, 3900, 3670],
           [1000, 2000, 4000, 4000, 1500, 2300, 3900, 1670],
           [3500, 1000, 3000, 1000, 3500, 3300, 2900, 2670]]
STEPS = {'l': [-1, -2, 2, 3], 'k': [-3, -2, 1, 2]}
state_cache = {}
def state_id(parameters, kind):
    key = (tuple(parameters), kind)
    if key in state_cache:
        return state_cache[key]
    step = STEPS[kind]
    for stage, row in enumerate(INITIAL):
        initial = row[:4] if kind == 'l' else row[4:]
        age = ((parameters[0] - initial[0]) * pow(step[0], -1, 4096)) & 4095
        if all((initial[c] + step[c] * age) & 4095 == parameters[c] for c in range(4)):
            result = stage * 4096 + age
            state_cache[key] = result
            return result
    raise ValueError(f'Parameters do not follow released moveplz: {kind} {parameters}')

history = collections.defaultdict(lambda: collections.deque(maxlen=4))
parameters = None
active = None
pause_start = None
irq_depth = 0
cycle_ms = 1 / 12019
row_count = irq_count = 0
instruction_errors = []
last_row = None
def advance(time):
    global active
    if not active or pause_start is not None:
        return
    while active['store'] < 21:
        group = active['store']
        instruction = 29 + 18 * group
        # CPU_Core_Normal_Run's failed while(CPU_Cycles-->0) test consumes
        # one additional PIC cycle when this row crosses its initial slice.
        slice_end = 1 if instruction > active['sliceBudget'] else 0
        stamp = active['time'] + (instruction + slice_end) * cycle_ms + active['pause']
        if stamp > time + 1e-9:
            break
        history[(active['plane'], active['y'], group)].append((stamp, active['state']))
        active['store'] += 1
    if active['store'] == 21:
        active = None

def palette_interrupt(drop):
    global pending_palette, palette_index, hardware
    if drop == 1:
        integer[:] = [0] * 768
        palette_index += 1
    if pending_palette:
        hardware = bytes(v & 63 for v in integer)
        pending_palette = False
    if not drop:
        return
    drop += 1
    if drop <= 64 or drop >= 256 or (96 < drop < 128):
        return
    pending_palette = True
    if drop == 65:
        return
    for c in range(768):
        delta = (targets[palette_index][c] - 63) * 2 if palette_index == 0 else targets[palette_index][c] * 8
        word = delta & 65535
        total = fraction[c] + (word & 255)
        fraction[c] = total & 255
        integer[c] = (integer[c] + (word >> 8) + (total >> 8)) & 255

words = []
extra_palettes = []
frames = []
previous_video = None
trace_hash = hashlib.sha256()
def encode_frame(event):
    line_compare = event['lineCompare']
    pan = previous_video['pelPanning'] if previous_video else 0
    palette_frame = palette_lookup.get(hardware)
    if palette_frame is None:
        if hardware not in extra_palettes:
            extra_palettes.append(hardware)
        palette_frame = 32768 + extra_palettes.index(hardware)
    frame_words = [line_compare, pan, palette_frame]
    missing = 0
    for plane in range(2):
        for parity in range(2):
            row_spans = []
            for row in range(140):
                y = row * 2 + parity
                screen_y = y + line_compare + 1
                sample = event['verticalMs'] + event['horizontalTotalMs'] / 4 + screen_y * event['singlelineDelayMs']
                values = []
                for group in range(21):
                    old = history.get((plane, y, group), ())
                    value = next((value for stamp, value in reversed(old) if stamp <= sample), 65535)
                    missing += value == 65535 and screen_y < 400
                    values.append(value)
                spans = []
                for group, value in enumerate(values):
                    if spans and spans[-1][1] == value:
                        spans[-1][0] = (group + 1) * 4
                    else:
                        spans.append([(group + 1) * 4, value])
                row_spans.append(spans)
            runs = []
            for row, spans in enumerate(row_spans):
                if runs and runs[-1][1] == spans:
                    runs[-1][0] = row + 1
                else:
                    runs.append([row + 1, spans])
            frame_words.append(len(runs))
            for end_row, spans in runs:
                frame_words.extend([end_row, len(spans)])
                for end_column, value in spans:
                    frame_words.extend([end_column, value])
    words.extend(frame_words)
    frames.append({'frame': event['frame'], 'lineCompare': line_compare, 'pan': pan,
                   'paletteFrame': palette_frame, 'words': len(frame_words), 'initialUndrawnGroups': missing})

with o.trace.open('rb') as f:
    for raw in f:
        trace_hash.update(raw)
        if not any(tag in raw for tag in (b'"plz_', b'"hardware_irq_', b'"video_frame"')):
            continue
        event = json.loads(raw)
        kind = event['event']
        time = event.get('picMs', 0)
        advance(time)
        if kind == 'hardware_irq_enter' and event.get('plzCopperSegment'):
            if irq_depth == 0:
                pause_start = time
            irq_depth += 1
            irq_count += 1
        elif kind == 'hardware_irq_return' and event.get('plzCopperSegment'):
            irq_depth -= 1
            if irq_depth == 0:
                if active:
                    active['pause'] += time - pause_start
                pause_start = None
        elif kind == 'plz_parameters':
            parameters = event['arguments']
        elif kind == 'plz_line':
            y = event['arguments'][0]
            if not (parameters and 0 <= y < 280 and event['planeMask'] in (5, 10)):
                continue
            if active:
                instruction_errors.append({'row': y, 'time': time, 'unwrittenStores': 21 - active['store']})
            plane = 1 if event['planeMask'] == 10 else 0
            plasma_kind = 'k' if (y & 1) ^ plane else 'l'
            active = {'time': time, 'y': y, 'plane': plane, 'state': state_id(parameters, plasma_kind), 'store': 0, 'pause': 0, 'sliceBudget': event['cpuCycles']}
            row_count += 1
            last_row = event
        elif kind == 'plz_copper_enter' and event['targetIp'] == 0x91:
            palette_interrupt(event['plzDrop'])
        elif kind == 'video_frame' and pathlib.Path(event['file']).name == 'second_007.avi':
            if event['frame'] < o.frames:
                encode_frame(event)
            previous_video = event

if len(frames) != o.frames:
    raise ValueError(f'Expected {o.frames} frames, found {len(frames)}')
if instruction_errors:
    raise ValueError(f'Unaccounted row timings: {instruction_errors[:5]} ({len(instruction_errors)})')
packed = struct.pack('<' + 'H' * len(words), *words)
encoded = base64.b64encode(packed).decode()
chunks = [encoded[i:i+100] for i in range(0, len(encoded), 100)]
module = '''// Generated by tools/verify-plasma/generate-profile.py from read-only released-code traces.
// Normal route, DOSBox-X 2026.12.01, 486/fixed12019, native VGA cadence.
// Contains parameter ages and scanout boundaries, never image pixels.
const encoded =
''' + '\n'.join("  '" + s + "'" + (' +' if i < len(chunks)-1 else ';') for i,s in enumerate(chunks)) + f'''
export const PLZ_486_FRAME_COUNT = {len(frames)};
const extraPalettes = {json.dumps([base64.b64encode(v).decode() for v in extra_palettes])}.map(value => Uint8Array.from(atob(value), c => c.charCodeAt(0)));
const bytes = atob(encoded);
const data = Uint16Array.from({{ length: bytes.length / 2 }}, (_, i) => bytes.charCodeAt(i * 2) | bytes.charCodeAt(i * 2 + 1) << 8);
const offsets = new Uint32Array(PLZ_486_FRAME_COUNT);
let cursor = 0;
for (let frame = 0; frame < offsets.length; frame++) {{
  offsets[frame] = cursor;
  cursor += 3;
  for (let group = 0; group < 4; group++) {{
    const count = data[cursor++];
    for (let run = 0; run < count; run++) {{ cursor++; const spans = data[cursor++]; cursor += spans * 2; }}
  }}
}}
if (cursor !== data.length) throw new Error('Invalid PLZ scanout profile');
export function plz486ScanoutAt(frame) {{
  if (!Number.isInteger(frame) || frame < 0 || frame >= offsets.length) return null;
  const offset = offsets[frame];
  return {{ lineCompare: data[offset], pan: data[offset + 1], paletteFrame: data[offset + 2], extraPalette6: data[offset + 2] >= 32768 ? extraPalettes[data[offset + 2] - 32768] : null, offset: offset + 3 }};
}}
export function forEachPlz486Span(scanout, visit) {{
  let cursor = scanout.offset;
  for (let group = 0; group < 4; group++) {{
    const plane = group >> 1, parity = group & 1, count = data[cursor++];
    let firstRow = 0;
    for (let run = 0; run < count; run++) {{
      const endRow = data[cursor++], spans = data[cursor++];
      let firstColumn = 0;
      for (let span = 0; span < spans; span++) {{
        const endColumn = data[cursor++], state = data[cursor++];
        for (let row = firstRow; row < endRow; row++) visit(plane, row * 2 + parity, firstColumn, endColumn, state);
        firstColumn = endColumn;
      }}
      firstRow = endRow;
    }}
  }}
}}
'''
o.output.write_text(module)
o.report.write_text(json.dumps({'trace': str(o.trace), 'traceSha256': trace_hash.hexdigest(),
    'profileSha256': hashlib.sha256(module.encode()).hexdigest(), 'packedBytes': len(packed),
    'instructionModel': {'cyclesPerMillisecond': 12019, 'firstDwordStoreInstruction': 29,
                         'instructionsBetweenDwordStores': 18, 'storesPerRow': 21,
                         'firstSliceEndCycle': 'CPU_Core_Normal_Run postdecrement, from recorded cpuCycles',
                         'hardwareIrqPauses': irq_count, 'rowsObserved': row_count,
                         'unaccountedRows': instruction_errors},
    'extraPaletteCount': len(extra_palettes), 'frameCount': len(frames),
    'scope': 'AVI007 frames0..2590: plasma through the final collapse; vector cube is outside this profile',
    'allFrameStatesSha256': hashlib.sha256(json.dumps(frames, separators=(',', ':')).encode()).hexdigest(),
    'keyFrames': [f for f in frames if f['frame'] in (0, 1, 3, 128, 491, 975, 1037, 1200, 2071, 2325, 2588, 2589, 2590)]}, indent=2) + '\n')
print(json.dumps({'frames': len(frames), 'packedBytes': len(packed), 'rowCount': row_count, 'irqCount': irq_count}))
