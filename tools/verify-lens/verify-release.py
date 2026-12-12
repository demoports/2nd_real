#!/usr/bin/env python3
"""Bind released LNS&ZOOM code, tables, and face artwork without executing DOS code."""
import argparse
import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile
ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('asset_audit', ROOT / 'tools/reference-audit/audit-assets.py')
audit = importlib.util.module_from_spec(spec)
spec.loader.exec_module(audit)
p = argparse.ArgumentParser(description=__doc__)
p.add_argument('--release', type=Path, required=True, help='Released SECOND.EXE')
p.add_argument('--source', type=Path, required=True)
p.add_argument('--deark', type=Path, required=True)
p.add_argument('--report', type=Path, default=ROOT / 'verification/lens-release.json')
o = p.parse_args()
release = audit.extract_release(o.release.read_bytes(), (o.source / 'MAIN/PACKING.INC').read_text())['LNS&ZOOM.EXE']
source = (o.source / 'MAIN/DATA/LNS&ZOOM.EXE').read_bytes()
with tempfile.TemporaryDirectory(prefix='lens-release-audit-') as temporary:
    temp = Path(temporary)
    images, binaries = [], []
    for name, packed in [('release', release), ('source', source)]:
        executable = temp / (name + '.exe')
        executable.write_bytes(packed)
        first = audit.unpack(o.deark.resolve(), executable, 'pklite', temp / (name + '-pklite'))
        final = audit.unpack(o.deark.resolve(), first, 'exepack', temp / (name + '-final')).read_bytes()
        binaries.append(final)
        images.append(final[int.from_bytes(final[8:10], 'little') * 16:])
    exb = (ROOT / 'data/LENS/LENS.EXB').read_bytes()
    face = subprocess.check_output(['node', '--input-type=module', '-e', "import{readFileSync}from'node:fs';import{decodeIndexedAsset}from'./js/runtime/ASSETS.js';process.stdout.write(decodeIndexedAsset(readFileSync('data/LENS/LENSPIC.BBK')).pixels);"], cwd=ROOT, stderr=subprocess.DEVNULL)
    image, original = images
    offset = original.find(exb)
    assert offset == 0x7860
    expected = exb[:784] + face
    assert image[offset:offset + len(expected)] == expected
    assert len(image) == len(original)
    changes = [index for index, (a, b) in enumerate(zip(image, original)) if a != b]
    assert len(changes) == 2058 and all(offset + 784 <= index < offset + len(exb) for index in changes)
    tables = []
    for suffix in ['0', '1', '2', '3', '4', 'P']:
        asset = ROOT / f'data/LENS/LENS.EX{suffix}'
        raw = asset.read_bytes()
        address = image.find(raw)
        assert address >= 0 and original[address:address + len(raw)] == raw
        tables.append(dict(path=str(asset.relative_to(ROOT)), imageOffset=address, bytes=len(raw), sha256=audit.digest(raw)))
    report = dict(releaseBytes=len(release), releaseSha256=audit.digest(release),
                  sourceBytes=len(source), sourceSha256=audit.digest(source),
                  unpackedBytes=len(binaries[0]), unpackedSha256=audit.digest(binaries[0]),
                  sourceUnpackedSha256=audit.digest(binaries[1]),
                  dearkRevision=audit.DEARK_REVISION, originalSourceRevision=audit.SOURCE_REVISION,
                  allLoadImageDifferencesWithinFacePixels=True, differingFaceIndices=len(changes),
                  releasedFaceMatches='data/LENS/LENSPIC.BBK', faceSha256=audit.digest(face),
                  faceImageOffset=offset + 784, tables=tables)
o.report.write_text(json.dumps(report, indent=2) + '\n')
print(json.dumps(report, indent=2))
