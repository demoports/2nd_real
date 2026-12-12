#!/usr/bin/env python3
"""Independent integer evaluation of the vendor equations, never port output."""
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PAN = [0, 13, 26, 41, 57, 75, 94, 116, 141, 169, 203, 244, 297, 372, 500, 4095]


def coefficient(v):
    # Explicit mute at zero: Gravis SDK 3.7. Positive values: AMD 7-7.
    if v <= 0:
        return 0
    exponent, mantissa = divmod(v, 256)
    return (256 + mantissa) * 2 ** exponent


def gain(v, offset):
    return 0 if offset == 4095 else coefficient(v - offset)


audit_path = ROOT / 'verification/gus-hardware-crosscheck.json'
audit = json.loads(audit_path.read_text())
fixture = {
    'provenance': {
        'kind': 'Vendor equations and explicit register rules; no captured PCM.',
        'generator': 'tools/verify-gus/generate-fixtures.py',
        'sourceAuditSha256': hashlib.sha256(audit_path.read_bytes()).hexdigest(),
        'sources': {name: audit['sources'][name] for name in ['gus-sdk.pdf', 'interwave-guide.pdf']},
        'locations': ['Gravis SDK 1.2, 2.6.2, 2.22, 3.7',
                      'AMD guide tables 7-5, 7-6, 7-7 and equation 7-7'],
        'precision': 'Exact equation products; physical multiplier truncation and DAC scaling are not asserted.',
    },
    'panOffsets': PAN,
    'volume': [{'value': v, 'gainQ24': coefficient(v)} for v in [0, 1, 255, 256, 1280, 2544, 3136, 3824, 4095]],
    'pan': [{'volume': v, 'position': p, 'sample': 64,
             'leftQ40': 64 * 512 * gain(v, PAN[p]),
             'rightQ40': 64 * 512 * gain(v, PAN[15-p])}
            for v in [1280, 2544, 3136, 3824, 4095] for p in range(16)],
    'interpolation': [{'bytes': [-128, 127], 'fraction': f,
                       'sampleQ9': -128 * 512 + 255 * f,
                       'leftQ40': (-128 * 512 + 255 * f) * coefficient(4095)}
                      for f in [0, 1, 128, 256, 511]],
    'frequency': [{'register': r, 'increment': r // 2,
                   'numeratorHz': (r // 2) * 617400, 'denominatorHz': 512 * 16}
                  for r in [0, 1, 228, 229, 230, 1024, 1025, 65535]],
    'address': [
        {'name': 'forward loop equality then crossing', 'control': 8, 'start': 1024, 'end': 2560,
         'position': 2304, 'frequency': 512, 'positions': [2560, 1280], 'finalControl': 8},
        {'name': 'reverse loop equality then crossing', 'control': 72, 'start': 1024, 'end': 2560,
         'position': 1280, 'frequency': 512, 'positions': [1024, 2304], 'finalControl': 72},
        {'name': 'forward one-shot holds prior address', 'control': 0, 'start': 1024, 'end': 2560,
         'position': 2304, 'frequency': 600, 'positions': [2304, 2304], 'finalControl': 1},
        {'name': 'reverse one-shot holds prior address', 'control': 64, 'start': 1024, 'end': 2560,
         'position': 1280, 'frequency': 600, 'positions': [1280, 1280], 'finalControl': 65},
        {'name': 'bidirectional reflection', 'control': 24, 'start': 1024, 'end': 2560,
         'position': 2304, 'frequency': 600, 'positions': [2516, 2216], 'finalControl': 88},
    ],
    'ramps': [
        {'name': 'rate 9 up, crossing holds previous volume', 'initial': 2303, 'start': 2288,
         'end': 2544, 'rate': 9, 'control': 0, 'frames': 27, 'finalVolume': 2537, 'finalControl': 1},
        {'name': 'rate 9 down, crossing holds previous volume', 'initial': 2544, 'start': 2304,
         'end': 2560, 'rate': 9, 'control': 64, 'frames': 27, 'finalVolume': 2310, 'finalControl': 65},
    ],
}
output = ROOT / 'verification/fixtures/gf1-registers.json'
output.write_text(json.dumps(fixture, indent=2) + '\n')
print(output.relative_to(ROOT))
