#!/usr/bin/env python3
"""Extract independent native ALKU card and terminal scanouts without transforms."""
import gzip
import hashlib
import json
from pathlib import Path
import subprocess

capture = Path('.verification/reference/capture')
out = Path('tools/verify-alku/fixtures')
frames = []
for avi, frame, card, phase, width, height in [
    ('001', 1200, 0, 'card', 640, 400), ('001', 1800, 1, 'card', 640, 400),
    ('001', 2300, 2, 'card', 640, 400), ('001', 5598, None, 'terminal', 640, 400),
    ('002', 9, None, 'inherited', 320, 200)]:
    file = capture / f'second_{avi}.avi'
    raw = subprocess.check_output(['ffmpeg', '-v', 'error', '-i', str(file),
        '-vf', f'select=eq(n\\,{frame})', '-frames:v', '1', '-fps_mode', 'passthrough',
        '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'])
    assert len(raw) == width * height * 3
    name = f'alku-{avi}-{frame}.rgb.gz'
    (out / name).write_bytes(gzip.compress(raw, mtime=0))
    frames.append(dict(capture=file.name, captureFrame=frame, card=card, phase=phase,
        width=width, height=height, file=name, rgbSha256=hashlib.sha256(raw).hexdigest(),
        captureSha256=hashlib.file_digest(open(file, 'rb'), 'sha256').hexdigest()))
manifest = dict(scope='Native card hold and terminal page geometry; no clock alignment claim.',
    releaseSha256='21b7531174763b3cf1c057e8fc4492252bc6b425d3d1dacaac0263a18abaa9a7',
    evidence='Released MAIN CS:0480/1415 use inclusive scroll position320; native last Mode-X frame records displayStart80, pelPanning0. The first Mode13 frames retain that final page.',
    extraction='Unscaled native RGB24, lossless source. No shifts or filtering.', frames=frames)
(out / 'frames.json').write_text(json.dumps(manifest, indent=2) + '\n')
