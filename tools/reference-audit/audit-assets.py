#!/usr/bin/env python3
"""Compare shipped data, released embedded assets, and an independent FLI decode.

Requires Python 3, Node, ffmpeg, and a built Deark executable. Never runs DOS
executables. Temporary unpacked files are deleted when the audit finishes.
"""
import argparse
import base64
import hashlib
import json
from pathlib import Path
import re
import struct
import subprocess
import tempfile
import zipfile

REPO = Path(__file__).resolve().parents[2]
DEARK_REVISION = 'e294a6e8348bd93f9a9305bb5f67d0042db4b791'
SOURCE_REVISION = '5ac51c69f590535c0b937c77a6d2e18654b453ea'


def digest(data):
    return hashlib.sha256(data).hexdigest()


def extract_release(exe, packing):
    """MAIN/PACK.C's filename-keyed XOR container; restore executable MZ tags."""
    base = struct.unpack('<I', exe[-4:])[0] ^ 0x12345678
    if exe[base:base + 2] != b'\xc0\x0f':
        raise ValueError('Release packing marker does not match PACK.C')
    result = {}
    for line in packing.splitlines():
        if ';' not in line:
            continue
        words = [int(v, 16) for v in re.findall(r'0([0-9A-F]+)h', line)]
        if len(words) != 6:
            raise ValueError(f'Unexpected packing row: {line}')
        name = line.split(';')[1].strip()
        offset = base + 2 + words[0] + (words[2] << 16)
        size = words[4] + (words[5] << 16)
        key = (words[1] + words[3]) & 0xffff
        data = bytes(value ^ (255 if (((offset + i) * key) & 0xffff) < 0xf000 else 0)
                     for i, value in enumerate(exe[offset:offset + size]))
        if len(data) != size:
            raise ValueError(f'Truncated released file: {name}')
        if name.endswith('.EXE'):
            data = b'MZ' + data[2:]
        result[name] = data
    return result


def unpack(deark, source, module, destination):
    destination.mkdir()
    subprocess.run([str(deark), '-m', module, '-od', str(destination), str(source)],
                   check=True, capture_output=True)
    files = list(destination.glob('*.exe'))
    if len(files) != 1:
        raise ValueError(f'Expected one unpacked EXE in {destination}')
    return files[0]


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--source', type=Path, required=True)
    ap.add_argument('--release1', type=Path, required=True)
    ap.add_argument('--release2', type=Path, required=True)
    ap.add_argument('--deark', type=Path, required=True)
    ap.add_argument('--output', type=Path, default=REPO / 'verification/asset-audit.json')
    args = ap.parse_args()
    source = args.source.resolve()
    shared, absent = [], []
    for item in sorted((REPO / 'data').rglob('*')):
        if not item.is_file():
            continue
        relative = item.relative_to(REPO / 'data')
        original = source / relative
        if not original.exists():
            absent.append(str(relative))
            continue
        port, reference = item.read_bytes(), original.read_bytes()
        shared.append({'path': str(relative), 'bytes': len(port), 'sha256': digest(port),
                       'sourceSha256': digest(reference), 'equal': port == reference})
    release1 = args.release1.read_bytes()
    release2 = args.release2.read_bytes()
    with zipfile.ZipFile(args.release1) as archive:
        exe = archive.read('SECOND.EXE')
    with zipfile.ZipFile(args.release2) as archive:
        soundtrack = archive.read('REALITY.FC')
    released = extract_release(exe, (source / 'MAIN/PACKING.INC').read_text())
    released_members = []
    for name, data in released.items():
        original = source / 'MAIN/DATA' / name
        reference = original.read_bytes() if original.exists() else None
        released_members.append({'name': name, 'releaseBytes': len(data),
                                 'releaseSha256': digest(data),
                                 'sourceBytes': len(reference) if reference is not None else None,
                                 'sourceSha256': digest(reference) if reference is not None else None,
                                 'equal': data == reference})
    embedded = []
    executable_builds = []
    with tempfile.TemporaryDirectory(prefix='second-reality-audit-') as temporary:
        temp = Path(temporary)
        for name in ['CRED.EXE', 'ENDSCRL.EXE', 'PLZPART.EXE']:
            (temp / name).write_bytes(released[name])
        credits = unpack(args.deark, temp / 'CRED.EXE', 'pklite', temp / 'credits').read_bytes()
        scroll_lzexe = unpack(args.deark, temp / 'ENDSCRL.EXE', 'pklite', temp / 'scroll-pklite')
        scroll = unpack(args.deark, scroll_lzexe, 'lzexe', temp / 'scroll-lzexe').read_bytes()
        cube_packed = unpack(args.deark, temp / 'PLZPART.EXE', 'pklite', temp / 'cube-pklite')
        cube = unpack(args.deark, cube_packed, 'lzexe', temp / 'cube-lzexe').read_bytes()
        cube_header = struct.unpack_from('<H', cube, 8)[0] * 16
        for name, offset, count in [('RELEASE_RATA.INC', 0x13894, 1088),
                                    ('RELEASE_SINIT.INC', 0x28b10, 10240)]:
            values = []
            for line in (REPO / 'data/PLZPART' / name).read_text().splitlines():
                line = line.split(';')[0].strip()
                if line:
                    if not line.startswith('dw '):
                        raise ValueError(f'Unexpected released cube table directive: {line}')
                    values.extend(int(v) for v in line[3:].split(','))
            if len(values) != count:
                raise ValueError(f'Wrong released cube table length: {name}')
            port_table = struct.pack('<' + 'h' * count, *values)
            original_table = cube[cube_header + offset:cube_header + offset + count * 2]
            embedded.append({'asset': 'PLZPART/' + name, 'bytes': len(port_table),
                             'sha256': digest(port_table), 'referenceSha256': digest(original_table),
                             'reference': 'released PLZPART.EXE, PKLITE then LZEXE decompressed',
                             'unpackedSha256': digest(cube), 'imageOffset': offset,
                             'equal': port_table == original_table})
        for name in ['U2A.EXE', 'U2E.EXE']:
            (temp / name).write_bytes(released[name])
            decoded = unpack(args.deark, temp / name, 'pklite', temp / (name.lower() + '-unpacked')).read_bytes()
            reference = (source / 'MAIN/DATA' / name).read_bytes()
            executable_builds.append({'name': name, 'decompressedReleaseBytes': len(decoded),
                                      'decompressedReleaseSha256': digest(decoded),
                                      'sourceBytes': len(reference),
                                      'sourceSha256': digest(reference),
                                      'equal': decoded == reference})
        cards = base64.b64decode((REPO / 'data/credit-cards.b64').read_bytes())
        for i, name in enumerate(['PIC02', 'PIC05B', 'PIC09', 'PIC14B', 'PIC16', 'PIC17', 'PIC18']):
            card = cards[i * 16784:(i + 1) * 16784]
            offset = credits.find(card)
            embedded.append({'asset': name, 'bytes': len(card), 'sha256': digest(card),
                             'reference': 'released CRED.EXE, PKLITE decompressed',
                             'offset': offset, 'equal': offset >= 0})
        font = base64.b64decode((REPO / 'data/endscrl-font.b64').read_bytes())
        offset = scroll.find(font)
        embedded.append({'asset': 'endscrl-font', 'bytes': len(font), 'sha256': digest(font),
                         'reference': 'released ENDSCRL.EXE, PKLITE then LZEXE decompressed',
                         'offset': offset, 'equal': offset >= 0})
        # Cross-check all display-frame indices with a separate FLIC decoder.
        decoder = (REPO / 'js/runtime/FLI.js').as_uri()
        fli = REPO / 'data/PAM/PRAX4.FLI'
        script = ("import fs from 'node:fs';import {decodeFLI} from " + json.dumps(decoder) + ';'
                  'const f=decodeFLI(fs.readFileSync(process.argv[1]));'
                  'process.stdout.write(Buffer.concat(f.frames.map(x=>x.pixels)));')
        port_indices = subprocess.check_output(['node', '--input-type=module', '-e', script, str(fli)])
        ffmpeg = subprocess.check_output(['ffmpeg', '-v', 'error', '-i', str(fli),
                                         '-fps_mode', 'passthrough', '-pix_fmt', 'pal8',
                                         '-f', 'rawvideo', '-'])
        frame_size, stride = 320 * 200, 320 * 200 + 1024
        frame_count = len(port_indices) // frame_size
        equal_frames = sum(port_indices[i * frame_size:(i + 1) * frame_size]
                           == ffmpeg[i * stride:i * stride + frame_size] for i in range(frame_count))
    result = {
        'sourceRevision': subprocess.check_output(['git', '-C', str(source), 'rev-parse', 'HEAD'], text=True).strip(),
        'testedDearkRevision': DEARK_REVISION,
        'expectedSourceRevision': SOURCE_REVISION,
        'release1Sha256': digest(release1), 'release2Sha256': digest(release2),
        'secondExeSha256': digest(exe),
        'sharedFiles': shared, 'portOnlyFiles': absent, 'releasedEmbeddedAssets': embedded,
        'releasedMembersAgainstSourceData': released_members,
        'decompressedExecutableBuilds': executable_builds,
        'releasedSoundtrack': {'sha256': digest(soundtrack), 'equal': soundtrack == (REPO / 'data/MAIN/DATA/REALITY.FC').read_bytes()},
        'fli': {'displayFrames': frame_count, 'exactIndexFrames': equal_frames,
                'ffmpegFramesIncludingLoopDelta': len(ffmpeg) // stride,
                'comparison': 'Exact index bytes only; no palette normalization or RGB tolerance.'},
        'limitations': [
            'Asset equality does not prove effect rasterization, DAC presentation, or timing.',
            'The released U2A executable is a different build from the source snapshot; source-only equivalence is not established by this audit.',
            'Released executable/member differences are recorded separately and do not fail the exact port-asset checks.',
        ],
    }
    result['passed'] = (all(v['equal'] for v in shared + embedded)
                        and result['releasedSoundtrack']['equal'] and equal_frames == frame_count)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, indent=2) + '\n')
    print(json.dumps({'passed': result['passed'], 'sourceFiles': len(shared),
                      'embeddedAssets': len(embedded), 'fliExactFrames': equal_frames,
                      'output': str(args.output)}, indent=2))
    raise SystemExit(0 if result['passed'] else 1)


if __name__ == '__main__':
    main()
