#!/usr/bin/env python3
"""Read original STMIK tick phase and numeric globals for source-only audits."""
import argparse, collections, gzip, hashlib, importlib.util, json, struct
from pathlib import Path

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('source_audit', HERE / 'audit-stmik-source.py')
source = importlib.util.module_from_spec(spec)
spec.loader.exec_module(source)


def decode(raw):
    b = bytes.fromhex(raw['bytes'])
    u16 = lambda p: int.from_bytes(b[p:p + 2], 'little')
    return dict(raw, phase=u16(0x26), waveType=b[0x3D], vibratoParam=b[0x2B],
                toneParam=b[0x2C], originalVolume=b[0x2A], originalPeriod=u16(0x24))


def contexts(path):
    result = []
    song, tick, phase, pending = -1, 0, 0, None
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        for line in stream:
            digest.update(line)
            if b'"event":"instruction"' not in line:
                continue
            e = json.loads(line)
            if e['cs'] != 0xB4F or e['label'] not in ('play_enabled', 'tick_call', 'tick_done'):
                continue
            b, o = bytes.fromhex(e['csBytes']), e['csBytesOffset']
            u = lambda p, n=2: int.from_bytes(b[p-o:p-o+n], 'little')
            if e['label'] == 'play_enabled':
                assert e['ip'] == 0x25A0 and pending is None
                song, tick, phase = song + 1, 0, 0
            elif e['label'] == 'tick_call':
                assert e['ip'] == 0x51B1
                if not u(0x939, 1):
                    continue
                assert pending is None
                pending = dict(song=song, tick=tick, tickInRow=phase, callStartMs=e['picMs'],
                    trackerVersion=u(0x915, 1), flags=u(0x917), periodMax=u(0x958),
                    periodMin=u(0x95A), mixDivisor=u(0x8D9))
            else:
                assert e['ip'] == 0x51B4
                if pending is None:
                    assert not u(0x939, 1)
                    continue
                assert e['ds'] == e['cs'] and e['dsBytesOffset'] == 0x1FA0
                d = bytes.fromhex(e['dsBytes'])
                read = lambda p: int.from_bytes(d[p-0x1FA0:p-0x1FA0+2], 'little')
                phase = read(0x2000)
                pending.update(callEndMs=e['picMs'], nextTickInRow=phase,
                               speed=read(0x2002), randomSeed=read(0x2006))
                result.append(pending)
                tick, pending = tick + 1, None
    assert pending is None and len(result) == 48799
    return result, digest.hexdigest()
