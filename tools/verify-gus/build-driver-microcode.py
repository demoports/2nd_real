#!/usr/bin/env python3
"""Decode only released active-driver code, with pinned normal-core costs."""
import argparse, hashlib, importlib.util, json, shutil, subprocess, tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
RANGES = [(0x2be7, 0x2c0b), (0x5781, 0x57a4), (0x6270, 0x627d),
          (0x6660, 0x678c), (0x6818, 0x71ce)]

def build(emulator):
    spec = importlib.util.spec_from_file_location('source_driver', ROOT / 'tools/verify-gus/stmik-driver-prototype.py')
    module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
    image = module.load_image()
    assert int.from_bytes(image[0x2a73:0x2a75],'little') == 0x6270
    assert image[0x2ae5:0x2af8].hex() == '83e307d1e32e8b876f2a2ea36a2a2e8c0e6c2a'
    executable = shutil.which('ndisasm') or '/opt/homebrew/bin/ndisasm'
    paths = ['src/cpu/core_normal.cpp','src/cpu/core_normal/prefix_none.h','src/hardware/iohandler.cpp','src/dosbox.cpp']
    source_text = {p:(emulator/p).read_text() for p in paths}
    assert 'while (CPU_Cycles-->0)' in source_text[paths[0]]
    assert 'cycle_count++;' in source_text[paths[0]]
    assert 'restart_opcode:' in source_text[paths[0]]
    assert '(CPU_CycleMax * io_delay_ns[szidx]) / 1000000' in source_text[paths[2]]
    assert '(CPU_CycleMax * io_delay_ns[szidx] * 3) / (1000000 * 4)' in source_text[paths[2]]
    assert 'last_callback == 0' in source_text[paths[2]]
    assert 'clockdom_ISA_BCLK.freq_div * 8.5' in source_text[paths[2]]
    assert 'clockdom_ISA_BCLK.freq_div * 5.5' in source_text[paths[2]]
    assert 'clockdom_ISA_BCLK(25000000,3)' in source_text[paths[3]]
    assert 'Add_string("isa bus clock",Property::Changeable::WhenIdle,"std8.3")' in source_text[paths[3]]
    delays = [int(1_000_000_000 * 3 * transfers / 25_000_000) for transfers in (8.5,5.5)]
    in_extra = [12019*d//1_000_000 for d in delays]
    out_extra = [12019*d*3//4_000_000 for d in delays]
    assert delays == [1020,660] and in_extra == [12,7] and out_extra == [9,5]
    instructions = []
    for start, end in RANGES:
        with tempfile.NamedTemporaryFile() as temporary:
            temporary.write(image[start:end]); temporary.flush()
            assembly = subprocess.check_output([executable, '-b16', f'-o{start}', temporary.name], text=True)
        cursor = start
        for line in assembly.splitlines():
            parts = line.split(None, 3)
            assert len(parts) >= 3, line
            ip, code, opcode = int(parts[0], 16), parts[1].lower(), parts[2]
            operands = parts[3] if len(parts) == 4 else ''
            assert ip == cursor and image[ip:ip+len(code)//2].hex() == code
            cursor += len(code)//2
            assert opcode in {'mov', 'cmp', 'test', 'and', 'or', 'xor', 'add', 'inc',
                'shl', 'shr', 'push', 'pop', 'call', 'ret', 'retf', 'jmp', 'jz', 'jnz', 'jc', 'jnc', 'loop', 'in', 'out'}, opcode
            extra = 0
            if opcode == 'in':
                assert operands == 'al,dx'
                extra = in_extra[0]
            if opcode == 'out':
                assert operands in ('dx,al', 'dx,ax')
                extra = out_extra[0 if operands == 'dx,al' else 1]
            instructions.append([ip, code, opcode, operands, 1 + extra])
        assert cursor == end
    return dict(schemaVersion=1, sourceSegmentSha256=hashlib.sha256(image).hexdigest(),
        builderSha256=hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
        disassembler=subprocess.check_output([executable, '-v'], text=True, stderr=subprocess.STDOUT).strip(),
        emulator=dict(revision=subprocess.check_output(['git','-C',str(emulator),'rev-parse','HEAD'],text=True).strip(),
            localSourceSha256={p:hashlib.sha256((emulator/p).read_bytes()).hexdigest() for p in paths}),
        costModel=dict(cpuCyclesPerMs=12019, isaClockHz='25000000/3', ioDelayNs=delays, inExtraCycles=in_extra, outExtraCycles=out_extra,
            lastCallback=0, instructionDispatchCycles=1, includesSliceExhaustion=False, includesInterrupts=False),
        ranges=[dict(start=a, endExclusive=b, sha256=hashlib.sha256(image[a:b]).hexdigest()) for a,b in RANGES],
        volumeWords=[int.from_bytes(image[i:i+2], 'little') for i in range(0x65de,0x6660,2)],
        function10Target=int.from_bytes(image[0x633f:0x6341], 'little'), instructions=instructions)

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=ROOT / 'tools/verify-gus/stmik-driver-microcode.json')
    parser.add_argument('--emulator-source', type=Path, required=True)
    args = parser.parse_args()
    result = build(args.emulator_source); args.output.write_text(json.dumps(result, separators=(',', ':'))+'\n')
    print(json.dumps(dict(instructions=len(result['instructions']), sourceSha256=result['sourceSegmentSha256'])))
