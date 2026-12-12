#!/usr/bin/env python3
"""Bind complete native pitch equality to a fresh observed production export."""
import gzip
import hashlib
import json
from pathlib import Path

read = lambda path: json.loads(path.read_text())
sha = lambda path: hashlib.sha256(path.read_bytes()).hexdigest()
before_dir = Path('.verification/tracker-channels-integer-tuning')
after_dir = Path('.verification/tracker-channels-modulation')
before = read(before_dir / 'compare-original/summary.json')
after = read(after_dir / 'compare-original/summary.json')
old_export = read(before_dir / 'ibxm/summary.json')
export = read(after_dir / 'ibxm/summary.json')
classes = read(after_dir / 'classification.json')
source_path = Path('verification/native-stmik-pitch.json')
source = read(source_path)
handoff_path = Path('verification/fixtures/music-retained-state.json')
handoff = read(handoff_path)
control_path = Path('verification/music-channel-trace-equivalence.json')
control = read(control_path)
assert before['coverageComplete'] and after['coverageComplete']
assert before['comparedTicks'] == after['comparedTicks'] == [5243, 19294, 24262]
assert after['counts']['channelStates'] == 390392
assert before['traceSha256'] == after['traceSha256'] == source['provenance']['traceSha256']
assert classes['traceSha256'] == handoff['provenance']['traceSha256'] == after['traceSha256']
assert before['portSourceSha256'] == read(Path('verification/native-integer-tuning-fix.json'))['afterSourceSha256']
assert after['portSourceSha256'] == export['sourceSha256'] == sha(Path('js/audio/IBXM.js'))
assert export['retainedStateSourceSha256'] == sha(Path('js/audio/SecondRealityReplay.js'))
assert export['trackerOptions'] == {'stmikCompatibility': True}
assert [row['ticks'] for row in export['results']] == after['comparedTicks']
assert sum(row['channelStates'] for row in export['results']) == 390392
assert sum(row['renderedSamples'] for row in export['results']) == 43381003
assert all(row['observerPcmIdentical'] and row['continuousStateIdentical'] for row in export['results'])
assert source['errors'] == {} and control['passed']
assert handoff['handoffFieldsChecked'] == 128
for song in (1, 2):
    assert handoff['songs'][song]['initial'] == handoff['songs'][song - 1]['final']

logical = ['rowTokenCount', 'rowFieldPresence', 'row.note', 'row.instrument', 'row.volume',
    'row.effect', 'row.parameter', 'semanticNoteTargets', 'semanticKeyOffs',
    'commandOffsetOnPortSampleStart', 'sourceQResetHasPortZeroStart', 'noteTargetPeriod',
    'effectMemory.shared', 'sampleAvailable', 'volume', 'channelActive', 'silentRowCounter']
pitch = ['pitch.' + field for field in ['currentPeriod', 'basePeriod', 'targetPeriod',
    'sourceFrequencyHz', 'speed', 'c2Rate', 'vibratoPhase', 'vibratoMemory',
    'portamentoMemory', 'playbackFrequencyHz']]
for key in logical + pitch + ['pitch.staleFrequencyHasStoppedPlayback']:
    assert after['differences'][key]['mismatches'] == 0, key
    assert after['differences'][key]['compared'] > 0, key
for key in pitch + ['effectMemory.shared', 'sampleAvailable', 'volume', 'channelActive', 'silentRowCounter']:
    assert after['differences'][key]['compared'] == 390392, key
for key in logical:
    assert after['differences'][key]['compared'] == before['differences'][key]['compared'], key
assert after['counts']['row_note'] == after['counts']['note_apply'] == 35840
assert after['differences']['noteTargetPeriod']['compared'] == classes['counts']['semanticTargets'] == 18403
assert classes['counts']['keyOffs'] == 128
assert after['differences']['commandOffsetOnPortSampleStart']['compared'] == 15015
assert after['counts']['sourcePredictedQRetriggers'] == 165
assert after['counts']['portQRetriggers'] == 160
assert after['counts']['sourceQCoincidentPortNewNoteStarts'] == 5
assert after['differences']['sourcePredictedQRetriggers']['mismatches'] == 5
assert classes['volumeDifferences'] == {}
assert classes['pendingStateDifferences'] == {'instrument.pendingSD': 16, 'note.pendingSD': 1271}
for key in ['logicalPitchCents', 'pitchWithPortSampleActiveAndBothVolumesNonzero']:
    assert classes[key]['count'] > 0
    assert classes[key]['minimum'] == classes[key]['maximum'] == classes[key]['median'] == 0

# Inspect every stale-frequency export record, rather than trusting only its
# aggregate count. Stored Hz must remain separate from stopped playback.
stale, stale_count = [], 0
for song, expected_count in enumerate(after['comparedTicks']):
    count = 0
    with gzip.open(after_dir / f'ibxm/song-{song}.jsonl.gz', 'rt') as stream:
        for line in stream:
            tick = json.loads(line)
            assert (tick['song'], tick['tick']) == (song, count)
            count += 1
            for channel in tick['channels']:
                if channel['sourceCurrentPeriod'] == 0 and channel['sourceFrequencyHz']:
                    assert channel['sourceSpeed'] == channel['frequencyHz'] == 0
                    assert not channel['stmikSampleAvailable'] and not channel['stmikInstrumentSelected']
                    stale_count += 1
                    if len(stale) < 8:
                        stale.append(dict(song=song, tick=tick['tick'], channel=channel['channel'],
                            storedFrequencyHz=channel['sourceFrequencyHz'], playbackFrequencyHz=channel['frequencyHz'],
                            speed=channel['sourceSpeed'], c2Rate=channel['sourceC2Rate']))
    assert count == expected_count
assert stale_count == after['counts']['zeroPeriodRetainedFrequency'] == 1998
assert after['differences']['pitch.staleFrequencyHasStoppedPlayback']['compared'] == stale_count
assert after['maximumClockDifferenceMs'] == before['maximumClockDifferenceMs']

report = dict(schemaVersion=1,
    scope='All native normal-route sequencer ticks: exact current/base/target period, stored frequency, fixed-point speed, C2 rate, vibrato phase, H/G memory and effective playback frequency. Prior raw-input/event and logical-state checks remain exact. This is sequencer equality, not original GUS waveform equality.',
    beforeSourceSha256=before['portSourceSha256'], afterSourceSha256=after['portSourceSha256'],
    retainedStateSourceSha256=export['retainedStateSourceSha256'], traceSha256=after['traceSha256'],
    beforeAudit='verification/native-integer-tuning-fix.json', trackerOptions=export['trackerOptions'],
    provenance={str(path): sha(path) for path in [source_path, handoff_path, control_path,
        after_dir / 'ibxm/summary.json', after_dir / 'compare-original/summary.json',
        after_dir / 'classification.json', Path('tools/verify-tracker-channels/compare-original.py'),
        Path('tools/verify-tracker-channels/analyze-differences.py')]},
    coverage=dict(ticksBySong=after['comparedTicks'], totalTicks=sum(after['comparedTicks']),
        channelTicks=390392, portPcmFramesValidated=43381003,
        observerPcmIdentical=True, uninterruptedStateIdentical=True),
    strictLogicalChecks={key: after['differences'][key] for key in logical},
    strictPitchChecks={key: after['differences'][key] for key in pitch},
    retainedHandoffs=dict(count=2, sourceFieldsChecked=128),
    staleSourceFrequency=dict(states=stale_count, storedFrequencyExact=True, playbackAndSpeedZero=True, examples=stale),
    logicalPitchCents=classes['logicalPitchCents'],
    pitchWithPortSampleActiveAndBothVolumesNonzero=classes['pitchWithPortSampleActiveAndBothVolumesNonzero'],
    rawDiagnosticComparisons={key: dict(before=before['differences'][key], after=after['differences'][key])
        for key in ['period', 'frequencyHz.activePeriod', 'frequencyHz.zeroPeriod']},
    pendingDecodedStateDifferences=classes['pendingStateDifferences'],
    qRetriggers=dict(source=165, portRetriggerEvents=160, coincidentNewNoteStarts=5, effectiveResetMismatches=0),
    portPcmChangedBySong=[a['pcmPerTickLeftThenRightSha256'] != b['pcmPerTickLeftThenRightSha256']
        for a, b in zip(old_export['results'], export['results'], strict=True)],
    clock=dict(sourceTraceSha256=after['traceSha256'], portScheduleTraceSha256=export['sourceTraceSha256'],
        maximumInstructionTimestampDifferenceMs=after['maximumClockDifferenceMs'],
        call=after['differences']['clock.callPicMs'], returned=after['differences']['clock.returnPicMs'],
        quantizedTickStartDifferenceSamples=classes['quantizedTickStartDifferenceSamples'],
        noteInstructionMinusPortTickMs=classes['semanticTargetInstructionMinusPortTickMs']),
    limitations=[
        'Legacy period diagnostics compare source current to port base: 8,276 raw differences remain, while both explicitly corresponding fields compare exactly.',
        'Legacy zero-period Hz diagnostics compare stored source frequency to stopped playback: 1,998 raw differences remain. Stored-to-stored and effective-to-effective checks are both exact.',
        'The older music-schedule trace and newer same-binary-controlled channel trace differ at 407 call/return timestamps by at most about 1.25 microseconds; no alignment fit or timestamp correction is applied.',
        'Note-processing instruction times, sequencer entry times, GUS register-write times and acoustic onset are distinct.',
        'Fixed-point speed here precedes GUS frequency-register quantization and the nominal hardware voice clock.',
        'Voice allocation/restarts, ramps, sample memory, mixer gain and resampling require separate hardware-stage verification.'])
assert any(report['portPcmChangedBySong'])
Path('verification/native-modulation-fix.json').write_text(json.dumps(report, indent=2) + '\n')
print(json.dumps({key: report[key] for key in ['coverage', 'logicalPitchCents', 'staleSourceFrequency', 'portPcmChangedBySong']}))
