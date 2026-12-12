#!/usr/bin/env python3
"""Select independently captured assignment and saturation volume cases."""
import gzip
import json
from pathlib import Path

root = Path('.verification/tracker-channels-effect-memory-final')
summary = json.loads((root/'compare-original/summary.json').read_text())
modules = json.loads((root/'ibxm/modules.json').read_text())
assert summary['coverageComplete']
assert summary['traceSha256'] == '91b65f2ba29a676e0d026a459d28f8904752491464ba3480520dab9941e1f529'
streams = [gzip.open(root/f'ibxm/song-{i}.jsonl.gz','rt') for i in range(3)]
cases = {}
for line in gzip.open(root/'compare-original/original-ticks.jsonl.gz','rt'):
    native = json.loads(line)
    port = json.loads(next(streams[native['song']]))
    module = modules[1 if native['song']==1 else 0]
    for ch,candidate in enumerate(port['channels']):
        slot = module['channels'][ch]['setting']
        before = native['preTick'][slot]
        after = native['postTick'][slot]
        raw = None if port['rawInputs'] is None else port['rawInputs'][ch]
        if after['volume'] != 63 or candidate['volume'] != 64:
            continue
        kind = None
        if raw and raw['volume'] == 64:
            kind = 'explicitVolume64'
        elif raw and raw['instrument'] and raw['volume'] is None and raw['note'] not in [None,254,255]:
            if module['instruments'][raw['instrument']-1]['volume'] == 64:
                kind = 'instrumentDefault64'
        elif 0 < before['volume'] < 63 and after['rawEffect'] == 4 and (not raw or raw['volume'] is None):
            kind = 'upwardSlideSaturation'
        if kind and kind not in cases:
            cases[kind] = dict(kind=kind,song=native['song'],tick=native['tick'],
                order=port['order'],row=port['row'],channel=ch,sourceChannel=slot,
                sourceCallPicMs=native['callStartMs'],rawRow=raw,
                nativeBeforeVolume=before['volume'],nativeVolume=after['volume'],
                nativeEffect=after['rawEffect'],nativeEffectiveParameter=after['rawParam'],
                priorPortVolume=candidate['volume'])
    if len(cases)==3:
        break
assert len(cases)==3, cases
report = dict(schemaVersion=1,traceSha256=summary['traceSha256'],
    sourceEvidence='verification/native-stmik-channel-source.json',cases=list(cases.values()))
path = Path('verification/fixtures/music-volume-ceiling.json')
path.write_text(json.dumps(report,indent=2)+'\n')
print(json.dumps(report))
