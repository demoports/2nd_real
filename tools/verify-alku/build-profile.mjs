// Reduce observed source operations and VGA states; regenerate every DAC value.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { gunzipSync } from 'node:zlib';
import { createRenderer } from '../verify/common.mjs';
import { alkuPaletteFromRecipe } from '../../js/parts/ALKU.js';

const source = JSON.parse(fs.readFileSync('.verification/reference/alku-source.json'));
const tailPath = '.verification/reference/trace-alku-fade/events.jsonl';
const tailRaw = fs.existsSync(tailPath) ? fs.readFileSync(tailPath)
  : gunzipSync(fs.readFileSync(`${tailPath}.gz`));
const tail = tailRaw.toString().trim().split('\n').map(JSON.parse).filter(event=>event.event==='instruction');
const canonical = fs.readFileSync('.verification/reference/trace-enabled/analysis/frames.jsonl','utf8').trim().split('\n').map(JSON.parse)
  .filter(frame=>frame.process===3&&[320,640].includes(frame.width));
assert.equal(canonical.length,5609);
const dispatch=3994.878858474083, nextDispatch=84227.06190198852;
const {demo}=await createRenderer();
const palettes=demo.effects.alku.palettes;
const hash=values=>createHash('sha256').update(Uint8Array.from(values)).digest('hex');
const candidates=new Map();
for(const[kind,maximum]of[[0,0],[1,0],[2,63],[3,63],[4,128],[5,64],[6,64],[7,63]])for(let amount=0;amount<=maximum;amount++){
 const key=hash(alkuPaletteFromRecipe(palettes,kind,amount));if(!candidates.has(key))candidates.set(key,[kind,amount]);
}
const tailStart=tail[0].picMs;
let counter=0,direction=-1,current=[1,0],netSteps=0;const tailRecipes=[];
const tailEvents=[...tail,...source.events.filter(event=>['fade_submit','cleanup'].includes(event.label)&&event.picMs>=tailStart)].sort((a,b)=>a.picMs-b.picMs);
for(const event of tailEvents){
 if(event.label==='fade_in'||event.label==='fade_out'){
  assert.equal(event.cs,0x2a1c);assert.equal(event.ip,event.label==='fade_in'?0x257:0x281);
  counter=64;direction=event.label==='fade_in'?1:-1;
 }
 if(event.label==='fade_submit')current=[7,event.local2];
 if(event.label==='cleanup')current=[1,0];
 if(event.label==='copper_fade'){
  assert.equal(event.cs,0x2c80);assert.equal(event.ip,0x6b9);assert.equal(event.csBytesOffset,0x6b5);
  const pointer=Buffer.from(event.csBytes,'hex');assert.equal(pointer.readUInt16LE(0),direction===1?0x16fe:0x22fe);assert.equal(pointer.readUInt16LE(2),0x7a27);
  if(counter){counter--;netSteps+=direction;current=[8,netSteps];}
 }
 if(event.label==='copper_palette')tailRecipes.push([...current]);
}
const tailLoads=source.loads.filter(load=>load.picMs>=tailStart);assert.equal(tailRecipes.length,tailLoads.length);
const recipes=[[0,0]],recipeMap=new Map([['0,0',0]]),loadRecipes=[];let tailIndex=0;
for(const load of source.loads){
 for(const boundary of load.boundaries)assert.deepEqual(boundary.slice(2),[400,1,0,1],
  'Palette upload must finish in blanking; active-scan writes need a different model');
 const recipe=load.picMs>=tailStart?tailRecipes[tailIndex++]:candidates.get(hash(load.values));
 assert.ok(recipe,`Unmodeled DAC upload at${load.picMs}`);
 assert.deepEqual(Array.from(alkuPaletteFromRecipe(palettes,...recipe)),load.values,`DAC arithmetic at${load.picMs}`);
 const key=recipe.join(',');if(!recipeMap.has(key)){recipeMap.set(key,recipes.length);recipes.push(recipe);}
 loadRecipes.push(recipeMap.get(key));
}
const operations=[],timed=[];
for(const event of source.events){
 let op;
 switch(event.label){
  case'caption_begin':op=[0,event.caption];break;
  case'clear_begin':op=[1];break;
  case'insert_begin':op=[2,event.argument];break;
  case'insert_column':op=[3,event.column];break;
  case'scroll_commit':op=[4,event.a,event.argument];break;
 }
 if(op){operations.push(op);timed.push(event.picMs);}
}
// MAIN:0813 writes CRTC09, immediately before close_copper's first DIS call.
// The observed call is within frame7's scan, well away from either vertical
// boundary; the new line-compare latch therefore first affects frame8.
let closeCopper;
for await (const line of createInterface({input:fs.createReadStream('.verification/reference/trace-enabled/events.jsonl')})) {
 if(!line.includes('"event":"dis_enter"')||!line.includes('"process":3,'))continue;
 const event=JSON.parse(line);
 if(event.function===7&&event.cs===0x2c80&&event.ip===0x20&&event.lineCompare===880){closeCopper=event;break;}
}
assert.ok(closeCopper,'Missing independently observed copper removal');
assert.ok(closeCopper.picMs>closeCopper.verticalMs+10&&closeCopper.picMs<closeCopper.verticalMs+14);
const closeCopperPicMs=closeCopper.picMs;
const pages=source.copper.filter(event=>event.label==='copper_page');
const packed=Buffer.alloc(canonical.length*16);let opCursor=0,load=0,page=0,cardDraw=0,sourceEvent=0,card=0,panorama=false;
const phases={};
for(const[index,frame]of canonical.entries()){
 while(opCursor<timed.length&&timed[opCursor]<=frame.picMs)opCursor++;
 while(load<source.loads.length&&source.loads[load].endPicMs<=frame.picMs)load++;
 while(sourceEvent<source.events.length&&source.events[sourceEvent].picMs<=frame.picMs){const event=source.events[sourceEvent++];if(event.label==='card_draw'){card=cardDraw<3?1:cardDraw<5?2:3;cardDraw++;}if(event.label==='panorama_begin')panorama=true;}
 while(page+1<pages.length&&pages[page+1].picMs<=frame.latchMs)page++;
 let a=0,phase=panorama?4:card;
 if(panorama&&frame.width===640){
  const pan=pages[page].picMs<=frame.latchMs?pages[page].pelPanning:0;
  const p=Number(frame.displayStart>=88);a=(frame.displayStart-p*88)*4+pan;
  assert.ok(a>=0&&a<=320);assert.equal(a&1,p);
 }
 if(frame.width===320){a=320;phase=frame.displayStart===0xc000?(frame.verticalMs<closeCopperPicMs?6:7):5;}
 const offset=index*16;packed.writeDoubleLE(frame.picMs-dispatch,offset);packed.writeUInt16LE(opCursor,offset+8);packed.writeUInt16LE(a,offset+10);packed.writeUInt16LE(load?loadRecipes[load-1]:0,offset+12);packed[offset+14]=phase;
 phases[phase]=(phases[phase]??0)+1;
}
const provenance={route:'normal',pacing:'486dx33',process:3,dispatchPicMs:dispatch,processDurationMs:nextDispatch-dispatch,
 traceSha256:source.traceSha256,tailTraceSha256:createHash('sha256').update(tailRaw).digest('hex'),
 releaseSha256:'21b7531174763b3cf1c057e8fc4492252bc6b425d3d1dacaac0263a18abaa9a7',
 capturedGraphicsFrames:canonical.length,sourceOperations:operations.length,paletteUploads:source.loads.length,
 validatedDacComponents:source.loads.length*768,paletteRecipes:recipes.length,phaseCounts:phases,
 closeCopperPicMs,packedBytes:packed.length,packedSha256:hash(packed),
 evidence:'Canonical completed scanout timestamps; observed source operations and page/panning latches; all DAC values regenerated from integer fade arithmetic. No pixels or media-aligned offsets.'};
fs.writeFileSync('js/runtime/ALKU_PACING.js',`// Generated by tools/verify-alku/build-profile.mjs from released execution.\nexport const ALKU_NORMAL_486_PROVENANCE=Object.freeze(${JSON.stringify(provenance,null,2)});\nexport const ALKU_NORMAL_486_OPERATIONS=Object.freeze(${JSON.stringify(operations)}.map(Object.freeze));\nexport const ALKU_NORMAL_486_PALETTES=Object.freeze(${JSON.stringify(recipes)}.map(Object.freeze));\nconst PACKED='${packed.toString('base64')}';\nlet decoded;\nfunction records(){if(!decoded){const bytes=Uint8Array.from(atob(PACKED),c=>c.charCodeAt(0));decoded=new DataView(bytes.buffer);}return decoded;}\nexport function alkuNormal486CompletedScans(){const data=records();return Float64Array.from({length:${canonical.length}},(_,i)=>data.getFloat64(i*16,true));}\nexport function alkuNormal486StateAt(processLocalMs){\n if(!Number.isFinite(processLocalMs)||processLocalMs<0)throw new RangeError('ALKU process time must be finite and nonnegative');\n const data=records();let low=0,high=${canonical.length};while(low<high){const middle=(low+high)>>>1;if(data.getFloat64(middle*16,true)<=processLocalMs+1e-7)low=middle+1;else high=middle;}\n if(!low)return{frame:-1,operation:0,a:0,palette:0,phase:0,owned:true};\n const frame=low-1,offset=frame*16;return{frame,operation:data.getUint16(offset+8,true),a:data.getUint16(offset+10,true),palette:data.getUint16(offset+12,true),phase:data.getUint8(offset+14),owned:processLocalMs<ALKU_NORMAL_486_PROVENANCE.processDurationMs};\n}\n`);
fs.writeFileSync('verification/alku-profile.json',JSON.stringify({...provenance,traceEquivalence:JSON.parse(fs.readFileSync('.verification/reference/trace-alku/equivalence.json')),tailEquivalence:JSON.parse(fs.readFileSync('.verification/reference/trace-alku-fade/equivalence.json'))},null,2)+'\n');
console.log(JSON.stringify(provenance));
