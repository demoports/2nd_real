#!/usr/bin/env python3
"""Validate a complete SR trace and emit execution-grounded frame/audio mappings.

No image matching, spectral fitting, guest-memory changes, or timing adjustment.
"""
import argparse
import collections
import hashlib
import importlib.util
import json
import math
from pathlib import Path
import struct
import sys

REPO = Path(__file__).resolve().parents[2]
sys.dont_write_bytecode = True


def mixer_clock_sample(pic_ms, rate, initialized_ms):
    """MIXER_Mix + MIXER_FillUp's exact millisecond sample accumulator.

    MIXER_Init starts the fractional carry at zero, even if initialization is
    partway through a PIC millisecond. MIXER_FillUp narrows TickIndex to float.
    This is the sample count a FillUp at pic_ms would have generated, rather
    than the possibly older count observed before an audio callback runs.
    """
    tick = math.floor(pic_ms)
    elapsed = tick - math.floor(initialized_ms)
    if elapsed < 0:
        return None
    whole, remainder = divmod(rate, 1000)
    before = elapsed * whole + max(0, (elapsed - 1) * remainder) // 1000
    this_ms = whole + (elapsed > 0 and elapsed * remainder // 1000 > (elapsed - 1) * remainder // 1000)
    fraction = struct.unpack('f', struct.pack('f', pic_ms - tick))[0]
    return before + math.floor(fraction * this_ms)


def wave_sample(pic_ms, wave):
    value = mixer_clock_sample(pic_ms, wave['rate'], wave['mixerInitializationPicMs'])
    return None if value is None else value - wave['mixerSampleOffset']


def exe_catalog(release, packing):
    spec = importlib.util.spec_from_file_location('reference_asset_audit', REPO / 'tools/reference-audit/audit-assets.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    catalog = []
    for name, data in module.extract_release(release.read_bytes(), packing.read_text()).items():
        if not name.endswith('.EXE') or data[:2] != b'MZ':
            continue
        header = struct.unpack_from('<14H', data)
        image = data[header[4] * 16:]
        relocations = [struct.unpack_from('<HH', data, header[12] + i * 4) for i in range(header[3])]
        catalog.append(dict(name=name, image=image, relocations=relocations,
                            initial_cs=header[11], initial_ip=header[10], initial_ss=header[7], initial_sp=header[8]))
    return catalog


def identify(dispatch, catalog):
    matches = []
    for exe in catalog:
        if exe['initial_ip'] != dispatch['targetIp']:
            continue
        base = (dispatch['targetCs'] - exe['initial_cs']) & 0xffff
        if ((base + exe['initial_ss']) & 0xffff) != dispatch['ss'] or ((exe['initial_sp'] - 2) & 0xffff) != dispatch['sp']:
            continue
        image = bytearray(exe['image'])
        for offset, segment in exe['relocations']:
            at = segment * 16 + offset
            if at + 2 <= len(image):
                struct.pack_into('<H', image, at, (struct.unpack_from('<H', image, at)[0] + base) & 0xffff)
        at = ((exe['initial_cs'] * 16 + exe['initial_ip']) & 0xfffff)
        # Negative initial CS is used by COM-like packed executables.
        if exe['initial_cs'] >= 0x8000:
            at = (exe['initial_cs'] - 0x10000) * 16 + exe['initial_ip']
        if at >= 0 and image[at:at + 32].hex() == dispatch['entryBytes']:
            matches.append(dict(name=exe['name'], loadSegment=base))
    return matches


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('trace', type=Path)
    ap.add_argument('--release', type=Path, required=True)
    ap.add_argument('--packing', type=Path, required=True)
    ap.add_argument('--out', type=Path, required=True)
    args = ap.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    catalog = exe_catalog(args.release, args.packing)
    counts = collections.Counter()
    waves, videos, processes, layouts = {}, {}, {}, []
    last_sequence = -1
    timing_residuals = collections.Counter()
    accumulator_residuals = collections.Counter()
    observed_music = None
    trace_hash = hashlib.sha256()
    frames = (args.out / 'frames.jsonl').open('w')
    music = (args.out / 'music-observations.jsonl').open('w')
    dispatches = []
    current_wave = None
    with args.trace.open('rb') as file:
        for line_number, line in enumerate(file, 1):
            trace_hash.update(line)
            event = json.loads(line)
            kind = event['event']
            counts[kind] += 1
            if 'sequence' in event:
                if event['sequence'] != last_sequence + 1:
                    raise ValueError(f'Noncontiguous event sequence at line {line_number}')
                last_sequence = event['sequence']
            if kind == 'resident_layout':
                layouts.append(event)
            if kind == 'audio_block':
                current_wave = event['file']
                wave = waves.setdefault(current_wave, dict(file=current_wave, rate=event['rate'], samples=0,
                    mixerSampleOffset=event['mixedSamples'] - event['sample'],
                    mixerInitializationPicMs=event['mixerEpochMs'], blocks=0, firstPicMs=event['picMs']))
                if event['sample'] != wave['samples'] or event['rate'] != wave['rate']:
                    raise ValueError(f'Audio gap/rate change at line {line_number}')
                if event['mixedSamples'] - event['sample'] != wave['mixerSampleOffset']:
                    raise ValueError(f'Mixer/WAV sample epoch changed at line {line_number}')
                wave['samples'] += event['length']; wave['blocks'] += 1; wave['lastPicMs'] = event['picMs']
                residual = event['mixedSamples'] + event['length'] - math.floor(event['picMs'] * event['rate'] / 1000 + 1e-8)
                timing_residuals[residual] += 1
                accumulator_residual = event['mixedSamples'] + event['length'] - mixer_clock_sample(event['picMs'], event['rate'], event['mixerEpochMs'])
                accumulator_residuals[accumulator_residual] += 1
                if accumulator_residual:
                    raise ValueError(f'Mixer sample clock mismatch at line {line_number}: {accumulator_residual}')
            if kind == 'loader_dispatch':
                matches = identify(event, catalog)
                process = dict(event, executableMatches=matches,
                    executable=matches[0]['name'] if len(matches) == 1 else None,
                    waitReturns=0, firstWaitMs=None, lastWaitMs=None, capturedFrames=0, videoSpans=[])
                if current_wave:
                    process['waveSampleAtDispatch'] = wave_sample(event['picMs'], waves[current_wave])
                processes[event['process']] = process
                dispatches.append(process)
                (args.out / 'dispatches.json').write_text(json.dumps(dispatches, indent=2) + '\n')
            process = processes.get(event.get('process'))
            if process:
                process['lastObservedPicMs'] = event['picMs']
                if kind == 'dis_return' and event['function'] == 1:
                    process['waitReturns'] += 1
                    if process['firstWaitMs'] is None: process['firstWaitMs'] = event['picMs']
                    process['lastWaitMs'] = event['picMs']
            if 'order' in event:
                position = (event.get('stmikSegment'), event['order'], event['row'], event['musicFrame'])
                if position != observed_music:
                    observed_music = position
                    row = {k: event.get(k) for k in ['sequence', 'picMs', 'mixedSamples', 'process', 'order', 'row', 'musicFrame', 'musicInfo']}
                    row['observedAt'] = kind
                    if current_wave:
                        row['waveGeneratedSamples'] = event['mixedSamples'] - waves[current_wave]['mixerSampleOffset']
                    music.write(json.dumps(row, separators=(',', ':')) + '\n')
            if kind == 'video_frame':
                video = videos.setdefault(event['file'], dict(file=event['file'], frames=0, width=event['width'], height=event['height'], firstPicMs=event['picMs'], fps=event['fps']))
                if event['frame'] != video['frames']:
                    raise ValueError(f'Video frame gap/duplicate at line {line_number}')
                if [event['width'], event['height']] != [video['width'], video['height']]:
                    raise ValueError(f'Raster change inside one video at line {line_number}')
                video['frames'] += 1; video['lastPicMs'] = event['picMs']
                mapped = dict(event)
                if process:
                    process['capturedFrames'] += 1
                    spans = process['videoSpans']
                    if not spans or spans[-1]['file'] != event['file']:
                        spans.append(dict(file=event['file'], firstFrame=event['frame'], lastFrame=event['frame']))
                    spans[-1]['lastFrame'] = event['frame']
                    mapped['executable'] = process['executable']
                    mapped['sinceDispatchMs'] = event['picMs'] - process['picMs']
                    mapped['completedWaitCalls'] = process['waitReturns']
                if current_wave:
                    wave = waves[current_wave]
                    mapped['waveFile'] = current_wave
                    mapped['waveGeneratedSamples'] = event['mixedSamples'] - wave['mixerSampleOffset']
                    mapped['waveSampleAtPicTime'] = wave_sample(event['picMs'], wave)
                    mapped['waveSampleAtVerticalTime'] = wave_sample(event['verticalMs'], wave)
                frames.write(json.dumps(mapped, separators=(',', ':')) + '\n')
    frames.close(); music.close()
    for previous, following in zip(dispatches, dispatches[1:]):
        previous['nextDispatchPicMs'] = following['picMs']
        previous['dispatchIntervalMs'] = following['picMs'] - previous['picMs']
    (args.out / 'dispatches.json').write_text(json.dumps(dispatches, indent=2) + '\n')
    summary = dict(schema=1, trace=str(args.trace.resolve()), traceSha256=trace_hash.hexdigest(),
        events=dict(counts), residentLayouts=layouts, waves=list(waves.values()), videos=list(videos.values()),
        processes=dispatches, linearPicSampleResidualHistogram=dict(timing_residuals),
        mixerAccumulatorResidualHistogram=dict(accumulator_residuals),
        provenance=dict(releaseSha256=hashlib.sha256(args.release.read_bytes()).hexdigest(),
                        packingSha256=hashlib.sha256(args.packing.read_bytes()).hexdigest()),
        limitations=[
            'PIC timestamps, generated PCM sample indices, page latches, and executable dispatches are observed directly; no image/audio alignment fit is used.',
            'waveSampleAtPicTime and waveSampleAtVerticalTime reproduce the mixer millisecond accumulator, verified against every audio block. They are integer sample-boundary counts, not interpolated physical output latency.',
            'waveGeneratedSamples records how much audio was already generated at the event; it can lag the PIC clock because audio is generated in batches.',
            'verticalMs records the most recently scheduled vertical event. video_frame.picMs is the compression submission time after scanout; neither alone describes a frame with in-flight VRAM or palette writes.',
            'music-observations records memory read times, not necessarily the instruction that published a tracker tick. Public STMIK state can lead audible playback.',
            'Executable names require a unique match of relocated release entry bytes plus entry CS:IP/SS:SP; unknown matches remain null.',
            'Process dispatch and next dispatch delimit loader execution, not necessarily the exact first/last visible page; use wait/page/scanout events for those boundaries.',
        ])
    (args.out / 'summary.json').write_text(json.dumps(summary, indent=2) + '\n')
    compact = dict(schema=1, traceSha256=summary['traceSha256'], provenance=summary['provenance'],
        events=summary['events'], audio=summary['waves'], mixerAccumulatorResidualHistogram=dict(accumulator_residuals),
        videos=[dict(v, file=Path(v['file']).name) for v in summary['videos']],
        processes=[{k: p[k] for k in ['process', 'executable', 'picMs', 'waveSampleAtDispatch',
            'waitReturns', 'firstWaitMs', 'lastWaitMs', 'capturedFrames']} | dict(
                videoSpans=[dict(v, file=Path(v['file']).name) for v in p['videoSpans']]) for p in dispatches],
        limitations=summary['limitations'])
    for wave in compact['audio']: wave['file'] = Path(wave['file']).name
    (args.out / 'timing.json').write_text(json.dumps(compact, indent=2) + '\n')
    print(json.dumps(dict(out=str(args.out), events=sum(counts.values()), videoFrames=counts['video_frame'],
        identifiedProcesses=sum(p['executable'] is not None for p in dispatches), processes=len(dispatches),
        mixerAccumulatorResidualHistogram=dict(accumulator_residuals))))


if __name__ == '__main__':
    main()
