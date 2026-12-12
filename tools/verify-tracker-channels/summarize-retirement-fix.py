#!/usr/bin/env python3
"""Check retirement state across the complete released soundtrack."""
import collections
import gzip
import hashlib
import json
from pathlib import Path

read = lambda path: json.loads(path.read_text())
before_dir = Path('.verification/tracker-channels-keyoff')
after_dir = Path('.verification/tracker-channels-retirement')
before = read(before_dir / 'compare-original/summary.json')
after = read(after_dir / 'compare-original/summary.json')
export = read(after_dir / 'ibxm/summary.json')
old_export = read(before_dir / 'ibxm/summary.json')
classes = read(after_dir / 'classification.json')
assert before['coverageComplete'] and after['coverageComplete']
assert before['comparedTicks'] == after['comparedTicks'] == [5243, 19294, 24262]
assert before['traceSha256'] == after['traceSha256']
assert before['portSourceSha256'] == read(Path('verification/native-keyoff-fix.json'))['afterSourceSha256']
assert after['portSourceSha256'] == export['sourceSha256']
assert hashlib.sha256(Path('js/audio/IBXM.js').read_bytes()).hexdigest() == export['sourceSha256']
assert export['trackerOptions']['stmikCompatibility'] is True
assert all(row['observerPcmIdentical'] and row['continuousStateIdentical'] for row in export['results'])
strict = ['rowTokenCount', 'rowFieldPresence', 'row.note', 'row.instrument', 'row.volume',
          'row.effect', 'row.parameter', 'semanticNoteTargets', 'semanticKeyOffs',
          'commandOffsetOnPortSampleStart', 'sourceQResetHasPortZeroStart',
          'effectMemory.shared', 'sampleAvailable']
assert all(after['differences'][key]['mismatches'] == 0 for key in strict)
assert before['differences']['effectMemory.shared']['mismatches'] == 60
assert classes['volumeDifferences'] == {'dormantNoPeriod': 1050}
slots = [0, 8, 1, 9, 2, 10, 3, 11]
streams = [gzip.open(after_dir / f'ibxm/song-{song}.jsonl.gz', 'rt') for song in range(3)]
residual = collections.Counter()
for line in gzip.open(after_dir / 'compare-original/original-ticks.jsonl.gz', 'rt'):
    original = json.loads(line)
    port = json.loads(next(streams[original['song']]))
    assert (original['song'], original['tick']) == (port['song'], port['tick'])
    for channel, actual in enumerate(port['channels']):
        expected = original['postTick'][slots[channel]]
        for name, source, candidate in [
            ('volume', expected['volume'], actual['volume']),
            ('channelActive', bool(expected['channelUsed']), actual['stmikChannelActive']),
            ('silentRowCounter', bytes.fromhex(expected['bytes'])[0x31], actual['stmikSilentRows'])]:
            if source != candidate:
                assert not actual['stmikInstrumentSelected'] and expected['lastInstrument'] == 0
                residual[name] += 1
assert dict(residual) == dict(volume=1050, channelActive=915, silentRowCounter=1005)
for stream in streams:
    assert next(stream, None) is None
    stream.close()
fixture_path = Path('verification/fixtures/music-silent-retirement.json')
report = dict(
    schemaVersion=1,
    scope='Packed tokens reactivate STMIK channel processing. Three eligible silent rows retire it before effect-memory updates; a later empty token can wrap its byte counter to 255. Logical retirement does not reset oscillator phase.',
    beforeSourceSha256=before['portSourceSha256'], afterSourceSha256=after['portSourceSha256'],
    traceSha256=after['traceSha256'], beforeAudit='verification/native-keyoff-fix.json',
    trackerOptions=export['trackerOptions'], fixture=str(fixture_path),
    fixtureSha256=hashlib.sha256(fixture_path.read_bytes()).hexdigest(),
    sourceModel='verification/native-stmik-retirement.json',
    coverage=dict(ticksBySong=after['comparedTicks'], totalTicks=sum(after['comparedTicks']),
        channelTicks=after['counts']['channelStates'],
        portPcmFramesValidated=sum(row['renderedSamples'] for row in export['results']),
        observerPcmIdentical=True, uninterruptedStateIdentical=True),
    strictChecks={key: after['differences'][key] for key in strict},
    sharedMemoryMismatches=dict(before=60, after=0),
    residualStateDifferencesBeforeFirstInstrument=dict(residual),
    pcmUnchangedBySong=[a['pcmPerTickLeftThenRightSha256'] == b['pcmPerTickLeftThenRightSha256']
        for a, b in zip(old_export['results'], export['results'])],
    limitations=[
        'Remaining dormant volume/counter/active differences occur before the first instrument and need cross-song retained-state carry.',
        'Native current/base/target integer pitch and modulation remain separate corrections.',
        'Logical retirement is not an immediate GUS stop; hardware allocation/ramp cleanup needs the released driver.',
        'Observer PCM equivalence is port versus port, not reference waveform equality.'])
Path('verification/native-retirement-fix.json').write_text(json.dumps(report, indent=2) + '\n')
print(json.dumps({key: report[key] for key in ['coverage', 'sharedMemoryMismatches',
    'residualStateDifferencesBeforeFirstInstrument', 'pcmUnchangedBySong']}))
