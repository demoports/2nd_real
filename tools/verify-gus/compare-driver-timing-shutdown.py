#!/usr/bin/env python3
"""Select shutdown by source instruction scans, then check generated timing."""
import argparse
import collections
import gzip
import hashlib
import importlib.util
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
TRACE_SHA = 'bec18b0ff0df8bcf713154a6226dd389abb1298d83e3cdb4d9d3fad58d03e26a'
PREDICTIONS_SHA = '4442d309fd9b75bbb029503d671a0139505eb515277fc84e5cbc1dd3efa16058'
SOURCE_SHA = '294f0bcdd96b9ddc9605178e1d954504f4227a7d27e3efee82e30eb56865d92e'
FINAL_TICKS = (5242, 24536, 48798)
EXPECTED_SCAN_TICKS = (-1, -1, -1, 5242, 5242, 24536, 24536, 48798)


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def select_shutdowns(groups):
    """Only source channel addresses and lifecycle order select a group."""
    assert tuple(g['tickBefore'] for g in groups) == EXPECTED_SCAN_TICKS
    assert all(g['channels'] == list(range(48)) for g in groups)
    return [next(g for g in groups if g['tickBefore'] == tick) for tick in FINAL_TICKS]


def source_evidence():
    spec = importlib.util.spec_from_file_location('source_driver', ROOT / 'tools/verify-gus/stmik-driver-prototype.py')
    source = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(source)
    image = source.load_image()
    assert hashlib.sha256(image).hexdigest() == SOURCE_SHA
    sites = [
        (0x5618, 'b93000', 'Clear routine visits 48 records.'),
        (0x561d, 'bea00d', 'First source record is DS:0DA0.'),
        (0x564d, 'c6440180', 'Clear marks every record dirty.'),
        (0x5685, '83c660fec3e299', 'Stride96 and LOOP visit all records in order.'),
        (0x5692, 'fbe80af4e8e800', 'STI; CALL4AA0; CALL5781 allows IRQ delivery before the explicit dispatcher call.'),
        (0x526d, 'e81105', 'Normal service calls dispatcher5781, including from an IRQ.'),
        (0x5785, 'bea00db93000f6440180740b', 'Dispatcher scans48 records and skips clean records.'),
        (0x5797, 'e84dd4', 'Each dirty record calls2BE7, which dispatches to6FA7.'),
    ]
    for address, hexadecimal, _ in sites:
        raw = bytes.fromhex(hexadecimal)
        assert image[address:address + len(raw)] == raw
    ranges = [(0x5614, 0x569a), (0x5781, 0x57a4), (0x4aa0, 0x4ac4)]
    return dict(segmentSha256=SOURCE_SHA,
                checkedSites=[dict(ip=address, bytes=raw, meaning=meaning) for address, raw, meaning in sites],
                ranges=[dict(start=a, endExclusive=b, sha256=hashlib.sha256(image[a:b]).hexdigest()) for a, b in ranges])


def checkpoint(event):
    fields = ('sequence', 'picMs', 'cs', 'ip', 'normalInstructions', 'cpuIoDelayRemoved',
              'cpuCycles', 'cpuCycleLeft', 'cpuCycleMax', 'irqDepth', 'ss', 'sp')
    return {key: event[key] for key in fields}


def scan_trace(path):
    groups, histogram = [], collections.Counter()
    current, tick, active_irqs = None, -1, {}
    digest = hashlib.sha256()
    markers = (b'"event":"instruction"', b'"event":"gus_timing_slice"',
               b'"phase":"handler-enter"', b'"event":"hardware_irq_enter"',
               b'"event":"hardware_irq_return"')
    with path.open('rb') as stream:
        for raw in stream:
            assert raw.endswith(b'\n'), 'Truncated trace line'
            digest.update(raw)
            if not any(marker in raw for marker in markers):
                continue
            event = json.loads(raw)
            kind = event['event']
            if kind == 'hardware_irq_enter':
                assert event['irqId'] not in active_irqs
                active_irqs[event['irqId']] = {key: event[key] for key in
                    ('sequence', 'picMs', 'irqId', 'number', 'resumeCs', 'resumeIp', 'resumeSs', 'resumeSp')}
                if current:
                    current['irqsEntered'] += 1
                continue
            if kind == 'hardware_irq_return':
                assert event['irqId'] in active_irqs
                del active_irqs[event['irqId']]
                continue
            if kind == 'gus_timing_slice':
                if current:
                    current['slices'] += 1
                continue
            if event.get('cs') != 0xb4f:
                continue
            label, ip = event.get('label'), event['ip']
            if label == 'tick_call' and ip == 0x51b1:
                assert bytes.fromhex(event['csBytes'])[0x939 - event['csBytesOffset']] == 1
                tick += 1
            elif label == 'driver_enter' and ip == 0x5781:
                assert current is None
                current = dict(enter=checkpoint(event), channels=[], tickBefore=tick,
                               writes=[], slices=0, irqsEntered=0, enclosingIrqs=list(active_irqs.values()))
            elif label == 'channel_enter' and ip == 0x6fa7 and current:
                assert event['ds'] == 0xb4f
                delta = event['si'] - 0xda0
                assert delta % 96 == 0 and 0 <= delta // 96 < 48
                current['channels'].append(delta // 96)
            elif current and kind == 'gus_timing_state' and event['phase'] == 'handler-enter':
                assert event['lastCallback'] == 0 and event['cpuCycleMax'] == 12019
                current['writes'].append(dict(event=event, slices=current['slices']))
            elif label == 'driver_done' and ip == 0x57a4:
                assert current is not None
                histogram[len(current['channels'])] += 1
                if len(current['channels']) == 48:
                    assert current['channels'] == list(range(48))
                    current['done'] = checkpoint(event)
                    groups.append(current)
                current = None
    assert current is None and not active_irqs
    assert tick == FINAL_TICKS[-1]
    assert sum(histogram.values()) == 68987
    assert digest.hexdigest() == TRACE_SHA
    return groups, histogram, digest.hexdigest()


def compare_group(group, model):
    assert len(group['writes']) == len(model['commands'])
    assert group['irqsEntered'] == 0
    distributions = collections.defaultdict(collections.Counter)
    examples = []
    pairs = [(entry['event'], command, entry['slices'], False)
             for entry, command in zip(group['writes'], model['commands'])]
    pairs.append((group['done'], model, group['slices'], True))
    for event, target, slices, endpoint in pairs:
        if not endpoint:
            assert [event[k] for k in ('channel', 'register', 'value', 'ip')] == [target[k] for k in
                ('voice', 'register', 'value', 'sourceIp')]
        enter = group['enter']
        instructions = event['normalInstructions'] - enter['normalInstructions']
        io = event['cpuIoDelayRemoved'] - enter['cpuIoDelayRemoved']
        cycles = round(event['picMs'] * 12019) - round(enter['picMs'] * 12019)
        deltas = dict(
            instructions=instructions - target['instructions' if endpoint else 'instructionOffset'],
            ioCycles=io - target['ioCycles' if endpoint else 'ioCycleOffset'],
            uninterruptedCycles=cycles - target['totalCycles' if endpoint else 'entryWatchCycleOffset'],
            afterLoggedSlices=cycles - slices - target['totalCycles' if endpoint else 'entryWatchCycleOffset'])
        for key, delta in deltas.items():
            distributions[('endpoint' if endpoint else 'write') + key][delta] += 1
        if any(deltas[key] for key in ('instructions', 'ioCycles', 'afterLoggedSlices')):
            examples.append(dict(ip=event['ip'], endpoint=endpoint, deltas=deltas, loggedSlices=slices))
    return distributions, examples


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--trace', type=Path, default=ROOT / '.verification/reference/gus-timing-full/enabled/events.jsonl')
    parser.add_argument('--predictions', type=Path, default=ROOT / '.verification/stmik-driver-timing/predictions.jsonl.gz')
    parser.add_argument('--output', type=Path, default=ROOT / 'verification/native-stmik-gus-driver-timing-shutdown.json')
    args = parser.parse_args()
    source = source_evidence()
    assert sha(args.predictions) == PREDICTIONS_SHA, 'Historical predictions must remain unchanged'
    models = []
    with gzip.open(args.predictions, 'rt') as stream:
        for line in stream:
            if '"shutdown":true' in line:
                models.append(json.loads(line))
    assert [(p['song'], p['tick']) for p in models] == [(0, 5242), (1, 19293), (2, 24261)]
    groups, histogram, trace_sha = scan_trace(args.trace)
    selected = select_shutdowns(groups)
    assert [g['enter']['irqDepth'] for g in selected] == [1, 1, 0]
    assert [len(g['enclosingIrqs']) for g in selected] == [1, 1, 0]
    distributions, examples = collections.defaultdict(collections.Counter), []
    for song, (group, model) in enumerate(zip(selected, models)):
        part, failures = compare_group(group, model)
        for key, value in part.items():
            distributions[key].update(value)
        examples.extend(dict(song=song, **example) for example in failures)
    assert [len(g['writes']) for g in selected] == [42, 40, 15]
    exact_offsets = all(set(distributions[k]) == {0} for k in
        ('writeinstructions', 'writeioCycles', 'endpointinstructions', 'endpointioCycles'))
    exact_slices = all(set(distributions[k]) == {0} for k in ('writeafterLoggedSlices', 'endpointafterLoggedSlices'))
    summaries = []
    for index, group in enumerate(groups):
        summaries.append(dict(index=index, selected=group in selected, tickBefore=group['tickBefore'],
            sourceSlots=group['channels'], enter=group['enter'], done=group['done'],
            observedWrites=len(group['writes']), loggedSlices=group['slices'],
            irqEntersWithinCommit=group['irqsEntered'], enclosingIrqs=group['enclosingIrqs']))
    report = dict(schemaVersion=1, complete=True, exact=exact_offsets and exact_slices,
        scope='Three shutdown dispatcher invocations, selected independently by source instruction scans and lifecycle order. Register values, output counts and timestamps never select an invocation.',
        selection=dict(rule='First complete DS:0DA0 + 96*slot scan of slots0..47 after each song final active tick.',
            finalGlobalTicks=list(FINAL_TICKS), allFullScanTickPositions=list(EXPECTED_SCAN_TICKS),
            selectedGroupIndices=[groups.index(g) for g in selected],
            irqDelivery='The first two commits execute inside IRQ8 before the explicit clear-routine CALL at5696; source5692 enables interrupts before CALL4AA0. The finale uses the foreground clear call.'),
        counts=dict(activeTicks=48799, allDispatcherInvocations=sum(histogram.values()),
            full48SlotScans=len(groups), selectedShutdowns=3, writes=97, endpoints=3, irqEntersWithinCommits=0),
        channelVisitHistogram=dict(sorted(histogram.items())), groups=summaries,
        distributions={key: dict(sorted(value.items())) for key, value in distributions.items()}, examples=examples,
        sourceGeneratedValuesExact=True, exactInstructionAndIoOffsets=exact_offsets, exactAfterObservedSlices=exact_slices,
        traceSha256=trace_sha, predictionsSha256=PREDICTIONS_SHA, sourceEvidence=source,
        toolSha256=sha(Path(__file__)),
        limitations=['Observed slices explain residuals but are not generator inputs or an absolute scheduler.',
                    'The historical active/prefix reports and prediction stream remain unchanged.',
                    'Initialization timing, caller execution before5781 and physical-card/DAC equality are outside this proof.'])
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, indent=2) + '\n')
    print(json.dumps({key: report[key] for key in ('complete', 'exact', 'counts', 'examples')}))
    return 0 if report['exact'] else 1


if __name__ == '__main__':
    raise SystemExit(main())
