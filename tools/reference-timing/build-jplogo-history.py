#!/usr/bin/env python3
"""Validate released JPLOGO row calls and extract its normal 486 bounce history.

This reads instruction observations only, never captured images. The literal
JP.C arithmetic independently predicts every draw/clear call and row cache hit.
"""
import argparse
import hashlib
import json
from pathlib import Path
import math
import struct

ROOT = Path(__file__).resolve().parents[2]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--trace', required=True, type=Path)
parser.add_argument('--output', type=Path, default=ROOT / 'js/runtime/JPLOGO_HISTORY.js')
parser.add_argument('--report', type=Path, default=ROOT / 'verification/jplogo-normal-history.json')
args = parser.parse_args()

def div(a, b):
    return math.trunc(a / b)

tops, bottoms = [], []
top, top_speed, bottom, bottom_speed = 0, 500, 399 * 16, 500
old_error, restitution, halted = 200, 1, False
for frame in range(200):
    if not halted:
        top += top_speed
        bottom += bottom_speed
        bottom_speed += 16
        if bottom > 6400:
            bottom -= bottom_speed
            bottom_speed = div(-bottom_speed * restitution, 8)
            if restitution < 4:
                restitution += 3
        top_speed += 16
        error = bottom - top - 6400
        if (error < 0) != (old_error < 0):
            top_speed = div(top_speed * 7, 8)
        old_error = error
        top_speed += div(error, 8)
        bottom_speed -= div(error, 8)
    if frame > 90:
        if bottom >= 6384:
            bottom, halted = 6400, True
        else:
            bottom_speed = 8
        top = bottom - 6400
    tops.append(top)
    bottoms.append(bottom)

def bounds(frame):
    frame = min(frame, 511)
    base, fraction = divmod(frame, 4)
    return [div(div(values[base] * (3 - fraction) + values[base + 1] * fraction, 3), 16)
            for values in (tops, bottoms)]

last_y, last_width = [-1] * 400, [-1] * 400
cleared = [False] * 400
frames, expected = [], []
hash_ = hashlib.sha256()
validated_calls = 0
draws = clears = 0
last_bottom_write = None

with args.trace.open('rb') as stream:
    for raw in stream:
        hash_.update(raw)
        if b'"event":"instruction"' not in raw:
            continue
        event = json.loads(raw)
        if event['process'] != 18:
            continue
        label = event['label']
        locals_ = bytes.fromhex(event['bpBytes'])
        word = lambda offset: struct.unpack_from('<h', locals_, offset + 24)[0]
        if label == 'bounce_begin':
            assert not expected, 'Unfinished row-call sequence'
            frame = event['di']
            frames.append(frame)
            top, bottom = bounds(frame)
            assert [word(-14), word(-16)] == [top, bottom], f'Bounds at bounce {frame}'
            scale = div(400 - bottom + top, 8)
            for y in range(400):
                if y < top or y >= bottom:
                    expected.append(('clear_row', y, None, 0))
                    cleared[y] = True
                    continue
                source_y = div((y - top) * 400, bottom - top)
                angle = div(source_y * 32, 25)
                sine = max(-255, min(255, math.trunc(math.sin(angle * math.pi * 2 / 1024) * 256)))
                width = (184 + div(sine * scale + 32, 64)) & ~1
                if last_y[y] != source_y or last_width[y] != width:
                    expected.append(('draw_row', y, source_y, width))
                    last_y[y], last_width[y], cleared[y] = source_y, width, False
        elif label in ('draw_row', 'clear_row'):
            actual = (label, event['di'], word(-2) if label == 'draw_row' else None,
                      word(-4) if label == 'draw_row' else 0)
            assert expected and actual == expected.pop(0), f'Row call {frames[-1]}: {actual}'
            validated_calls += 1
            draws += label == 'draw_row'
            clears += label == 'clear_row'
            if event['di'] == 399:
                last_bottom_write = {'bounceFrame': frames[-1], 'sourceY': actual[2],
                                     'width': actual[3], 'picMs': event['picMs']}
        elif label == 'bounce_done':
            assert not expected, f'Missing row calls at bounce {frames[-1]}'
assert len(frames) == 603 and frames[-1] == 700, 'Incomplete normal JPLOGO history'
module = '// Generated from read-only released JPLOGO instruction observations.\n'
module += '// Normal route, DOSBox-X normal 486/fixed12019; source frame numbers only.\n'
module += 'export const JPLOGO_NORMAL_486_BOUNCE_FRAMES = Object.freeze([\n'
for first in range(0, len(frames), 24):
    module += '  ' + ', '.join(map(str, frames[first:first + 24])) + ',\n'
module += ']);\n'
args.output.write_text(module)
report = {
    'traceSha256': hash_.hexdigest(), 'process': 18, 'route': 'normal',
    'releasedExecutableSha256': 'eb7363f84e687990868ba14ca6ca07d4e84dd1f49d6392a796ec16d58727a214',
    'unpackedImageSha256': 'ce50885515bdcedf6386259f6aec6978d2e254c8488831a6df16f83e828b9e67',
    'scope': 'Completed bounce history and terminal row cache; asynchronous scanout is separate.',
    'source': 'JP.C row loop and stale lasty/lasts cache; each predicted draw/clear call checked against released execution.',
    'bounceIterations': len(frames), 'finalBounceFrame': frames[-1],
    'validatedRowCalls': validated_calls, 'drawCalls': draws, 'clearCalls': clears,
    'lastBottomRowWrite': last_bottom_write,
    'terminalClearedRows': [y for y, value in enumerate(cleared) if value],
    'generatedSha256': hashlib.sha256(module.encode()).hexdigest(),
}
args.report.write_text(json.dumps(report, indent=2) + '\n')
print(json.dumps(report, indent=2))
