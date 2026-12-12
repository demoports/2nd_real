#!/usr/bin/env python3
"""Extract the released cube tables that differ from the surviving source tree.

Unpack the release's PLZPART.EXE using Deark PKLITE, then LZEXE. This script
requires that exact resulting executable and never modifies it.
"""
import argparse
import hashlib
import json
import pathlib
import struct

ROOT = pathlib.Path(__file__).resolve().parents[2]
EXPECTED = '5d29e88b3b49a7bedc68b4267e9314055b19b48c1358189b1cf8e61a97069399'
p = argparse.ArgumentParser()
p.add_argument('--unpacked-executable', required=True, type=pathlib.Path)
p.add_argument('--output-directory', type=pathlib.Path, default=ROOT / 'data/PLZPART')
p.add_argument('--report', type=pathlib.Path, default=ROOT / 'verification/plasma-cube-released-data.json')
o = p.parse_args()
exe = o.unpacked_executable.read_bytes()
digest = hashlib.sha256(exe).hexdigest()
if digest != EXPECTED:
    raise SystemExit(f'Expected the verified released PLZPART executable; got {digest}')
header = struct.unpack_from('<H', exe, 8)[0] * 16
image = exe[header:]
o.output_directory.mkdir(parents=True, exist_ok=True)
tables = []
for name, offset, count in [('RELEASE_RATA.INC', 0x13894, 1088), ('RELEASE_SINIT.INC', 0x28b10, 10240)]:
    raw = image[offset:offset + count * 2]
    values = struct.unpack('<' + 'h' * count, raw)
    text = '; Extracted from the verified released PLZPART.EXE. See tools/verify-plasma/extract-cube-data.py.\n'
    text += '\n'.join('dw ' + ','.join(map(str, values[i:i+8])) for i in range(0, count, 8)) + '\n'
    (o.output_directory / name).write_text(text)
    fnv = 2166136261
    for byte in raw:
        fnv = ((fnv ^ byte) * 16777619) & 0xffffffff
    tables.append({'name': name, 'imageOffset': offset, 'words': count,
                   'rawSha256': hashlib.sha256(raw).hexdigest(), 'fnv1a': f'{fnv:08x}',
                   'fileSha256': hashlib.sha256(text.encode()).hexdigest()})
report = {'packedReleaseSha256': '8813cd19ec7b32178d695b0c171d221c34f9da4ff594d62e6b4f040d6cb5bdfe',
          'releaseBinding': 'verification/asset-audit.json, PLZPART.EXE',
          'unpackedSha256': digest, 'headerBytes': header, 'tables': tables,
          'releasedCodeEvidence': {'angleMaskImageOffsets': ['12C93', '12C9C', '12CA5'],
                                   'angleMask': 8191, 'cosineWordOffset': 2048,
                                   'splineRataOffset': '1389:0004', 'splineCoefficientsOffset': '1389:0884',
                                   'matrixRoutineImageOffset': '12D40', 'coefficientFractionBits': 15,
                                   'rotateRoutineImageOffset': '1307A', 'projectionFractionBits': 4},
          'sourceDifferences': 'Released angles use 8192 samples; most authored angular control points are scaled by eight, 15 distance controls change 300 to 325/350, and the sine samples differ even at old 1024-grid positions.'}
o.report.write_text(json.dumps(report, indent=2) + '\n')
print(json.dumps(tables))
