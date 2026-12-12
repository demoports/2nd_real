#!/usr/bin/env python3
"""Retain native ALKU RGB frames and their independent canonical source times."""
import gzip
import hashlib
import json
from pathlib import Path
import subprocess

capture = Path('.verification/reference/capture')
out = Path('tools/verify-alku/fixtures')
dispatch = 3994.878858474083
clock = [json.loads(line) for line in Path('.verification/reference/trace-enabled/analysis/frames.jsonl').read_text().splitlines()]
clock = [frame for frame in clock if frame['process'] == 3 and frame['width'] in (320, 640)]
selected = [0, 1114, 1145, 1200, 1509, 1705, 2135, 2642, 2652, 2661, 2787,
            3219, 3223, 3732, 3777, 4335, 4893, 5406, 5415, 5514, 5523,
            5560, 5598, 5599, 5603, 5604, 5605, 5606, 5607, 5608]
frames = []
for avi, base, count in [('001', 0, 5599), ('002', 5599, 10)]:
    wanted = [index - base for index in selected if base <= index < base + count]
    file = capture / f'second_{avi}.avi'
    source_hash = hashlib.file_digest(open(file, 'rb'), 'sha256').hexdigest()
    expression = '+'.join(f'eq(n\\,{index})' for index in wanted)
    width, height = clock[base]['width'], clock[base]['height']
    size = width * height * 3
    raw = subprocess.check_output(['ffmpeg', '-v', 'error', '-i', str(file),
        '-vf', f'select={expression}', '-frames:v', str(len(wanted)), '-fps_mode', 'passthrough',
        '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'])
    assert len(raw) == size * len(wanted)
    for offset, index in enumerate(wanted):
        rgb = raw[offset * size:(offset + 1) * size]
        state = clock[base + index]
        assert state['frame'] == index
        name = f'alku-{avi}-{index}.rgb.gz'
        (out / name).write_bytes(gzip.compress(rgb, mtime=0))
        frames.append(dict(capture=file.name, captureFrame=index, width=width, height=height,
            file=name, processLocalMs=state['picMs'] - dispatch, picMs=state['picMs'],
            verticalMs=state['verticalMs'], rgbSha256=hashlib.sha256(rgb).hexdigest(),
            captureSha256=source_hash))
manifest = dict(scope='Normal486 process3 completed graphics scanouts; no image fitting or temporal search.',
    dispatchPicMs=dispatch, extraction='Unscaled native RGB24 from the independent original capture.', frames=frames)
(out / 'process-frames.json').write_text(json.dumps(manifest, indent=2) + '\n')
print(f'Captured {len(frames)} independent process fixtures.')
