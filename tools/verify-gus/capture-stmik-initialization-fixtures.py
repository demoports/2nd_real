#!/usr/bin/env python3
"""Capture independent targets for the source's initialization register routines."""
import argparse
import collections
import hashlib
import importlib.util
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
TRACE_SHA = '91b65f2ba29a676e0d026a459d28f8904752491464ba3480520dab9941e1f529'
SOURCE_SHA = '294f0bcdd96b9ddc9605178e1d954504f4227a7d27e3efee82e30eb56865d92e'
INITIALIZATION_IPS = {0x6484, 0x6497, 0x64c1, 0x64cf, 0x64e8, 0x64f4,
                      0x651c, 0x652d, 0x653d, 0x654d, 0x7294, 0x72e9, 0x7313}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--trace', type=Path, default=ROOT / '.verification/reference/trace-music-channels/events.jsonl')
    parser.add_argument('--out', type=Path, default=ROOT / 'verification/fixtures/music-gus-initialization.json')
    args = parser.parse_args()
    spec = importlib.util.spec_from_file_location('source_driver', ROOT / 'tools/verify-gus/stmik-driver-prototype.py')
    source_driver = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(source_driver)
    image = source_driver.load_image()
    assert hashlib.sha256(image).hexdigest() == SOURCE_SHA
    # These zero bytes establish the unusual first 48 continuing-voice writes.
    initial_fields = [(slot, image[0xda0 + slot * 96 + 4], image[0xda0 + slot * 96 + 0x3f],
                       int.from_bytes(image[0xda0 + slot * 96 + 0x5c:0xda0 + slot * 96 + 0x60], 'little'))
                      for slot in range(48)]
    assert all(voice == ramp == cache == 0 for _, voice, ramp, cache in initial_fields)
    source_ranges = [(0x6470, 0x655c), (0x65d0, 0x65de), (0x726e, 0x72a4),
                     (0x72c8, 0x7340), (0x5614, 0x56bc), (0x6fa7, 0x6fde), (0x71ae, 0x71ce),
                     (0x6354, 0x6403), (0x2264, 0x2324), (0x2400, 0x2452),
                     (0x2555, 0x25a6), (0x2a2c, 0x2c1d), (0x5345, 0x545b),
                     (0x56bc, 0x5720), (0x7386, 0x73a7)]
    digest = hashlib.sha256()
    observed = []
    active_started = False
    all_writes = 0
    with args.trace.open('rb') as stream:
        for line in stream:
            assert line.endswith(b'\n'), 'Truncated trace line'
            digest.update(line)
            if b'"label":"tick_call"' in line:
                event = json.loads(line)
                if event['cs'] == 0xb4f and event['ip'] == 0x51b1:
                    raw = bytes.fromhex(event['csBytes'])
                    if raw[0x939 - event['csBytesOffset']]:
                        active_started = True
            elif b'"event":"gus_register"' in line:
                event = json.loads(line)
                all_writes += 1
                if event['cs'] == 0xb4f and (event['ip'] in INITIALIZATION_IPS
                        or (event['ip'] == 0x71c0 and not active_started)):
                    observed.append(event)
    assert digest.hexdigest() == TRACE_SHA
    assert active_started and all_writes == 925149 and len(observed) == 859
    # Partition only by routine entry/known source loop bounds, never by a
    # generated value. All register tuples below come directly from the trace.
    starts = {0x72e9: ('probe', 2), 0x6497: ('initialize', 67),
              0x651c: ('clearVoices', 64), 0x7294: ('pan', 16),
              0x71c0: ('coldLogicalClear', 48), 0x6484: ('reset', 1)}
    groups, offset = [], 0
    while offset < len(observed):
        first = observed[offset]
        routine, length = starts[first['ip']]
        events = observed[offset:offset + length]
        assert len(events) == length
        groups.append(dict(routine=routine, startPicMs=first['picMs'], endPicMs=events[-1]['picMs'],
                           expectedWrites=[[e['channel'], e['register'], e['value'], e['ip']] for e in events]))
        offset += length
    counts = dict(collections.Counter(group['routine'] for group in groups))
    assert counts == dict(probe=2, initialize=2, clearVoices=9, pan=6, coldLogicalClear=1, reset=1)
    result = dict(schema=1, traceSha256=TRACE_SHA, sourceSegmentSha256=SOURCE_SHA,
                  generatorSha256=hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
                  observedRegisterWrites=all_writes, initializationWrites=len(observed), routineCounts=counts,
                  sourceRanges=[dict(start=hex(start), endExclusive=hex(end),
                                     sha256=hashlib.sha256(image[start:end]).hexdigest()) for start, end in source_ranges],
                  initialChannelFields=[dict(slot=slot, hardwareVoice=voice, rampMode=ramp, cachedPosition=cache)
                                        for slot, voice, ramp, cache in initial_fields], groups=groups,
                  scope='Independent register targets and invocation times only; not imported by production. Source routine values and normal-loader call order are regenerated separately.',
                  limitations=['Register-index IO, card detection readbacks, RAM probes/uploads, analog mixer ports and ISA delays are outside this register observer.'])
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(result, indent=2) + '\n')
    print(json.dumps(dict(writes=len(observed), groups=len(groups), routines=counts)))


if __name__ == '__main__':
    main()
