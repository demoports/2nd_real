import fs from 'node:fs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
const[input,output]=process.argv.slice(2);if(!input||!output)throw new Error('Usage: node build-module.mjs SCANOUT.json MODULE.js');
const source=JSON.parse(fs.readFileSync(input)),packed=[];
const integer=value=>{assert.ok(Number.isSafeInteger(value)&&value>=0);do{const byte=value%128;value=Math.floor(value/128);packed.push(byte|(value?128:0));}while(value);};
integer(source.dictionary.length);assert.ok(source.dictionary.length<65536);
for(const row of source.dictionary){integer(row.length);for(const value of row)integer(value+1);}
integer(source.palettes.length);
for(const palette of source.palettes){let start=0;while(start<768){let end=start+1;while(end<768&&palette[end]===palette[start])end++;integer(end-start);packed.push(palette[start]);start=end;}}
integer(source.frames.length);let cycle=0;const previousRows=new Uint16Array(400);
for(const frame of source.frames){integer(frame.cycle-cycle);cycle=frame.cycle;const changes=[];for(let y=0;y<400;y++)if(frame.rowIds[y]!==previousRows[y])changes.push(y);
 integer(changes.length);let y=0;for(const row of changes){integer(row-y);y=row;integer(frame.rowIds[row]);previousRows[row]=frame.rowIds[row];}
 integer(frame.palette);integer(frame.paletteEvents.length);for(const event of frame.paletteEvents){integer(event.pixelOffset);integer(event.index);packed.push(...event.committedRgb);}
}
const bytes=Buffer.from(packed),provenance={...source.provenance,validation:source.validation,cyclesPerMs:12019,firstFrameCycle:source.frames[0].cycle,frames:source.frames.length,rowDescriptors:source.dictionary.length,partialDescriptors:source.dictionary.filter(d=>d.length===5).length,packedBytes:bytes.length,packedSha256:createHash('sha256').update(bytes).digest('hex')};
let module=fs.readFileSync(new URL('./timing.template.js',import.meta.url),'utf8');module=module.replace('PROVENANCE_PLACEHOLDER',JSON.stringify(provenance,null,2)).replace('PACKED_PLACEHOLDER',bytes.toString('base64'));fs.writeFileSync(output,module);console.log(JSON.stringify(provenance));
