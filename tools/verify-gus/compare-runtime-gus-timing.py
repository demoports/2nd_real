#!/usr/bin/env python3
"""Compare runtime cycles with independently source-selected original calls."""
import argparse, collections, gzip, hashlib, json
from pathlib import Path
ROOT = Path(__file__).resolve().parents[2]
TRACE_SHA = 'bec18b0ff0df8bcf713154a6226dd389abb1298d83e3cdb4d9d3fad58d03e26a'
FINAL = (5242, 24536, 48798)
def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--trace', type=Path, default=ROOT / '.verification/reference/gus-timing-full/enabled/events.jsonl')
    parser.add_argument('--predictions', type=Path, default=ROOT / '.verification/stmik-runtime-timing/predictions.jsonl.gz')
    parser.add_argument('--export', type=Path, default=ROOT / '.verification/stmik-runtime-timing/export.json')
    parser.add_argument('--output', type=Path, default=ROOT / 'verification/native-stmik-gus-runtime-timing.json')
    args = parser.parse_args()
    export = json.loads(args.export.read_text())
    assert export['complete'] and sha(args.predictions) == export['predictionsSha256']
    for file, expected in export['profile']['codeSha256'].items(): assert sha(ROOT / file) == expected, file
    counts, distributions = collections.Counter(), collections.defaultdict(collections.Counter)
    examples, scans, selected_shutdowns = [], [], set()
    current, pending, tick = None, None, -1
    digest, failure = hashlib.sha256(), None
    def check(actual, expected, label):
        delta = actual - expected; distributions[label][delta] += 1
        if delta and len(examples) < 12: examples.append(dict(song=model['song'], tick=model['tick'], field=label, delta=delta))
    markers = (b'"label":"tick_call"', b'"label":"driver_enter"', b'"label":"driver_done"',
               b'"label":"channel_enter"', b'"phase":"handler-enter"', b'"event":"hardware_irq_enter"')
    try:
        with gzip.open(args.predictions, 'rt') as predictions, args.trace.open('rb') as stream:
            for raw in stream:
                assert raw.endswith(b'\n'); digest.update(raw)
                if not any(marker in raw for marker in markers): continue
                e = json.loads(raw); kind, label = e['event'], e.get('label')
                if kind == 'hardware_irq_enter':
                    if current: current['irqs'] += 1
                    continue
                if e.get('cs') != 0xb4f: continue
                if label == 'tick_call' and e['ip'] == 0x51b1:
                    assert bytes.fromhex(e['csBytes'])[0x939 - e['csBytesOffset']] == 1 and pending is None
                    tick += 1; pending = tick
                elif label == 'driver_enter' and e['ip'] == 0x5781:
                    assert current is None
                    current = dict(entry=e, active=pending, tickBefore=tick, channels=[], writes=[], irqs=0); pending = None
                elif label == 'channel_enter' and e['ip'] == 0x6fa7 and current:
                    delta = e['si'] - 0xda0
                    assert e['ds'] == 0xb4f and delta % 96 == 0 and 0 <= delta // 96 < 48
                    current['channels'].append(delta // 96)
                elif kind == 'gus_timing_state' and e['phase'] == 'handler-enter':
                    counts['allObservedRegisters'] += 1
                    if current: current['writes'].append(e)
                elif label == 'driver_done' and e['ip'] == 0x57a4:
                    assert current is not None
                    full_scan = len(current['channels']) == 48
                    if full_scan:
                        assert current['channels'] == list(range(48)); scans.append(current['tickBefore'])
                    shutdown = full_scan and tick in FINAL and tick not in selected_shutdowns
                    if current['active'] is not None or shutdown:
                        if shutdown: selected_shutdowns.add(tick)
                        model = json.loads(next(predictions))
                        song, local = (0, tick) if tick < 5243 else ((1, tick - 5243) if tick < 24537 else (2, tick - 24537))
                        assert (model['kind'], model['song'], model['tick']) == ('shutdown' if shutdown else 'active', song, local)
                        assert len(model['commands']) == len(current['writes']) and current['irqs'] == 0
                        entry = current['entry']
                        check(round(entry['picMs'] * 12019), model['timing']['entryCpuCycle'], 'entryCycles')
                        check(round(e['picMs'] * 12019), model['timing']['endpointCpuCycle'], 'endpointCycles')
                        check(e['normalInstructions'] - entry['normalInstructions'], model['timing']['instructions'], 'endpointInstructions')
                        check(e['cpuIoDelayRemoved'] - entry['cpuIoDelayRemoved'], model['timing']['ioCycles'], 'endpointIoCycles')
                        for observed, command in zip(current['writes'], model['commands']):
                            assert [observed[k] for k in ('channel', 'register', 'value', 'ip')] == [command[k] for k in ('voice', 'register', 'value', 'sourceIp')]
                            assert observed['lastCallback'] == 0 and observed['cpuCycleMax'] == 12019
                            check(round(observed['picMs'] * 12019), command['cpuCycle'], 'writeCycles')
                            check(observed['normalInstructions'] - entry['normalInstructions'], command['instructionOffset'], 'writeInstructions')
                            check(observed['cpuIoDelayRemoved'] - entry['cpuIoDelayRemoved'], command['ioCycleOffset'], 'writeIoCycles')
                        counts['shutdown' if shutdown else 'active'] += 1
                        counts['writes'] += len(model['commands']); counts['endpoints'] += 1
                    current = None
            assert next(predictions, None) is None, 'Extra runtime predictions'
        assert current is None and pending is None and tick == 48798
        assert scans == [-1, -1, -1, 5242, 5242, 24536, 24536, 48798]
        assert counts == dict(allObservedRegisters=925149, active=48799, shutdown=3, writes=924290, endpoints=48802)
        assert digest.hexdigest() == TRACE_SHA
    except Exception as error:
        failure = dict(type=type(error).__name__, message=str(error), globalTick=tick)
    complete = failure is None
    exact = complete and all(set(values) == {0} for values in distributions.values())
    report = dict(schemaVersion=1, complete=complete, exact=exact, counts=dict(counts), failure=failure,
        distributions={key: dict(sorted(value.items())) for key, value in distributions.items()}, examples=examples,
        traceSha256=digest.hexdigest(), predictionsSha256=sha(args.predictions), exporterReportSha256=sha(args.export),
        profile=export['profile'], comparatorSha256=sha(Path(__file__)),
        sourceSelection=dict(full48SlotScanTickPositions=scans, shutdownFinalTicks=sorted(selected_shutdowns)),
        scope='All924290 active/shutdown values, absolute CPU write cycles and48802 endpoints. Source plus entry/slice profile produces timings; independently source-selected trace groups are targets.',
        limitations=['Initialization859 writes remain explicitly unsupported for timing; no tick-time fallback.',
                    'No physical486/GF1 or audio-waveform equality is claimed by this timing comparison.'])
    args.output.parent.mkdir(parents=True, exist_ok=True); args.output.write_text(json.dumps(report, indent=2) + '\n')
    print(json.dumps(dict(complete=complete, exact=exact, counts=dict(counts), failure=failure, examples=examples)))
    return 0 if exact else 1

if __name__ == '__main__': raise SystemExit(main())
