#!/usr/bin/env python3
"""Verify unchanged lossless video packets and PCM across trace/control runs.

The graphics files must have identical compressed frame packets in the same
order. This is stronger than an image metric: the decoder receives identical
inputs. Setup and returned DOS text are reported separately, never included in
the graphics claim. WAV comparison requires equality over the common prefix;
different trailing capture durations remain explicitly recorded.
"""
import argparse
import hashlib
import json
from pathlib import Path
import struct
import wave


def packets(path):
    data = path.read_bytes()
    result = {'video': [], 'audio': []}

    def walk(start, end):
        while start + 8 <= end:
            tag = data[start:start + 4]
            size = struct.unpack_from('<I', data, start + 4)[0]
            stop = start + 8 + size
            if stop > end:
                raise ValueError(f'Truncated RIFF chunk in {path} at {start}')
            if tag in (b'RIFF', b'LIST'):
                walk(start + 12, stop)
            elif tag in (b'00dc', b'00db'):
                result['video'].append(hashlib.sha256(data[start + 8:stop]).hexdigest())
            elif tag == b'01wb':
                result['audio'].append(hashlib.sha256(data[start + 8:stop]).hexdigest())
            start = stop + (size & 1)
        if start != end:
            raise ValueError(f'Incomplete RIFF chunk header in {path}')

    if data[:4] != b'RIFF' or data[8:12] != b'AVI ':
        raise ValueError(f'Not a RIFF AVI capture: {path}')
    walk(0, len(data))
    if not result['video']:
        raise ValueError(f'No video packets found: {path}')
    return result


def stream_digest(values):
    return hashlib.sha256(''.join(values).encode('ascii')).hexdigest()


def compare_audio(control, traced):
    with wave.open(str(control)) as left, wave.open(str(traced)) as right:
        left_format = (left.getnchannels(), left.getsampwidth(), left.getframerate(), left.getcomptype())
        right_format = (right.getnchannels(), right.getsampwidth(), right.getframerate(), right.getcomptype())
        if left_format != right_format:
            raise ValueError('Control and trace WAV formats differ')
        count = min(left.getnframes(), right.getnframes())
        remaining, equal = count, True
        a_hash, b_hash = hashlib.sha256(), hashlib.sha256()
        while remaining:
            chunk = min(remaining, 65536)
            a, b = left.readframes(chunk), right.readframes(chunk)
            equal = equal and a == b
            a_hash.update(a)
            b_hash.update(b)
            remaining -= chunk
        return {
            'format': {'channels': left_format[0], 'sampleBytes': left_format[1], 'rate': left_format[2]},
            'controlSamples': left.getnframes(), 'traceSamples': right.getnframes(),
            'commonSamples': count, 'commonPrefixIdentical': equal,
            'controlPrefixSha256': a_hash.hexdigest(), 'tracePrefixSha256': b_hash.hexdigest(),
        }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--baseline', required=True, type=Path)
    parser.add_argument('--control', required=True, type=Path)
    parser.add_argument('--trace', required=True, type=Path)
    parser.add_argument('--out', required=True, type=Path)
    args = parser.parse_args()
    entries = []
    for index in range(15):
        name = f'second_{index:03d}.avi'
        streams = [packets(directory / name) for directory in (args.baseline, args.control, args.trace)]
        a, b, c = streams
        entries.append({
            'file': name, 'graphics': 1 <= index <= 13,
            'baselineVideoFrames': len(a['video']), 'controlVideoFrames': len(b['video']),
            'traceVideoFrames': len(c['video']),
            'baselineControlVideoIdentical': a['video'] == b['video'],
            'controlTraceVideoIdentical': b['video'] == c['video'],
            'controlTraceAudioIdentical': b['audio'] == c['audio'],
            'videoPacketSequenceSha256': dict(zip(('baseline', 'control', 'trace'),
                                                (stream_digest(v['video']) for v in streams))),
        })
    graphics = [entry for entry in entries if entry['graphics']]
    audio = compare_audio(args.control / 'second_000.wav', args.trace / 'second_000.wav')
    passed = all(entry[key] for entry in graphics for key in (
        'baselineControlVideoIdentical', 'controlTraceVideoIdentical', 'controlTraceAudioIdentical',
    )) and audio['commonPrefixIdentical']
    report = {
        'schema': 1, 'passed': passed,
        'graphicsFrames': sum(entry['baselineVideoFrames'] for entry in graphics),
        'scope': 'All demo graphics frame packets; trace/control AVI audio and common WAV PCM prefix. Setup and returned DOS text are separately reported.',
        'packetDigest': 'SHA256 of concatenated lowercase ASCII SHA256 digests of each compressed frame packet, in order',
        'runs': {key: str(getattr(args, key)) for key in ('baseline', 'control', 'trace')},
        'files': entries, 'audio': audio,
    }
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(report, indent=2) + '\n')
    print(json.dumps({'passed': passed, 'graphicsFrames': report['graphicsFrames'], 'audioCommonSamples': audio['commonSamples']}))
    raise SystemExit(0 if passed else 1)


if __name__ == '__main__':
    main()
