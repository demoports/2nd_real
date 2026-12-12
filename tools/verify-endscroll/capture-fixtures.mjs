import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { gzipSync } from 'node:zlib';
import { sha256 } from '../verify/common.mjs';
const {provenance,frames}=JSON.parse(fs.readFileSync('.verification/comparison-endscroll-native/states.json'));
const selected=new Set([0,5,6,10,11,12,13,14,100,401,402,800,2000,5000,10000,16000,22000,22970,23038,23039,23040,23041]);
const directory='tools/verify-endscroll/fixtures';fs.mkdirSync(directory,{recursive:true});
const fixtures=[];
for(const capture of ['second_012.avi','second_013.avi']) {
  const group=frames.filter((e,i)=>e.capture===capture&&selected.has(i));
  const height=group[0].height,width=height===200?320:640,size=width*height*3;
  const decoded=spawnSync('ffmpeg',['-v','error','-i',`.verification/reference/capture/${capture}`,'-vf',`select=${group.map(e=>`eq(n\\,${e.frame})`).join('+')}`,'-fps_mode','passthrough','-pix_fmt','rgb24','-f','rawvideo','pipe:1'],{maxBuffer:64*1024*1024});
  assert.equal(decoded.status,0,decoded.stderr.toString());assert.equal(decoded.stdout.length,size*group.length);
  group.forEach((entry,index)=>{
    const bytes=decoded.stdout.subarray(index*size,(index+1)*size),file=`endscrl-${capture.slice(7,10)}-${entry.frame}.rgb.gz`;
    fs.writeFileSync(`${directory}/${file}`,gzipSync(bytes));
    fixtures.push({...entry,width,height,file,rgbSha256:sha256(bytes)});
  });
}
fs.writeFileSync(`${directory}/frames.json`,JSON.stringify({provenance,frames:fixtures},null,2)+'\n');
console.log(`${fixtures.length} independently captured fixtures`);
