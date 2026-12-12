#!/usr/bin/env python3
"""Bind the key-off sample/volume correction to the complete original audit."""
import collections
import gzip
import hashlib
import json
from pathlib import Path

read = lambda path: json.loads(path.read_text())
before_dir = Path('.verification/tracker-channels-k-timing')
after_dir = Path('.verification/tracker-channels-keyoff')
before = read(before_dir / 'compare-original/summary.json')
after = read(after_dir / 'compare-original/summary.json')
old_export = read(before_dir / 'ibxm/summary.json')
export = read(after_dir / 'ibxm/summary.json')
old_classes = read(before_dir / 'classification.json')
classes = read(after_dir / 'classification.json')
fixture_path = Path('verification/fixtures/music-keyoff.json')
fixture = read(fixture_path)
source_model = read(Path('verification/native-stmik-retirement.json'))
assert before['coverageComplete'] and after['coverageComplete']
assert before['comparedTicks'] == after['comparedTicks'] == [5243, 19294, 24262]
assert before['traceSha256'] == after['traceSha256'] == fixture['provenance']['traceSha256']
assert before['portSourceSha256'] == read(Path('verification/native-k-timing-fix.json'))['afterSourceSha256']
assert after['portSourceSha256'] == export['sourceSha256']
assert hashlib.sha256(Path('js/audio/IBXM.js').read_bytes()).hexdigest() == export['sourceSha256']
assert export['trackerOptions']['stmikCompatibility'] is True
assert all(row['observerPcmIdentical'] and row['continuousStateIdentical'] for row in export['results'])
assert source_model['errors'] == {}
strict = ['rowTokenCount', 'rowFieldPresence', 'row.note', 'row.instrument', 'row.volume',
          'row.effect', 'row.parameter', 'semanticNoteTargets', 'semanticKeyOffs',
          'commandOffsetOnPortSampleStart', 'sourceQResetHasPortZeroStart']
assert all(after['differences'][key]['mismatches'] == 0 for key in strict)
assert classes['volumeDifferences'] == {'dormantNoPeriod': 1050}
slots = [0, 8, 1, 9, 2, 10, 3, 11]
cases = collections.defaultdict(list)
for case in fixture['cases']:
    cases[case['song'], case['tick']].append(case)
checks = collections.Counter()
for song in range(3):
    for line in gzip.open(after_dir / f'ibxm/song-{song}.jsonl.gz', 'rt'):
        state = json.loads(line)
        for case in cases.get((song, state['tick']), []):
            actual = state['channels'][slots.index(case['slot'])]
            selected = case['input']['lastInstrument'] != 0
            assert actual['stmikInstrumentSelected'] == selected
            assert actual['stmikSampleAvailable'] is False
            assert actual['keyOn'] is False and actual['mixedAmplitude'] == 0
            checks['inputs'] += 1
            if selected:
                assert actual['volume'] == case['after']['volume'] == 0
                checks['effectiveCuts'] += 1
            else:
                checks['beforeInstrumentSelection'] += 1
assert dict(checks) == dict(inputs=128, effectiveCuts=106, beforeInstrumentSelection=22)
pcm_unchanged = all(a['pcmPerTickLeftThenRightSha256'] == b['pcmPerTickLeftThenRightSha256']
                    for a, b in zip(old_export['results'], export['results']))
assert pcm_unchanged
report = dict(
    schemaVersion=1,
    scope='STMIK key-off clears logical current volume and sample availability; explicit volume follows the cut, and volume inputs before instrument selection are ignored. Generic IBXM behavior is unchanged.',
    beforeSourceSha256=before['portSourceSha256'], afterSourceSha256=after['portSourceSha256'],
    traceSha256=after['traceSha256'], beforeAudit='verification/native-k-timing-fix.json',
    trackerOptions=export['trackerOptions'], fixture=str(fixture_path),
    fixtureSha256=hashlib.sha256(fixture_path.read_bytes()).hexdigest(),
    sourceModel='verification/native-stmik-retirement.json',
    coverage=dict(ticksBySong=after['comparedTicks'], totalTicks=sum(after['comparedTicks']),
        channelTicks=after['counts']['channelStates'],
        portPcmFramesValidated=sum(row['renderedSamples'] for row in export['results']),
        observerPcmIdentical=True, uninterruptedStateIdentical=True),
    strictChecks={key: after['differences'][key] for key in strict},
    keyOffChecks=dict(checks),
    volumeClassification=dict(before=old_classes['volumeDifferences'], after=classes['volumeDifferences']),
    rawVolumeMismatches=dict(before=before['differences']['volume']['mismatches'],
        after=after['differences']['volume']['mismatches']),
    unchangedCapturedPortPcm=pcm_unchanged,
    retainedMemoryDifferences=after['differences']['effectMemory.shared'],
    limitations=[
        'The source FFFF current/base/target period representation is deferred to integer-pitch compatibility.',
        'Dormant volume carried between songs and silent-channel retirement remain separate corrections.',
        'The current software mixer already muted these cuts; this state correction does not reproduce original GUS ramp tails.',
        'PCM checks compare port executions, not the original emulator or physical card waveform.'])
Path('verification/native-keyoff-fix.json').write_text(json.dumps(report, indent=2) + '\n')
print(json.dumps({key: report[key] for key in ['coverage', 'keyOffChecks', 'rawVolumeMismatches', 'unchangedCapturedPortPcm']}))
