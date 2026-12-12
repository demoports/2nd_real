#!/usr/bin/env python3
"""Derive native LENS scanout from released instructions, waits, and DAC writes."""
import argparse
from array import array
import bisect
import collections
import hashlib
import json
import subprocess
from pathlib import Path
from source_programs import ROOT, word, row_programs, row_stores, palettes
RATE = 12019


def ranges(values):
    result = []
    for index, value in enumerate(values):
        if result and result[-1][1] == value:
            result[-1][0] = index + 1
        else:
            result.append([index + 1, value])
    return result


def local_word(event, offset, signed=False):
    return word(bytes.fromhex(event['bpBytes']), 24 + offset, signed=signed)


def stamp(active, offset):
    anchor = bisect.bisect_right(active['offsets'], offset) - 1
    base, time = active['anchors'][anchor]
    return time + (offset - base) / RATE


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--trace', type=Path, required=True)
    parser.add_argument('--clock-trace', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    options = parser.parse_args()
    programs = row_programs()
    source_palettes, uploads = palettes()
    exb = (ROOT / 'data/LENS/LENS.EXB').read_bytes()
    background = subprocess.check_output(['node', '--input-type=module', '-e', "import{readFileSync}from'node:fs';import{decodeIndexedAsset}from'./js/runtime/ASSETS.js';process.stdout.write(decodeIndexedAsset(readFileSync('data/LENS/LENSPIC.BBK')).pixels);"], cwd=ROOT, stderr=subprocess.DEVNULL)
    assert len(background) == 64000
    background += background[-1536:]
    exp = (ROOT / 'data/LENS/LENS.EXP').read_bytes()
    frames, plots = [], []
    palette_ids = [0] * 256
    palette_changes = collections.defaultdict(list)
    upload = component = 0
    dac_commits = 0
    parts = collections.Counter()
    row_calls = slices = source_stores = 0
    maximum_clock_error = 0
    active = None
    drawing = None
    irq = []
    reveal_positions = None
    reveal_store = 0
    dispatch = mode = clear = None
    trace_hash = hashlib.sha256()
    for raw in options.trace.open('rb'):
        trace_hash.update(raw)
        if b'"process":13,' not in raw or b'"event":"audio_block"' in raw:
            continue
        event = json.loads(raw)
        kind = event['event']
        label = event.get('label', '')
        if kind == 'loader_dispatch':
            dispatch = event['picMs']
        elif label == 'lens_bios_mode':
            mode = event
        elif label == 'lens_clear_done':
            clear = event
        elif label == 'lens_reveal_frame' and event['si'] < 80:
            assert event['si'] == parts['reveal']
            parts['reveal'] += 1
            drawing = dict(phase='reveal', age=event['si'], startMs=event['picMs'], stamps=array('d'))
            plots.append(drawing)
            reveal_store = 0
            if reveal_positions is None:
                reveal_positions = [[170 * 64 + (100 - y) * 50] * 2 for y in range(200)]
        elif label.startswith('lens_reveal_store'):
            side = 0 if label.endswith('1') else 1
            row = event['si'] // 2
            assert reveal_store % 400 == row * 2 + side
            address = (row * 320 + (reveal_positions[row][side] >> 6)) & 65535
            assert event['es'] == 0xa000 and event['bx'] == address, (drawing['age'], reveal_store, event['bx'], address)
            value = (event['dx'] if side == 0 else event['cx']) & 255
            assert value == background[address], (drawing["age"], reveal_store, address, value, background[address])
            drawing['stamps'].append(event['picMs'])
            reveal_positions[row][side] += ((19 + row // 5 + 4) & ~7) if side == 0 else ((-(19 + (199 - row) // 5 + 4)) & ~7)
            reveal_positions[row][side] = (reveal_positions[row][side] + 32768) % 65536 - 32768
            reveal_store += 1
            if reveal_store == 2400:
                drawing = None
        elif label == 'lens_draw_enter':
            assert drawing is None
            age = parts['move']
            assert [local_word(event, 6, True), local_word(event, 8, True)] == [word(exp, 4 + age * 4 + i * 2, True) for i in range(2)]
            drawing = dict(phase='move', age=age, startMs=event['picMs'], stamps=array('d'))
            plots.append(drawing)
            parts['move'] += 1
        elif label.startswith('lens_row') and label.endswith('_enter'):
            assert active is None and drawing['phase'] == 'move'
            row_kind = int(label[8])
            stores, total = row_stores(programs, row_kind, local_word(event, 14), local_word(event, 10), local_word(event, 12))
            active = dict(start=event, irq=0, stores=stores, total=total, anchors=[[0, event['picMs']]], type='row')
            row_calls += 1
        elif label == 'lens_draw_exit':
            assert active is None and drawing['phase'] == 'move'
            drawing = None
        elif label == 'lens_rotate_enter':
            assert active is None and drawing is None
            age = parts['zoom']
            path = 4 + word(exp, 2) * 2 + age * 8
            assert [local_word(event, 6 + i * 2, True) for i in range(4)] == [word(exp, path + i * 2, True) for i in range(4)]
            active = dict(start=event, irq=0, stores=[], anchors=[[0, event['picMs']]], type='zoom', planes=[])
            drawing = dict(phase='zoom', age=age, startMs=event['picMs'], stamps=array('d'))
            plots.append(drawing)
            parts['zoom'] += 1
        elif active and kind == 'hardware_irq_enter':
            irq.append(event)
        elif active and kind == 'hardware_irq_return':
            enter = irq.pop()
            assert enter['irqId'] == event['irqId']
            if not irq:
                active['irq'] += event['normalInstructions'] - enter['normalInstructions']
                offset = event['normalInstructions'] - active['start']['normalInstructions'] - active['irq']
                active['anchors'].append([offset, event['picMs'] + 1 / RATE])
        elif active and kind == 'core_slice':
            assert not irq
            offset = event['normalInstructions'] - active['start']['normalInstructions'] - active['irq']
            active['anchors'].append([offset, event['picMs'] + 1 / RATE])
            slices += 1
        elif active and kind == 'plane_mask':
            assert active['type'] == 'zoom' and not irq
            plane = len(active['planes'])
            assert event['value'] == (3 if plane % 2 == 0 else 12)
            offset = event['normalInstructions'] - active['start']['normalInstructions'] - active['irq']
            if plane:
                assert offset - active['planes'][-1] == (123 if plane % 2 else 137)
            active['planes'].append(offset)
            # Plane observer runs inside OUT, before the next loop decrement.
            active['anchors'].append([offset, event['picMs'] + 1 / RATE])
            active['stores'].extend(offset + 2 + index * 3 for index in range(40))
        elif active and (label.endswith('_exit') and (label.startswith('lens_row') or label == 'lens_rotate_exit')):
            assert not irq
            total = event['normalInstructions'] - active['start']['normalInstructions'] - active['irq']
            if active['type'] == 'row':
                assert total == active['total'], (row_calls, total, active['total'])
                offsets = [item[0] for item in active['stores']]
            else:
                assert len(active['planes']) == 200 and total - active['planes'][-1] == 123
                offsets = active['stores']
            active['offsets'] = [item[0] for item in active['anchors']]
            error = abs(event['picMs'] - stamp(active, total))
            maximum_clock_error = max(maximum_clock_error, error)
            assert error < 1e-7, (row_calls, active['type'], error)
            drawing['stamps'].extend(stamp(active, offset) for offset in offsets)
            source_stores += len(offsets)
            if active['type'] == 'zoom':
                drawing = None
            active = None
        elif kind == 'dac_write' and event['cs'] != 0xf000:
            expected_cs, source_pass, first, count = uploads[upload]
            index, channel = first + component // 3, component % 3
            assert event['cs'] == expected_cs and event['index'] == index and event['component'] == channel
            assert event['fullLoad'] and event['value'] == source_palettes[source_pass][index * 3 + channel], (upload, index, channel, event['value'])
            if channel == 2:
                old = palette_ids[index]
                palette_ids[index] = source_pass
                if source_palettes[old][index * 3:index * 3 + 3] != source_palettes[source_pass][index * 3:index * 3 + 3]:
                    palette_changes[event['verticalMs']].append([event['linesDone'], index, old, source_pass])
                dac_commits += 1
            component += 1
            if component == count * 3:
                component = 0
                upload += 1
        elif kind == 'video_frame':
            changes = palette_changes.pop(event['verticalMs'], [])
            before = palette_ids.copy()
            for row, color, old, new in reversed(changes):
                if row > 0:
                    before[color] = old
            updates = []
            for row, color, old, new in changes:
                if 0 < row < event['height']:
                    if updates and updates[-1][0] == row and updates[-1][2] == color and updates[-1][3] == new:
                        updates[-1][2] += 1
                    else:
                        updates.append([row, color, color + 1, new])
            frames.append(dict(frame=event['frame'], picMs=event['picMs'], verticalMs=event['verticalMs'],
                               horizontalTotalMs=event['horizontalTotalMs'], singlelineDelayMs=event['singlelineDelayMs'],
                               linesDone=event['linesDone'], addressLineTotal=event['addressLineTotal'],
                               palette=ranges(before), updates=updates))
    assert active is None and drawing is None and not irq and component == 0 and upload == len(uploads)
    assert parts == dict(reveal=80, move=715, zoom=2000)
    assert row_calls == 285272 and len(frames) == 3207 and dac_commits == 28672
    starts = [plot['startMs'] for plot in plots]
    for frame in frames:
        index = bisect.bisect_right(starts, frame['picMs']) - 1
        frame['phase'] = plots[index]['phase'] if index >= 0 else 'setup'
        frame['age'] = plots[index]['age'] if index >= 0 else -1
        frame['inherited'] = frame['verticalMs'] <= mode['verticalMs']
        frame['modeClearRow'] = mode['linesDone'] + 1 if frame['verticalMs'] == mode['verticalMs'] else None
        frame['limits'] = [] if index < 0 else ranges([
            bisect.bisect_right(plots[index]['stamps'], frame['verticalMs'] + 1.25 * frame['horizontalTotalMs']
                               + 2 * y * frame['singlelineDelayMs']) for y in range(200)])
    canonical, clock_dispatch = {}, None
    clock_hash = hashlib.sha256()
    for raw in options.clock_trace.open('rb'):
        clock_hash.update(raw)
        if b'"process":13,' not in raw:
            continue
        event = json.loads(raw)
        if event['event'] == 'loader_dispatch':
            clock_dispatch = event['picMs']
        elif event['event'] == 'video_frame':
            canonical[event['frame']] = event
    assert len(canonical) == len(frames)
    for frame in frames:
        reference = canonical[frame['frame']]
        assert frame['verticalMs'] == reference['verticalMs']
        frame['picMs'] = reference['picMs']
    provenance = dict(traceSha256=trace_hash.hexdigest(), clockTraceSha256=clock_hash.hexdigest(),
                      dispatchPicMs=clock_dispatch, observedDispatchPicMs=dispatch,
                      scope='Normal route, DOSBox-X 2026.12.01, normal core 486/fixed12019, ET4000, native VGA',
                      method='Released instruction/store programs, IRQ/slice and VGA plane anchors, source-validated DAC uploads; no image input',
                      releaseUnpackedSha256='7155bf9bc6190ccc7789aba4a6e8a9446980a0a0738b05988858ca0174ead7b2',
                      sourceCalls=dict(parts), verifiedRowCalls=row_calls, coreSlices=slices,
                      orderedStoreEntries=source_stores + 192000, verifiedRevealByteStores=192000,
                      movingLensByteDestinations=8613997, rotazoomWordStores=16000000,
                      verifiedRotateCalls=parts['zoom'], maximumExitClockErrorMs=maximum_clock_error,
                      verifiedPaletteCommits=dac_commits, firstFrame=frames[0]['frame'], lastFrame=frames[-1]['frame'],
                      capturedFrames=len(frames), traceEquivalence='verification/lens-trace-equivalence.json')
    options.output.write_text(json.dumps(dict(provenance=provenance, frames=frames), separators=(',', ':')) + '\n')
    print(json.dumps(provenance, indent=2))


if __name__ == '__main__':
    main()
