#!/usr/bin/env python3
"""Build U2A scan selection from the released queue, VGA and background stores."""
import base64
import hashlib
import json
from pathlib import Path
import struct

source=json.loads(Path('.verification/reference/u2a-source.json').read_text())
canonical=[json.loads(line) for line in Path('.verification/reference/trace-enabled/analysis/frames.jsonl').read_text().splitlines()]
canonical=[frame for frame in canonical if frame['process']==4]
assert len(canonical)==1472
assert json.loads(Path('.verification/reference/trace-u2a/equivalence.json').read_text())['passed']
slots=[None]*4;drawing=[None]*4;selected=[];background=[];current_bg=[]
for event in source['events']:
 label=event['label']
 if label=='draw_begin':drawing[event['writeSlot']]=event['snapshot']
 if label=='queue_page':
  slot=event['writeSlot'];assert drawing[slot]==event['snapshot'];slots[slot]=event['snapshot'];drawing[slot]=None
 if label=='copper_select':
  slot=event['readSlot'];assert slots[slot] is not None and drawing[slot] is None
  selected.append(dict(picMs=event['picMs'],slot=slot,snapshot=slots[slot]))
 if label.startswith('bg_row'):current_bg.append(event)
 if label=='bg_done':
  assert len(current_bg)==800
  assert [(e['plane'],e['row']) for e in current_bg]==[(p,y)for p in range(4)for y in range(200)]
  background.append(dict(rows=current_bg,done=event));current_bg=[]
assert not current_bg and len(selected)==113 and len(background)==120
assert len(source['dac'])==768
for index,event in enumerate(source['dac']):
 assert event['index']*3+event['component']==index
 assert (event['cs'],event['ip']) in [(0x2b33,0x1b87),(0x2b33,0x1b8b),(0x2b33,0x1b8f)]
 assert event['linesDone']==200
cleanup=next(event for event in source['events'] if event['label']=='cleanup_begin')
visible_rows=[event for event in source['events'] if event['label'].startswith('bg_row')
 and (event['es']-0xa000)*16==event['displayStart']]
assert len(visible_rows)==800 and all(event['picMs']>cleanup['picMs'] for event in visible_rows)
copy=next(bg for bg in background if bg['rows'][0]['picMs']>cleanup['picMs'] and bg['rows'][0]['es']==0xa000)
cuts=[]
for plane in range(4):
 new=[]
 for row in range(200):
  event=copy['rows'][plane*200+row]
  after=copy['rows'][plane*200+row+1] if plane*200+row+1<800 else copy['done']
  assert event['verticalMs']==after['verticalMs']
  if event['linesDone']>row:continue
  assert after['linesDone']<=row,'A row crossed its actual VGA sampling callback; finer source watches required'
  new.append(row)
 assert new==list(range(new[0],200));cuts.append(new[0])
assert len({e['verticalMs'] for e in copy['rows']})==1
cleanupVertical=copy['rows'][0]['verticalMs']
packed=bytearray();selection=0;visible=None;phaseCounts={}
for normal,frame in zip(canonical,source['frames']):
 assert (normal['frame'],normal['width'],normal['height'])==(frame['frame'],320,200)
 assert abs(normal['verticalMs']-frame['verticalMs'])<1e-6
 while selection<len(selected) and selected[selection]['picMs']<=frame['latchMs']:
  visible=selected[selection];selection+=1
 if visible:assert frame['displayStart']==visible['slot']*0x4000
 phase=0 if visible is None else 1
 snapshot=-1 if visible is None else visible['snapshot']
 if frame['verticalMs']==cleanupVertical:phase=2
 elif frame['verticalMs']>copy['done']['picMs']:phase=3
 palette=frame['verticalMs']>source['dac'][-1]['picMs']
 phaseCounts[phase]=phaseCounts.get(phase,0)+1
 packed.extend(struct.pack('<dhBB',normal['picMs']-source['dispatchPicMs'],snapshot,phase,palette))
provenance=dict(route='normal',pacing='486dx33',process=4,dispatchPicMs=source['dispatchPicMs'],
 processDurationMs=105241.35809967552-source['dispatchPicMs'],traceSha256=source['traceSha256'],
 releaseSha256='ae2e8051f71743776bc749cc6232781c4141529a510f1e4d73afb0987de49a1f',
 capturedGraphicsFrames=1472,queuedPages=116,copperSelections=113,sourceBackgroundRows=96000,
 paletteComponents=768,cleanupPlaneFirstNewRows=cuts,cleanupVerticalPicMs=cleanupVertical,
 phaseCounts=phaseCounts,packedBytes=len(packed),packedSha256=hashlib.sha256(packed).hexdigest())
module='''// Generated from released U2A queue stores, VGA latches and background-row writes.
export const U2A_NORMAL_486_PROVENANCE=Object.freeze(PROVENANCE);
const PACKED='PACKED_DATA';
let decoded;
function records(){if(!decoded){const bytes=Uint8Array.from(atob(PACKED),c=>c.charCodeAt(0));decoded=new DataView(bytes.buffer);}return decoded;}
export function u2aNormal486CompletedScans(){const data=records();return Float64Array.from({length:1472},(_,i)=>data.getFloat64(i*12,true));}
export function u2aNormal486StateAt(processLocalMs){
 if(!Number.isFinite(processLocalMs)||processLocalMs<0)throw new RangeError('U2A process time must be finite and nonnegative');
 const data=records();let low=0,high=1472;while(low<high){const middle=(low+high)>>>1;if(data.getFloat64(middle*12,true)<=processLocalMs+1e-7)low=middle+1;else high=middle;}
 if(!low)return{frame:-1,snapshot:-1,phase:0,scenePalette:false,owned:true};
 const frame=low-1,offset=frame*12;return{frame,snapshot:data.getInt16(offset+8,true),phase:data.getUint8(offset+10),scenePalette:Boolean(data.getUint8(offset+11)),owned:processLocalMs<U2A_NORMAL_486_PROVENANCE.processDurationMs};
}
'''.replace('PROVENANCE);',json.dumps(provenance,indent=2)+');').replace('PACKED_DATA',base64.b64encode(packed).decode())
Path('js/runtime/U2A_PACING.js').write_text(module)
Path('verification/u2a-profile.json').write_text(json.dumps(dict(provenance=provenance,
 queueSnapshots=[event['snapshot'] for event in source['events'] if event['label']=='queue_page'],
 rendererBinding=json.loads(Path('verification/u2a-source.json').read_text())['rendererBinding'],
 traceEquivalence=json.loads(Path('.verification/reference/trace-u2a/equivalence.json').read_text())),indent=2)+'\n')
print(json.dumps(provenance))
