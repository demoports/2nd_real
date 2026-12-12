#!/usr/bin/env python3
"""Extract original K01, K00, K02 and subsequent held-volume observations."""
import gzip
import json
from pathlib import Path

root = Path('.verification/tracker-channels-volume-ceiling')
summary = json.loads((root/'compare-original/summary.json').read_text())
assert summary['coverageComplete']
assert summary['traceSha256']=='91b65f2ba29a676e0d026a459d28f8904752491464ba3480520dab9941e1f529'
streams = [gzip.open(root/f'ibxm/song-{s}.jsonl.gz','rt') for s in range(3)]
slots = [0,8,1,9,2,10,3,11]
episodes = {}
for line in gzip.open(root/'compare-original/original-ticks.jsonl.gz','rt'):
    native = json.loads(line)
    port = json.loads(next(streams[native['song']]))
    for ch,slot in enumerate(slots):
        n = native['postTick'][slot]
        c = port['channels'][ch]
        raw = None if port['rawInputs'] is None else port['rawInputs'][ch]
        kind = None
        if n['volume'] != c['volume'] and c['keyOn'] and n['period'] and c['period']:
            if raw and raw['effect']==11 and raw['parameter'] in (0,1,2):
                kind = f'K{raw["parameter"]:02X}'
            elif n['rawEffect']==0:
                kind = 'heldVolumeAfterEffect'
        if kind and kind not in episodes:
            episodes[kind] = dict(kind=kind,song=native['song'],channel=ch,
                firstTick=native['tick'],lastTick=native['tick']+11,rows=[])
        for episode in episodes.values():
            if episode['song']==native['song'] and episode['channel']==ch and episode['firstTick']<=native['tick']<=episode['lastTick']:
                episode['rows'].append(dict(tick=native['tick'],order=port['order'],row=port['row'],
                    sourcePicMs=native['callStartMs'],rawRow=raw,
                    nativeBeforeVolume=native['preTick'][slot]['volume'],nativeVolume=n['volume'],
                    nativeEffect=n['rawEffect'],nativeEffectiveParameter=n['rawParam'],
                    priorPortVolume=c['volume']))
    if len(episodes)==4 and all(len(e['rows'])==12 for e in episodes.values()):
        break
assert len(episodes)==4 and all(len(e['rows'])==12 for e in episodes.values()),episodes
report = dict(schemaVersion=1,traceSha256=summary['traceSha256'],
    sourceEvidence='verification/native-stmik-channel-source.json',
    sourceRule='Tick-zero table K/L slots 3BEE/3BF0 point to RET 3D72. Later ticks apply the shared volume handler.',
    episodes=list(episodes.values()))
path=Path('verification/fixtures/music-k-timing.json')
path.write_text(json.dumps(report,indent=2)+'\n')
print(json.dumps([{k:v for k,v in e.items() if k!='rows'} for e in episodes.values()]))
