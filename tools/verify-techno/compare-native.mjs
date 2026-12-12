// Strict comparison at the independently traced dis_setmframe(0) retrace.
import {spawn} from 'node:child_process';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {args,createRenderer,expand,compare,png,sha256} from '../verify/common.mjs';
import {vga6ToRgb8} from '../../js/runtime/VGA.js';
import {technoPhaseAt} from '../../js/parts/TECHNO.js';
const options=args();
if(!options.capture||!options.output)throw Error('--capture <capture directory> --output <directory> required');
if(!options.states)throw Error('--states <reduced trace JSON> required for exact process clock');
const timing=JSON.parse(readFileSync(options.states)),states=timing.frames;
const output=resolve(options.output);mkdirSync(output,{recursive:true});
const {demo}=await createRenderer({program:'normal'}),effect=demo.effects.techno;
effect.normal486Scanout=true;
let exact=0,total=0,totalPixels=0,failures=[],phases={};
const captures=[];
for(const [file,first,count,width,height,offset] of [['second_004.avi',3623,3401,320,200,-3630],['second_005.avi',0,574,640,400,3394]]){
 const capture=resolve(options.capture,file);captures.push({file,sha256:sha256(readFileSync(capture)),first,count,width,height});
 const child=spawn('ffmpeg',['-v','error','-i',capture,'-vf',`select='between(n,${first},${first+count-1})'`,'-fps_mode','passthrough','-f','rawvideo','-pix_fmt','rgb24','pipe:1']);
 let error='';child.stderr.on('data',b=>error+=b);const done=new Promise((r,j)=>{child.on('error',j);child.on('close',c=>c?j(Error(error)):r());});
 let pending=Buffer.alloc(0),frame=first;const size=width*height*3;
 for await(const chunk of child.stdout){pending=Buffer.concat([pending,chunk]);while(pending.length>=size){
  const localFrame=frame+offset,time=Math.max(0,localFrame)/70;
  effect.render(demo.screen,time);
  const processLocalMs=states[total].picMs-timing.dispatchPicMs;
  const scanout=effect.presentationFrame(time,{processLocalMs});
  const pixels=scanout?.pixels??demo.screen.pixels;
  const rgb=Buffer.alloc(pixels.length*3);for(let i=0;i<pixels.length;i++)for(let k=0;k<3;k++)rgb[i*3+k]=vga6ToRgb8(scanout.resolvedRgb6[i*3+k]);
  const commonWidth=Math.max(width,scanout?.width??320),commonHeight=Math.max(height,scanout?.height??200);
  const candidate=expand({width:scanout?.width??320,height:scanout?.height??200,rgb},commonWidth,commonHeight),reference=expand({width,height,rgb:pending.subarray(0,size)},commonWidth,commonHeight);
  const m=compare(reference,candidate,{difference:false}),phase=states?states[total].kind:technoPhaseAt(time,'486dx33').phase;
  const stat=phases[phase]??={frames:0,exact:0,changedPixels:0};stat.frames++;stat.changedPixels+=m.changedPixels;
  if(m.exact){exact++;stat.exact++;}else{failures.push({file,frame,localFrame,phase,...m});if(stat.frames===1||[5069,6331,7023].includes(frame)){const name=`${file.slice(7,10)}-${frame}`;writeFileSync(resolve(output,name+'-reference.png'),png(reference.rgb,commonWidth,commonHeight));writeFileSync(resolve(output,name+'-port.png'),png(candidate.rgb,commonWidth,commonHeight));}}
  totalPixels+=commonWidth*commonHeight;total++;frame++;pending=pending.subarray(size);if(total%500===0)console.log({total,exact});
 }}await done;if(frame!==first+count||pending.length)throw Error('Incomplete capture');
}
const result={alignment:'Original video PIC time minus independently observed TECHNO dispatch; no image fit or audio correlation',dispatchPicMs:timing.dispatchPicMs,captures,total,exact,allExact:total===exact,totalPixels,changedPixels:failures.reduce((n,f)=>n+f.changedPixels,0),phases,failures};writeFileSync(resolve(output,'summary.json'),JSON.stringify(result,null,2)+'\n');console.log({total,exact,phases});if(total!==exact)process.exitCode=1;
