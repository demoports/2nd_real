#!/usr/bin/env python3
"""Extract original-only command snapshots and retained loop handoffs."""
import argparse, gzip, hashlib, json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--root', type=Path, default=ROOT)
parser.add_argument('--output', type=Path)
args = parser.parse_args()
cache = args.root / '.verification/stmik-driver-prototype/ticks.jsonl.gz'
logical = args.root / '.verification/tracker-channels/compare-original/original-ticks.jsonl.gz'
hashes = {str(p.relative_to(args.root)): hashlib.sha256(p.read_bytes()).hexdigest() for p in (cache, logical)}
assert hashes[str(cache.relative_to(args.root))] == '84035a49b39b298a651df4244693407c962c70ff410f9d4d7439645554536281'
assert hashes[str(logical.relative_to(args.root))] == 'ce48f7e5f9b0b97d4286b859e534170bdfdc80f2e92f46eff0174909f6964a87'
selected = {0: {0, 1, 2}, 1: {0, 1, 6189, 6204}, 2: {0, 1, 3888, 24219, 24223, 24261}}
fields = ('physicalChannel', 'mixedVolume', 'commandPosition', 'sampleEnd', 'sampleLoop', 'speed')
cases = []
with gzip.open(cache, 'rt') as stream:
    for line in stream:
        tick = json.loads(line)
        if tick['tick'] not in selected[tick['song']]:
            continue
        channels = []
        for record in tick['post']:
            channels.append(dict(**{field: record[field] for field in fields},
                sampleBase=record['sampleBase'] & 65535,
                dirty=bool(record['channelUsed'] & 128),
                resetPositionCache=record['slot'] in tick['cacheResets']))
        cases.append(dict(song=tick['song'], tick=tick['tick'], channels=channels))
assert len(cases) == sum(map(len, selected.values()))
starts, ends = {}, {}
with gzip.open(logical, 'rt') as stream:
    for line in stream:
        tick = json.loads(line)
        starts.setdefault(tick['song'], tick)
        ends[tick['song']] = tick
slots = [0, 8, 1, 9, 2, 10, 3, 11]
songs = []
for song in range(3):
    initial = [s['sampleLoop'] for s in starts[song]['preTick']]
    if song:
        assert initial == [s['sampleLoop'] for s in ends[song - 1]['postTick']]
    songs.append(dict(song=song, slots=slots,
        initial=[initial[i] for i in slots],
        firstPostTick=[starts[song]['postTick'][i]['sampleLoop'] for i in slots],
        final=[ends[song]['postTick'][i]['sampleLoop'] for i in slots]))
report = dict(schemaVersion=1, scope='Original-only driver targets and loop retention; no generated port state is a fixture input.',
    provenance=dict(sourceSha256=hashes, builderSha256=hashlib.sha256(Path(__file__).read_bytes()).hexdigest()),
    retainedLoopHandoffFieldsChecked=32, songs=songs, cases=cases)
output = args.output or args.root / 'verification/fixtures/music-driver-inputs.json'
output.write_text(json.dumps(report, indent=2) + '\n')
print(json.dumps(dict(cases=len(cases), handoffFields=32, output=str(output))))
