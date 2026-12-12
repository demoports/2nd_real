import assert from 'node:assert/strict';
import fs from 'node:fs';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRenderer,compare,png,expand} from '../verify/common.mjs';
import {IndexedFramebuffer,vga6ToRgb8} from '../../js/runtime/VGA.js';
import {CREDIT_TEXT,drawAtlasText} from '../../js/parts/CREDITS.js';
const {demo}=await createRenderer(),effect=demo.effects.credits;
const {frames}=JSON.parse(fs.readFileSync('.verification/comparison-credits-native/states.json'));
const pages=effect.cards.map((card,index)=>{
 const memory=new Uint8Array(262144),text=new IndexedFramebuffer();
 for(const[lineIndex,line]of CREDIT_TEXT[index].entries())drawAtlasText(text,effect.font,line,160,16+42*lineIndex,{align:'center',spacing:2,includeTrailingSpacing:true,integerCenter:true});
 memory.set(text.pixels);
 for(let y=0;y<100;y++)for(let x=0;x<160;x++)memory[128400+y*640+x]=card.pixels[y*160+x]+16;
 return memory;
});
const failures=[];let total=0;
for(const capture of ['second_011.avi','second_012.avi']){
 const group=frames.filter(e=>e.capture===capture),height=group[0].height,width=height===200?320:640,size=width*height*3;
 const child=spawn('ffmpeg',['-v','error','-i',`.verification/reference/capture/${capture}`,'-vf',`select=between(n\\,${group[0].frame}\\,${group.at(-1).frame})`,'-fps_mode','passthrough','-pix_fmt','rgb24','-f','rawvideo','pipe:1']);
 const done=once(child,'close');let pending=Buffer.alloc(0),index=0,error='';child.stderr.on('data',b=>error+=b);
 for await(const chunk of child.stdout){pending=Buffer.concat([pending,chunk]);while(pending.length>=size){
  const state=group[index],rgb=Buffer.alloc(size);
  if(height===200&&state.card>=0){
   const mem=pages[state.card],pal=effect.cardPalettes[state.card],split=Math.floor((state.split+1)/2);
   for(let y=0;y<200;y++)for(let x=0;x<320;x++){
    const address=y<split?state.start*4+y*640+x+state.pan:(y-split)*640+x;
    const color=mem[address]*3;
    for(let c=0;c<3;c++)rgb[(y*320+x)*3+c]=vga6ToRgb8(pal[color+c]>>>2);
   }
  }
  const ref=pending.subarray(0,size),m=compare({width,height,rgb:ref},{width,height,rgb},{difference:false});
  if(!m.exact){failures.push({...state,changedPixels:m.changedPixels,bounds:m.bounds});if(failures.length<=8)for(const[name,data]of[['reference',ref],['port',rgb]])fs.writeFileSync(`.verification/comparison-credits-native/${capture}-${state.frame}-${name}.png`,png(data,width,height));}
  total++;index++;pending=pending.subarray(size);
 }}
 assert.equal((await done)[0],0,error);assert.equal(index,group.length);assert.equal(pending.length,0);
}
fs.writeFileSync('.verification/comparison-credits-native/diagnostic.json',JSON.stringify({frames:total,exact:total-failures.length,failures},null,2));console.log(JSON.stringify({frames:total,exact:total-failures.length,failures:failures.slice(0,12)}));
