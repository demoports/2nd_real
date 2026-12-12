#!/usr/bin/env python3
"""Reduce released U2E queue/copper observations to an exact normal-486 schedule."""
import argparse
import base64
import collections
import hashlib
import json
from pathlib import Path
import struct

CYCLES_PER_MS = 12019
PROCESS = 20
IMAGE_HASH = '3dc58f41d2adfd610b1c17edbdd65fce75ce872af3fa5581a8ee7c5b0aa0ed5d'


def cycles(event):
    value = event['picMs'] * CYCLES_PER_MS
    result = round(value)
    if abs(value - result) > 0.00001:
        raise ValueError('Observation is not on the fixed normal-core cycle clock')
    return result


def word(event, name, offset):
    data = bytes.fromhex(event[name])
    return struct.unpack_from('<H', data, offset - event[name + 'Offset'])[0]


def local_state(event):
    return {name: word(event, 'dsBytes', offset) for name, offset in {
        'readSlot': 0x8c, 'writeSlot': 0x8e, 'firstFrame': 0x90,
        'deadlock': 0x92, 'copperCount': 0x94, 'syncFrame': 0x96,
        'currentFrame': 0x98, 'copperDelay': 0x9a,
    }.items()}


def unsigned(value):
    if not isinstance(value, int) or value < 0:
        raise ValueError(f'Invalid unsigned schedule value: {value}')
    encoded = bytearray()
    while value >= 128:
        encoded.append((value & 127) | 128)
        value >>= 7
    encoded.append(value)
    return encoded


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('trace', type=Path)
    ap.add_argument('--image', type=Path, required=True)
    ap.add_argument('--out', type=Path, required=True)
    ap.add_argument('--module', type=Path)
    args = ap.parse_args()
    if hashlib.sha256(args.image.read_bytes()).hexdigest() != IMAGE_HASH:
        raise ValueError('Expected the verified unpacked released U2E.EXE')
    args.out.mkdir(parents=True, exist_ok=True)
    slots = [None] * 4
    selected = [None] * 4
    drawings = [None] * 4
    counts = collections.Counter()
    waits, queues, latches, selections, fades, frames, schedule = [], [], [], [], [], [], []
    start = finish = gate = None
    visible = None
    trace_hash = hashlib.sha256()
    with args.trace.open('rb') as file:
        for line in file:
            trace_hash.update(line)
            event = json.loads(line)
            if event['event'] == 'loader_dispatch' and event['process'] == PROCESS + 1:
                finish = cycles(event) - start
            if event.get('process') != PROCESS:
                continue
            kind = event['event']
            if kind == 'loader_dispatch':
                if event['targetCs'] != 0x291c:
                    raise ValueError('Unexpected normal-route U2E load placement')
                start = cycles(event)
            at = cycles(event) - start
            if kind == 'dis_return' and event['function'] == 1:
                waits.append(at)
                if len(waits) <= 100:
                    schedule.append([at, 0, len(waits)])
            if kind == 'instruction':
                label = event['label']
                counts[label] += 1
                if event['cs'] != 0x292c or event['ds'] != 0x406f:
                    raise ValueError('Instruction watch has unexpected released U2E segments')
                state = local_state(event)
                if state['currentFrame'] % 2:
                    raise ValueError('U2E animation counter is not a pair of half-frames')
                snapshot = state['currentFrame'] // 2
                if label == 'animation_gate':
                    gate = at
                elif label == 'draw_begin':
                    drawings[state['writeSlot']] = dict(snapshot=snapshot, drawBeginCycle=at)
                elif label == 'queue_page':
                    slot = state['writeSlot']
                    draw = drawings[slot]
                    if not queues:
                        if snapshot != 0 or draw is not None:
                            raise ValueError('Expected initial untouched fadeset page')
                    elif draw is None or draw['snapshot'] != snapshot:
                        raise ValueError('Queued page does not match its completed drawing')
                    record = dict(cycle=at, slot=slot, snapshot=None if draw is None else snapshot,
                                  sourceCounter=state['currentFrame'], queueIndex=len(queues),
                                  drawBeginCycle=None if draw is None else draw['drawBeginCycle'])
                    slots[slot] = record
                    queues.append(record)
                    drawings[slot] = None
                elif label == 'copper_select':
                    slot = state['readSlot']
                    if slots[slot] is None:
                        raise ValueError('Copper selected a page without an observed queue record')
                    selected[slot] = slots[slot]
                    selections.append(dict(cycle=at, slot=slot, queueIndex=slots[slot]['queueIndex']))
                elif label == 'fade_upload':
                    step = word(event, 'bpBytes', event['bp'] - 0x14) + 1
                    if step != len(fades) + 1:
                        raise ValueError('Nonsequential final palette fade')
                    fades.append(dict(cycle=at, step=step))
                    schedule.append([at, 2, step])
            elif kind == 'page_latch':
                address = event['current']
                if address not in [0, 0x4000, 0x8000, 0xc000]:
                    raise ValueError('Unexpected U2E VGA page address')
                slot = address // 0x4000
                visible = selected[slot]
                if visible is None:
                    raise ValueError('VGA latched a page without an observed copper selection')
                latches.append(dict(cycle=at, slot=slot, snapshot=visible['snapshot'], queueIndex=visible['queueIndex']))
                schedule.append([at, 1, visible['snapshot'] + 1 if visible['snapshot'] is not None else 0, slot])
            elif kind == 'video_frame':
                frame = dict(file=Path(event['file']).name, frame=event['frame'], cycle=at,
                             width=event['width'], height=event['height'],
                             verticalMs=event['verticalMs'], displayStart=event['displayStart'],
                             snapshot=None if visible is None else visible['snapshot'],
                             queueIndex=None if visible is None else visible['queueIndex'])
                if visible and visible['slot'] * 0x4000 != event['displayStart']:
                    raise ValueError('Capture page does not agree with the latest VGA latch')
                frames.append(frame)
    if finish is None or gate is None or len(waits) != 116 or len(fades) != 16:
        raise ValueError('Incomplete U2E trace coverage')
    if len(queues) != 1831 or len(selections) != 1830 or len(latches) != 1829:
        raise ValueError('Unexpected normal-route page totals')
    schedule.sort(key=lambda item: item[0])
    encoded = bytearray()
    previous = 0
    for at, kind, *values in schedule:
        encoded.extend(unsigned((at - previous) * 4 + kind))
        previous = at
        for value in values:
            encoded.extend(unsigned(value))
    provenance = dict(traceSha256=trace_hash.hexdigest(), imageSha256=IMAGE_HASH,
        route='normal', cpuCore='normal', cpuType='486', cyclesPerMs=CYCLES_PER_MS,
        dispatchCycle=start, dispatchPicMs=start / CYCLES_PER_MS,
        animationGateCycle=gate, nextDispatchCycle=finish, queuedPages=len(queues),
        drawnPages=len(queues) - 1, copperSelections=len(selections), pageLatches=len(latches),
        capturedFrames=len(frames), packedBytes=len(encoded), packedSha256=hashlib.sha256(encoded).hexdigest(),
        terminalPageSnapshots=[slot['snapshot'] for slot in slots],
        finalVisibleSnapshot=visible['snapshot'], finalVisibleSlot=visible['slot'])
    result = dict(provenance=provenance, counts=dict(counts), waits=waits, queues=queues,
                  selections=selections, latches=latches, fades=fades, frames=frames, schedule=schedule)
    (args.out / 'u2e-timing.json').write_text(json.dumps(result, separators=(',', ':')) + '\n')
    (args.out / 'summary.json').write_text(json.dumps(provenance, indent=2) + '\n')
    if args.module:
        template = Path(__file__).with_name('u2e-pacing.template.js').read_text()
        module = template.replace('__PROVENANCE__', json.dumps(provenance, indent=2))
        module = module.replace('__PACKED__', base64.b64encode(encoded).decode())
        args.module.write_text(module)
    print(json.dumps(provenance))


if __name__ == '__main__':
    main()
