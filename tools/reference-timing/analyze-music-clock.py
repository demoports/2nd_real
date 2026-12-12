#!/usr/bin/env python3
"""Validate the released GUS tracker accumulator against every observed poll.

Reads normal-core instruction observations, never audio correlations or images.
Poll completion bounds a tracker update; it is not a claim about the exact
sample at which a hardware voice changed inside that poll.
"""
import argparse
import hashlib
import json
from pathlib import Path
import struct

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--trace', required=True, type=Path)
parser.add_argument('--out', required=True, type=Path)
args = parser.parse_args()

def state(event):
    if event['cs'] != 0xb4f or event['csBytesOffset'] != 0x8c0:
        raise ValueError('Unexpected released STMIK code/data segment')
    data = bytes.fromhex(event['csBytes'])
    word = lambda address: struct.unpack_from('<H', data, address - 0x8c0)[0]
    return dict(picMs=event['picMs'], process=event['process'],
                increment=word(0x8d1), accumulator=word(0x8d3),
                tickCounter=word(0x91e), soundEnabled=data[0x938 - 0x8c0],
                playing=data[0x939 - 0x8c0], publicOrder=word(0x901),
                publicRow=word(0x8fd))

pending, transitions, songs = [], [], []
current = None
shutdown_dispatch = None
last_poll_done = None
pairs = advances = 0
trace_hash = hashlib.sha256()
poll_hash = hashlib.sha256()
for raw in args.trace.open('rb'):
    trace_hash.update(raw)
    if b'"event":"loader_dispatch"' in raw:
        dispatch = json.loads(raw)
        if dispatch['process'] == 24:
            shutdown_dispatch = dispatch['picMs']
    if b'"event":"instruction"' not in raw:
        continue
    event = json.loads(raw)
    label = event['label']
    snapshot = state(event)
    if label == 'play_enabled':
        data = bytes.fromhex(event['bpBytes'])
        order = struct.unpack_from('<H', data, event['bp'] + 6 - event['bpBytesOffset'])[0]
        snapshot['startOrder'] = order
        current = dict(start=snapshot, stop=None, polls=0, trackerTicks=0,
                       firstPollMs=None, lastPollMs=None, minimumPollIntervalMs=None,
                       maximumPollIntervalMs=None)
        songs.append(current)
        transitions.append(dict(event=label, **snapshot))
    elif label in ('stop_done', 'shutup_done'):
        transitions.append(dict(event=label, **snapshot))
        if label == 'stop_done' and current and current['stop'] is None:
            current['stop'] = snapshot
    elif label == 'poll_begin':
        pending.append(snapshot)
    elif label == 'poll_done':
        last_poll_done = snapshot['picMs']
        if not pending:
            raise ValueError('Unpaired poll completion')
        before = pending.pop()
        total = before['accumulator'] + before['increment']
        expected_accumulator = total & 65535 if before['soundEnabled'] else before['accumulator']
        expected_ticks = int(bool(before['soundEnabled'] and before['playing']
                                  and (not before['increment'] or total >= 65536)))
        actual_ticks = (snapshot['tickCounter'] - before['tickCounter']) & 65535
        if snapshot['accumulator'] != expected_accumulator or actual_ticks != expected_ticks:
            raise ValueError(f'STMIK poll mismatch: {before} -> {snapshot}')
        pairs += 1
        advances += actual_ticks
        poll_hash.update(json.dumps([before['picMs'], snapshot['picMs'],
                                     before['increment'], before['accumulator'],
                                     snapshot['accumulator'], actual_ticks],
                                    separators=(',', ':')).encode() + b'\n')
        if current and before['playing'] and before['soundEnabled']:
            previous = current['lastPollMs']
            if previous is not None:
                interval = before['picMs'] - previous
                current['minimumPollIntervalMs'] = min(current['minimumPollIntervalMs'] or interval, interval)
                current['maximumPollIntervalMs'] = max(current['maximumPollIntervalMs'] or interval, interval)
            else:
                current['firstPollMs'] = before['picMs']
            current['lastPollMs'] = before['picMs']
            current['polls'] += 1
            current['trackerTicks'] += actual_ticks

if pending or len(songs) != 3 or any(song['stop'] is None for song in songs[:2]) or shutdown_dispatch is None:
    raise ValueError('Incomplete normal-route music clock trace')
if [song['start']['startOrder'] for song in songs] != [0, 0, 18]:
    raise ValueError('Unexpected normal-route song starts')
for song in songs:
    song['meanPollIntervalMs'] = (song['lastPollMs'] - song['firstPollMs']) / (song['polls'] - 1)
    if song['stop'] is not None:
        song['enabledDurationMs'] = song['stop']['picMs'] - song['start']['picMs']
    else:
        # The final path disables copper and calls _zsoundoff directly. It
        # never calls the restart path's _zstopsong/_zshutup wrappers.
        song['shutdownBoundsMs'] = [last_poll_done, shutdown_dispatch]
report = dict(schema=1, traceSha256=trace_hash.hexdigest(),
              releaseSha256='a0b637b1c6729aeee8874cb7de701f608fe6ec3028fd72652a962a3a2bd25d8f',
              sourceClock='DOSBox-X normal 486, fixed12019 cycles/ms',
              validatedPollPairs=pairs, observedTrackerTicks=advances,
              accumulatorErrors=0, trackerCounterErrors=0,
              pollSequenceSha256=poll_hash.hexdigest(), songs=songs, transitions=transitions,
              sourceEvidence=dict(pollEntry='STMIK:261B', pollReturn='STMIK:262A',
                                  accumulatorAdd='STMIK:516E', trackerTickCounter='STMIK:51AC',
                                  playEnabled='STMIK:25A0', stopDone='STMIK:25DE', shutupDone='STMIK:2606'),
              limitations=['Poll entry/return bound the tracker update; voice changes occur within that interval.',
                           'The source retains its fractional accumulator when changing songs.',
                           'This report establishes the original clock, not browser/global-timeline equivalence.'])
args.out.parent.mkdir(parents=True, exist_ok=True)
args.out.write_text(json.dumps(report, indent=2) + '\n')
print(json.dumps({key: report[key] for key in ('validatedPollPairs', 'observedTrackerTicks', 'accumulatorErrors', 'trackerCounterErrors')}))
