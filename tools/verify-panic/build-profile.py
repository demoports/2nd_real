#!/usr/bin/env python3
"""Verify released PANIC operations and bind authored pages to the native clock."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import math

ROOT = Path(__file__).resolve().parents[2]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--trace', type=Path, required=True)
parser.add_argument('--clock-trace', type=Path, required=True)
parser.add_argument('--states', type=Path, required=True)
parser.add_argument('--output', type=Path, default=ROOT / 'js/runtime/PANIC_PACING.js')
parser.add_argument('--report', type=Path, default=ROOT / 'verification/panic-profile.json')
options = parser.parse_args()
sizes = []
size = 32
while size > 2:
    sizes.append(size)
    size = size * 5 // 6
copies = []
for size in sizes:
    for row in range(size // 2, size + 1):
        copies.extend([(0, 200 * 160 - row * 320, 80), (0, 200 * 160 + row * 320, 80)])
    for row in range(size):
        copies.append((80 + (400 * row // size) * 160, 200 * 160 + (row - size // 2) * 320, 80))
copies.extend([(0, 202 * 160, 80), (0, 198 * 160, 80)])
base_palette = json.loads(subprocess.check_output(['node', '--input-type=module', '-e', '''
import {createRenderer} from './tools/verify/common.mjs';
const {demo}=await createRenderer();console.log(JSON.stringify(Array.from(demo.effects.panic.troll.palette, value=>value>>2)));
'''], cwd=ROOT, stderr=subprocess.DEVNULL))
# TECHNO uploads 512 components, but ET4000 full-load DAC semantics commit
# only the 170 complete RGB triplets. PANIC getpal reads those committed values.
base_palette[510:] = [0] * (768 - 510)
expected_colors = []
for index, shade in enumerate([3, 20, *[63 - value for value in sizes]]):
    palette = [0 if channel < 3 else (shade * 63 + value * (64 - shade)) // 64 for channel, value in enumerate(base_palette)]
    expected_colors.extend((color, palette[color * 3:color * 3 + 3]) for color in range(256))
    if index == 0:
        expected_colors.append((0, [63, 63, 63]))
for pulse in range(60):
    value = int(math.cos(pulse * math.pi / 20) * 31 + 32)
    expected_colors.append((1, [value] * 3))
observed_copies, colors = [], []
components = [0] * 3
copy_in_flight = None
minimum_copy_margin = None
phase_counts = {}
trace_hash = hashlib.sha256()
for raw in options.trace.open('rb'):
    trace_hash.update(raw)
    if b'"process":11,' not in raw or b'"event":"audio_block"' in raw:
        continue
    event = json.loads(raw)
    label = event.get('label', '')
    if label.endswith('_wait'):
        phase_counts[label] = phase_counts.get(label, 0) + 1
    elif label == 'panic_copy_enter' and event['cx'] == 80:
        assert copy_in_flight is None
        copy_in_flight = event
        observed_copies.append((event['si'], event['di'], event['cx']))
    elif label == 'panic_copy_exit':
        assert copy_in_flight is not None and event['cx'] == 0
        assert event['si'] == copy_in_flight['si'] + 160 and event['di'] == copy_in_flight['di'] + 160
        # Every copied visible row is complete before its next VGA sample.
        row = copy_in_flight['di'] // 320
        next_vertical = event['verticalMs']
        sample = next_vertical + 1.25 * event['horizontalTotalMs'] + 2 * row * event['singlelineDelayMs']
        if event['linesDone'] == 200:
            # The wait returned during vertical blank; the next frame starts
            # after this frame's programmed 449 hardware-line period.
            sample += 449 * event['horizontalTotalMs']
        margin = sample - event['picMs']
        assert margin > 0, (len(observed_copies), margin)
        minimum_copy_margin = margin if minimum_copy_margin is None else min(minimum_copy_margin, margin)
        copy_in_flight = None
    elif event['event'] == 'dac_write':
        assert event['fullLoad']
        components[event['component']] = event['value']
        if event['component'] == 2:
            colors.append((event['index'], components.copy()))
assert observed_copies == copies and copy_in_flight is None
assert colors == expected_colors, (len(colors), len(expected_colors), next(((i, observed, expected) for i, (observed, expected) in enumerate(zip(colors, expected_colors)) if observed != expected), None))
assert phase_counts == dict(panic_first_wait=1, panic_second_wait=1, panic_third_wait=1,
                            panic_vertical_wait=11, panic_horizontal_wait=47, panic_pulse_wait=60)
clock_hash = hashlib.sha256()
frames, age, dispatch = [], -1, None
for raw in options.clock_trace.open('rb'):
    clock_hash.update(raw)
    if b'"process":11,' not in raw or b'"event":"audio_block"' in raw:
        continue
    event = json.loads(raw)
    if event['event'] == 'loader_dispatch':
        dispatch = event['picMs']
    elif event['event'] == 'dis_return' and event['function'] == 1 and event['cs'] == 0x3077:
        age += 1
    elif event['event'] == 'video_frame':
        frames.append(dict(file=Path(event['file']).name, frame=event['frame'], width=event['width'], height=event['height'],
                           age=age, picMs=event['picMs'], cycle=round((event['picMs'] - dispatch) * 12019)))
assert len(frames) == 454 and age == 120
provenance = dict(traceSha256=trace_hash.hexdigest(), clockTraceSha256=clock_hash.hexdigest(), dispatchPicMs=dispatch,
                  scope='Normal route, DOSBox-X 2026.12.01, normal core 486/fixed12019, ET4000, native VGA',
                  method='Released word-latch VRAM copies, source palette arithmetic, observed call arguments and canonical DIS waits; no image input',
                  releaseUnpackedSha256='7813f7ae95237704130e28d617811559f65edb3ef493c5468bb48d07f5cfd948',
                  verifiedCopyCalls=len(copies), minimumCompletedCopyMarginMs=minimum_copy_margin,
                  verifiedDacColorCommits=len(colors), phaseWaitCounts=phase_counts, capturedFrames=len(frames),
                  traceEquivalence='verification/panic-trace-equivalence.json')
source = '// Generated by tools/verify-panic/build-profile.py from independent original execution traces.\n'
source += 'export const PANIC_NORMAL_486_PROVENANCE = Object.freeze(' + json.dumps(provenance, indent=2) + ');\n'
source += 'const SCANS = ' + json.dumps([[frame['cycle'], frame['age']] for i, frame in enumerate(frames) if i == 0 or frame['age'] != frames[i - 1]['age']], separators=(',', ':')) + ';\n'
source += '''
/** Elapsed milliseconds since the original PANICEND loader dispatch. */
export function panicNormal486StateAt(processLocalMs) {
  if (!Number.isFinite(processLocalMs) || processLocalMs < 0) throw new RangeError('Invalid PANIC process time');
  const cycle = Math.round(processLocalMs * 12019);
  let low = 0, high = SCANS.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (SCANS[middle][0] <= cycle) low = middle + 1;
    else high = middle;
  }
  return SCANS[Math.max(0, low - 1)][1];
}
'''
options.output.write_text(source)
options.report.write_text(json.dumps(provenance, indent=2) + '\n')
options.states.write_text(json.dumps(dict(provenance=provenance, frames=frames), separators=(',', ':')) + '\n')
print(json.dumps(provenance, indent=2))
