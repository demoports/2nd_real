#!/usr/bin/env python3
"""Compare the K/L row-timing correction with the preserved volume audit."""
import gzip
import hashlib
import json
from pathlib import Path

before_dir=Path('.verification/tracker-channels-volume-ceiling')
after_dir=Path('.verification/tracker-channels-k-timing')
read=lambda p:json.loads(p.read_text())
before=read(before_dir/'compare-original/summary.json')
after=read(after_dir/'compare-original/summary.json')
export=read(after_dir/'ibxm/summary.json')
old_classes=read(before_dir/'classification.json')
classes=read(after_dir/'classification.json')
fixture_path=Path('verification/fixtures/music-k-timing.json')
fixture=read(fixture_path)
assert before['coverageComplete'] and after['coverageComplete']
assert before['comparedTicks']==after['comparedTicks']==[5243,19294,24262]
assert before['traceSha256']==after['traceSha256']==fixture['traceSha256']
assert before['portSourceSha256']==read(Path('verification/native-volume-ceiling-fix.json'))['afterSourceSha256']
assert after['portSourceSha256']==export['sourceSha256']
assert hashlib.sha256(Path('js/audio/IBXM.js').read_bytes()).hexdigest()==export['sourceSha256']
assert export['trackerOptions']['stmikCompatibility'] is True
assert all(x['observerPcmIdentical'] and x['continuousStateIdentical'] for x in export['results'])
strict=['rowTokenCount','rowFieldPresence','row.note','row.instrument','row.volume',
        'row.effect','row.parameter','semanticNoteTargets','semanticKeyOffs',
        'commandOffsetOnPortSampleStart','sourceQResetHasPortZeroStart']
assert all(after['differences'][k]['mismatches']==0 for k in strict)
assert classes['volumeDifferences'].get('ceiling63vs64',0)==0
assert classes['volumeDifferences'].get('oneStepDifference',0)==0
assert classes['volumeDifferences'].get('largerDifference',0)==0
assert all(x['effects'].get('L',0)==0 for x in export['results'])

checks=[]
for song in range(3):
    for line in gzip.open(after_dir/f'ibxm/song-{song}.jsonl.gz','rt'):
        state=json.loads(line)
        for episode in fixture['episodes']:
            if episode['song']!=song:
                continue
            expected=next((r for r in episode['rows'] if r['tick']==state['tick']),None)
            if expected:
                actual=state['channels'][episode['channel']]['volume']
                assert actual==expected['nativeVolume']
                checks.append(dict(kind=episode['kind'],song=song,channel=episode['channel'],
                    tick=state['tick'],native=expected['nativeVolume'],before=expected['priorPortVolume'],after=actual))
assert len(checks)==48
report=dict(schemaVersion=1,
    scope='Second Reality K/L combined effects skip volume sliding at tick zero, following the released dispatch table. Later ticks retain the volume effect. Generic replay behavior is unchanged.',
    beforeSourceSha256=before['portSourceSha256'],afterSourceSha256=after['portSourceSha256'],traceSha256=after['traceSha256'],
    beforeAudit='verification/native-volume-ceiling-fix.json',trackerOptions=export['trackerOptions'],
    fixture=str(fixture_path),fixtureSha256=hashlib.sha256(fixture_path.read_bytes()).hexdigest(),
    coverage=dict(ticksBySong=after['comparedTicks'],totalTicks=sum(after['comparedTicks']),channelTicks=after['counts']['channelStates'],
        portPcmFramesValidated=sum(x['renderedSamples'] for x in export['results']),observerPcmIdentical=True,uninterruptedStateIdentical=True),
    strictChecks={k:after['differences'][k] for k in strict},
    sourceVolumeChecks=checks,
    uniqueCapturedChannelTicks=len({(x['song'],x['channel'],x['tick']) for x in checks}),
    volumeClassification=dict(before=old_classes['volumeDifferences'],after=classes['volumeDifferences'],
        beforeActivity=old_classes['volumeActivity'],afterActivity=classes['volumeActivity']),
    rawVolumeMismatches=dict(before=before['differences']['volume']['mismatches'],after=after['differences']['volume']['mismatches']),
    retainedMemoryDifferences=after['differences']['effectMemory.shared'],
    limitations=['L is absent from both songs; its common tick-zero RET rule is covered by a synthetic source-based regression, not a captured-song comparison.',
        'Remaining raw volume differences are separately reported key-off retained state and dormant zero-period records.',
        'Pitch, vibrato, channel retirement and GUS rendering remain independent compatibility work.',
        'Observer PCM identity is instrumented versus uninstrumented port playback, not waveform equality with DOSBox.'])
Path('verification/native-k-timing-fix.json').write_text(json.dumps(report,indent=2)+'\n')
print(json.dumps({k:report[k] for k in ['coverage','rawVolumeMismatches','volumeClassification']}))
