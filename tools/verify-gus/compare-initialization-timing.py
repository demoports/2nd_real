#!/usr/bin/env python3
"""Audit source-counted initialization timing with independent CPU observations."""
import argparse
import collections
import hashlib
import json
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[2]
TRACE_SHA = 'bec18b0ff0df8bcf713154a6226dd389abb1298d83e3cdb4d9d3fad58d03e26a'
STARTS = {0x72e9: ('probe', 2), 0x6497: ('initialize', 67), 0x651c: ('clearVoices', 64),
          0x7294: ('pan', 16), 0x71c0: ('coldLogicalClear', 48), 0x6484: ('reset', 1)}
INIT_IPS = {0x6484, 0x6497, 0x64c1, 0x64cf, 0x64e8, 0x64f4,
            0x651c, 0x652d, 0x653d, 0x654d, 0x7294, 0x72e9, 0x7313}


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--capture', type=Path, default=ROOT / '.verification/reference/gus-timing-full')
    parser.add_argument('--output', type=Path, default=ROOT / 'verification/native-stmik-gus-initialization-timing.json')
    parser.add_argument('--profile', type=Path, default=ROOT / '.verification/stmik-initialization-timing/profile.json')
    parser.add_argument('--fixture', type=Path, default=ROOT / 'verification/fixtures/music-gus-initialization-timing.json')
    args = parser.parse_args()
    equivalence = json.loads((args.capture / 'equivalence.json').read_text())
    assert equivalence['passed'] and equivalence['sameExecutable'] and equivalence['fullPcmIdentical']
    assert equivalence['traceSha256'] == TRACE_SHA
    header = equivalence['traceHeader']
    assert header['baseIrqEnabled'] and header['baseProcessFilter'] == header['basePhysicalFilterAllowedCount'] == 0
    prediction_bytes = subprocess.check_output(['node', str(ROOT / 'tools/verify-gus/stmik-initialization-timing.mjs')])
    predictions = json.loads(prediction_bytes)['groups']
    groups, current, active_started = [], None, False
    trace_hash = hashlib.sha256()
    all_writes = 0
    with (args.capture / 'enabled/events.jsonl').open('rb') as stream:
        for line in stream:
            assert line.endswith(b'\n'), 'Truncated trace line'
            trace_hash.update(line)
            if b'"label":"tick_call"' in line:
                event = json.loads(line)
                if event['cs'] == 0xb4f and event['ip'] == 0x51b1:
                    raw = bytes.fromhex(event['csBytes'])
                    active_started |= bool(raw[0x939 - event['csBytesOffset']])
            elif b'"event":"gus_timing_state"' in line and b'"phase":"handler-enter"' in line:
                all_writes += 1
                event = json.loads(line)
                if event['cs'] != 0xb4f or not (event['ip'] in INIT_IPS or (event['ip'] == 0x71c0 and not active_started)):
                    continue
                assert event['lastCallback'] == 0 and event['cpuCycleMax'] == 12019
                cycle = round(event['picMs'] * 12019)
                assert abs(event['picMs'] * 12019 - cycle) < 0.0001
                if current is None:
                    routine, length = STARTS[event['ip']]
                    current = dict(routine=routine, length=length, anchor=event,
                                   anchorCycle=cycle, writes=[], slices=[], interrupts=[])
                first = current['anchor']
                current['writes'].append(dict(voice=event['channel'], register=event['register'], value=event['value'],
                    sourceIp=event['ip'], instructions=event['normalInstructions'] - first['normalInstructions'],
                    ioCycles=event['cpuIoDelayRemoved'] - first['cpuIoDelayRemoved'],
                    cycles=cycle - current['anchorCycle'], sliceIdDelta=event['sliceId'] - first['sliceId'],
                    irqDepth=event['observedIrqDepth']))
                if len(current['writes']) == current['length']:
                    groups.append(current); current = None
            elif current and b'"event":"gus_timing_slice"' in line:
                event = json.loads(line)
                current['slices'].append(dict(instructionOffset=event['normalInstructions'] - current['anchor']['normalInstructions'],
                    cycleOffset=round(event['picMs'] * 12019) - current['anchorCycle'], sliceId=event['sliceId']))
            elif current and (b'"event":"hardware_irq_enter"' in line or b'"event":"hardware_irq_return"' in line):
                event = json.loads(line)
                current['interrupts'].append(dict(event=event['event'], picMs=event['picMs'],
                    instructionOffset=event['normalInstructions'] - current['anchor']['normalInstructions'],
                    ioCycleOffset=event['cpuIoDelayRemoved'] - current['anchor']['cpuIoDelayRemoved']))
    assert trace_hash.hexdigest() == TRACE_SHA and all_writes == 925149
    assert current is None and active_started and len(groups) == len(predictions) == 21
    assert sum(len(group['writes']) for group in groups) == 859
    distributions = collections.defaultdict(collections.Counter)
    failures, report_groups, profile_groups, fixture_groups = [], [], [], []
    for index, (observed, predicted) in enumerate(zip(groups, predictions)):
        assert observed['routine'] == predicted['routine']
        assert len(observed['writes']) == len(predicted['commands'])
        offsets = [row['instructionOffset'] for row in observed['slices']]
        assert offsets == sorted(offsets)
        for write_index, (actual, expected) in enumerate(zip(observed['writes'], predicted['commands'])):
            assert [actual[key] for key in ('voice', 'register', 'value', 'sourceIp')] == [expected[key] for key in ('voice', 'register', 'value', 'sourceIp')]
            slice_count = sum(offset < expected['instructionOffset'] for offset in offsets)
            errors = dict(instructions=actual['instructions'] - expected['instructionOffset'],
                ioCycles=actual['ioCycles'] - expected['ioCycleOffset'],
                beforeSliceAccounting=actual['cycles'] - expected['firstWriteRelativeCycles'],
                afterSliceAccounting=actual['cycles'] - expected['firstWriteRelativeCycles'] - slice_count,
                loggedSliceCount=actual['sliceIdDelta'] - slice_count)
            for key, value in errors.items():
                distributions[key][value] += 1
            if any(errors[key] for key in ('instructions', 'ioCycles', 'afterSliceAccounting', 'loggedSliceCount')):
                failures.append(dict(group=index, write=write_index, routine=observed['routine'], sourceIp=actual['sourceIp'], errors=errors))
        report_groups.append(dict(index=index, routine=observed['routine'], writes=len(observed['writes']),
            firstWriteCpuCycle=observed['anchorCycle'], firstWriteObservedPicMs=observed['anchor']['picMs'],
            sourceCyclesThroughLastWrite=predicted['commands'][-1]['firstWriteRelativeCycles'],
            observedCyclesThroughLastWrite=observed['writes'][-1]['cycles'],
            sourceInstructionsThroughLastWrite=predicted['commands'][-1]['instructionOffset'],
            sourceIoCyclesThroughLastWrite=predicted['commands'][-1]['ioCycleOffset'],
            observedSliceCount=len(offsets), interruptEvents=observed['interrupts'],
            anchorObservedIrqDepth=observed['anchor']['observedIrqDepth']))
        profile_groups.append(dict(routine=observed['routine'], firstWriteCpuCycle=observed['anchorCycle'],
                                   sliceInstructionOffsets=offsets))
        fixture_groups.append(dict(routine=observed['routine'], writes=observed['writes'],
                                   sliceInstructionOffsets=offsets, interrupts=observed['interrupts']))
    exact = not failures and all(not group['interruptEvents'] for group in report_groups)
    bindings = {name: sha(ROOT / 'tools/verify-gus' / name) for name in (
        'stmik-initialization-timing.mjs', 'stmik-initialization-microcode.json', 'stmik-driver-microcode.json',
        'stmik-initialization-route.mjs', 'build-initialization-microcode.py')}
    provenance = dict(traceSha256=TRACE_SHA, equivalenceSha256=sha(args.capture / 'equivalence.json'),
        comparatorSha256=sha(Path(__file__)), sourceToolsSha256=bindings,
        productionInitializationSha256=sha(ROOT / 'js/audio/StmikGusInitialization.js'),
        predictionsSha256=hashlib.sha256(prediction_bytes).hexdigest())
    report = dict(schemaVersion=1, **provenance, exact=exact,
        scope='All 859 initialization writes in 21 source-PC-partitioned groups. Every group has one explicit observed first-write anchor; all subsequent offsets are generated from released instructions plus independently logged slice boundaries.',
        counts=dict(allObservedWrites=all_writes, initializationWrites=859, groups=21,
            calibratedFirstWriteAnchors=21, sourceGeneratedSubsequentWriteTimes=838,
            loggedSliceBoundaries=sum(len(group['slices']) for group in groups),
            interruptEvents=sum(len(group['interrupts']) for group in groups)),
        errors={key: dict(sorted(value.items())) for key, value in distributions.items()},
        groups=report_groups, failures=failures,
        limits=['Routine entry preludes and inter-group delays are not generated or assigned invented timestamps.',
                'Absolute first-write anchors and normal-core slice boundaries remain this pinned emulator execution calibration.',
                'This does not claim physical 486 instruction timing or GF1 analog-output equality.'])
    profile = dict(schemaVersion=1, **provenance, exact=exact,
        inputs='One absolute first-data-write cycle and source instruction offsets of normal-core slice boundaries per group. No captured write values or per-write delay table.', groups=profile_groups)
    fixture = dict(schemaVersion=1, **provenance,
        scope='Independent observed write/counter assertion targets; never imported by production.', groups=fixture_groups)
    for path, data in ((args.output, report), (args.profile, profile), (args.fixture, fixture)):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(data, indent=2) + '\n')
    print(json.dumps(dict(exact=exact, counts=report['counts'], errors=report['errors'], failures=failures[:8])))
    raise SystemExit(0 if exact else 1)


if __name__ == '__main__':
    main()
