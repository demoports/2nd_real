// Build a compact fixed-machine execution profile. No image input or fitting.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
const [input, output, modulePath] = process.argv.slice(2);
if (!input || !output || !modulePath) throw new Error('Usage: node build-timing.mjs COMPACT.json ANALYSIS.json MODULE.js');
const trace=JSON.parse(fs.readFileSync(input));
assert.equal(trace.validation.draws,2450); assert.equal(trace.validation.addressOrValueErrors,0);
const origin=trace.provenance.dispatchPicMs, cyclesPerMs=12019;
const cycle=ms=>{ const raw=(ms-origin)*cyclesPerMs, rounded=Math.round(raw);assert.ok(Math.abs(raw-rounded)<0.00001);return rounded; };
const writes=new Uint8Array(768), palette=new Uint8Array(768), commits=[];
for(const event of trace.dac){
  writes[event.index*3+event.component]=event.value;
  if(event.fullLoad && event.component!==2)continue;
  if(event.fullLoad) palette.set(writes.subarray(event.index*3,event.index*3+3),event.index*3);
  else palette[event.index*3+event.component]=event.value;
  commits.push({...event,rgb:Array.from(palette.subarray(event.index*3,event.index*3+3))});
}
const palettes=[], paletteIds=new Map();const paletteId=rgb=>{
 const key=Buffer.from(rgb).toString('hex');if(paletteIds.has(key))return paletteIds.get(key);
 const id=palettes.length;palettes.push(Array.from(rgb));paletteIds.set(key,id);return id;
};
let cursor=0, draw=0;palette.fill(0);
const frames=[];
for(const video of trace.videos){
 if(video.width!==320||video.height!==200)continue;
 const baseline=Uint8Array.from(palette), events=[];
 while(cursor<commits.length&&commits[cursor].picMs<=video.picMs){
   const e=commits[cursor++];
   const active=e.verticalMs===video.verticalMs&&e.linesDone>0&&e.linesDone<200;
   if(active){
     if(e.rgb.some((v,c)=>v!==palette[e.index*3+c])) events.push({pixelOffset:e.linesDone*320,index:e.index,rgb:e.rgb});
   }else{
     assert.equal(events.length,0,'No new palette baseline after active scanout commits');
     baseline.set(e.rgb,e.index*3);
   }
   palette.set(e.rgb,e.index*3);
 }
 while(draw<trace.pages.length&&trace.pages[draw].startPicMs<=video.picMs)draw++;
 frames.push({captureFrame:video.frame,file:video.file.split('/').at(-1),cycle:cycle(video.picMs),verticalCycle:(video.verticalMs-origin)*cyclesPerMs,drawFrame:draw,palette:paletteId(baseline),events});
}
assert.deepEqual(frames.map((f,i)=>f.captureFrame===i).every(Boolean),true,'Contiguous native mode13frames');
const packed=[];const integer=value=>{assert.ok(Number.isSafeInteger(value)&&value>=0);do{let byte=value%128;value=Math.floor(value/128);packed.push(byte|(value?128:0));}while(value);};
const double=value=>{const buffer=Buffer.alloc(8);buffer.writeDoubleLE(value);packed.push(...buffer);};
const tail=Buffer.from(trace.provenance.backgroundTail.bytes,'hex');assert.equal(tail.length,1536);packed.push(...tail);
integer(palettes.length);
for(const rgb of palettes){let start=0;while(start<768){let end=start+1;while(end<768&&rgb[end]===rgb[start])end++;integer(end-start);packed.push(rgb[start]);start=end;}}
let previous=0;
for(const page of trace.pages){
 const at=cycle(page.startPicMs);integer(at-previous);previous=at;integer(page.stalls.length);let instruction=0;
 for(const [at,extra]of page.stalls){integer(at-instruction);instruction=at;integer(extra);}
 integer(page.rowOverrides.length);
 for(const row of page.rowOverrides){
  const frame=trace.videos.find(v=>v.verticalMs===row.verticalMs&&v.width===320);assert.ok(frame);
  integer(row.instruction);integer(frame.frame);integer(row.linesDone);
 }
}
integer(frames.length);previous=0;
for(const frame of frames){integer(frame.cycle-previous);previous=frame.cycle;double(frame.verticalCycle);integer(frame.drawFrame);integer(frame.palette);integer(frame.events.length);for(const event of frame.events){integer(event.pixelOffset);integer(event.index);packed.push(...event.rgb);}}
const bytes=Buffer.from(packed);
const provenance={...trace.provenance,backgroundTail:undefined,heapSha256:trace.provenance.backgroundTail.sha256,frames:frames.length,firstFrameCycle:frames[0].cycle,draws:trace.pages.length,writes:trace.validation.writes,validation:trace.validation,
 firstLineCycle:1.25*trace.vga.horizontalTotalMs*cyclesPerMs,rowCycle:2*trace.vga.singlelineDelayMs*cyclesPerMs,
 packedBytes:bytes.length,packedSha256:createHash('sha256').update(bytes).digest('hex')};
fs.writeFileSync(output,JSON.stringify({provenance,frames,palettes},null,2)+'\n');
let source=fs.readFileSync(new URL('./timing.template.js',import.meta.url),'utf8');source=source.replace('PROVENANCE_PLACEHOLDER',JSON.stringify(provenance,null,2)).replace('PACKED_PLACEHOLDER',bytes.toString('base64'));
fs.writeFileSync(modulePath,source);
console.log(JSON.stringify({frames:frames.length,palettes:palettes.length,paletteEvents:frames.reduce((s,f)=>s+f.events.length,0),packedBytes:bytes.length}));
