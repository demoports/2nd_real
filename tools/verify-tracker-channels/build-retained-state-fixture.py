#!/usr/bin/env python3
"""Extract retained source channel fields and verify both loader handoffs."""
import gzip, hashlib, json
from pathlib import Path

source = Path('.verification/tracker-channels/compare-original/original-ticks.jsonl.gz')
modules = json.loads(Path('.verification/tracker-channels/ibxm/modules.json').read_text())
report = json.loads(Path('verification/native-stmik-retirement.json').read_text())
assert hashlib.sha256(source.read_bytes()).hexdigest() == report['provenance']['originalSnapshotsSha256']
starts, ends = {}, {}
with gzip.open(source, 'rt') as stream:
    for line in stream:
        tick = json.loads(line)
        starts.setdefault(tick['song'], tick)
        ends[tick['song']] = tick
assert sorted(starts) == [0, 1, 2]

def retained(record):
    return dict(volume=record['volume'], silentRows=bytes.fromhex(record['bytes'])[0x31],
        sourceFrequencyHz=record['frequencyHz'], c2Rate=record['instrumentC2Speed'])

for song in [1, 2]:
    assert [retained(v) for v in starts[song]['preTick']] == [retained(v) for v in ends[song - 1]['postTick']]
songs = []
for song in [0, 1, 2]:
    module = modules[1 if song == 1 else 0]
    slots = [channel['setting'] for channel in module['channels']]
    songs.append(dict(song=song, slots=slots, firstTick=starts[song]['callStartMs'],
        previousFinalTick=None if song == 0 else ends[song - 1]['callStartMs'],
        initial=[retained(starts[song]['preTick'][slot]) for slot in slots],
        firstPostTick=[retained(starts[song]['postTick'][slot]) for slot in slots],
        final=[retained(ends[song]['postTick'][slot]) for slot in slots]))
output = dict(schemaVersion=1, provenance=report['provenance'],
    scope='Original-only song-start volume/counter/frequency/C2-rate records. Both previous-last-tick to next-start handoffs match exactly for all 16 source slots.',
    handoffFieldsChecked=128, songs=songs)
Path('verification/fixtures/music-retained-state.json').write_text(json.dumps(output, indent=2) + '\n')
print(json.dumps(dict(handoffs=2, channelFields=128)))
