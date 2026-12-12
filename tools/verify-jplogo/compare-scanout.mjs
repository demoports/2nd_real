import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {createRenderer,commonRaster,compare,png} from '../verify/common.mjs';
import {IndexedFramebuffer,resolveIndexedRaster6,vga6ToRgb8} from '../../js/runtime/VGA.js';
import {JellyEffect} from '../../js/parts/JPLOGO.js';
import {rowWrites} from './program.mjs';
const[input,reference,output]=process.argv.slice(2);if(!output)throw new Error('Usage: node compare-scanout.mjs SCANOUT.json REFERENCE.avi OUTPUT');
const timing=JSON.parse(fs.readFileSync(input)),{demo}=await createRenderer(),asset=demo.effects.jplogo.asset;
const inheritedEnd=process.argv.find(a=>a.startsWith('--inherited-end='));
const coverageFrames=inheritedEnd?Number(inheritedEnd.split('=')[1])+1:timing.frames.length;
assert.ok(Number.isSafeInteger(coverageFrames)&&coverageFrames>=timing.frames.length);
const production=process.argv.includes('--production'),effect=production?new JellyEffect(asset,{pacing:'486dx33',normal486Scanout:true}):null,screen=new IndexedFramebuffer(320,200);
fs.mkdirSync(output,{recursive:true});
const fullRows=new Map();
function sourceRow(y){const row=new Uint8Array(185);for(let x=0;x<184;x++){const value=asset.pixels[y*asset.width+70+x];row[x]=value===0?64:value;}row[184]=65;return row;}
function apply(pixels,writes){for(const w of writes)for(let b=0;b<w.size;b++)for(let plane=0;plane<4;plane++)if(w.mask&(1<<plane))pixels[(w.offset+b)*4+plane]=(w.value>>>b*8)&255;}
function fullRow(y,width){const key=`${y}:${width}`;if(fullRows.has(key))return fullRows.get(key);const pixels=new Uint8Array(320);apply(pixels,rowWrites(width,width?sourceRow(y):null));fullRows.set(key,pixels);return pixels;}
const rows=timing.dictionary.map(d=>{if(d.length===2)return fullRow(...d);const[pY,pW,y,w,prefix]=d,pixels=Uint8Array.from(fullRow(pY,pW));apply(pixels,rowWrites(w,w?sourceRow(y):null).slice(0,prefix));return pixels;});
const probe=spawnSync('ffprobe',['-v','error','-select_streams','v:0','-show_frames','-show_entries','frame=width,height','-of','json',reference],{encoding:'utf8',maxBuffer:16*1024*1024});assert.equal(probe.status,0,probe.stderr);const dimensions=JSON.parse(probe.stdout).frames;assert.ok(dimensions.every(f=>f.width===640&&f.height===400));
const decoder=spawn('ffmpeg',['-v','error','-i',reference,'-map','0:v:0','-fps_mode','passthrough','-f','rawvideo','-pix_fmt','rgb24','pipe:1']);const exited=once(decoder,'close');let error='';decoder.stderr.on('data',b=>error+=b);
let pending=Buffer.alloc(0),index=0;const records=[],examples=[];
try{for await(const chunk of decoder.stdout){pending=pending.length?Buffer.concat([pending,chunk]):chunk;let used=0;
 while(used+768000<=pending.length){
  if(index<coverageFrames){const frame=timing.frames[Math.min(index,timing.frames.length-1)];let pixels,palette,paletteEvents;
   if(production){const state={processLocalMs:frame.cycle/12019};effect.render(screen,0,state);const p=effect.presentationFrame(0,state);pixels=p.pixels;palette=screen.palette;paletteEvents=p.paletteEvents;}
   else{pixels=new Uint8Array(128000);for(let y=0;y<400;y++)pixels.set(rows[frame.rowIds[y]],y*320);palette=Uint8ClampedArray.from(timing.palettes[frame.palette],v=>v<<2);paletteEvents=frame.paletteEvents;}
   const rgb6=resolveIndexedRaster6(pixels,palette,paletteEvents),rgb=Buffer.alloc(rgb6.length);for(let i=0;i<rgb.length;i++)rgb[i]=vga6ToRgb8(rgb6[i]);
   const pair=commonRaster({rgb:pending.subarray(used,used+768000),width:640,height:400},{rgb,width:320,height:400});
   const{diff,...metrics}=compare(pair.reference,pair.candidate);records.push({frame:index,...metrics});
   if(!metrics.exact&&examples.length<12){examples.push(index);for(const[suffix,data]of[['reference',pair.reference.rgb],['port',pair.candidate.rgb],['diff',diff]])fs.writeFileSync(path.join(output,`${index}-${suffix}.png`),png(data,640,400));}
   if(records.length%100===0)console.error(`JPLOGO ${records.length} frames, ${records.filter(f=>f.exact).length} exact`);
  }
  index++;used+=768000;
 }pending=pending.subarray(used);
}}catch(error){decoder.kill();throw error;}
assert.equal((await exited)[0],0,error);assert.equal(pending.length,0);assert.equal(index,dimensions.length);assert.equal(records.length,coverageFrames);
const summary={provenance:timing.provenance,validation:timing.validation,renderer:production?'production JellyEffect':'independent generated source stores',inheritedTerminalFrames:coverageFrames-timing.frames.length,comparedFrames:records.length,exactFrames:records.filter(f=>f.exact).length,changedPixels:records.reduce((s,f)=>s+f.changedPixels,0),examples};summary.exact=summary.comparedFrames===summary.exactFrames;
fs.writeFileSync(path.join(output,'frames.json'),JSON.stringify(records));fs.writeFileSync(path.join(output,'summary.json'),JSON.stringify(summary,null,2));console.log(JSON.stringify(summary));process.exitCode=summary.exact?0:1;
