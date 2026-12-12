import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
const [input='.verification/comparison-endscroll-native/states.json'] = process.argv.slice(2);
const {provenance,frames}=JSON.parse(fs.readFileSync(input));
const changes=frames.filter((frame,index)=>index===0 || frame.phase!==frames[index-1].phase || frame.scroll!==frames[index-1].scroll);
const bytes=Buffer.alloc(changes.length*11);
for (const [index,frame] of changes.entries()) {
  assert.ok(frame.scroll<=11483 && frame.phase<=3);
  bytes.writeDoubleLE(frame.processLocalMs,index*11);
  bytes.writeUInt16LE(frame.scroll,index*11+8);bytes[index*11+10]=frame.phase;
}
const profile={...provenance,states:changes.length,packedBytes:bytes.length,packedSha256:createHash('sha256').update(bytes).digest('hex')};
const template=fs.readFileSync(new URL('profile.template.js',import.meta.url),'utf8');
fs.writeFileSync('js/runtime/ENDSCRL_PACING.js',template.replace('__PROVENANCE__',JSON.stringify(profile,null,2)).replace('__PACKED__',bytes.toString('base64')));
fs.writeFileSync('verification/endscroll-profile.json',JSON.stringify(profile,null,2)+'\n');
console.log(JSON.stringify(profile));
