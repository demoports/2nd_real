"""Released LENS row-program operations, in 486 instruction execution order."""
import struct
from pathlib import Path
ROOT = Path(__file__).resolve().parents[2]


def word(raw, offset, signed=False):
    return int.from_bytes(raw[offset:offset + 2], 'little', signed=signed)


def row_programs():
    result = []
    for number in range(1, 5):
        raw = (ROOT / f'data/LENS/LENS.EX{number}').read_bytes()
        rows = []
        for row in range(word(raw, 0) // 4):
            start, count = struct.unpack_from('<HH', raw, row * 4)
            values = [word(raw, start + 2 + index * 2, signed=True)
                      for index in range(count * (2 if number in (2, 3) else 1))] if count else []
            rows.append((word(raw, start, signed=True) if count else 0, count, values))
        result.append(rows)
    return result


def row_stores(programs, kind, bank, address, row):
    """(instruction offset, destination, source, bank), plus total to exit watch."""
    program = 0 if kind == 1 else (1 if bank == 0x80 else 2) if kind == 2 else 3
    start, count, values = programs[program][row]
    base = (address + start) & 65535
    stores = []
    if kind == 1:
        if count < 4:
            return stores, 17
        offset, first = 21, 0
        if base & 1:
            stores.append((offset + 4, base, (base + values[0]) & 65535, bank))
            offset += 7
            first = 1
        offset += 12
        words = (count - first) // 2
        # The computed jump enters a suffix of 64 reversed DOWORD macros.
        for index in reversed(range(words)):
            for byte in range(2):
                item = first + index * 2 + byte
                stores.append((offset + 5, (base + item) & 65535, (base + values[item]) & 65535, bank))
            offset += 6
        offset += 3
        if (count - first) & 1:
            item = count - 1
            stores.append((offset + 7, (base + item) & 65535, (base + values[item]) & 65535, bank))
            offset += 8
        return stores, offset
    if count == 0:
        return stores, 10
    if kind == 2:
        for index in range(count):
            stores.append((20 + index * 8 + 5, (base + values[index * 2]) & 65535,
                           (base + values[index * 2 + 1]) & 65535, bank))
        return stores, 20 + count * 8
    for index in range(count):
        destination = (base + values[index]) & 65535
        stores.append((16 + index * 6 + 3, destination, destination, 0))
    return stores, 16 + count * 6


def palettes():
    exb = (ROOT / 'data/LENS/LENS.EXB').read_bytes()
    ex0 = (ROOT / 'data/LENS/LENS.EX0').read_bytes()
    source = list(exb[16:784])
    for bank in range(1, 4):
        for component in range(192):
            source[bank * 192 + component] = min(63, source[component] + ex0[4 + (bank - 1) * 3 + component % 3])
    # IDs: 0 black, 1 source, 2..33 lens fades, 34..49 flash,
    # 50..113 final fades, 114 white. Only written color ranges are used.
    output = [[0] * 768, source]
    for fade in range(32):
        palette = source.copy()
        for component in range(192, 768):
            palette[component] -= source[component % 192] * (31 - fade) // 31
        output.append(palette)
    for frame in range(16):
        output.append([min(63, value + (15 - frame) * 5) for value in source[:192]] + [0] * 576)
    for fade in range(64):
        output.append([(value * (63 - fade) + fade * 63) // 63 for value in source[:192]] + [0] * 576)
    output.append([63] * 768)
    uploads = [(0x2d9f, 0, 0, 256), (0x2e44, 1, 0, 256)]
    uploads.extend((0x2e44, 2 + max(0, int((frame - 32) / 2)), 64, 192) for frame in range(96))
    uploads.extend([(0x2e44, 34, 0, 64), (0x2e44, 0, 0, 256)])
    uploads.extend((0x2e44, 34 + frame, 0, 64) for frame in range(1, 16))
    uploads.extend((0x2e44, 50 + min(63, (frame - 1872) // 2), 0, 64) for frame in range(1873, 2001))
    uploads.append((0x2e44, 114, 0, 256))
    return output, uploads
