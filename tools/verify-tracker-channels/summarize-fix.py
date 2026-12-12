#!/usr/bin/env python3
"""Compare a new compatibility audit with the preserved pre-fix evidence."""
import argparse
import gzip
import hashlib
import json
from pathlib import Path

p = argparse.ArgumentParser(description=__doc__)
p.add_argument('--work', type=Path, default=Path('.verification/tracker-channels-effect-memory-final'))
p.add_argument('--before', type=Path, default=Path('.verification/tracker-channels'))
p.add_argument('--out', type=Path, default=Path('verification/native-effect-memory-fix.json'))
a = p.parse_args()
read = lambda path: json.loads(path.read_text())
before = read(a.before/'compare-original/summary.json')
after = read(a.work/'compare-original/summary.json')
export = read(a.work/'ibxm/summary.json')
old_classification = read(a.before/'classification.json')
classification = read(a.work/'classification.json')
fixture_path = Path('verification/fixtures/music-effect-memory.json')
fixture = read(fixture_path)
assert before['coverageComplete'] and after['coverageComplete']
assert before['comparedTicks'] == after['comparedTicks'] == [5243,19294,24262]
assert before['traceSha256'] == after['traceSha256'] == fixture['traceSha256']
assert before['portSourceSha256'] == fixture['portSourceSha256']
assert after['portSourceSha256'] == export['sourceSha256']
# This report describes this specific committed fix, not a future player revision.
assert export['sourceSha256'] == '0d49ef10c904e61d9cfdf83e5fab903cd4aec68d98f2b42ca3860af00b8e69e3'
assert export['trackerOptions']['stmikCompatibility'] is True
assert hashlib.sha256(Path('js/audio/IBXM.js').read_bytes()).hexdigest() == export['sourceSha256']
strict = ['rowTokenCount','rowFieldPresence','row.note','row.instrument','row.volume',
          'row.effect','row.parameter','semanticNoteTargets','semanticKeyOffs',
          'commandOffsetOnPortSampleStart','sourceQResetHasPortZeroStart']
assert all(after['differences'][key]['mismatches'] == 0 for key in strict)
assert after['differences']['effectMemory.shared']['mismatches'] == 60
assert after['differences']['effectMemory.shared.activeSourceChannel']['mismatches'] == 48
assert after['differences']['effectMemory.shared.inactiveSourceChannel']['mismatches'] == 12
assert all(x['observerPcmIdentical'] and x['continuousStateIdentical'] for x in export['results'])

episodes = {}
for name in ['pitch','volume']:
    episode = fixture[name]
    episodes[name] = dict(channel=episode['channel'], rows=[])
for line in gzip.open(a.work/'ibxm/song-1.jsonl.gz', 'rt'):
    state = json.loads(line)
    for name, result in episodes.items():
        expected = next((r for r in fixture[name]['rows'] if r['tick'] == state['tick']), None)
        if expected is None:
            continue
        assert (state['order'],state['row']) == (expected['order'],expected['row'])
        ch = state['channels'][result['channel']]
        result['rows'].append(dict(tick=state['tick'], order=state['order'], row=state['row'],
            native=expected['native'], before=expected['portObservedBeforeFix'],
            after={k:ch[k] for k in ['period','frequencyHz','volume','effectMemory']}))
for name, field in [('pitch','period'),('volume','volume')]:
    rows = episodes[name]['rows']
    assert len(rows) == len(fixture[name]['rows'])
    initial = rows[0]
    for row in rows:
        # Integer tuning and ceiling are separate work: validate every source
        # change without asserting those remaining constant offsets are fixed.
        error = ((row['after'][field]-initial['after'][field]) -
                 (row['native'][field]-initial['native'][field]))
        assert abs(error) < 1e-9, (name,row['tick'],error)

report = dict(
    schemaVersion=1,
    scope='Second Reality shared effect-memory compatibility. Frozen pre-fix evidence is retained separately. This does not claim full tracker-state or waveform identity.',
    beforeSourceSha256=before['portSourceSha256'], afterSourceSha256=after['portSourceSha256'],
    traceSha256=after['traceSha256'], trackerOptions=export['trackerOptions'],
    fixture=str(fixture_path), fixtureSha256=hashlib.sha256(fixture_path.read_bytes()).hexdigest(),
    beforeAudit='verification/native-tracker-channels.json',
    coverage=dict(ticksBySong=after['comparedTicks'], totalTicks=sum(after['comparedTicks']),
        channelTicks=after['counts']['channelStates'],
        portPcmFramesValidated=sum(x['renderedSamples'] for x in export['results']),
        observerPcmIdentical=True, uninterruptedStateIdentical=True),
    strictChecks={key:after['differences'][key] for key in strict},
    allSharedMemoryDiagnostics=after['differences']['effectMemory.shared'],
    enabledSourceSharedMemory=after['differences']['effectMemory.shared.activeSourceChannel'],
    memoryResidualScope='The original retires a channel before common-memory handling at three rows. Sixty retained-memory differences remain: twelve while source processing is disabled, forty-eight after re-enabling. Silent D00 rows consume the difference; the next sounding note has no effect, then explicit DF3 overwrites memory. This fix does not claim strict internal-state identity.',
    memoryResidualRanges=[dict(song=1,channel=4,firstTick=6189,lastTick=6191,originalMemory=1,portMemory=16),dict(song=1,channel=3,firstTick=6204,lastTick=6206,originalMemory=1,portMemory=16),dict(song=2,channel=6,firstTick=3888,lastTick=3941,originalMemory=243,portMemory=242)],
    inactiveSourceSharedMemory=after['differences']['effectMemory.shared.inactiveSourceChannel'],
    sourceFixtureChanges=dict(pitchTicks=len(episodes['pitch']['rows']),
        volumeTicks=len(episodes['volume']['rows']), allSourceChangesMatch=True,
        residualOffsetScope='Fixture checks compare changes; integer pitch and volume ceiling are independently reported and remain outside this fix.'),
    volumeClassification=dict(before=old_classification['volumeDifferences'], after=classification['volumeDifferences'],
        beforeActivity=old_classification['volumeActivity'], afterActivity=classification['volumeActivity']),
    diagnosticStateCounts={key:dict(before=before['differences'][key]['mismatches'], after=after['differences'][key]['mismatches'])
        for key in ['retainedInstrument','retainedNote','period','frequencyHz.activePeriod','volume']},
    episodes=episodes,
    remainingScope=[
        'Source channel retirement leaves sixty retained-memory differences, explicitly reported rather than dropped from coverage.',
        'Integer source period/frequency, 63-volume ceiling, vibrato and other tracker semantics require their own audits/fixes.',
        'Source aspd includes effective vibrato while raw port period excludes vibratoAdd; raw period mismatch counts are diagnostics, not an audible-error count.',
        'GUS quantization, voice allocation, ramping, panning and mixing remain independent waveform differences.',
        'Logical changes occur on matching tracker ticks; guest channel instructions and hardware writes occur at distinct sub-tick times.',
    ],
)
a.out.parent.mkdir(parents=True, exist_ok=True)
a.out.write_text(json.dumps(report,indent=2)+'\n')
print(json.dumps({k:v for k,v in report.items() if k in ['coverage','volumeClassification','diagnosticStateCounts']}))
