#!/usr/bin/env python3
"""Derive FOREST presentation from released instructions and independent traces."""
import argparse
import bisect
import collections
import hashlib
import json
from pathlib import Path
import struct

ROOT = Path(__file__).resolve().parents[2]
RATE = 12019


def ranges(values):
    output = []
    for index, value in enumerate(values):
        if output and output[-1][1] == value:
            output[-1][0] = index + 1
        else:
            output.append([index + 1, value])
    return output


def instruction_programs():
    programs = []
    for phase in range(3):
        raw = (ROOT / f'data/FOREST/POS{phase + 1}.DAT').read_bytes()
        words = struct.unpack('<' + str(len(raw) // 2) + 'H', raw)
        cursor, offset, stores, loads = 0, 7, [], []
        for _ in range(7347):
            count = words[cursor]
            cursor += count + 1
            loads.append(offset)
            if not count:
                offset += 6
                continue
            offset += 6
            for _ in range(count):
                loads.append(offset)
                offset += 4
                stores.append(offset)
                offset += 2
            offset += 3
        assert cursor == len(words)
        programs.append((stores, offset, loads))
    return programs


def palette_prefix():
    target = list((ROOT / 'data/FOREST/HILLBACK.CLX').read_bytes()[10:778])
    base = [0 if i // 3 < 32 or 128 <= i // 3 < 160 else value for i, value in enumerate(target)]
    current = [0] * 768
    palettes = [current.copy()]
    for _ in range(64):
        palettes.append(current.copy())
        current = [min(limit, value + 1) for value, limit in zip(current, base)]
    current = base.copy()
    palettes.append(current.copy())
    for _ in range(63):
        palettes.append(current.copy())
        for i in range(177 * 3):
            current[i] = min(target[i], current[i] + 1)
    assert current == target and len(palettes) == 129
    return palettes, current


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--trace', required=True, type=Path)
    parser.add_argument('--clock-trace', required=True, type=Path)
    parser.add_argument('--output', required=True, type=Path)
    options = parser.parse_args()
    programs = instruction_programs()
    palettes, fade_palette = palette_prefix()
    palette_ids, components = [0] * 256, [0] * 3
    palette_changes = collections.defaultdict(list)
    source_pass = source_color = commits = 0
    plots, frames, fade_steps = [], [], []
    waits = collections.Counter()
    dispatch = mode = source_return = None
    active = None
    irq_stack = []
    last_wait = 1
    slices = 0
    maximum_clock_error = 0
    trace_hash = hashlib.sha256()
    with options.trace.open('rb') as stream:
        for raw in stream:
            trace_hash.update(raw)
            if b'"process":12,' not in raw or b'"event":"audio_block"' in raw:
                continue
            event = json.loads(raw)
            kind = event['event']
            label = event.get('label')
            if kind == 'loader_dispatch':
                dispatch = event['picMs']
            elif label == 'forest_mode_enter':
                mode = event
            elif label == 'forest_main_return':
                source_return = event['picMs']
            elif label and label.endswith('_wait'):
                waits[label] += 1
                last_wait = event['ax']
            elif label == 'forest_plot_enter':
                assert active is None and event['irqDepth'] == 0
                age = len(plots)
                phase = age % 3
                data = bytes.fromhex(event['dsBytes'])
                assert int.from_bytes(data[:2], 'little') == min(640, 133 + age // 3)
                assert int.from_bytes(data[2:4], 'little') == phase
                stores, total, loads = programs[phase]
                active = dict(start=event, age=age, stores=stores, total=total, loads=loads,
                              irqInstructions=0, anchors=[[0, event['picMs']]])
            elif active and kind == 'hardware_irq_enter':
                irq_stack.append(event)
            elif active and kind == 'hardware_irq_return':
                enter = irq_stack.pop()
                assert enter['irqId'] == event['irqId']
                if not irq_stack:
                    active['irqInstructions'] += event['normalInstructions'] - enter['normalInstructions']
                    offset = event['normalInstructions'] - active['start']['normalInstructions'] - active['irqInstructions']
                    active['anchors'].append([offset, event['picMs'] + 1 / RATE])
            elif active and kind == 'core_slice':
                assert not irq_stack
                offset = event['normalInstructions'] - active['start']['normalInstructions'] - active['irqInstructions']
                active['anchors'].append([offset, event['picMs'] + 1 / RATE])
                slices += 1
            elif label == 'forest_plot_exit':
                assert active and not irq_stack
                total = event['normalInstructions'] - active['start']['normalInstructions'] - active['irqInstructions']
                assert total == active['total'], (len(plots), total, active['total'])
                offset, stamp = active['anchors'][-1]
                loads = active['loads']
                cycles = total - offset + bisect.bisect_left(loads, total) - bisect.bisect_left(loads, offset)
                error = abs(event['picMs'] - (stamp + cycles / RATE))
                maximum_clock_error = max(maximum_clock_error, error)
                assert error < 1e-7, (len(plots), error)
                offsets = [a[0] for a in active['anchors']]
                stamps = []
                for store in active['stores']:
                    anchor = bisect.bisect_right(offsets, store) - 1
                    base, time = active['anchors'][anchor]
                    cycles = store - base + bisect.bisect_left(loads, store) - bisect.bisect_left(loads, base)
                    stamps.append(time + cycles / RATE)
                assert all(a <= b for a, b in zip(stamps, stamps[1:]))
                plots.append(dict(age=active['age'], startMs=active['start']['picMs'], stamps=stamps))
                active = None
            elif kind == 'dac_write' and event['cs'] == 0x2d9f:
                assert event['fullLoad']
                components[event['component']] = event['value']
                if event['component'] != 2:
                    continue
                assert event['index'] == source_color
                if source_color == 0 and source_pass >= 129:
                    palettes.append(fade_palette.copy())
                    fade_steps.append(last_wait)
                assert components == palettes[source_pass][source_color * 3:source_color * 3 + 3], (source_pass, source_color, components)
                old = palette_ids[source_color]
                palette_ids[source_color] = source_pass
                if palettes[old][source_color * 3:source_color * 3 + 3] != components:
                    palette_changes[event['verticalMs']].append([event['linesDone'], source_color, old, source_pass])
                source_color += 1
                commits += 1
                if source_color == (177 if 66 <= source_pass < 129 else 256):
                    if source_pass >= 129:
                        # Released image06EC/071A/0747 compares against frames,
                        # retaining a component when value <= frames.
                        fade_palette = [value - last_wait if value > last_wait else value for value in fade_palette]
                    source_pass += 1
                    source_color = 0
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
                                   palette=ranges(before), updates=updates))
    assert waits == dict(forest_base_wait=64, forest_pause_wait=71, forest_text_wait=127, forest_main_wait=1732)
    assert len(plots) == 1859 and len(frames) == 2011 and len(fade_steps) == 66 and slices > 1000
    assert source_pass == 195 and source_color == 0
    starts = [p['startMs'] for p in plots]
    for frame in frames:
        frame['inherited'] = frame['verticalMs'] <= mode['verticalMs']
        index = bisect.bisect_right(starts, frame['picMs']) - 1
        frame['age'] = index
        if index < 0:
            frame['limits'] = []
            continue
        plot = plots[index]
        limits = []
        for y in range(200):
            sample = frame['verticalMs'] + 1.25 * frame['horizontalTotalMs'] + 2 * y * frame['singlelineDelayMs']
            limits.append(bisect.bisect_right(plot['stamps'], sample))
        frame['limits'] = ranges(limits)
    # Observe raster state in the instrumented run, but use the independent
    # baseline callback clock. Packet equivalence binds identical frame IDs.
    canonical, clock_dispatch = {}, None
    clock_hash = hashlib.sha256()
    with options.clock_trace.open('rb') as stream:
        for raw in stream:
            clock_hash.update(raw)
            if b'"process":12,' not in raw:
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
                      dispatchPicMs=clock_dispatch, observedDispatchPicMs=dispatch, sourceReturnPicMs=source_return,
                      scope='Normal route, DOSBox-X 2026.12.01, normal core 486/fixed12019, ET4000, native VGA',
                      method='Released instructions, paired IRQs, core slices, source-validated DAC commits; canonical baseline clock matched by packet-identical frame IDs; no image input',
                      releaseUnpackedSha256='eeefff8a4e3b87359f75dcd8b3b9d330a08d86df521cfbfa349fd57a2f7786a2',
                      waits=dict(waits), fadeWaitCounts=fade_steps, plotCalls=len(plots), verifiedInstructionCounts=len(plots),
                      coreSlices=slices, maximumExitClockErrorMs=maximum_clock_error, verifiedPaletteCommits=commits,
                      firstFrame=frames[0]['frame'], lastFrame=frames[-1]['frame'], capturedFrames=len(frames),
                      inheritedFrames=sum(f['inherited'] for f in frames), traceEquivalence='verification/forest-trace-equivalence.json')
    options.output.write_text(json.dumps(dict(provenance=provenance, frames=frames), separators=(',', ':')) + '\n')
    print(json.dumps(provenance, indent=2))


if __name__ == '__main__':
    main()
