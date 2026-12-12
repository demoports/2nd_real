#!/usr/bin/env python3
"""Reconstruct WATER's source writes and DAC scanout from read-only CPU traces."""
import argparse
import bisect
import collections
import hashlib
import json
from pathlib import Path
import struct

ROOT = Path(__file__).resolve().parents[2]
RATE = 12019
PROCESS = 16


def source_data():
    strip_file = (ROOT / 'data/WATER/MIEKKA.SCI').read_bytes()
    strip = strip_file[778:]
    maps = []
    for phase in range(3):
        raw = (ROOT / f'data/WATER/WAT{phase + 1}.DAT').read_bytes()
        words = struct.unpack('<' + str(len(raw) // 2) + 'H', raw)
        cells, cursor = [], 0
        for _ in range(5372):
            count = words[cursor]
            cells.append(words[cursor + 1:cursor + 1 + count])
            cursor += 1 + count
        assert cursor == len(words)
        maps.append(cells)
    return strip, maps, strip_file[10:778]


def palette_program(target):
    current = [0] * 769
    targets = [*target, 0]
    palettes = [[0] * 768]
    for direction, count in [(1, 63), (-1, 65)]:
        for _ in range(count):
            dac = []
            for color in range(256):
                offset = color * 3
                dac.extend(current[offset:offset + 3])
                for component in range(4):
                    i = offset + component
                    if direction > 0 and current[i] < targets[i]:
                        current[i] += 1
                    elif direction < 0 and current[i] > 0:
                        current[i] -= 1
            palettes.append(dac)
    return palettes


def row_ranges(values):
    result = []
    for i, value in enumerate(values):
        if result and result[-1][1] == value:
            result[-1][0] = i + 1
        else:
            result.append([i + 1, value])
    return result


def reduce(trace):
    strip, maps, palettes_target = source_data()
    palettes = palette_program(palettes_target)
    windows = [bytearray(5373)]

    def window_at(age):
        while len(windows) <= age:
            window = bytearray(windows[-1][1:] + windows[-1][-1:])
            column = min(390, len(windows) - 1)
            for y in range(34):
                window[158 + y * 158] = strip[y * 400 + column]
            windows.append(window)
        return windows[age]

    def instructions(phase, age):
        font = window_at(max(0, age // 3))
        offset, stores, loads = 7, [], []  # image042D..0439: seven setup instructions.
        for cell, destinations in enumerate(maps[phase]):
            loads.append(offset)  # LODSW also consumes one string-engine cycle.
            if not destinations:
                offset += 6
                continue
            offset += 6  # lodsw/or/jz, two released NOPs, mov cx,ax.
            for _ in destinations:
                loads.append(offset)
                offset += 5 if font[cell] else 8
                stores.append(offset)  # image0454: mov byte ptr es:[di],al.
                offset += 2  # store and LOOP.
            offset += 3  # inc bx / dec dx / jnz.
        return stores, offset, loads

    frames, plots = [], []
    pending_palette = collections.defaultdict(list)
    palette_ids = [0] * 256
    palette_components = [0] * 3
    source_commits = 0
    active = None
    irq_stack = []
    gate = dispatch = return_ms = bios_mode_ms = None
    trace_hash = hashlib.sha256()
    instruction_checks = slice_count = 0
    maximum_clock_error = 0
    first_visible = None
    with trace.open('rb') as stream:
        for raw in stream:
            trace_hash.update(raw)
            if b'"process":16,' not in raw or b'"event":"audio_block"' in raw:
                continue
            event = json.loads(raw)
            kind = event['event']
            if kind == 'loader_dispatch':
                dispatch = event['picMs']
            elif kind == 'dis_return' and event['function'] == 6:
                if event['ip'] == 0xed and event['dx'] == 0:
                    gate = event['picMs']
            elif kind == 'instruction' and event['label'] == 'water_plot_enter':
                assert active is None and event['irqDepth'] == 0
                ordinal = len(plots)
                age = ordinal - 127
                phase = ordinal % 3 if age < 0 else age % 3
                data = bytes.fromhex(event['dsBytes'])
                assert int.from_bytes(data[2:4], 'little') == phase
                assert int.from_bytes(data[:2], 'little') == (0 if age < 0 else min(390, age // 3))
                stores, total, loads = instructions(phase, age)
                active = dict(start=event, age=age, phase=phase, stores=stores, total=total,
                              loads=loads, irqInstructions=0, anchors=[[0, event['picMs']]])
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
                # Slice entry is before while(CPU_Cycles-->0)'s decrement.
                active['anchors'].append([offset, event['picMs'] + 1 / RATE])
                slice_count += 1
            elif kind == 'instruction' and event['label'] == 'water_plot_exit':
                assert active is not None and not irq_stack
                total = event['normalInstructions'] - active['start']['normalInstructions'] - active['irqInstructions']
                assert total == active['total'], (len(plots), total, active['total'])
                offset, stamp = active['anchors'][-1]
                cycles = total - offset + bisect.bisect_left(active['loads'], total) - bisect.bisect_left(active['loads'], offset)
                error = abs(event['picMs'] - (stamp + cycles / RATE))
                maximum_clock_error = max(maximum_clock_error, error)
                assert error < 1e-7, ('Missing CPU slice', len(plots), error)
                instruction_checks += 1
                offsets = [a[0] for a in active['anchors']]
                stamps = []
                for store in active['stores']:
                    anchor = bisect.bisect_right(offsets, store) - 1
                    base, time = active['anchors'][anchor]
                    cycles = store - base + bisect.bisect_left(active['loads'], store) - bisect.bisect_left(active['loads'], base)
                    stamps.append(time + cycles / RATE)
                assert all(left <= right for left, right in zip(stamps, stamps[1:]))
                active['stamps'] = stamps
                active['endMs'] = event['picMs']
                plots.append({key: active[key] for key in ('start', 'age', 'phase', 'stamps', 'endMs')})
                active = None
            elif kind == 'instruction' and event['label'] == 'water_main_return':
                return_ms = event['picMs']
            elif kind == 'dac_write' and event['cs'] == 0xf000:
                if bios_mode_ms is None:
                    bios_mode_ms = event['picMs']
            elif kind == 'dac_write' and event['cs'] == 0x2d9f:
                assert event['fullLoad']
                palette_components[event['component']] = event['value']
                if event['component'] != 2:
                    continue
                source_pass, index = divmod(source_commits, 256)
                assert event['index'] == index and source_pass < len(palettes)
                assert palette_components == palettes[source_pass][index * 3:index * 3 + 3]
                old_pass = palette_ids[index]
                palette_ids[index] = source_pass
                source_commits += 1
                if palettes[old_pass][index * 3:index * 3 + 3] != palette_components:
                    pending_palette[event['verticalMs']].append([event['linesDone'], index, old_pass, source_pass])
            elif kind == 'video_frame':
                changes = pending_palette.pop(event['verticalMs'], [])
                before = palette_ids.copy()
                for row, index, old_pass, new_pass in reversed(changes):
                    if row > 0:
                        before[index] = old_pass
                # Pass identities may differ when their RGB is equal. Replacing
                # them with the latest equal source state only improves packing.
                updates = []
                for row, index, old_pass, new_pass in changes:
                    if 0 < row < event['height']:
                        if updates and updates[-1][0] == row and updates[-1][2] == index and updates[-1][3] == new_pass:
                            updates[-1][2] += 1
                        else:
                            updates.append([row, index, index + 1, new_pass])
                # The current plot may be unfinished at capture. Keep its state
                # until the closing watch supplies all independently checked clocks.
                frame = dict(frame=event['frame'], picMs=event['picMs'], verticalMs=event['verticalMs'],
                             horizontalTotalMs=event['horizontalTotalMs'], singlelineDelayMs=event['singlelineDelayMs'],
                             palette=row_ranges(before), updates=updates)
                frames.append(frame)
    assert active is None and len(plots) == 1524 and len(frames) == 4280
    assert source_commits == 129 * 256
    assert slice_count > 1000
    starts = [p['start']['picMs'] for p in plots]
    for frame in frames:
        index = bisect.bisect_right(starts, frame['picMs']) - 1
        plot = plots[index] if index >= 0 else None
        age = plot['age'] if plot else -1
        if age < 0:
            frame['age'] = -1
            frame['limits'] = []
        else:
            assert index == len(plots) - 1 or plots[index + 1]['start']['picMs'] > frame['picMs']
            limits = []
            for y in range(200):
                sample = frame['verticalMs'] + 1.25 * frame['horizontalTotalMs'] + 2 * y * frame['singlelineDelayMs']
                limits.append(bisect.bisect_right(plot['stamps'], sample))
            frame['age'] = age
            frame['limits'] = row_ranges(limits)
        if first_visible is None and (any(p > 0 for _, p in frame['palette']) or frame['updates']):
            first_visible = frame['picMs']
    first_owned = next(frame['frame'] for frame in frames if frame['verticalMs'] > bios_mode_ms)
    first_visible_frame = next(frame['frame'] for frame in frames if frame['picMs'] == first_visible)
    provenance = dict(traceSha256=trace_hash.hexdigest(), dispatchPicMs=dispatch, gatePicMs=gate,
                      firstVisiblePicMs=first_visible, firstVisibleFrame=first_visible_frame, sourceReturnPicMs=return_ms,
                      firstOwnedFrame=first_owned, excludedInheritedFrames=first_owned - frames[0]['frame'],
                      traceEquivalence='verification/water-trace-equivalence.json',
                      scope='Normal route, DOSBox-X 2026.12.01, normal core 486/fixed12019, ET4000, native VGA',
                      method='Released instruction simulation verified against read-only entry/exit counts, IRQ spans, core slices and original DAC commits; one extra normal-core string-engine cycle per LODSW; no image input',
                      releaseUnpackedSha256='100ba3f82812346b1a274b08d669e22d3d759a7ecd8d00d0e61f951b8d2a2acd',
                      plotCalls=len(plots), verifiedInstructionCounts=instruction_checks, coreSlices=slice_count,
                      maximumExitClockErrorMs=maximum_clock_error, verifiedPaletteCommits=source_commits,
                      firstFrame=frames[0]['frame'], lastFrame=frames[-1]['frame'], capturedFrames=len(frames))
    return dict(provenance=provenance, frames=frames)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--trace', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    options = parser.parse_args()
    result = reduce(options.trace)
    options.output.write_text(json.dumps(result, separators=(',', ':')) + '\n')
    print(json.dumps(result['provenance'], indent=2))


if __name__ == '__main__':
    main()
