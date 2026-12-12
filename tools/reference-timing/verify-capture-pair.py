#!/usr/bin/env python3
"""Compare lossless frame packets from two emulator captures.

By default the entire video streams must match. --prefix explicitly permits
different recording durations and reports the exact common frame coverage.
"""
import argparse
import importlib.util
import json
from pathlib import Path

spec = importlib.util.spec_from_file_location(
    'capture_verification', Path(__file__).with_name('verify-captures.py'))
capture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(capture)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--control', required=True, type=Path)
    parser.add_argument('--trace', required=True, type=Path)
    parser.add_argument('--files', required=True, nargs='+')
    parser.add_argument('--prefix', action='store_true')
    parser.add_argument('--out', required=True, type=Path)
    args = parser.parse_args()
    records = []
    for name in args.files:
        if Path(name).name != name:
            raise ValueError('--files must contain capture basenames')
        left = capture.packets(args.control / name)['video']
        right = capture.packets(args.trace / name)['video']
        count = min(len(left), len(right))
        identical = left[:count] == right[:count]
        records.append({
            'file': name, 'controlFrames': len(left), 'traceFrames': len(right),
            'comparedFrames': count, 'commonPrefixIdentical': identical,
            'completeStreamsIdentical': left == right,
            'controlComparedPacketSha256': capture.stream_digest(left[:count]),
            'traceComparedPacketSha256': capture.stream_digest(right[:count]),
        })
    passed = all(record['commonPrefixIdentical' if args.prefix
                        else 'completeStreamsIdentical'] for record in records)
    report = {
        'schema': 1, 'passed': passed, 'prefixAllowed': args.prefix,
        'scope': 'Compressed lossless video packets only; audio is not checked.',
        'control': str(args.control), 'trace': str(args.trace),
        'comparedFrames': sum(record['comparedFrames'] for record in records),
        'files': records,
    }
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(report, indent=2) + '\n')
    print(json.dumps({'passed': passed, 'comparedFrames': report['comparedFrames']}))
    raise SystemExit(0 if passed else 1)


if __name__ == '__main__':
    main()
