#!/usr/bin/env python3
"""Build the durable channel audit and source expectation fixtures."""
import argparse
import gzip
import hashlib
import json
from pathlib import Path

p = argparse.ArgumentParser(description=__doc__)
p.add_argument('--work', type=Path, default=Path('.verification/tracker-channels'))
p.add_argument('--out', type=Path, default=Path('verification/native-tracker-channels.json'))
p.add_argument('--fixture', type=Path, default=Path('verification/fixtures/music-effect-memory.json'))
a = p.parse_args()
read = lambda path: json.loads(path.read_text())
port = read(a.work / 'ibxm/summary.json')
original = read(a.work / 'compare-original/summary.json')
classification = read(a.work / 'classification.json')
# This report deliberately describes the frozen pre-fix audit. A new player or
# capture requires new analysis, not merely relabeling these conclusions.
assert port['sourceSha256'] == '6466051bf678f6fc74d782f88f20238cdd89989c490f7c09429f07ed4e63e61b'
assert original['traceSha256'] == '91b65f2ba29a676e0d026a459d28f8904752491464ba3480520dab9941e1f529'
assert original['coverageComplete']
assert classification['traceSha256'] == original['traceSha256']
assert original['portSourceSha256'] == port['sourceSha256']
assert hashlib.sha256(Path('js/audio/IBXM.js').read_bytes()).hexdigest() == port['sourceSha256']
modules = read(a.work / 'ibxm/modules.json')
streams = [gzip.open(a.work / f'ibxm/song-{i}.jsonl.gz', 'rt') for i in range(3)]
episodes = {
    'pitch': dict(song=1, channel=6, first=15660, last=15677, rows=[]),
    'volume': dict(song=1, channel=2, first=10125, last=10139, rows=[]),
}
for line in gzip.open(a.work / 'compare-original/original-ticks.jsonl.gz', 'rt'):
    native = json.loads(line)
    candidate = json.loads(next(streams[native['song']]))
    assert candidate['tick'] == native['tick']
    for episode in episodes.values():
        if native['song'] != episode['song'] or not episode['first'] <= native['tick'] <= episode['last']:
            continue
        ch = episode['channel']
        slot = modules[1]['channels'][ch]['setting']
        n = native['postTick'][slot]
        c = candidate['channels'][ch]
        episode['rows'].append(dict(
            tick=native['tick'], order=candidate['order'], row=candidate['row'],
            nativeCallStartMs=native['callStartMs'],
            rawRow=None if candidate['rawInputs'] is None else candidate['rawInputs'][ch],
            native={k:n[k] for k in ['period','frequencyHz','volume','rawEffect','rawParam',
                'lastNonzeroEffectParam','lastInstrument','hardwareVoice','sampleEnd','sampleBase']},
            portObservedBeforeFix={k:c[k] for k in ['period','frequencyHz','volume',
                'effectMemory','samplePosition','loopStart','loopLength','keyOn']},
        ))
assert len(episodes['pitch']['rows']) == 18 and len(episodes['volume']['rows']) == 15
pitch_tail = episodes['pitch']['rows'][-6:]
assert [x['native']['period'] for x in pitch_tail] == [955,947,939,931,923,915]
assert [x['native']['rawParam'] for x in pitch_tail] == [2]*6
assert pitch_tail[-1]['native']['frequencyHz'] == 15647
assert pitch_tail[-1]['portObservedBeforeFix']['frequencyHz'] == 66426
assert pitch_tail[-1]['portObservedBeforeFix']['effectMemory']['portaUpParam'] == 37
volume_tail = [x for x in episodes['volume']['rows'] if 10131 <= x['tick'] <= 10133]
assert [x['native']['volume'] for x in volume_tail] == [62,61,60]
assert [x['native']['rawParam'] for x in volume_tail] == [1]*3
assert [x['portObservedBeforeFix']['volume'] for x in volume_tail] == [64]*3
assert [x['portObservedBeforeFix']['effectMemory']['vslideParam'] for x in volume_tail] == [48]*3
gus_path = Path('verification/gus-waveform-observations.json')
gus = read(gus_path)
assert gus['traceSha256'] == original['traceSha256']
for key,tick in [('audibleSlideMemoryExample',15677),('audibleVolumeMemoryExample',10131)]:
    evidence = gus[key]
    assert evidence['song'] == 1 and evidence['tick'] == tick
    state = evidence['frequencyWrite']
    assert state['waveControl'] == 0 and state['waveStart'] <= state['waveAddress'] < state['waveEnd']
    assert state['volumeLeft'] > 0 and state['volumeRight'] > 0
fixture = dict(schemaVersion=1, purpose='Source-backed expectations for future compatibility fixes; observed port values are audit evidence, not expected correct behavior.',
    traceSha256=original['traceSha256'], portSourceSha256=port['sourceSha256'],
    sourceEvidence='verification/native-stmik-channel-source.json',
    sharedMemoryRule='Every nonzero row effect parameter updates native +39. E/F and D/K/L zero parameters reuse it. G uses dedicated +2C, but nonzero G also updates +39.',
    pitch=dict(initialPeriodBeforeF00=955, effectiveF00=2, nativePeriodsAfterEachTick=[955,947,939,931,923,915], **episodes['pitch']),
    volume=dict(nativeD00EffectiveParameter=1, portRetainedVolumeSlideParameter=48, nativeVolumesAtTicks10131Through10133=[62,61,60], **episodes['volume']))
a.fixture.parent.mkdir(parents=True, exist_ok=True)
a.fixture.write_text(json.dumps(fixture, indent=2) + '\n')
diffs = original['differences']
raw_names = ['rowTokenCount','rowFieldPresence','row.note','row.instrument','row.volume','row.effect','row.parameter']
assert all(diffs[k]['mismatches'] == 0 for k in raw_names + ['semanticNoteTargets','semanticKeyOffs','commandOffsetOnPortSampleStart','sourceQResetHasPortZeroStart'])
report = dict(
    schemaVersion=1,
    conclusion='Raw commands and semantic note targets agree at the same tracker ticks. Playback state and waveforms do not: native shared effect memory changes audible pitch and volume, in addition to volume ceiling, integer tuning and GUS mixing differences.',
    strictPlaybackStateIdentity=False, waveformIdentity=False, productionChanged=False,
    provenance=dict(portSourceSha256=port['sourceSha256'], instrumentedPortSha256=port['instrumentedSha256'],
        originalTraceSha256=original['traceSha256'], schedulingTraceSha256=port['sourceTraceSha256'],
        observerControl='verification/music-channel-trace-equivalence.json',
        previousBuildComparison='verification/music-channel-previous-build-comparison.json',
        releasedSourceBinding='verification/native-stmik-channel-source.json',
        sourceSemantics='tools/verify-tracker-channels/STMIK.md',
        waveformObservations=str(gus_path), waveformObservationsSha256=hashlib.sha256(gus_path.read_bytes()).hexdigest()),
    coverage=dict(complete=True, sourceTicksBySong=original['comparedTicks'], sourceTicks=sum(original['comparedTicks']),
        channelTicks=original['counts']['channelStates'], nativeRowTokens=original['counts']['row_note'],
        semanticTargets=classification['counts']['semanticTargets'], keyOffs=classification['counts']['keyOffs'],
        portPcmFramesValidated=sum(x['renderedSamples'] for x in port['results']),
        portObserverPcmIdentical=all(x['observerPcmIdentical'] for x in port['results']),
        portContinuousStateIdentical=all(x['continuousStateIdentical'] for x in port['results'])),
    commands=dict(rawFieldsIdentical=True, semanticTargetsAtSameTick=True, keyOffsAtSameTick=True,
        rawComparisons={k:diffs[k] for k in raw_names},
        sampleStartOffsets=diffs['commandOffsetOnPortSampleStart'],
        retriggers=dict(nativeQResetBranches=original['counts']['sourcePredictedQRetriggers'],
            explicitPortQResets=original['counts']['portQRetriggers'],
            nativeQBranchesCoincidentWithPortNewNoteStart=original['counts']['sourceQCoincidentPortNewNoteStarts'],
            effectiveZeroOffsetResets=diffs['sourceQResetHasPortZeroStart'],
            branchCountDifferences=diffs['sourcePredictedQRetriggers'],
            method='Predict released Q branch from pre-tick byte counter and post-tick effective parameter; assert reset counter=1, commandPosition=0 and cache=FFFFFFFF. Five extra native branch executions coincide with new-note zero-offset starts in the port; no effective reset is missing. Hardware commit times are separate.')),
    timing=dict(join='Song ordinal, source tick counter and native channel setting; no fitted offset or nearest-event matching.',
        maximumNewVersusSchedulingBuildDifferenceMs=original['maximumClockDifferenceMs'],
        callDifferences=diffs['clock.callPicMs'], returnDifferences=diffs['clock.returnPicMs'],
        rounded44100HzStartDifferenceSamples=classification['quantizedTickStartDifferenceSamples'],
        semanticTargetInstructionMinusPortTickMs=classification['semanticTargetInstructionMinusPortTickMs'],
        keyOffInstructionMinusPortTickMs=classification['keyOffInstructionMinusPortTickMs'],
        meaning='Port logical changes are atomic at the tick sample. Original per-channel application occurs at distinct guest instruction times and GUS programming follows the sequencer return. These are not audible-onset measurements.'),
    stateClassification=dict(pendingDelayedNoteCaches=classification['pendingStateDifferences'],
        volumeDifferences=classification['volumeDifferences'], volumeActivity=classification['volumeActivity'],
        largerVolumeDifferentCurrentSlideParameter=classification['volumeParameterDifferences'],
        volumeClassificationLimit='One-level differences include propagated ceiling/effect history; they are not all individually attributed. Port activity is an eligibility check, not independent proof that every original oscillator is audible.',
        zeroPeriodFrequencyDifferences=diffs['frequencyHz.zeroPeriod'],
        interpretation='Pending SDx caches, key-off retained volume and zero-period dormant defaults are representation differences, not changed applied notes. Raw period/frequency mismatch counts include inactive states and must not be described as audible errors.'),
    concretePlaybackDifferences=dict(
        sharedEffectMemory=dict(fixture=str(a.fixture),
            pitch='PM order88,row2,channel6 F00 inherits E02 in STMIK (8 period units/tick); IBXM reuses older F25 (148/tick). At tick15677 native period915/frequency15647Hz versus port period215.539/frequency66426Hz, both volume10.',
            pitchHardwareProof=gus['audibleSlideMemoryExample'],
            volume='PM order60,row13,channel2 D00 inherits E01 in STMIK (volume62,61,60); IBXM reuses D30 and stays64. The same generic-memory rule affects D/K/L. G uses separate tone-portamento memory but nonzero G updates the generic memory.',
            volumeHardwareProof=gus['audibleVolumeMemoryExample']),
        ceiling='Released explicit/instrument volume clamps at63; IBXM clamps at64.',
        tuning='Released integer period and integer frequency differ from IBXM floating period/tuning conversion; GUS further quantizes rate.',
        hardware='GUS rotating voice allocation, ramp overlap, pan2/13, fixed sample phase and volume tables differ from the port mixer; see separate waveform audit.'),
    diagnosticRawStateComparisons={k:dict(compared=v['compared'], mismatches=v['mismatches']) for k,v in diffs.items() if k in ['retainedInstrument','retainedNote','period','frequencyHz.activePeriod','volume']},
    limitations=original['limitations'] + classification['limitations'],
)
a.out.parent.mkdir(parents=True, exist_ok=True)
a.out.write_text(json.dumps(report, indent=2) + '\n')
print(json.dumps(dict(report=str(a.out), fixture=str(a.fixture), coverage=report['coverage'])))
