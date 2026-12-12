#!/usr/bin/env python3
"""Reconstruct plasma plane writes from instruction-entry timestamps.

This diagnostic uses the normal core's one-cycle instruction dispatch and the
released plzline's 21 stores, at instruction offsets 29+18*n. IRQ-interrupted
rows are reported separately until exact IRQ entry/return spans are available.
"""
import argparse
import bisect
import json
import pathlib
import re

p = argparse.ArgumentParser()
p.add_argument('--trace', required=True, type=pathlib.Path)
p.add_argument('--capture', default='second_007.avi')
p.add_argument('--frame', required=True, type=int)
p.add_argument('--output', required=True, type=pathlib.Path)
o = p.parse_args()

# First find the capture event without parsing millions of row/audio records.
target = previous = None
for line in o.trace.open():
    if '"video_frame"' not in line:
        continue
    event = json.loads(line)
    if pathlib.Path(event['file']).name != o.capture:
        continue
    if event['frame'] == o.frame:
        target = event
        break
    previous = event
if target is None or previous is None:
    raise SystemExit('Target and preceding captured frame are required')

start = target['verticalMs'] - 100
end = target['picMs']
timestamp = re.compile(r'"picMs":([0-9.]+)')
events = []
for line in o.trace.open():
    match = timestamp.search(line)
    if not match:
        continue
    time = float(match[1])
    if time > end:
        break
    if time >= start and ('"plz_' in line):
        events.append(json.loads(line))

rows = []
parameters = None
for event in events:
    if event['event'] == 'plz_parameters':
        parameters = event['arguments']
    elif event['event'] == 'plz_line' and parameters is not None:
        rows.append({**event, 'parameters': parameters})
if not rows:
    raise SystemExit('No PLZ instruction records in trace')

cycle_ms = 1 / 12019
stores = {}
interruptions = []
for i, row in enumerate(rows):
    y = row['arguments'][0]
    if not (0 <= y < 280 and row['planeMask'] in (5, 10)):
        continue
    # Same-pass consecutive rows take exactly 410 normal-core instructions.
    if i + 1 < len(rows) and rows[i + 1]['arguments'][0] == y + 2:
        cycles = (rows[i + 1]['picMs'] - row['picMs']) / cycle_ms
        if abs(cycles - 410) > 1.1:
            interruptions.append({'row': y, 'timeMs': row['picMs'], 'nextTimeMs': rows[i + 1]['picMs'], 'cycles': cycles})
    for group in range(21):
        key = (row['planeMask'], y, group)
        stores.setdefault(key, []).append((row['picMs'] + (29 + 18 * group) * cycle_ms, row['parameters']))

parameter_sets = []
def identifier(parameters):
    if parameters not in parameter_sets:
        parameter_sets.append(parameters)
    return parameter_sets.index(parameters)

scanout = []
for y in range(280):
    screen_y = y + target['lineCompare'] + 1
    sample_ms = target['verticalMs'] + target['horizontalTotalMs'] / 4 + screen_y * target['singlelineDelayMs']
    planes = []
    for mask in (5, 10):
        values = []
        for group in range(21):
            history = stores.get((mask, y, group), [])
            index = bisect.bisect_right([time for time, _ in history], sample_ms) - 1
            if index < 0:
                raise SystemExit(f'Missing history for mask{mask}, y{y}, group{group}')
            values.append(identifier(history[index][1]))
        spans = []
        for group, value in enumerate(values):
            if spans and spans[-1][2] == value:
                spans[-1][1] = (group + 1) * 4
            else:
                spans.append([group * 4, (group + 1) * 4, value])
        planes.append(spans)
    scanout.append(planes)

result = {
    'kind': 'instruction-trace reconstruction; interrupted row timing not yet accounted for',
    'trace': str(o.trace), 'capture': o.capture, 'captureFrame': o.frame,
    'raster': {'lineCompare': target['lineCompare'], 'pelPan': previous['pelPanning']},
    'captureEvent': target, 'parameterSets': parameter_sets, 'scanout': scanout,
    'interruptedRows': interruptions,
}
o.output.write_text(json.dumps(result, indent=2) + '\n')
print(json.dumps({'parameterSets': parameter_sets, 'interruptedRows': len(interruptions)}))
