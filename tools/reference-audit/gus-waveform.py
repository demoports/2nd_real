#!/usr/bin/env python3
"""Audit GUS register writes; bind physical voices through next-call STMIK RAM."""
import argparse
import collections
import gzip
import hashlib
import io
import json
import math
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PCM_CHANNELS = [0, 8, 1, 9, 2, 10, 3, 11]
EPOCH_MS = 3972.608370080706


def digest(path):
    h = hashlib.sha256()
    with path.open('rb') as f:
        for block in iter(lambda: f.read(1048576), b''):
            h.update(block)
    return h.hexdigest()


def channels(event):
    data = bytes.fromhex(event['csBytes'])
    result = []
    for channel in PCM_CHANNELS:
        start = 0xda0 + channel * 96 - event['csBytesOffset']
        block = data[start:start + 96]
        assert len(block) == 96
        result.append(dict(sourceChannel=channel, voice=block[4], volume=block[0x41],
                           position=int.from_bytes(block[0x44:0x48], 'little'),
                           speed=int.from_bytes(block[0x50:0x54], 'little'),
                           cached=int.from_bytes(block[0x5c:0x60], 'little')))
    return result


def distribution(values):
    if not values:
        return dict(count=0)
    values = sorted(values)
    return dict(count=len(values), minimum=values[0], maximum=values[-1],
                median=values[round((len(values)-1)*.5)], p95=values[round((len(values)-1)*.95)],
                p99=values[round((len(values)-1)*.99)])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--trace', type=Path, default=ROOT / '.verification/reference/trace-music-channels/events.jsonl')
    parser.add_argument('--ibxm', type=Path, default=ROOT / '.verification/tracker-channels/ibxm')
    parser.add_argument('--rows', type=Path, default=ROOT / '.verification/tracker-channels/gus-waveform.jsonl.gz')
    parser.add_argument('--output', type=Path, default=ROOT / 'verification/gus-waveform-observations.json')
    args = parser.parse_args()
    def port_ticks():
        for song in range(3):
            with gzip.open(args.ibxm / f'song-{song}.jsonl.gz', 'rt') as f:
                for line in f:
                    yield json.loads(line)
    port = iter(port_ticks())
    pending = None
    voices = {}
    counters = collections.Counter()
    active, registers, pans, rates, ramps, pan_pairs = [collections.Counter() for _ in range(6)]
    timing = {kind: dict(fromCall=[], afterReturn=[]) for kind in ['frequency', 'volume', 'ramp', 'oscillatorStart']}
    differences = dict(hardwareMinusPortHz=[], hardwareMinusPortCents=[], hardwareMinusSourceStepHz=[], callBuildDeltaMs=[], returnBuildDeltaMs=[])
    examples, mismatch_examples, extra_starts = [], [], []
    audible_slide = {}
    audible_volume = {}
    first_ramp = {}
    trace_hash = hashlib.sha256()
    size_before = args.trace.stat().st_size
    args.rows.parent.mkdir(parents=True, exist_ok=True)

    def finalize(next_tick, output):
        if pending is None:
            return
        replay = pending['port']
        for event in replay['events']:
            if event['type'] in ('sample-start','retrigger'):
                counters[f"port_{event['type']}_events"] += 1
        assert 'done' in pending
        same_song = next_tick is not None and next_tick['port']['song'] == replay['song']
        end = next_tick['call']['picMs'] if same_song else EPOCH_MS + (replay['canonicalStartSample'] + replay['canonicalLengthSamples']) / 44.1
        events = [e for e in pending['gus'] if e['picMs'] < end]
        counters['excludedWritesBetweenSongs'] += len(pending['gus']) - len(events)
        call_ms, return_ms = pending['call']['picMs'], pending['done']['picMs']
        row = dict(song=replay['song'], tick=replay['tick'], callPicMs=call_ms, returnPicMs=return_ms,
                   canonicalStartSample=replay['canonicalStartSample'], order=replay['order'], row=replay['row'],
                   registers=len(events), oscillatorStarts=[], channels=[], bindingAvailable=same_song)
        for e in events:
            kind = {1:'frequency', 9:'volume', 13:'ramp'}.get(e['register'])
            if e['register'] == 0 and ((e['value'] >> 8) & 3) == 0 and e['waveControl'] & 3:
                kind = 'oscillatorStart'
                row['oscillatorStarts'].append({key:e[key] for key in ['channel','picMs','waveAddress','waveFrequency','panPot','rampVolume','rampControl','rampRate']})
            if kind:
                timing[kind]['fromCall'].append(e['picMs'] - call_ms)
                timing[kind]['afterReturn'].append(e['picMs'] - return_ms)
                counters[f'{kind}WritesBeforeReturn'] += e['picMs'] < return_ms
            if not first_ramp and replay['song'] == 0 and replay['tick'] == 0 and e['channel'] == 1 and e['register'] == 13 and e['value'] == 0:
                first_ramp.update(picMs=e['picMs'], start=e['rampStart']/1024, end=e['rampEnd']/1024,
                                  initialVolume=e['rampVolume']/1024, rate=e['rampRate'], baseFrequency=e['baseFrequency'])
                step = (e['rampRate'] & 63) / (1 << (3 * (e['rampRate'] >> 6)))
                first_ramp['logicalVolumeStepPerHardwareSample'] = step
                first_ramp['samplesUntilTarget'] = math.ceil((first_ramp['end']-first_ramp['initialVolume'])/step)
                first_ramp['millisecondsUntilTarget'] = first_ramp['samplesUntilTarget']*1000/e['baseFrequency']
        if same_song:
            for index, (before, logical, after, candidate) in enumerate(zip(pending['before'], pending['after'], next_tick['before'], replay['channels'])):
                counters['logicalChannelBindings'] += 1
                if after['voice'] == 255:
                    continue
                hardware = voices[after['voice']]
                register = hardware['waveFrequency']
                expected_register = (logical['speed'] >> 6) & 0xffff
                entry = dict(channel=index, sourceChannel=logical['sourceChannel'], voice=after['voice'], previousVoice=before['voice'],
                             sourceVolume=logical['volume'], portVolume=candidate['volume'], sourcePosition=logical['position'], cachedPositionBefore=before['cached'],
                             sourceSpeed16_16=logical['speed'], frequencyRegister=register, expectedFrequencyRegister=expected_register,
                             hardwarePan=hardware['panPot'], portPan=candidate['panning']/17, portSamplePosition=candidate['samplePosition'])
                starts = [e for e in row['oscillatorStarts'] if e['channel'] == after['voice']]
                port_starts = [e for e in replay['events'] if e.get('channel') == index and e['type'] in ('sample-start','retrigger')]
                entry['portSampleStartEvents'] = port_starts
                if starts:
                    counters['hardwareStartsBoundToLogicalChannels'] += 1
                    if port_starts:
                        counters['hardwareStartsWithPortStartEvent'] += 1
                    else:
                        counters['hardwareStartsWithoutPortStartEvent'] += 1
                        reason = 'cached-position sentinel after first allocation' if before['cached'] == 0xffffffff and before['voice'] != 255 else 'inspect source position/voice transition'
                        extra_starts.append(dict(song=replay['song'], tick=replay['tick'], order=replay['order'], row=replay['row'],
                                                 channel=index, instrument=candidate['instrument'], sourcePosition=logical['position'],
                                                 cachedPositionBefore=before['cached'], previousVoice=before['voice'], voice=after['voice'],
                                                 canonicalStartSample=replay['canonicalStartSample'], portSamplePosition=candidate['samplePosition'],
                                                 oscillatorStartPicMs=starts[0]['picMs'], gusWaveAddressSamples=starts[0]['waveAddress']/512,
                                                 classification=reason))
                elif port_starts:
                    counters['portStartEventsWithoutHardwareStart'] += 1
                if register != expected_register and logical['volume'] > 0:
                    counters['sourceFrequencyRegisterMismatches'] += 1
                    if len(mismatch_examples) < 8:
                        mismatch_examples.append(dict(song=replay['song'], tick=replay['tick'], **entry))
                if logical['volume'] > 0 and logical['speed'] > 0 and candidate['frequencyHz'] > 0:
                    actual_hz = (register >> 1) * hardware['baseFrequency'] / 512
                    source_hz = logical['speed'] * hardware['baseFrequency'] / 65536
                    port_hz = candidate['frequencyHz']
                    entry.update(hardwareHz=actual_hz, sourceStepHz=source_hz, portHz=port_hz, differenceHz=actual_hz-port_hz)
                    differences['hardwareMinusPortHz'].append(actual_hz-port_hz)
                    if actual_hz:
                        entry['differenceCents'] = 1200*math.log2(actual_hz/port_hz)
                        differences['hardwareMinusPortCents'].append(entry['differenceCents'])
                    if register == expected_register:
                        differences['hardwareMinusSourceStepHz'].append(actual_hz-source_hz)
                    pan_pairs[(hardware['panPot'],candidate['panning']/17)] += 1
                    counters['nonzeroSourceVolumeComparisons'] += 1
                if replay['song'] == 1 and ((replay['tick'] == 15677 and index == 6) or (replay['tick'] == 10131 and index == 2)):
                    writes = [e for e in events if e['channel'] == after['voice'] and e['register'] == 1]
                    assert len(writes) == 1
                    observed = writes[0]
                    assert observed['waveControl'] & 3 == 0
                    assert observed['volumeLeft'] > 0 and observed['volumeRight'] > 0
                    assert observed['waveStart'] < observed['waveAddress'] < observed['waveEnd']
                    example = audible_slide if replay['tick'] == 15677 else audible_volume
                    example.update(song=1, tick=replay['tick'], order=replay['order'], row=replay['row'],
                                   comparison=entry.copy(), frequencyWrite=observed,
                                   conclusion='Original voice is running, inside its sample, with nonzero left/right gain. The shared effect-memory discrepancy affects audible PCM.')
                if after['voice'] != before['voice']:
                    counters['physicalVoiceReallocations'] += 1
                row['channels'].append(entry)
        else:
            counters['finalSongTicksWithoutNextCallBinding'] += 1
        if replay['tick'] < 3:
            examples.append(row)
        output.write(json.dumps(row, separators=(',',':'))+'\n')
        counters['pairedTicks'] += 1

    with args.rows.open('wb') as raw_output, gzip.GzipFile(filename='', fileobj=raw_output, mode='wb', mtime=0) as compressed, io.TextIOWrapper(compressed, encoding='utf8') as output, args.trace.open('rb') as stream:
        for raw in stream:
            assert raw.endswith(b'\n'), 'Close the trace before final reduction'
            trace_hash.update(raw)
            if b'"event":"gus_register"' in raw:
                e = json.loads(raw)
                registers[e['register']] += 1
                active[(e['activeChannels'],e['baseFrequency'],e['fixedRateOutput'])] += 1
                if e['register'] == 12: pans[e['value'] >> 8] += 1
                if e['register'] == 6: rates[e['value'] >> 8] += 1
                if e['register'] == 13: ramps[e['value'] >> 8] += 1
                if pending is not None: pending['gus'].append(e)
                state = e.copy()
                if e['register'] == 1: state['waveFrequency'] = e['value']
                if e['register'] == 12: state['panPot'] = e['value'] >> 8
                voices[e['channel']] = state
            elif b'"label":"tick_call"' in raw:
                e = json.loads(raw)
                candidate = next(port)
                delta = e['picMs'] - candidate['nativeCallStartMs']
                assert abs(delta) < .01, 'Tick ordering or build timing changed materially'
                differences['callBuildDeltaMs'].append(delta)
                next_tick = dict(call=e, before=channels(e), port=candidate, gus=[])
                finalize(next_tick, output)
                pending = next_tick
            elif b'"label":"tick_done"' in raw:
                e = json.loads(raw)
                if pending is None or 'done' in pending:
                    counters['unpairedReturnWatchHits'] += 1
                    continue
                delta = e['picMs'] - pending['port']['nativeCallEndMs']
                assert abs(delta) < .01
                differences['returnBuildDeltaMs'].append(delta)
                pending['done'], pending['after'] = e, channels(e)
        finalize(None, output)
    assert next(port, None) is None
    assert size_before == args.trace.stat().st_size
    assert counters['pairedTicks'] == 48799
    report = dict(
        scope='Full GUS inputs paired by sequencer-call ordinal; physical voices bind through next tick_call RAM. Actual call times retained; no audio fit.',
        traceSha256=trace_hash.hexdigest(), traceBytes=size_before,
        portExportSha256={f'song-{song}.jsonl.gz':digest(args.ibxm/f'song-{song}.jsonl.gz') for song in range(3)},
        rowsSha256=digest(args.rows), counters=dict(counters),
        activeChannelsAndRates=[dict(activeChannels=k[0],baseFrequency=k[1],fixedRateOutput=k[2],observations=v) for k,v in sorted(active.items())],
        registerWrites=dict(sorted(registers.items())), panWrites=dict(sorted(pans.items())),
        rampRateWrites=dict(sorted(rates.items())), rampControlWrites=dict(sorted(ramps.items())),
        registerTimingMs={kind:{key:distribution(values) for key,values in group.items()} for kind,group in timing.items()},
        distributions={key:distribution(values) for key,values in differences.items()},
        observedPanPairs=[dict(hardwarePan=k[0],portPan=k[1],observations=v) for k,v in sorted(pan_pairs.items())],
        bindingMismatches=mismatch_examples, firstThreeTicksPerSong=examples,
        hardwareStartsWithoutPortStartEvent=extra_starts,
        audibleSlideMemoryExample=audible_slide,
        audibleVolumeMemoryExample=audible_volume,
        firstHardwareVolumeRamp=first_ramp,
        evidenceSha256={name:digest(ROOT/name) for name in [
            'verification/waveform-source-audit.json', 'verification/native-stmik-channel-source.json',
            'verification/music-channel-trace-equivalence.json', 'verification/music-channel-previous-build-comparison.json']},
        limitations=[
            'State fields precede mutation and FillUp; sample address and ramp volume may precede event PIC time.',
            'Oscillator-start writes enable address progression, not initial audible output: stopped GUS voices still emit held samples.',
            'Final ticks of the three songs lack next-call voice binding. They remain in register timing but not frequency comparisons.',
            'Same-binary observer ON/OFF passes all 69,091 graphics and 43,703,011 stereo PCM frames. This newer build differs from the older canonical WAV around 232.43–245.64 seconds; that separate build comparison remains disclosed.',
            'Hardware-minus-port frequency includes tracker differences; hardware-minus-source-step isolates quantization for matching speed/register bindings.',
        ])
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report,indent=2)+'\n')
    print(json.dumps({key:report[key] for key in ['counters','activeChannelsAndRates','observedPanPairs','distributions']}))


if __name__ == '__main__':
    main()
