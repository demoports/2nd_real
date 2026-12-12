#!/usr/bin/env python3
"""Reduce released U2A queue, background-row and palette observations."""
import hashlib
import json
from pathlib import Path
import struct
from collections import Counter

source=Path('.verification/reference/trace-u2a/events.jsonl')
hash=hashlib.sha256();counts=Counter();events=[];frames=[];dac=[];latches=[]
labels={'animation_gate':0x29d5a,'draw_begin':0x29e8a,'draw_end':0x2a121,
'queue_page':0x2a189,'copper_select':0x295d4,'copper_done':0x29605,
'cleanup_begin':0x2a616,'cleanup_end':0x2a6a7,'bg_row0':0x2c294,
'bg_row1':0x2c3b0,'bg_row2':0x2c4cc,'bg_row3':0x2c5e8,'bg_done':0x2c6f3}
for raw in source.open('rb'):
 hash.update(raw)
 assert raw.endswith(b'\n')
 if b'"process":4,' not in raw:continue
 event=json.loads(raw);kind=event['event']
 if kind=='loader_dispatch':dispatch=event['picMs']
 if kind=='video_frame':frames.append(event)
 if kind=='page_latch':latches.append(event)
 if kind=='dac_write':dac.append(event)
 if kind!='instruction':continue
 label=event['label'];assert event['physical']==labels[label];counts[label]+=1
 core={key:event[key] for key in ['label','picMs','normalInstructions','ax','bx','cx','dx','si','di','bp','es','ds','cs','ip','displayStart','requestedStart','verticalMs','latchMs','linesDone','renderMax','renderStep','addressLineTotal','singlelineDelayMs','physicalFilterValue']}
 if label.startswith('bg_'):
  assert event['cs']==0x2b33
  if label!='bg_done':
   row=200-event['cx'];assert event['di']==row*80;assert 0<=row<200
   core.update(plane=int(label[-1]),row=row)
 else:
  assert event['cs']==0x292c and event['ds']==0x4fa3
  data=bytes.fromhex(event['dsBytes']);assert event['dsBytesOffset']==0x86
  word=lambda offset:struct.unpack_from('<H',data,offset-0x86)[0]
  core.update({name:word(offset) for name,offset in {'writeSlot':0x8e,'readSlot':0x8c,'deadlock':0x90,'copperCount':0x92,'syncFrame':0x94,'snapshot':0x96,'delay':0x98}.items()})
  assert core['snapshot']==event['physicalFilterValue']
  if label=='draw_begin':
   stack=bytes.fromhex(event['bpBytes']);at=event['bp']-event['bpBytesOffset']
   core['fov']=struct.unpack_from('<H',stack,at-0x24)[0]
 events.append(core)
assert len(frames)==1472
assert counts['draw_begin']==counts['draw_end']==counts['queue_page']
assert counts['bg_row0']==counts['bg_row1']==counts['bg_row2']==counts['bg_row3']==counts['bg_done']*200
report=dict(traceSha256=hash.hexdigest(),dispatchPicMs=dispatch,counts=dict(counts),events=events,frames=frames,dac=dac,latches=latches)
Path('.verification/reference/u2a-source.json').write_text(json.dumps(report,separators=(',',':'))+'\n')
print(json.dumps({'counts':counts,'frames':len(frames),'dacComponents':len(dac),'latches':len(latches),'queues':[{k:e[k] for k in ['picMs','snapshot','writeSlot']} for e in events if e['label']=='queue_page'][:8]}))
