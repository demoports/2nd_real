#!/usr/bin/env python3
"""Report the volume-ceiling fix against preserved effect-memory evidence."""
import gzip
import hashlib
import json
from pathlib import Path

before_dir = Path('.verification/tracker-channels-effect-memory-final')
after_dir = Path('.verification/tracker-channels-volume-ceiling')
read = lambda p: json.loads(p.read_text())
before = read(before_dir/'compare-original/summary.json')
after = read(after_dir/'compare-original/summary.json')
export = read(after_dir/'ibxm/summary.json')
old_classification = read(before_dir/'classification.json')
classification = read(after_dir/'classification.json')
fixture_path = Path('verification/fixtures/music-volume-ceiling.json')
fixture = read(fixture_path)
memory_fixture = read(Path('verification/fixtures/music-effect-memory.json'))
assert before['coverageComplete'] and after['coverageComplete']
assert before['comparedTicks'] == after['comparedTicks'] == [5243,19294,24262]
assert before['traceSha256'] == after['traceSha256'] == fixture['traceSha256']
assert before['portSourceSha256'] == '0d49ef10c904e61d9cfdf83e5fab903cd4aec68d98f2b42ca3860af00b8e69e3'
assert after['portSourceSha256'] == export['sourceSha256']
assert hashlib.sha256(Path('js/audio/IBXM.js').read_bytes()).hexdigest() == export['sourceSha256']
assert export['trackerOptions']['stmikCompatibility'] is True
strict = ['rowTokenCount','rowFieldPresence','row.note','row.instrument','row.volume',
          'row.effect','row.parameter','semanticNoteTargets','semanticKeyOffs',
          'commandOffsetOnPortSampleStart','sourceQResetHasPortZeroStart']
assert all(after['differences'][k]['mismatches']==0 for k in strict)
assert all(x['observerPcmIdentical'] and x['continuousStateIdentical'] for x in export['results'])
assert classification['volumeDifferences'].get('ceiling63vs64',0)==0

checked = []
step_values = []
channel_states = 0
explicit_volumes = []
for song in range(3):
    for line in gzip.open(after_dir/f'ibxm/song-{song}.jsonl.gz','rt'):
        state = json.loads(line)
        if state['rawInputs'] is not None:
            explicit_volumes.extend(row['volume'] for row in state['rawInputs'] if row and row['volume'] is not None)
        for ch in state['channels']:
            assert 0 <= ch['volume'] <= 63
            channel_states += 1
        for case in fixture['cases']:
            if (song,state['tick']) == (case['song'],case['tick']):
                actual = state['channels'][case['channel']]['volume']
                assert actual == case['nativeVolume']
                checked.append(case | dict(portVolume=actual))
        if song == 1:
            expected = next((x for x in memory_fixture['volume']['rows'] if x['tick']==state['tick']),None)
            if expected:
                actual = state['channels'][memory_fixture['volume']['channel']]['volume']
                assert actual == expected['native']['volume']
                step_values.append(dict(tick=state['tick'],native=expected['native']['volume'],port=actual))
assert len(checked)==len(fixture['cases'])==3
assert len(step_values)==len(memory_fixture['volume']['rows'])==15
assert channel_states==390392

report = dict(schemaVersion=1,
    scope='Second Reality logical channel-volume ceiling. Assignment and slide saturation now follow the source 0..63 range. Full tracker-state and waveform identity remain unproven.',
    beforeSourceSha256=before['portSourceSha256'], afterSourceSha256=after['portSourceSha256'],
    traceSha256=after['traceSha256'], trackerOptions=export['trackerOptions'],
    beforeAudit='verification/native-effect-memory-fix.json',
    fixture=str(fixture_path), fixtureSha256=hashlib.sha256(fixture_path.read_bytes()).hexdigest(),
    coverage=dict(ticksBySong=after['comparedTicks'], totalTicks=sum(after['comparedTicks']),
        channelTicks=channel_states, portPcmFramesValidated=sum(x['renderedSamples'] for x in export['results']),
        observerPcmIdentical=True, uninterruptedStateIdentical=True),
    strictChecks={key:after['differences'][key] for key in strict},
    assignmentAndSaturationCases=checked, exactSourceVolumeSequence=step_values,
    allPortLogicalVolumesInSourceRange=True,
    observedExplicitVolumeFields=dict(count=len(explicit_volumes),minimum=min(explicit_volumes),maximum=max(explicit_volumes),above64=sum(v>64 for v in explicit_volumes)),
    remainingNumericVolumeExamples={key:classification['examples'].get(key,[])[:3] for key in ['oneStepDifference','largerDifference']},
    volumeClassification=dict(before=old_classification['volumeDifferences'], after=classification['volumeDifferences'],
        beforeActivity=old_classification['volumeActivity'], afterActivity=classification['volumeActivity']),
    rawVolumeMismatches=dict(before=before['differences']['volume']['mismatches'],after=after['differences']['volume']['mismatches']),
    retainedMemoryDifferences=after['differences']['effectMemory.shared'],
    remainingScope=[
        'Remaining raw volume differences include pending note state, key-off conventions and other effect semantics; the classification retains them explicitly.',
        'Port sample activity alone does not establish whether the original hardware voice is audible.',
        'Integer pitch, vibrato, channel retirement and GUS rendering remain independent compatibility work.',
        'Observer PCM equality compares instrumented versus uninstrumented port playback, not port versus DOSBox audio.',
    ])
path = Path('verification/native-volume-ceiling-fix.json')
path.write_text(json.dumps(report,indent=2)+'\n')
print(json.dumps({k:report[k] for k in ['coverage','volumeClassification','rawVolumeMismatches']}))
