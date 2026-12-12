#!/usr/bin/env python3
"""Retain the original packed no-op parameter and memory observations."""
import gzip
import json
from pathlib import Path

root = Path('.verification/tracker-channels/compare-original')
summary = json.loads((root/'summary.json').read_text())
assert summary['coverageComplete']
assert summary['traceSha256'] == '91b65f2ba29a676e0d026a459d28f8904752491464ba3480520dab9941e1f529'
rows = []
for line in gzip.open(root/'original-ticks.jsonl.gz','rt'):
    state = json.loads(line)
    if state['song'] == 1 and 4100 <= state['tick'] <= 4139:
        record = state['postTick'][10]
        tokens = [x for x in state['rowNotes'] if x['physicalChannel'] == 10]
        rows.append(dict(tick=state['tick'], picMs=state['callStartMs'],
            channelUsed=record['channelUsed'], memory=record['lastNonzeroEffectParam'],
            period=record['period'], frequencyHz=record['frequencyHz'],
            rawToken=None if not tokens else {k:tokens[0][k] for k in ['presenceFlags','rawEffect','rawParam']}))
    if state['song'] > 1:
        break
assert len(rows) == 40
assert rows[1]['rawToken'] == dict(presenceFlags=128,rawEffect=0,rawParam=64)
assert rows[0]['memory'] == 15 and all(x['memory']==64 and x['channelUsed'] for x in rows[1:])
report = dict(schemaVersion=1, traceSha256=summary['traceSha256'], song=1, channel=5,
    sourceChannel=10, sourceEvidence='verification/native-stmik-channel-source.json',
    explanation='STMIK stores the nonzero parameter before checking effect number zero. It does not execute MOD arpeggio.', rows=rows)
path = Path('verification/fixtures/music-effect-memory-noop.json')
path.write_text(json.dumps(report,indent=2)+'\n')
print(path)
