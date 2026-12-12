#!/usr/bin/env python3
"""Reduce exact released tracker calls and loader dispatches without media fits."""
import argparse
import hashlib
import json
import struct

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--trace', required=True)
parser.add_argument('--out', required=True)
parser.add_argument('--audit', required=True)
parser.add_argument('--require-shutdown', action='store_true')
parser.add_argument('--equivalence', help='Independent trace/control graphics packet comparison')
args = parser.parse_args()

def state(event):
    if event['cs'] != 0xb4f or event['csBytesOffset'] != 0x8c0:
        raise ValueError('Unexpected STMIK segment/window')
    data = bytes.fromhex(event['csBytes'])
    word = lambda address: struct.unpack_from('<H', data, address - 0x8c0)[0]
    return dict(picMs=event['picMs'], increment=word(0x8d1), accumulator=word(0x8d3),
                ticks=word(0x91e), enabled=data[0x938 - 0x8c0], playing=data[0x939 - 0x8c0],
                publicOrder=word(0x901), publicRow=word(0x8fd),
                nextOrder=word(0x909), nextRow=word(0x905))

digest = hashlib.sha256()
songs, dispatches, polls, calls, fades, soundoff = [], [], [], [], [], []
current = None
poll_count = ignored_calls = 0
for raw in open(args.trace, 'rb'):
    digest.update(raw)
    if b'"event":"loader_dispatch"' in raw:
        event = json.loads(raw)
        dispatches.append(dict(process=event['process'], picMs=event['picMs']))
    if b'"event":"instruction"' not in raw:
        continue
    event = json.loads(raw)
    label = event['label']
    if label in ('fade_step', 'fade_afterstep', 'fade_done'):
        if event['dsBytesOffset'] != 0x30 or len(event['dsBytes']) != 2:
            raise ValueError('Unexpected module global-volume window')
        fades.append(dict(event=label, picMs=event['picMs'], volume=int(event['dsBytes'], 16), process=event['process']))
        continue
    if label.startswith('soundoff_'):
        soundoff.append(dict(event=label, picMs=event['picMs'], process=event['process']))
        continue
    if label not in ('play_enabled', 'stop_done', 'shutup_done', 'poll_begin', 'poll_done', 'tick_call', 'tick_done'):
        continue
    snapshot = state(event)
    if label == 'play_enabled':
        bp_data = bytes.fromhex(event['bpBytes'])
        order = struct.unpack_from('<H', bp_data, event['bp'] + 6 - event['bpBytesOffset'])[0]
        current = dict(start=snapshot, startOrder=order, ticks=[], stop=None, shutup=None)
        songs.append(current)
    elif label == 'stop_done' and current:
        current['stop'] = snapshot
    elif label == 'shutup_done' and current:
        current['shutup'] = snapshot
    elif label == 'poll_begin':
        polls.append(snapshot)
    elif label == 'poll_done':
        if not polls:
            raise ValueError('Unpaired poll return')
        before = polls.pop()
        total = before['accumulator'] + before['increment']
        accumulator = total & 65535 if before['enabled'] else before['accumulator']
        ticks = int(bool(before['enabled'] and before['playing'] and (not before['increment'] or total >= 65536)))
        if snapshot['accumulator'] != accumulator or (snapshot['ticks'] - before['ticks']) & 65535 != ticks:
            raise ValueError('Tracker accumulator/counter mismatch')
        poll_count += 1
    elif label == 'tick_call':
        calls.append(snapshot)
    elif label == 'tick_done':
        if not calls:
            # The stopped-player branch jumps directly to this common return
            # address. It performs no sequencer CALL or tracker increment.
            if current and current['stop'] and not snapshot['playing'] and snapshot['picMs'] >= current['stop']['picMs']:
                ignored_calls += 1
                continue
            raise ValueError('Unpaired active sequencer return')
        before = calls.pop()
        if before['ticks'] != snapshot['ticks']:
            raise ValueError('Counter changed inside sequencer')
        if before['playing']:
            if current is None or not before['enabled']:
                raise ValueError('Sequencer outside enabled song')
            current['ticks'].append(dict(startMs=before['picMs'], endMs=snapshot['picMs'],
                                         nextOrder=snapshot['nextOrder'], nextRow=snapshot['nextRow']))
        else:
            ignored_calls += 1

if polls or calls or len(songs) != 3:
    raise ValueError('Incomplete trace')
if poll_count != 68977:
    raise ValueError('Incomplete normal-route music poll coverage')
if [song['startOrder'] for song in songs] != [0, 0, 18]:
    raise ValueError('Unexpected song routing')
if [len(song['ticks']) for song in songs] != [5243, 19294, 24262]:
    raise ValueError('Incomplete tick coverage')
if [dispatch['process'] for dispatch in dispatches] != list(range(1, 25)):
    raise ValueError('Incomplete process coverage')
for song in songs[:2]:
    if not song['stop'] or not song['shutup']:
        raise ValueError('Missing song shutdown')
for song in songs:
    prior = song['start']['picMs']
    for tick in song['ticks']:
        if not prior < tick['startMs'] <= tick['endMs']:
            raise ValueError('Nonmonotonic sequencer calls')
        prior = tick['endMs']
origin = songs[0]['start']['picMs']
if args.require_shutdown:
    if [event['volume'] for event in fades if event['event'] in ('fade_step', 'fade_afterstep')] != list(range(63, -1, -1)):
        raise ValueError('Incomplete final source global-volume fade')
    final_soundoff = [event for event in soundoff if event['process'] == 23]
    if len(final_soundoff) != 4:
        raise ValueError('Incomplete final soundoff boundaries')
equivalence = None
if args.equivalence:
    equivalence = json.load(open(args.equivalence))
    if not equivalence['passed'] or equivalence['prefixAllowed'] or equivalence['comparedFrames'] != 69091:
        raise ValueError('Trace did not preserve the complete native graphics capture')
provenance = dict(traceSha256=digest.hexdigest(), referenceEpochPicMs=origin,
                  sampleRate=44100, machine='486dx33', route='normal', core='normal', cyclesPerMs=12019,
                  sequenceEntry='STMIK:51B1', sequenceReturn='STMIK:51B4',
                  releaseSha256='a0b637b1c6729aeee8874cb7de701f608fe6ec3028fd72652a962a3a2bd25d8f')
result = dict(schema=1, provenance=provenance, dispatches=dispatches, songs=songs, fades=fades, soundoff=soundoff)
with open(args.out, 'w') as file:
    json.dump(result, file, separators=(',', ':'))
audit = dict(schema=1, provenance=provenance, validatedPollPairs=poll_count,
             exactSequencerCalls=sum(len(song['ticks']) for song in songs),
             ignoredStoppedSequencerCalls=ignored_calls, accumulatorErrors=0, counterErrors=0,
             fadeEvents=fades, soundoffEvents=soundoff, traceGraphicsEquivalence=equivalence,
             songs=[dict(startOrder=song['startOrder'], playEnabledMs=song['start']['picMs'],
                         firstSequencerCallMs=song['ticks'][0]['startMs'],
                         tickCount=len(song['ticks']),
                         maximumSequencerSpanMs=max(tick['endMs'] - tick['startMs'] for tick in song['ticks']),
                         stopMs=song['stop']['picMs'] if song['stop'] else None,
                         shutupMs=song['shutup']['picMs'] if song['shutup'] else None,
                         retainedAccumulator=song['start']['accumulator']) for song in songs],
             firstNoteEvidence='Released STMIK zplaysong selects a pattern without parsing its notes. The first overflow tick calls4353; tick-in-row zero calls46C2/read-row, then3C44/tick-zero effects. Playback therefore begins on the first observed sequencer call.',
             limitations=['Sequencer-call time is exact; individual GUS voice updates occur during the call.',
                          'GUS PCM and IBXM PCM are separate renderers. Tick and cursor equality do not imply waveform equality.',
                          'The final module-global-volume writes and voice-disable boundaries are captured directly; volume changes are applied by subsequent sequencer calls.'])
with open(args.audit, 'w') as file:
    json.dump(audit, file, indent=2)
    file.write('\n')
print(json.dumps({key: audit[key] for key in ('validatedPollPairs', 'exactSequencerCalls', 'ignoredStoppedSequencerCalls')}))
