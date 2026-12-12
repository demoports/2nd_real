#!/usr/bin/env python3
"""Compare released integer note tuning with the preceding full audit."""
import gzip
import hashlib
import json
from pathlib import Path

read = lambda path: json.loads(path.read_text())
before_dir = Path('.verification/tracker-channels-retained-state')
after_dir = Path('.verification/tracker-channels-integer-tuning')
before = read(before_dir / 'compare-original/summary.json')
after = read(after_dir / 'compare-original/summary.json')
export = read(after_dir / 'ibxm/summary.json')
classes = read(after_dir / 'classification.json')
source = read(Path('verification/native-stmik-pitch.json'))
assert before['coverageComplete'] and after['coverageComplete']
assert before['comparedTicks'] == after['comparedTicks'] == [5243, 19294, 24262]
assert before['traceSha256'] == after['traceSha256'] == source['provenance']['traceSha256']
assert before['portSourceSha256'] == read(Path('verification/native-retained-state-fix.json'))['afterSourceSha256']
assert after['portSourceSha256'] == export['sourceSha256']
assert hashlib.sha256(Path('js/audio/IBXM.js').read_bytes()).hexdigest() == export['sourceSha256']
assert hashlib.sha256(Path('js/audio/SecondRealityReplay.js').read_bytes()).hexdigest() == export['retainedStateSourceSha256']
assert source['errors'] == {}
assert all(row['observerPcmIdentical'] and row['continuousStateIdentical'] for row in export['results'])
strict = ['rowTokenCount', 'rowFieldPresence', 'row.note', 'row.instrument', 'row.volume',
          'row.effect', 'row.parameter', 'semanticNoteTargets', 'semanticKeyOffs',
          'commandOffsetOnPortSampleStart', 'sourceQResetHasPortZeroStart',
          'effectMemory.shared', 'sampleAvailable', 'volume', 'channelActive', 'silentRowCounter',
          'noteTargetPeriod']
assert all(after['differences'][key]['mismatches'] == 0 for key in strict)
assert after['differences']['noteTargetPeriod']['compared'] == 18403
changed_targets = 0
examples = []
for song in range(3):
    with gzip.open(before_dir / f'ibxm/song-{song}.jsonl.gz', 'rt') as old_stream, \
         gzip.open(after_dir / f'ibxm/song-{song}.jsonl.gz', 'rt') as new_stream:
        for old_line, new_line in zip(old_stream, new_stream, strict=True):
            old, new = json.loads(old_line), json.loads(new_line)
            assert old['tick'] == new['tick']
            old_targets = [event for event in old['events'] if event['type'] == 'note-target']
            new_targets = [event for event in new['events'] if event['type'] == 'note-target']
            for a, b in zip(old_targets, new_targets, strict=True):
                assert (a['channel'], a['key'], a['instrument']) == (b['channel'], b['key'], b['instrument'])
                if a['period'] != b['period']:
                    changed_targets += 1
                    if len(examples) < 6:
                        examples.append(dict(song=song, tick=new['tick'], channel=b['channel'],
                            key=b['key'], before=a['period'], after=b['period']))
assert changed_targets > 0
fixture = Path('verification/fixtures/music-integer-pitch.json')
report = dict(
    schemaVersion=1,
    scope='STMIK compatibility uses the released note table, octave shifts and selected-instrument C2 low word; note-period and frequency division truncate. Generic IBXM tuning is unchanged.',
    beforeSourceSha256=before['portSourceSha256'], afterSourceSha256=after['portSourceSha256'],
    retainedStateSourceSha256=export['retainedStateSourceSha256'],
    traceSha256=after['traceSha256'], beforeAudit='verification/native-retained-state-fix.json',
    trackerOptions=export['trackerOptions'], fixture=str(fixture),
    fixtureSha256=hashlib.sha256(fixture.read_bytes()).hexdigest(),
    sourceModel='verification/native-stmik-pitch.json',
    coverage=dict(ticksBySong=after['comparedTicks'], totalTicks=sum(after['comparedTicks']),
        channelTicks=after['counts']['channelStates'],
        portPcmFramesValidated=sum(row['renderedSamples'] for row in export['results']),
        observerPcmIdentical=True, uninterruptedStateIdentical=True),
    strictChecks={key: after['differences'][key] for key in strict},
    changedNoteTargetPeriods=changed_targets, examples=examples,
    frequencyStateMismatches={key: dict(before=before['differences'][key]['mismatches'],
        after=after['differences'][key]['mismatches'])
        for key in ['frequencyHz.activePeriod', 'frequencyHz.zeroPeriod']},
    remainingLogicalPitchCents=classes['logicalPitchCents'],
    remainingPitchWithPortSampleActiveAndBothVolumesNonzero=classes['pitchWithPortSampleActiveAndBothVolumesNonzero'],
    limitations=[
        'Source current/base/target word state, modulation phase/arpeggio and FFFF key-off sentinels remain separate corrections.',
        'Zero-period source records can retain stale frequency while speed/sample/instrument are zero; raw mismatches remain reported.',
        'Nonzero periods and port sample activity do not prove original hardware output; no GUS waveform-equality claim is made.',
        'Frequency comparison precedes the original driver and hardware quantization.'])
Path('verification/native-integer-tuning-fix.json').write_text(json.dumps(report, indent=2) + '\n')
print(json.dumps({key: report[key] for key in ['coverage', 'changedNoteTargetPeriods', 'frequencyStateMismatches']}))
