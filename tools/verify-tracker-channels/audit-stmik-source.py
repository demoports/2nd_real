#!/usr/bin/env python3
"""Bind the original-side channel audit to the complete released STMIK module.

Reconstructs the original OMF file, compares every byte with the unpacked
release, checks exact instruction signatures and derives the C struct layout.
It does not assert agreement between STMIK and IBXM. Standard library only.
"""
import argparse
import hashlib
import json
import re
import struct
from pathlib import Path

IMAGE_LENGTH = 29607
IMAGE_SHA256 = '294f0bcdd96b9ddc9605178e1d954504f4227a7d27e3efee82e30eb56865d92e'
SEGMENT_LOAD_OFFSET = 0x32B0
RUNTIME_CS = 0xB4F
CHANNEL_BASE = 0xDA0
CHANNEL_SIZE = 96
PCM_CHANNELS = [0, 8, 1, 9, 2, 10, 3, 11]
HOOKS = {
    'play_enabled': 0x25A0, 'stop_done': 0x25DE,
    'shutup_done': 0x2606, 'tick_call': 0x51B1,
    'tick_done': 0x51B4, 'row_note': 0x4733,
    'note_apply': 0x4810, 'soundoff_enter': 0x22DA,
    'soundoff_return': 0x2323,
}

# Instruction-aligned sequences independently disassembled from the release.
SITES = [
    (0x3CB3, '8a64358a44363c007403884439',
     'The common tick-zero path stores every nonzero effect parameter in generic memory alastnfo +39.'),
    (0x3E10, '837c240074243c0075068a4439884436',
     'Fxx pitch up substitutes generic memory +39 for F00 and stores the effective parameter at +36.'),
    (0x3E4F, '837c240074e53c0075068a4439884436',
     'Exx pitch down substitutes the same generic memory +39 for E00.'),
    (0x3F00, 'bd0200eb03bd01002ec6443c013c0075068a4439884436',
     'K and L enter the common D volume handler with BP=2/1; zero parameters reuse generic memory +39.'),
    (0x3F94, '837c240074173c0075038a442c88442c884436',
     'G tone portamento instead remembers its own speed in alasteff2 +2C; L also uses this speed.'),
    (0x41EC, '3c0075068a44398844368ad8b104d2eb83e30f240f0ac074413a442e773c33c088442e2e894444662ec7445cffffffff',
     'Q uses remembered parameter when zero. A positive interval <= atrigcnt triggers reset of counter, m_pos and cached position; the counter then increments once.'),
    (0x4371, '833e002000751c803e0820007508e84003e8bff8',
     'Tick zero calls row reader 46C2 then tick-zero effects 3C44; other ticks take 4394.'),
    (0x46A4, 'b800ffbea00db9300088643288643488443388443588443683c660e2ecc3',
     'Clear 48 records at DA0 with stride 60h: note/volume FF, instrument/effect/parameter 0.'),
    (0x474E, '8b44353c13750d80e4f080fcd07505c3c6440181',
     'S-Dx delay returns before note application; the delayed application enters 475E.'),
    (0x4771, '80faff740780fa3f7602b23f894c32895434',
     'Explicit row volume other than FF is clamped to 63 before storage.'),
    (0x4850, '26a1200089442226a01c003c007d02b0003c3f7e02b03f88441a88442a',
     'PCM instrument C2 speed is 16-bit; default instrument volume is clamped to 0..63.'),
    (0x5813, 'b9ab20f7e18b4c223bd17204b8ff7fc3f7f13dff7f77f5c3',
     'Integer period scaling: floor(rawPeriod*8363/C2Speed), saturating at 32767.'),
    (0x58B9, 'bada00b80076f7f133d289441c89541e',
     'For periods above 218, frequency is floor(0xDA7600/period); smaller periods use preceding 32-bit division.'),
    (0x5925, '5052804c01808a441a32e4f72613098864415a58c3',
     'm_vol is the high byte of currentVolume * multiplier[0913], after marking channel dirty.'),
    (0x593A, '3cfe7504b80000c332ff8ad8b104d2eb8a8f7c098ad880e30fd0e38b87240ad3e8c3',
     'Raw note uses octave table 097C and semitone table 0A24; FE returns zero.'),
    (0x6FA7, '578a640480fcff742e2e8b1623638ac4ee668b445c668b5c44663bd80f84e201',
     'Select voice at +04; voice FF skips directly to allocation 6FDE. Existing voice compares m_pos +44 to cached +5C.'),
    (0x71A9, '2e8b162563b001ee668b445066c1e8062e8b1627638bc0ef',
     'Continuing GUS voice frequency register receives m_speed>>6.'),
]


def sha(data):
    return hashlib.sha256(data).hexdigest()


def require(condition, message):
    if not condition:
        raise ValueError(message)


def index(data, offset):
    first = data[offset]
    if first & 0x80:
        return ((first & 127) << 8) | data[offset + 1], offset + 2
    return first, offset + 1


def iterated_block(data, offset, depth=0):
    require(depth < 32, 'Invalid deeply nested LIDATA')
    repetitions, children = struct.unpack_from('<HH', data, offset)
    offset += 4
    if children:
        pieces = []
        for _ in range(children):
            piece, offset = iterated_block(data, offset, depth + 1)
            pieces.append(piece)
        value = b''.join(pieces)
    else:
        length = data[offset]
        offset += 1
        value = data[offset:offset + length]
        require(len(value) == length, 'Truncated LIDATA literal')
        offset += length
    require(len(value) * repetitions <= IMAGE_LENGTH, 'Oversized LIDATA')
    return value * repetitions, offset


def reconstruct_object(data):
    image = bytearray(IMAGE_LENGTH)
    covered = bytearray(IMAGE_LENGTH)
    public, counts = {}, {}
    offset = 0
    while offset < len(data):
        kind, length = struct.unpack_from('<BH', data, offset)
        record = data[offset:offset + 3 + length]
        require(len(record) == 3 + length and length >= 1, 'Truncated OMF record')
        require(sum(record) & 255 == 0, f'OMF checksum failed at{offset}')
        payload = record[3:-1]
        counts[f'{kind:02x}'] = counts.get(f'{kind:02x}', 0) + 1
        offset += 3 + length
        require(kind not in (0x9C, 0x9D), 'Unexpected relocation records')
        if kind in (0xA0, 0xA2):
            segment, pos = index(payload, 0)
            require(segment == 1, 'Unexpected data segment')
            address = struct.unpack_from('<H', payload, pos)[0]
            pos += 2
            if kind == 0xA0:
                value = payload[pos:]
            else:
                pieces = []
                while pos < len(payload):
                    value, pos = iterated_block(payload, pos)
                    pieces.append(value)
                require(pos == len(payload), 'LIDATA overrun')
                value = b''.join(pieces)
            require(address + len(value) <= IMAGE_LENGTH, 'Data beyond segment')
            require(not any(covered[address:address + len(value)]), 'Overlapping OMF data')
            image[address:address + len(value)] = value
            covered[address:address + len(value)] = b'\1' * len(value)
        elif kind == 0x90:
            _, pos = index(payload, 0)
            segment, pos = index(payload, pos)
            require(segment == 1, 'Unexpected public symbol segment')
            while pos < len(payload):
                length = payload[pos]
                pos += 1
                name = payload[pos:pos + length].decode('ascii')
                pos += length
                address = struct.unpack_from('<H', payload, pos)[0]
                pos += 2
                _, pos = index(payload, pos)
                require(name not in public, f'Duplicate symbol{name}')
                public[name] = address
    require(all(covered), f'Uninitialized OMF bytes:{IMAGE_LENGTH - sum(covered)}')
    return bytes(image), public, counts


def parse_channel_header(data):
    body = data.decode('latin1').split('extern struct st_zchn', 1)[1].split('{', 1)[1].split('}', 1)[0]
    body = re.sub(r'/\*.*?\*/|//[^\r\n]*', '', body, flags=re.S)
    fields, offset = {}, 0
    for declaration in body.split(';'):
        if not declaration.strip():
            continue
        match = re.fullmatch(r'\s*unsigned\s+(char|int|long)\s+(.+?)\s*', declaration, flags=re.S)
        require(match is not None, f'Unparsed declaration:{declaration!r}')
        size = {'char': 1, 'int': 2, 'long': 4}[match[1]]
        for member in match[2].split(','):
            parsed = re.fullmatch(r'\s*(\w+)\s*(?:\[(\d+)\])?\s*', member)
            require(parsed is not None, f'Unparsed member:{member!r}')
            length = size * int(parsed[2] or 1)
            fields[parsed[1]] = {'offset': offset, 'bytes': length}
            offset += length
    require(offset == CHANNEL_SIZE, f'Unexpected struct length{offset}')
    expected = {'channelnum': 3, 'aspd': 0x12, 'avol': 0x1A, 'addherz': 0x1C,
                'ac2spd': 0x22, 'note': 0x32, 'ins': 0x33, 'vol': 0x34,
                'cmd': 0x35, 'info': 0x36, 'lastins': 0x37, 'm_vol': 0x41,
                'm_pos': 0x44, 'm_speed': 0x50, 'UNUSED4': 0x5C}
    for name, address in expected.items():
        require(fields[name]['offset'] == address, f'Unexpected{name} layout')
    return fields


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source-dir', type=Path, default=Path('.verification/reference/original-source/MAIN'))
    parser.add_argument('--released-loader', type=Path, default=Path('/tmp/second-reality-verification/unpacked-loader/output.000.exe'))
    parser.add_argument('--output', type=Path, default=Path('verification/native-stmik-channel-source.json'))
    args = parser.parse_args()
    obj = (args.source_dir / 'STMIK.300').read_bytes()
    header = (args.source_dir / 'STMIK.H').read_bytes()
    image, public, records = reconstruct_object(obj)
    require(sha(image) == IMAGE_SHA256, 'Unexpected STMIK source module')
    loader = args.released_loader.read_bytes()
    require(loader[:2] == b'MZ', 'Not an unpacked MZ loader')
    header_bytes = struct.unpack_from('<H', loader, 8)[0] * 16
    image_offset = header_bytes + SEGMENT_LOAD_OFFSET
    require(image == loader[image_offset:image_offset + IMAGE_LENGTH], 'Source module differs from release')
    require(public['_zchn'] == CHANNEL_BASE and public['_np_speed'] == 0x2002, 'Unexpected symbols')
    fields = parse_channel_header(header)
    sites = []
    for offset, code, finding in SITES:
        expected = bytes.fromhex(code)
        require(image[offset:offset + len(expected)] == expected, f'Instruction changed at{offset:04X}')
        sites.append({'offset': offset, 'hex': code, 'finding': finding})
    songs = []
    for filename in ['MUSIC0.S3M', 'MUSIC1.S3M']:
        data = (args.source_dir / filename).read_bytes()
        require(data[44:48] == b'SCRM', f'Not S3M:{filename}')
        mapping = list(data[64:96])
        require(mapping == PCM_CHANNELS + [255] * 24, f'Unexpected channels:{filename}')
        songs.append({'file': filename, 'sha256': sha(data), 'channelSettings': mapping})
    result = {
        'schemaVersion': 1,
        'scope': 'Original-player evidence only; no assertion of note, effect, timing or waveform agreement with IBXM.',
        'binding': {'sourceObject': str(args.source_dir / 'STMIK.300'), 'sourceObjectSha256': sha(obj),
                    'sourceHeaderSha256': sha(header), 'releasedUnpackedLoader': str(args.released_loader),
                    'releasedUnpackedLoaderSha256': sha(loader), 'mzHeaderBytes': header_bytes,
                    'segmentLoadOffset': SEGMENT_LOAD_OFFSET, 'segmentFileOffset': image_offset,
                    'comparedBytes': IMAGE_LENGTH, 'differingBytes': 0, 'segmentSha256': sha(image),
                    'omfRecordCounts': records, 'relocations': 0},
        'publicSymbols': public, 'channelBase': CHANNEL_BASE, 'channelStride': CHANNEL_SIZE,
        'pcmRecordCount': 16, 'headerFields': fields,
        'gusFieldAliases': {'currentHardwareVoice': 4, 'rampMode': 0x3F, 'cachedRestartPosition': 0x5C},
        'sourceInterpretation': {
            'period': 'aspd is integer current period; asldspd/aorgspd retain slide targets/base periods.',
            'frequency': 'addherz is integer sample playback Hz before GUS register quantization.',
            'volume': 'avol and instrument defaults are 0..63; m_vol includes multiplier[0913].',
            'position': 'm_pos is a restart/offset command in the GUS path, not advancing oscillator position.',
            'hardwareVoice': 'zchn+04 is a dynamically allocated GUS voice, not the tracker channel number.',
            'postTick': 'tick_done precedes GUS programming; next tick_call contains the prior commit voice mapping.',
            'rawInput': 'row_note precedes clamping; normal packed decoder retains presence flags in AH. note_apply follows SDx gating and includes delayed notes.',
            'initialRestart': 'Note path 4922 sets cache +5C=FFFFFFFF. Initial voice FF branch 6FAE skips cache store 6FC7, so the following update reallocates once more when m_pos differs.',
            'qRetrigger': 'Both command tables dispatch Q to 41EC. With an active channel, positive effectiveParam&15 <= pre-tick atrigcnt triggers the reset branch. Post-tick counter is 1 and cached position FFFFFFFF. Direct branch watch: CS:420A, physical 0xF6FA.',
            'effectMemory': 'Common tick-zero handling stores every nonzero parameter in +39. E/F and D/K/L zero parameters read that generic memory; it is not separate up/down or volume memory. G uses its own +2C speed, also used by L, but a nonzero G row still updates generic +39.',
            'volumeSlides': 'D executes at tick zero and later ticks; K/L dispatch only on later ticks. The shared handler subtracts a nonzero low nibble, otherwise adds the high nibble, clamping to 0..63. Fine xF/Fx with other nibble positive require tick zero; 0F/F0 are ordinary 15. K then applies retained vibrato and L retained tone portamento.',
            'timing': 'PIC identifies original instructions/register writes, not automatically audible PCM or browser output time.',
        },
        'noteTables': {'octaveShifts': list(image[0x97C:0x98C]), 'periods': list(struct.unpack_from('<16H', image, 0xA24))},
        'instructionEvidence': sites, 'songs': songs,
        'trace': {'runtimeCs': RUNTIME_CS, 'hooks': {name: {'ip': ip, 'physical': (RUNTIME_CS << 4) + ip} for name, ip in HOOKS.items()},
                  'environment': {'SR_TRACE_WATCHES': ','.join(f'{name}:{(RUNTIME_CS << 4) + ip:#x}' for name, ip in HOOKS.items()),
                                  'SR_TRACE_CS_RANGE': '0x8c0:2784', 'SR_TRACE_DS_RANGE': '0x1fa0:112', 'SR_TRACE_GUS': '1'},
                  'validation': 'Require both CS and IP; pre-load memory can alias watched physical addresses. DS window is valid only when DS=CS.'},
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, indent=2) + '\n')
    print(json.dumps({'comparedBytes': IMAGE_LENGTH, 'differingBytes': 0, 'structBytes': CHANNEL_SIZE,
                      'instructionSites': len(sites), 'output': str(args.output)}))


if __name__ == '__main__':
    main()
