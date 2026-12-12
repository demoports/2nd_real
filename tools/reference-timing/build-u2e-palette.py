#!/usr/bin/env python3
"""Turn observed DAC commits and sampled-row counts into U2E palette events."""
import argparse
import base64
import collections
import hashlib
import json
from pathlib import Path


def integer(value):
    result = bytearray()
    while value >= 128:
        result.append((value & 127) | 128); value >>= 7
    result.append(value)
    return result


def ranges(events):
    result = []
    for row, index, rgb in events:
        if result and result[-1][0] == row and result[-1][1] + result[-1][2] == index and result[-1][3:] == rgb:
            result[-1][2] += 1
        else:
            result.append([row, index, 1, *rgb])
    return result


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('trace', type=Path)
    ap.add_argument('--out', type=Path, required=True)
    ap.add_argument('--module', type=Path, required=True)
    args = ap.parse_args()
    palette = [None] * 256
    components = [None] * 3
    by_vertical = collections.defaultdict(list)
    frames = []
    start = None
    unknown = 0
    unknown_active_indexes = set()
    observed = 0
    trace_hash = hashlib.sha256()
    for line in args.trace.open('rb'):
        trace_hash.update(line)
        event = json.loads(line)
        if event.get('process') != 20:
            continue
        if event['event'] == 'loader_dispatch':
            start = round(event['picMs'] * 12019)
        elif event['event'] == 'dac_write':
            if not event['fullLoad']:
                raise ValueError('This reducer requires complete-RGB DAC commits')
            observed += 1
            components[event['component']] = event['value']
            if event['component'] != 2:
                continue
            if any(value is None for value in components):
                raise ValueError('Incomplete DAC RGB triplet')
            index = event['index']
            old = palette[index]
            new = components.copy()
            palette[index] = new
            if old is None:
                unknown += 1
                if 0 < event['linesDone'] < 400:
                    unknown_active_indexes.add(index)
            elif old != new:
                by_vertical[event['verticalMs']].append(dict(row=event['linesDone'], index=index, old=old, new=new))
        elif event['event'] == 'video_frame':
            active = [commit for commit in by_vertical.pop(event['verticalMs'], []) if 0 < commit['row'] < event['height']]
            before = {}
            for commit in active:
                before.setdefault(commit['index'], commit['old'])
            events = [(0, index, rgb) for index, rgb in sorted(before.items())]
            events.extend((commit['row'], commit['index'], commit['new']) for commit in active)
            frames.append(dict(file=Path(event['file']).name, frame=event['frame'],
                startCycle=round(event['verticalMs'] * 12019) - start,
                captureCycle=round(event['picMs'] * 12019) - start,
                events=ranges(events)))
    for previous, following in zip(frames, frames[1:]):
        previous['endCycle'] = following['startCycle']
    if frames[-1]['events']:
        raise ValueError('Trace ended before the final palette frame had an observed successor')
    corrections = [frame for frame in frames if frame['events']]
    # JPLOGO's released image uses 0..58, transparency remaps to64, and the
    # generated copy's sentinel column uses65. Before fadeset is drawn, no
    # color above65 can affect this inherited raster. Every lower first-upload
    # color committed before the first sampled row, so no unknown old value
    # is needed to reconstruct a visible pixel.
    if any(index <= 65 for index in unknown_active_indexes):
        raise ValueError('First palette upload needs an unobserved visible old color')
    packed = bytearray(); previous = 0
    for frame in corrections:
        packed.extend(integer(frame['startCycle'] - previous)); previous = frame['startCycle']
        packed.extend(integer(frame['endCycle'] - frame['startCycle']))
        packed.extend(integer(len(frame['events'])))
        for entry in frame['events']:
            for value in entry: packed.extend(integer(value))
    provenance = dict(traceSha256=trace_hash.hexdigest(), dacWrites=observed,
        completeColorCommits=observed // 3, firstUploadUnknownPreviousColors=unknown,
        firstUploadUnknownActiveColors=sorted(unknown_active_indexes), inheritedMaximumUsedColor=65,
        correctedFrames=len(corrections), packedBytes=len(packed), packedSha256=hashlib.sha256(packed).hexdigest(),
        method='Read-only DAC commits, exact emulator linesDone row boundaries; no fitted scanline or image comparison',
        initialState='First-upload old values are unnecessary: used colors0..65 commit before row0, and all unknown active-row commits address unused colors162..255. Every initial frame is still compared exactly.')
    args.out.mkdir(parents=True, exist_ok=True)
    (args.out / 'palette.json').write_text(json.dumps(dict(provenance=provenance, frames=corrections), separators=(',', ':')) + '\n')
    template = Path(__file__).with_name('u2e-palette.template.js').read_text()
    args.module.write_text(template.replace('__PROVENANCE__', json.dumps(provenance, indent=2)).replace('__PACKED__', base64.b64encode(packed).decode()))
    print(json.dumps(provenance))


if __name__ == '__main__':
    main()
