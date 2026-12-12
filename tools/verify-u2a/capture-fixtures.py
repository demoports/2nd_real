#!/usr/bin/env python3
"""Extract unmodified original U2A RGB and canonical source times."""
import gzip
import hashlib
import json
from pathlib import Path
import subprocess
capture=Path('.verification/reference/capture/second_002.avi')
out=Path('tools/verify-u2a/fixtures');out.mkdir(exist_ok=True)
selected=[10,500,949,950,966,967,968,969,970,971,980,1000,1050,1100,1150,1200,1250,1300,1350,1400,1452,1467,1470,1471,1472,1473,1481]
canonical=[json.loads(line) for line in Path('.verification/reference/trace-enabled/analysis/frames.jsonl').read_text().splitlines()]
canonical={frame['frame']:frame for frame in canonical if frame['process']==4}
expression='+'.join(f'eq(n\\,{frame})'for frame in selected)
raw=subprocess.check_output(['ffmpeg','-v','error','-i',str(capture),'-vf',f'select={expression}',
 '-frames:v',str(len(selected)),'-fps_mode','passthrough','-pix_fmt','rgb24','-f','rawvideo','pipe:1'])
size=320*200*3;assert len(raw)==size*len(selected)
frames=[]
for index,frame in enumerate(selected):
 rgb=raw[index*size:(index+1)*size];source=canonical[frame]
 name=f'u2a-{frame}.rgb.gz';(out/name).write_bytes(gzip.compress(rgb,mtime=0))
 frames.append(dict(captureFrame=frame,file=name,picMs=source['picMs'],
  processLocalMs=source['picMs']-84227.06190198852,rgbSha256=hashlib.sha256(rgb).hexdigest()))
manifest=dict(scope='Normal486 source process4; unmodified native RGB24 at canonical completed-scan times.',
 capture=capture.name,captureSha256=hashlib.file_digest(open(capture,'rb'),'sha256').hexdigest(),width=320,height=200,
 dispatchPicMs=84227.06190198852,frames=frames)
(out/'frames.json').write_text(json.dumps(manifest,indent=2)+'\n')
print(f'Captured {len(frames)} independent U2A fixtures.')
