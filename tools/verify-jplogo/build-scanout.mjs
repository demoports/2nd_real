// Reduce source execution to row identities and partial generated programs.
// No color indices or reference pixels are stored in the row schedule.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createInterface} from 'node:readline';
import {createHash} from 'node:crypto';
import {rowWrites} from './program.mjs';
const[input,output,clockTrace]=process.argv.slice(2);if(!input||!output||!clockTrace)throw new Error('Usage: node build-scanout.mjs TIMING.json OUTPUT.json CANONICAL_TRACE.jsonl');
const trace=JSON.parse(fs.readFileSync(input));
const videos=trace.videos.filter(v=>v.width===640&&v.height===400);
assert.equal(videos.length,800);const byVertical=new Map(videos.map(v=>[v.verticalMs,v]));
// Bind execution-derived row states to the shared native clock by packet-identical
// capture identity, never by choosing a timestamp that minimizes image error.
const clockHash=createHash('sha256'),clockStream=fs.createReadStream(clockTrace),canonical=new Map();let canonicalDispatch;
clockStream.on('data',chunk=>clockHash.update(chunk));
for await(const line of createInterface({input:clockStream,crlfDelay:Infinity})){
 if(!line.includes('"process":18,'))continue;const e=JSON.parse(line);
 if(e.event==='loader_dispatch')canonicalDispatch=e.picMs;
 if(e.event==='video_frame'&&e.file.endsWith('/second_009.avi'))canonical.set(e.frame,e);
}
assert.ok(Number.isFinite(canonicalDispatch));assert.equal(canonical.size,videos.length);
let maximumClockDifferenceCycles=0;
for(const video of videos){const reference=canonical.get(video.frame);assert.ok(reference);for(const field of ['width','height','verticalMs','displayStart','lineCompare','pelPanning'])assert.equal(video[field],reference[field],`Canonical ${field} frame ${video.frame}`);maximumClockDifferenceCycles=Math.max(maximumClockDifferenceCycles,Math.abs(video.picMs-reference.picMs)*12019);}
const provenance={...trace.provenance,observedDispatchPicMs:trace.provenance.dispatchPicMs,dispatchPicMs:canonicalDispatch,clockTraceSha256:clockHash.digest('hex'),clockBinding:'Canonical trace-enabled completed-frame timestamps matched by second_009.avi frame identity; packet equivalence covers all 800 source frames.',maximumClockDifferenceCycles};
function frontier(a){
 const video=byVertical.get(a.verticalMs);assert.ok(video,'Captured native row epoch');
 if(a.line<400)return video.frame*400+a.line;
 return(a.picMs<video.picMs?video.frame:video.frame+1)*400;
}
const programs=new Map([0,...Array.from({length:53},(_,i)=>140+i*2)].map(w=>[w,rowWrites(w,new Uint8Array(185))]));
const updates=[],previousCalls=new Int32Array(400).fill(-1),calls=[];
let lastFrontier=-1;
for(const row of trace.rows){
 const index=calls.length,program=programs.get(row.width);assert.ok(program);
 calls.push({y:row.y,sourceY:row.sourceY??-1,width:row.width,previous:previousCalls[row.y],stores:program.length});previousCalls[row.y]=index;
 let cursor=0,group;
 for(let i=0;i<program.length;i++){
  while(cursor+1<row.anchors.length&&row.anchors[cursor+1].index<=program[i].instruction)cursor++;
  const boundary=frontier(row.anchors[cursor]);assert.ok(boundary>=lastFrontier,'Monotonic source scanout frontier');lastFrontier=boundary;
  if(!group||group.frontier!==boundary){group={frontier:boundary,y:row.y,call:index,prefix:i+1};updates.push(group);}else group.prefix=i+1;
 }
}
const dictionary=[[-1,0]],dictionaryIds=new Map([['-1,0',0]]),state=new Array(400).fill(null);
function stateId(value){
 if(!value)return 0;const call=calls[value.call];let descriptor;
 if(value.prefix===call.stores)descriptor=[call.sourceY,call.width];
 else{const prev=call.previous<0?{sourceY:-1,width:0}:calls[call.previous];descriptor=[prev.sourceY,prev.width,call.sourceY,call.width,value.prefix];}
 const key=descriptor.join(',');if(dictionaryIds.has(key))return dictionaryIds.get(key);const id=dictionary.length;dictionary.push(descriptor);dictionaryIds.set(key,id);return id;
}
const frames=[];let cursor=0;
for(const video of videos){
 assert.equal(video.displayStart%80,0,'Source accelerated scroll row alignment');const offset=video.displayStart/80,rowIds=[];
 for(let y=0;y<400;y++){
  const cut=video.frame*400+y;
  while(cursor<updates.length&&updates[cursor].frontier<=cut){const update=updates[cursor++];state[update.y]=update;}
  rowIds.push(offset+y<400?stateId(state[offset+y]):0);
 }
 const rawCycle=(canonical.get(video.frame).picMs-canonicalDispatch)*12019;assert.ok(Math.abs(rawCycle-Math.round(rawCycle))<0.00001);
 frames.push({captureFrame:video.frame,cycle:Math.round(rawCycle),displayStart:video.displayStart,rowIds});
}
const writes=new Uint8Array(768),active=new Uint8Array(768),commits=[];
for(const event of trace.dac){writes[event.index*3+event.component]=event.value;if(event.fullLoad&&event.component!==2)continue;
 if(event.fullLoad)active.set(writes.subarray(event.index*3,event.index*3+3),event.index*3);else active[event.index*3+event.component]=event.value;
 commits.push({...event,rgb:Array.from(active.subarray(event.index*3,event.index*3+3))});}
const palettes=[],paletteIds=new Map();const paletteId=p=>{const key=Buffer.from(p).toString('hex');if(paletteIds.has(key))return paletteIds.get(key);const id=palettes.length;palettes.push(Array.from(p));paletteIds.set(key,id);return id;};
cursor=0;active.fill(0);
for(let i=0;i<videos.length;i++){
 const video=videos[i],baseline=Uint8Array.from(active),events=[];
 while(cursor<commits.length&&commits[cursor].picMs<=video.picMs){const e=commits[cursor++];
  if(e.verticalMs===video.verticalMs&&e.linesDone>0&&e.linesDone<400){if(e.rgb.some((v,c)=>v!==active[e.index*3+c]))events.push({pixelOffset:e.linesDone*320,index:e.index,component:2,value:e.rgb[2],committedRgb:e.rgb});}
  else{assert.equal(events.length,0);baseline.set(e.rgb,e.index*3);}active.set(e.rgb,e.index*3);
 }
 frames[i].palette=paletteId(baseline);frames[i].paletteEvents=events;
}
const result={schema:1,provenance,validation:trace.validation,dictionary,palettes,frames};
fs.writeFileSync(output,JSON.stringify(result)+'\n');console.log(JSON.stringify({frames:frames.length,sourceRowDescriptors:dictionary.length,partialDescriptors:dictionary.filter(d=>d.length===5).length,updates:updates.length,palettes:palettes.length,paletteEvents:frames.reduce((s,f)=>s+f.paletteEvents.length,0)}));
