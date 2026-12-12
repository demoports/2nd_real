#!/usr/bin/env python3
"""Decode released initialization instructions using the pinned normal-core cost model."""
import argparse
import hashlib
import importlib.util
import json
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
RANGES = [(0x6484, 0x655c), (0x726e, 0x72a4), (0x72e9, 0x7314)]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--emulator-source', type=Path, default=Path('/tmp/second-reality-verification/dosbox-x-gus-timing'))
    parser.add_argument('--output', type=Path, default=ROOT / 'tools/verify-gus/stmik-initialization-microcode.json')
    args = parser.parse_args()
    # Independently rerun the existing source-cost audit; do not import captured
    # cycles or hand-enter a second timing table.
    spec = importlib.util.spec_from_file_location('driver_microcode', ROOT / 'tools/verify-gus/build-driver-microcode.py')
    source_builder = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(source_builder)
    costs = source_builder.build(args.emulator_source)
    spec = importlib.util.spec_from_file_location('source_driver', ROOT / 'tools/verify-gus/stmik-driver-prototype.py')
    source_driver = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(source_driver)
    image = source_driver.load_image()
    initial_records = [(image[0xda0 + slot * 96 + 4], image[0xda0 + slot * 96 + 0x3f],
                        int.from_bytes(image[0xda0 + slot * 96 + 0x5c:0xda0 + slot * 96 + 0x60], 'little'))
                       for slot in range(48)]
    assert initial_records == [(0, 0, 0)] * 48
    disassembler = shutil.which('ndisasm') or '/opt/homebrew/bin/ndisasm'
    instructions = []
    for start, end in RANGES:
        with tempfile.NamedTemporaryFile() as temporary:
            temporary.write(image[start:end]); temporary.flush()
            assembly = subprocess.check_output([disassembler, '-b16', f'-o{start}', temporary.name], text=True)
        cursor = start
        for line in assembly.splitlines():
            parts = line.split(None, 3)
            ip, code, opcode = int(parts[0], 16), parts[1].lower(), parts[2]
            operands = parts[3] if len(parts) == 4 else ''
            assert ip == cursor and image[ip:ip+len(code)//2].hex() == code
            cursor += len(code)//2
            extra = 0
            if opcode == 'in':
                assert operands == 'al,dx'
                extra = costs['costModel']['inExtraCycles'][0]
            elif opcode == 'out':
                assert operands in ('dx,al', 'dx,ax')
                extra = costs['costModel']['outExtraCycles'][0 if operands == 'dx,al' else 1]
            instructions.append([ip, code, opcode, operands, 1 + extra])
        assert cursor == end
    result = dict(schemaVersion=1, sourceSegmentSha256=hashlib.sha256(image).hexdigest(),
        builderSha256=hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
        costAuditBuilderSha256=hashlib.sha256((ROOT / 'tools/verify-gus/build-driver-microcode.py').read_bytes()).hexdigest(),
        disassembler=costs['disassembler'], emulator=costs['emulator'], costModel=costs['costModel'],
        coldInitialRecords=dict(count=48, hardwareVoice=0, rampMode=0, cachedPosition=0),
        ranges=[dict(start=a, endExclusive=b, sha256=hashlib.sha256(image[a:b]).hexdigest()) for a,b in RANGES],
        instructions=instructions)
    args.output.write_text(json.dumps(result, separators=(',', ':')) + '\n')
    print(json.dumps(dict(instructions=len(instructions), output=str(args.output))))


if __name__ == '__main__':
    main()
