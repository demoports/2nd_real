// Independent source-store reconstruction versus every healthy original frame.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {createDotsWriteStepper} from './write-probe.mjs';
import {compare,png} from '../verify/common.mjs';
import {IndexedFramebuffer,resolveIndexedRaster6,vga6ToRgb8} from '../../js/runtime/VGA.js';
import {DotsEffect} from '../../js/parts/DOTS.js';

const [timingPath,heapPath,reference,output,modulePath] = process.argv.slice(2);
if(!modulePath)throw new Error('Usage: node compare-scanout.mjs TIMING.json HEAP.json REFERENCE.avi OUTPUT MODULE.js');
const {dotsHealthy486StateAt,createDotsHealthy486Scanout}=await import(new URL(`file://${path.resolve(modulePath)}`));
const timing=JSON.parse(fs.readFileSync(timingPath));
const heap=JSON.parse(fs.readFileSync(heapPath));
const production=process.argv.includes('--production');
const source=production?null:await createDotsWriteStepper({backgroundTail:Buffer.from(heap.bytes,'hex')});
const effect=production?new DotsEffect({pacing:'486dx33',healthy486Scanout:true}):null;
const screen=new IndexedFramebuffer(320,200);
fs.mkdirSync(output,{recursive:true});
const mapping=new Map(timing.frames.map(frame=>[frame.captureFrame,frame]));
const probe=spawnSync('ffprobe',['-v','error','-select_streams','v:0','-show_frames','-show_entries','frame=width,height','-of','json',reference],{encoding:'utf8',maxBuffer:16*1024*1024});
assert.equal(probe.status,0,probe.stderr);const dimensions=JSON.parse(probe.stdout).frames;
assert.ok(dimensions.every(f=>f.width===320&&f.height===200),'Stable native320x200mode');
const decoder=spawn('ffmpeg',['-v','error','-i',reference,'-map','0:v:0','-fps_mode','passthrough','-f','rawvideo','-pix_fmt','rgb24','pipe:1']);
const exited=once(decoder,'close');let error='';decoder.stderr.on('data',chunk=>error+=chunk);
let pending=Buffer.alloc(0),index=0,drawFrame=0,sample;const records=[],examples=[];
const background=new Uint8Array(64000);for(let y=100;y<200;y++)background.fill(y-100+64,y*320,(y+1)*320);
try{
for await(const chunk of decoder.stdout){
 pending=pending.length?Buffer.concat([pending,chunk]):chunk;let used=0;
 while(used+192000<=pending.length){
  const mapped=mapping.get(index);
  if(mapped){
   const state=dotsHealthy486StateAt(mapped.cycle/12019);assert.equal(state.captureFrame,index);
   let pixels,palette8,paletteEvents;
   if(production){
     effect.render(screen,mapped.cycle/12019/1000,{processLocalMs:mapped.cycle/12019});
     const presentation=effect.presentationFrame();pixels=presentation.pixels;palette8=screen.palette;paletteEvents=presentation.paletteEvents;drawFrame=state.drawFrame;
   }else{
     while(drawFrame<state.drawFrame){sample=source.next({buffers:true});drawFrame++;}
     pixels=state.drawFrame?Uint8Array.from(sample.before.subarray(0,64000)):Uint8Array.from(background);
     const scanout=createDotsHealthy486Scanout(state,pixels);
     if(scanout)for(const write of sample.writes)for(let i=0;i<write.size;i++)scanout.write((write.address+i)&65535,(write.value>>>i*8)&255,write.instructions);
     palette8=Uint8ClampedArray.from(state.palette6,v=>v<<2);paletteEvents=state.events;
   }
   const rgb6=resolveIndexedRaster6(pixels,palette8,paletteEvents),rgb=Buffer.alloc(rgb6.length);
   for(let i=0;i<rgb.length;i++)rgb[i]=vga6ToRgb8(rgb6[i]);
   const actual=pending.subarray(used,used+192000);
   const {diff,...metrics}=compare({rgb:actual,width:320,height:200},{rgb,width:320,height:200});
   records.push({frame:index,drawFrame,...metrics});
   if(!metrics.exact&&examples.length<12){examples.push(index);for(const[suffix,data]of[['reference',actual],['port',rgb],['diff',diff]])fs.writeFileSync(path.join(output,`${index}-${suffix}.png`),png(data,320,200));}
   if(records.length%500===0)console.error(`DOTS ${records.length} frames, ${records.filter(f=>f.exact).length} exact`);
  }
  index++;used+=192000;
 }
 pending=pending.subarray(used);
}
}catch(error){decoder.kill();throw error;}
assert.equal((await exited)[0],0,error);assert.equal(pending.length,0);assert.equal(index,dimensions.length);assert.equal(records.length,timing.frames.length);
const summary={provenance:timing.provenance,renderer:production?'production DotsEffect':'independent ordered source stores',comparedFrames:records.length,exactFrames:records.filter(f=>f.exact).length,changedPixels:records.reduce((s,f)=>s+f.changedPixels,0),examples};
summary.exact=summary.comparedFrames===summary.exactFrames;
fs.writeFileSync(path.join(output,'frames.json'),JSON.stringify(records));fs.writeFileSync(path.join(output,'summary.json'),JSON.stringify(summary,null,2));
console.log(JSON.stringify(summary));process.exitCode=summary.exact?0:1;
