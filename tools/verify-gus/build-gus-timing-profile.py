#!/usr/bin/env python3
"""Measure source dispatcher entries/slices; never store per-write times or values."""
import argparse, base64, bisect, collections, hashlib, json, math, shutil, subprocess, tempfile, zlib
from pathlib import Path
ROOT = Path(__file__).resolve().parents[2]
TRACE_SHA = 'bec18b0ff0df8bcf713154a6226dd389abb1298d83e3cdb4d9d3fad58d03e26a'
PACK_SHA = 'cffb5839d0660f646c2474ff46452543997c3fc9469fa64401556c2d271aa63b'
FINAL_TICKS = (5242, 24536, 48798)
CODE = ['js/audio/SecondRealityGusProgram.js', 'js/audio/IBXM.js', 'js/audio/StmikGusDriver.js',
        'js/audio/StmikGusSamples.js', 'js/audio/StmikGusInitialization.js',
        'js/audio/SecondRealitySoundtrack.js', 'js/audio/SecondRealityNativeClock.js',
        'js/audio/StmikGusTiming.js', 'js/audio/StmikGusTimingMicrocode.js',
        'js/audio/StmikGusTiming486.js', 'js/audio/StmikGusTimingProfileCodec.js']

def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def varint(value):
    assert isinstance(value, int) and 0 <= value <= (1 << 53) - 1
    result = bytearray()
    while value >= 128:
        result.append((value & 127) | 128); value >>= 7
    result.append(value)
    return result

def song_tick(index):
    return (0, index) if index < 5243 else ((1, index - 5243) if index < 24537 else (2, index - 24537))

def measure(trace):
    active, scans, current, pending = [], [], None, None
    tick, digest, histogram = -1, hashlib.sha256(), collections.Counter()
    markers = (b'"label":"tick_call"', b'"label":"driver_enter"', b'"label":"driver_done"',
               b'"label":"channel_enter"', b'"event":"gus_timing_slice"',
               b'"phase":"handler-enter"', b'"event":"hardware_irq_enter"')
    with trace.open('rb') as stream:
        for raw in stream:
            assert raw.endswith(b'\n'), 'Truncated trace'
            digest.update(raw)
            if not any(marker in raw for marker in markers): continue
            e = json.loads(raw); kind, label = e['event'], e.get('label')
            if kind == 'hardware_irq_enter':
                if current: current['irqs'] += 1
                continue
            if kind == 'gus_timing_slice':
                if current: current['slices'].append(e['normalInstructions'] - current['entry']['normalInstructions'])
                continue
            if e.get('cs') != 0xb4f: continue
            if label == 'tick_call' and e['ip'] == 0x51b1:
                assert bytes.fromhex(e['csBytes'])[0x939 - e['csBytesOffset']] == 1
                assert pending is None
                tick += 1; pending = tick
            elif label == 'driver_enter' and e['ip'] == 0x5781:
                assert current is None
                current = dict(entry=e, tickBefore=tick, activeTick=pending, channels=[], slices=[], irqs=0, writes=0)
                pending = None
            elif label == 'channel_enter' and e['ip'] == 0x6fa7 and current:
                assert e['ds'] == 0xb4f
                delta = e['si'] - 0xda0
                assert delta % 96 == 0 and 0 <= delta // 96 < 48
                current['channels'].append(delta // 96)
            elif current and kind == 'gus_timing_state' and e['phase'] == 'handler-enter':
                assert e['lastCallback'] == 0 and e['cpuCycleMax'] == 12019
                offset = e['normalInstructions'] - current['entry']['normalInstructions']
                # Handler is after its OUT. A slice before the successor has
                # the same counter and must not be charged to this write.
                assert bisect.bisect_left(current['slices'], offset) == len(current['slices'])
                current['writes'] += 1
            elif label == 'driver_done' and e['ip'] == 0x57a4:
                assert current is not None
                entry = current['entry']
                current['instructions'] = e['normalInstructions'] - entry['normalInstructions']
                current['ioCycles'] = e['cpuIoDelayRemoved'] - entry['cpuIoDelayRemoved']
                current['endpointCycles'] = round(e['picMs'] * 12019)
                assert bisect.bisect_right(current['slices'], current['instructions']) == len(current['slices'])
                histogram[len(current['channels'])] += 1
                if current['activeTick'] is not None: active.append(current)
                if len(current['channels']) == 48:
                    assert current['channels'] == list(range(48))
                    scans.append(current)
                current = None
    assert current is None and pending is None and tick == 48798
    assert digest.hexdigest() == TRACE_SHA
    assert len(active) == 48799 and sum(histogram.values()) == 68987
    assert tuple(row['tickBefore'] for row in scans) == (-1, -1, -1, 5242, 5242, 24536, 24536, 48798)
    shutdown = [next(row for row in scans if row['tickBefore'] == tick) for tick in FINAL_TICKS]
    assert [row['entry']['irqDepth'] for row in shutdown] == [1, 1, 0]
    selected = sorted(active + shutdown, key=lambda row: row['entry']['sequence'])
    assert len(selected) == 48802 and sum(row['writes'] for row in selected) == 924290
    assert all(row['irqs'] == 0 for row in selected)
    return selected, scans, histogram

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--trace', type=Path, default=ROOT / '.verification/reference/gus-timing-full/enabled/events.jsonl')
    parser.add_argument('--output', type=Path, default=ROOT / 'js/audio/StmikGusTiming486Profile.js')
    parser.add_argument('--report', type=Path, default=ROOT / 'verification/native-stmik-gus-timing-profile.json')
    parser.add_argument('--node', default=shutil.which('node'))
    args = parser.parse_args()
    assert args.node, 'Node is required to derive production source paths'
    assert sha(ROOT / 'data/MAIN/DATA/REALITY.FC') == PACK_SHA
    with tempfile.TemporaryDirectory(prefix='stmik-timing-paths-') as directory:
        output = Path(directory) / 'paths.jsonl'
        subprocess.run([args.node, str(ROOT / 'tools/verify-gus/export-gus-timing-paths.mjs'), str(output)], check=True)
        paths = [json.loads(line) for line in output.read_text().splitlines()]
    measured, scans, histogram = measure(args.trace)
    assert len(paths) == len(measured)
    dictionary, indices, records, maximum_grid_error = [], {}, [], 0
    for expected, observed in zip(paths, measured):
        shutdown = observed['activeTick'] is None
        song, tick = song_tick(observed['tickBefore'])
        assert (expected['kind'], expected['song'], expected['tick']) == ('shutdown' if shutdown else 'active', song, tick)
        assert expected['instructions'] == observed['instructions'] and expected['ioCycles'] == observed['ioCycles']
        entry = observed['entry']['picMs'] * 12019
        maximum_grid_error = max(maximum_grid_error, abs(entry - round(entry)))
        assert abs(entry - round(entry)) <= 0.00001
        assert observed['endpointCycles'] == round(entry) + observed['instructions'] + observed['ioCycles'] + len(observed['slices'])
        key = expected['branchKey']
        if key not in indices: indices[key] = len(dictionary); dictionary.append(key)
        records.append((round(entry), observed['instructions'], observed['ioCycles'], indices[key], observed['slices']))
    packed = bytearray(b'SRGT\x01') + varint(len(dictionary))
    for key in dictionary:
        bit_count, hexadecimal = key.split(':'); bits = int(bit_count, 16); raw = bytes.fromhex(hexadecimal)
        assert len(raw) == math.ceil(bits / 8)
        packed += varint(bits) + raw
    packed += varint(len(records)); previous = 0
    for entry, instructions, io, branch, slices in records:
        assert entry > previous
        for value in (entry - previous, instructions, io, branch, len(slices)): packed += varint(value)
        previous, last = entry, 0
        for offset in slices:
            assert 0 <= last <= offset <= instructions
            packed += varint(offset - last); last = offset
    metadata = dict(schemaVersion=1, profileId='normal486-stmik-driver-v1', program='normal', pacing='486dx33',
        looping=False, cpuCyclesPerMs=12019, activeTicks=48799, shutdowns=3, records=48802, writes=924290,
        slices=sum(len(row[-1]) for row in records), branchPaths=len(dictionary), packedBytes=len(packed),
        packedSha256=hashlib.sha256(packed).hexdigest(), scorePackSha256=PACK_SHA, traceSha256=TRACE_SHA,
        sourceSegmentSha256='294f0bcdd96b9ddc9605178e1d954504f4227a7d27e3efee82e30eb56865d92e',
        historicalTableSha256='a69212dccffd12a1c57722ec482059ed3f88cb53fa168189cf8da7e4c4ee82c6',
        codeSha256={file: sha(ROOT / file) for file in CODE}, builderSha256=sha(Path(__file__)),
        sourcePathExporterSha256=sha(ROOT / 'tools/verify-gus/export-gus-timing-paths.mjs'))
    encoded = base64.b64encode(packed).decode()
    chunks = [encoded[index:index + 120] for index in range(0, len(encoded), 120)]
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text('// Generated dispatcher-entry/slice profile; no captured per-write time/value table.\n'
        + 'export const STMIK_GUS_486_PROFILE = Object.freeze(' + json.dumps(metadata, separators=(',', ':')) + ');\n'
        + 'export const STMIK_GUS_486_PACKED =\n  ' + ' +\n  '.join(repr(chunk) for chunk in chunks) + ';\n')
    report = dict(schemaVersion=1, complete=True, exact=True, metadata=metadata,
        counts=dict(records=48802, activeTicks=48799, shutdowns=3, calibratedWrites=924290,
            writeBoundaryChecks=sum(row['writes'] for row in measured), endpointBoundaryChecks=48802,
            slices=metadata['slices'], maximumSlices=max(len(row[-1]) for row in records),
            allDispatcherInvocations=sum(histogram.values()), full48SlotScans=len(scans)),
        selector=dict(rule='Active: first dispatcher after tick_call. Shutdown: first full48-slot source scan after each final song tick.',
            fullScanTickPositions=[row['tickBefore'] for row in scans], selectedScanIndices=[3, 5, 7],
            shutdownEntryIrqDepths=[1, 1, 0], irqsEnteringSelectedCommits=0),
        boundaryRule=dict(write='sliceInstructionOffset < writeInstructionOffset', endpoint='sliceInstructionOffset <= totalInstructions'),
        maximumEntryCycleGridError=maximum_grid_error, rawVarintBytes=len(packed), optionalZlibBytes=len(zlib.compress(packed, 9)),
        generatedModuleSha256=sha(args.output), firstEntryCycle=records[0][0], lastEntryCycle=records[-1][0],
        scope='Source-generated conditional paths plus measured entry cycles and instruction slice boundaries. No per-write delay/value/time table. Reproduces the prior temporary boundary assessment.',
        limitations=['Initialization859 writes remain explicitly untimed.',
            'Specific to pinned normal486 nonloop score/core; not an arbitrary CPU/PIC scheduler.',
            'Runtime authenticates score/profile and checks paths/counts; code-file hashes are enforced by build/comparison tools, not imported-module text fetching.'])
    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text(json.dumps(report, indent=2) + '\n')
    print(json.dumps(dict(complete=True, records=len(records), slices=metadata['slices'], branchPaths=len(dictionary),
                         packedBytes=len(packed), sha256=metadata['packedSha256'])))

if __name__ == '__main__': main()
