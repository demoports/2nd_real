#!/usr/bin/env python3
"""Extract direct guest-memory evidence for the released MINVBALL stack bug."""
import argparse
import hashlib
import json
from pathlib import Path
import struct


def observations(path):
    rows = []
    digest = hashlib.sha256()
    with path.open('rb') as file:
        for line in file:
            digest.update(line)
            if b'"event":"instruction"' not in line:
                continue
            event = json.loads(line)
            if event['label'] not in ('read_j', 'have_i', 'loop_check', 'dots_exit'):
                continue
            data = bytes.fromhex(event['bpBytes'])
            def word(offset):
                index = (event['bp'] + offset - event['bpBytesOffset']) & 0xffff
                return struct.unpack_from('<h', data, index)[0]
            rows.append(dict(label=event['label'], process=event['process'], picMs=event['picMs'],
                             frame=word(-8), j=word(-28), i=word(-26), cs=event['cs'],
                             sp=event['sp'], wrapper=event['csBytes']))
    first = next(row for row in rows if row['label'] == 'read_j' and row['frame'] == 1)
    rows = [row for row in rows if row['process'] == first['process']]
    return dict(traceSha256=digest.hexdigest(), first=first, rows=rows)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--normal', type=Path, required=True)
    parser.add_argument('--healthy', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    broken, healthy = observations(args.normal), observations(args.healthy)
    before = broken['first']
    selected = next(row for row in broken['rows'] if row['label'] == 'have_i' and row['frame'] == 1)
    after = next(row for row in broken['rows'] if row['label'] == 'loop_check' and row['frame'] == 1)
    dot_address = (before['cs'] + 0xd1) * 16 + ((0x1a4 + selected['i'] * 16) & 0xffff)
    wrapper_address = (before['cs'] + 0x60b) * 16 + 0x80
    original, actual = bytes.fromhex(before['wrapper']), bytes.fromhex(after['wrapper'])
    expected = bytearray(original)
    # First generated particle: x=0, y=2560-22000, z=0, yadd=0.
    for field, value in ((0, 0), (2, -19440), (4, 0), (14, 0)):
        struct.pack_into('<h', expected, dot_address + field - wrapper_address, value)
    assert bytes(expected) == actual, 'Observed wrapper changes are not exactly the four particle stores'
    assert selected['i'] >= 512, 'Normal run did not select an out-of-bounds particle'
    healthy_exit = next(row for row in healthy['rows'] if row['label'] == 'dots_exit')
    assert healthy_exit['frame'] == 2450
    assert all(row['wrapper'] == healthy['first']['wrapper'] for row in healthy['rows'])
    report = {
        'finding': 'Released MINVBALL.EXE reads uninitialized local j, selects an out-of-bounds particle, and overwrites executable music-query code in the normal route.',
        'source': 'DOTS/MAIN.C declares j without initialization and reads dottaul[j] before increment/modulo; released load-image instructions 0x0829..0x084b match.',
        'normal': {'traceSha256': broken['traceSha256'], 'firstRead': before,
                   'selectedParticle': selected['i'], 'particleLimit': 512,
                   'firstParticleAddress': hex(dot_address), 'musicWrapperAddress': hex(wrapper_address),
                   'afterFirstParticle': after, 'exactFourStoreOverwriteVerified': True,
                   'completedMainLoopIterationsObserved': sum(row['label'] == 'have_i' for row in broken['rows'])},
        'healthyStart3': {'traceSha256': healthy['traceSha256'], 'firstRead': healthy['first'],
                          'exit': healthy_exit, 'wrapperUnchangedThroughout': True},
        'scope': 'Evidence about the original executable only. No production workaround or broken-run black interval is installed by this tool.',
    }
    args.out.write_text(json.dumps(report, indent=2) + '\n')
    print(json.dumps({'outOfBoundsParticle': selected['i'], 'overwriteVerified': True,
                      'healthyInitialJ': healthy['first']['j'], 'healthyExitFrame': healthy_exit['frame']}))


if __name__ == '__main__':
    main()
