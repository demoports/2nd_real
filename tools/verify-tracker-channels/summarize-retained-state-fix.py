#!/usr/bin/env python3
"""Bind native song handoffs to full-channel and source-only evidence."""
import hashlib
import json
from pathlib import Path

read = lambda path: json.loads(path.read_text())
before_dir = Path('.verification/tracker-channels-retirement')
after_dir = Path('.verification/tracker-channels-retained-state')
before = read(before_dir / 'compare-original/summary.json')
after = read(after_dir / 'compare-original/summary.json')
old_export = read(before_dir / 'ibxm/summary.json')
export = read(after_dir / 'ibxm/summary.json')
classes = read(after_dir / 'classification.json')
fixture_path = Path('verification/fixtures/music-retained-state.json')
fixture = read(fixture_path)
assert before['coverageComplete'] and after['coverageComplete']
assert before['comparedTicks'] == after['comparedTicks'] == [5243, 19294, 24262]
assert before['traceSha256'] == after['traceSha256'] == fixture['provenance']['traceSha256']
assert before['portSourceSha256'] == read(Path('verification/native-retirement-fix.json'))['afterSourceSha256']
assert after['portSourceSha256'] == export['sourceSha256']
assert hashlib.sha256(Path('js/audio/IBXM.js').read_bytes()).hexdigest() == export['sourceSha256']
assert hashlib.sha256(Path('js/audio/SecondRealityReplay.js').read_bytes()).hexdigest() == export['retainedStateSourceSha256']
assert export['trackerOptions']['stmikCompatibility'] is True
assert all(row['observerPcmIdentical'] and row['continuousStateIdentical'] for row in export['results'])
strict = ['rowTokenCount', 'rowFieldPresence', 'row.note', 'row.instrument', 'row.volume',
          'row.effect', 'row.parameter', 'semanticNoteTargets', 'semanticKeyOffs',
          'commandOffsetOnPortSampleStart', 'sourceQResetHasPortZeroStart',
          'effectMemory.shared', 'sampleAvailable', 'volume', 'channelActive', 'silentRowCounter']
assert all(after['differences'][key]['mismatches'] == 0 for key in strict)
assert classes['volumeDifferences'] == {}
assert fixture['handoffFieldsChecked'] == 64
for song in range(1, 3):
    assert fixture['songs'][song]['initial'] == fixture['songs'][song - 1]['final']
pcm_unchanged = all(a['pcmPerTickLeftThenRightSha256'] == b['pcmPerTickLeftThenRightSha256']
    for a, b in zip(old_export['results'], export['results']))
assert pcm_unchanged
report = dict(
    schemaVersion=1,
    scope='Native normal non-looping playback derives and retains channel volume and silence counters across song boundaries. Both handoffs are prepared during loading and reused by continuous playback and direct seeks. Captured channel values are never production inputs.',
    beforeSourceSha256=before['portSourceSha256'], afterSourceSha256=after['portSourceSha256'],
    retainedStateSourceSha256=export['retainedStateSourceSha256'],
    traceSha256=after['traceSha256'], beforeAudit='verification/native-retirement-fix.json',
    trackerOptions=export['trackerOptions'], fixture=str(fixture_path),
    fixtureSha256=hashlib.sha256(fixture_path.read_bytes()).hexdigest(),
    originalHandoffs=dict(count=2, channelFieldsChecked=fixture['handoffFieldsChecked']),
    coverage=dict(ticksBySong=after['comparedTicks'], totalTicks=sum(after['comparedTicks']),
        channelTicks=after['counts']['channelStates'],
        portPcmFramesValidated=sum(row['renderedSamples'] for row in export['results']),
        observerPcmIdentical=True, uninterruptedStateIdentical=True),
    strictChecks={key: after['differences'][key] for key in strict},
    eliminatedDifferences={key: dict(before=before['differences'][key]['mismatches'], after=0)
        for key in ['volume', 'channelActive', 'silentRowCounter']},
    unchangedCapturedPortPcm=pcm_unchanged,
    limitations=[
        'These equality checks cover logical channel state, not GUS gain or ramp output.',
        'Native integer pitch, modulation, driver integration and exact hardware write timing remain separate work.',
        'Retained-state derivation currently follows only the calibrated complete normal 486 route with looping disabled.',
        'Observer PCM identity is instrumented versus uninstrumented port playback, not original waveform equality.'])
Path('verification/native-retained-state-fix.json').write_text(json.dumps(report, indent=2) + '\n')
print(json.dumps({key: report[key] for key in ['coverage', 'eliminatedDifferences', 'unchangedCapturedPortPcm']}))
