#!/usr/bin/env python3
"""Save only original commit cycles plus independent command assertion targets."""
import argparse
import hashlib
import importlib.util
import json
from pathlib import Path
import struct

ROOT = Path(__file__).resolve().parents[2]
TRACE_SHA = 'bec18b0ff0df8bcf713154a6226dd389abb1298d83e3cdb4d9d3fad58d03e26a'
spec = importlib.util.spec_from_file_location('driver', ROOT / 'tools/verify-gus/stmik-driver-prototype.py')
driver = importlib.util.module_from_spec(spec)
spec.loader.exec_module(driver)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--capture', type=Path, default=ROOT / '.verification/reference/gus-timing-full')
    parser.add_argument('--out', type=Path, default=ROOT / '.verification/dosbox-program/calibration.bin')
    args = parser.parse_args()
    equivalence = json.loads((args.capture / 'equivalence.json').read_text())
    assert equivalence['passed'] and equivalence['sameExecutable'] and equivalence['fullPcmIdentical']
    assert equivalence['traceSha256'] == TRACE_SHA
    image = driver.load_image()
    args.out.parent.mkdir(parents=True, exist_ok=True)
    temporary = args.out.with_suffix('.partial')
    trace_digest, cache_digest = hashlib.sha256(), hashlib.sha256()
    io_delays, count, previous = {}, 0, -1
    with (args.capture / 'enabled/events.jsonl').open('rb') as stream, temporary.open('wb') as out:
        for line in stream:
            assert line.endswith(b'\n'), 'Partial final trace record'
            trace_digest.update(line)
            if b'"event":"gus_timing_state"' not in line or b'"phase":"handler-enter"' not in line:
                continue
            event = json.loads(line)
            assert event['cs'] == 0xb4f and event['lastCallback'] == 0
            cycle = round(event['picMs'] * 12019)
            assert abs(event['picMs'] * 12019 - cycle) < 0.0001 and cycle > previous
            previous = cycle
            opcode = image[event['ip']]
            assert opcode in (0xee, 0xef)
            delay = 9 if opcode == 0xee else 5
            assert (cycle - delay - 1) // 12019 == event['picTicks']
            io_delays[event['ip']] = delay
            assert 0 <= event['channel'] < 32 and 0 <= event['register'] <= 255
            packed = struct.pack('<QBBHI', cycle, event['channel'], event['register'], event['value'], event['ip'])
            cache_digest.update(packed)
            out.write(packed)
            count += 1
    assert trace_digest.hexdigest() == TRACE_SHA and count == 925149
    temporary.replace(args.out)
    metadata = dict(schema=1, traceSha256=TRACE_SHA, rows=count, bytesPerRow=16,
        calibrationSha256=cache_digest.hexdigest(), sourceSegmentSha256=driver.SOURCE_SHA,
        ioDelayBySourceIp=io_delays,
        recordLayout='u64le absoluteCommitCycle; u8 targetVoice; u8 targetRegister; u16le targetValue; u32le targetSourceIp',
        inputs='Only absoluteCommitCycle calibrates the renderer. Remaining fields are assertion targets; opcode delays derive from pinned released code.',
        excluded='No original voice, RAM, PCM, callback dimensions or mixer state.',
        scriptSha256=hashlib.sha256(Path(__file__).read_bytes()).hexdigest())
    args.out.with_suffix('.json').write_text(json.dumps(metadata, indent=2) + '\n')
    print(json.dumps({key: metadata[key] for key in ['rows', 'calibrationSha256', 'traceSha256']}))


if __name__ == '__main__':
    main()
