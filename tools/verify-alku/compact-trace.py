#!/usr/bin/env python3
"""Compact released ALKU source calls and DAC uploads; discard repeated wait polls."""
import argparse
from collections import Counter
import hashlib
import gzip
import json
from pathlib import Path
import struct

parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('--trace',type=Path,required=True)
parser.add_argument('--output',type=Path,required=True)
args=parser.parse_args()
labels={'panorama_begin':0x2a3ae,'caption_begin':0x2a490,'card_draw':0x2b0b9,
'fade_begin':0x2b113,'fade_submit':0x2b17f,'scroll_commit':0x2b662,
'insert_begin':0x2b7d6,'insert_pixels':0x2b8ef,'insert_column':0x2b9bd,
'insert_done':0x2b9e4,'clear_begin':0x2b9ea,'clear_done':0x2bb84,
'cleanup':0x2a691,'copper_page':0x2c888,'copper_palette':0x2c8a9,'copper_fade':0x2ceb9}
digest=hashlib.sha256(); counts=Counter(); events=[]; loads=[]; frame_records=[]; copper=[]
load=None; last_wait=None; suppressed=0; fade=0
stream = gzip.open(args.trace, 'rb') if args.trace.suffix == '.gz' else args.trace.open('rb')
for raw in stream:
    digest.update(raw)
    if not raw.endswith(b'\n'):raise ValueError('Partial trace record')
    if b'"label":"fade_begin"'in raw:fade+=1
    if b'"label":"fade_submit"'in raw:
        # A watch on the post-submit address also visits the source busy wait.
        # Stack local a at BP-2 is unchanged until the next palette calculation.
        bp=raw.split(b'"bpBytes":"',1)[1][:96]
        key=(fade,bp[60:64])
        if key==last_wait:suppressed+=1;continue
        last_wait=key
    if b'"event":"instruction"'in raw:
        d=json.loads(raw);label=d['label'];counts[label]+=1
        assert d['cs']*16+d['ip']==labels[label]
        assert d['process']==3
        if label.startswith('copper_'):
            assert d['cs']==0x2c80
            if label != 'copper_fade':
                copper.append({key:d[key] for key in ['label','picMs','verticalMs','linesDone','displayStart','requestedStart','pelPanning','lineCompare','csBytes']})
            continue
        assert d['cs']==0x2a1c and d['ds']==0x7a27 and d['dsBytesOffset']==0x9e
        a,p,tptr=struct.unpack('<HHH',bytes.fromhex(d['dsBytes']))
        assert a==d['physicalFilterValue']
        stack=bytes.fromhex(d['bpBytes']);bp=d['bp']-d['bpBytesOffset']
        word=lambda delta:struct.unpack_from('<H',stack,bp+delta)[0]
        events.append(dict(label=label,picMs=d['picMs'],a=a,p=p,caption=tptr,
            argument=word(6),argument2=word(8),argument3=word(10),argument4=word(12),
            local2=word(-2),local4=word(-4),column=word(-18),
            verticalMs=d['verticalMs'],linesDone=d['linesDone']))
    elif b'"event":"dac_write"'in raw:
        d=json.loads(raw);assert d['process']==3
        # BIOS and startup palette loads precede the first graphics capture.
        if d['cs']!=0x2c80:continue
        assert d['ip']==0xa7
        component=d['index']*3+d['component'];counts['dacComponents']+=1
        if component==0:
            assert load is None or len(load['values'])==768
            load=dict(picMs=d['picMs'],values=[],boundaries=[])
            loads.append(load)
        assert load is not None and component==len(load['values'])
        load['values'].append(d['value']);load['endPicMs']=d['picMs']
        location=[d['verticalMs'],d['linesDone'],d['renderMax'],d['renderStep'],d['addressLineTotal']]
        if not load['boundaries'] or load['boundaries'][-1][1:]!=location:
            load['boundaries'].append([component,*location])
    elif b'"event":"video_frame"'in raw:
        d=json.loads(raw)
        if d['process']==3:frame_records.append(d)
assert len(loads)==1208 and all(len(load['values'])==768 for load in loads)
assert all(boundary[2:]==[400,1,0,1] for load in loads for boundary in load['boundaries'])
assert [event['a']for event in events if event['label']=='scroll_commit']==list(range(1,321))
assert counts['insert_column']==1280 and counts['caption_begin']==5
assert [event['column'] for event in events if event['label']=='insert_column']==list(range(320))*4
assert counts['fade_begin']==7 and counts['fade_submit']==448
assert [event['local2'] for event in events if event['label']=='fade_submit']==list(range(64))*7
result=dict(schema=1,traceSha256=digest.hexdigest(),counts=dict(counts),suppressedWaitPolls=suppressed,
    events=events,loads=loads,frames=frame_records,copper=copper)
args.output.write_text(json.dumps(result,separators=(',',':'))+'\n')
print(json.dumps(dict(counts=counts,suppressedWaitPolls=suppressed,outputBytes=args.output.stat().st_size)))
