#!/usr/bin/env python3
"""Compare the complete generated command/cycle stream in original source order."""
import argparse, collections, gzip, hashlib, json
from pathlib import Path
ROOT = Path(__file__).resolve().parents[2]
TRACE_SHA = 'bec18b0ff0df8bcf713154a6226dd389abb1298d83e3cdb4d9d3fad58d03e26a'
def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--trace', type=Path, default=ROOT / '.verification/reference/gus-timing-full/enabled/events.jsonl')
    parser.add_argument('--predictions', type=Path, default=ROOT / '.verification/stmik-complete-timing/predictions.jsonl.gz')
    parser.add_argument('--export', type=Path, default=ROOT / '.verification/stmik-complete-timing/export.json')
    parser.add_argument('--output', type=Path, default=ROOT / 'verification/native-stmik-gus-complete-timing.json')
    args = parser.parse_args()
    export = json.loads(args.export.read_text())
    assert export['complete'] and sha(args.predictions) == export['predictionsSha256']
    for file, expected in export['codeSha256'].items(): assert sha(ROOT / file) == expected, file
    counts, cycles, examples = collections.Counter(), collections.defaultdict(collections.Counter), []
    song_ticks, digest, failure = [0, 0, 0], hashlib.sha256(), None
    record, index, previous = None, 0, -1
    def next_command(predictions):
        nonlocal record, index
        while record is None or index == len(record['commands']):
            line = next(predictions, None)
            if line is None: return None
            record = json.loads(line); index = 0
            assert record['timing']['supported'] is True
            kind = record['kind']; counts['groups'] += 1
            if kind == 'active':
                assert record['tick'] == song_ticks[record['song']]
                song_ticks[record['song']] += 1
            elif kind == 'shutdown':
                assert record['song'] == counts[kind]
                assert record['tick'] == [5242, 19293, 24261][record['song']]
            else:
                assert kind == 'initialization' and record['initializationIndex'] == counts[kind]
            counts[kind] += 1
            counts['generatedWrites'] += len(record['commands'])
        command = record['commands'][index]; index += 1
        return command
    try:
        with gzip.open(args.predictions, 'rt') as predictions, args.trace.open('rb') as stream:
            for raw in stream:
                assert raw.endswith(b'\n'); digest.update(raw)
                if b'"phase":"handler-enter"' not in raw: continue
                event = json.loads(raw)
                assert event['event'] == 'gus_timing_state' and event['cs'] == 0xb4f
                assert event['lastCallback'] == 0 and event['cpuCycleMax'] == 12019
                command = next_command(predictions)
                assert command is not None, 'Original stream has extra writes'
                expected = [command[key] for key in ('voice', 'register', 'value', 'sourceIp')]
                actual = [event[key] for key in ('channel', 'register', 'value', 'ip')]
                assert expected == actual, (counts['observedWrites'], expected, actual)
                assert isinstance(command['cpuCycle'], int) and command['cpuCycle'] > previous
                previous = command['cpuCycle']
                delta = round(event['picMs'] * 12019) - command['cpuCycle']
                cycles[record['kind']][delta] += 1
                if delta and len(examples) < 12:
                    examples.append(dict(kind=record['kind'], song=record.get('song'), tick=record.get('tick'),
                                         initializationIndex=record.get('initializationIndex'), ip=event['ip'], delta=delta))
                counts['observedWrites'] += 1
            assert next_command(predictions) is None, 'Generated stream has extra writes'
        assert counts == dict(groups=48823, active=48799, shutdown=3, initialization=21,
                              generatedWrites=925149, observedWrites=925149)
        assert song_ticks == [5243, 19294, 24262]
        assert digest.hexdigest() == TRACE_SHA
    except Exception as error:
        failure = dict(type=type(error).__name__, message=str(error))
    complete = failure is None
    exact = complete and all(set(values) == {0} for values in cycles.values())
    report = dict(schemaVersion=1, complete=complete, exact=exact, counts=dict(counts), songTicks=song_ticks,
        cycleResiduals={kind: dict(sorted(values.items())) for kind, values in cycles.items()}, examples=examples, failure=failure,
        traceSha256=digest.hexdigest(), predictionsSha256=sha(args.predictions), exporterReportSha256=sha(args.export),
        comparatorSha256=sha(Path(__file__)), codeSha256=export['codeSha256'],
        activeProfile=export['activeProfile'], initializationProfile=export['initializationProfile'],
        frozenEndpointProofSha256=sha(ROOT / 'verification/native-stmik-gus-runtime-timing.json'),
        scope='All925149 register tuples and absolute CPU write cycles compared in exact global order. Complete source factory consumes no captured commands or per-write times; observations are targets only.',
        limitations=['RAM upload groups remain aggregate at a separately specified muted boundary; lifecycle timing remains external.',
            'Initialization has21 measured first-data-write anchors; source routine entry/return timestamps are not inferred.',
            'The frozen active/shutdown endpoint proof remains separate and unchanged.'])
    args.output.parent.mkdir(parents=True, exist_ok=True); args.output.write_text(json.dumps(report, indent=2) + '\n')
    print(json.dumps(dict(complete=complete, exact=exact, counts=dict(counts), failure=failure, examples=examples)))
    return 0 if exact else 1

if __name__ == '__main__': raise SystemExit(main())
