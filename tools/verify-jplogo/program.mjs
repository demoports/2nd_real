// Literal DOL.C instruction generator, checked against the released routines.
import assert from 'node:assert/strict';
import fs from 'node:fs';
const release=JSON.parse(fs.readFileSync(new URL('./routines.json',import.meta.url)));
const BLACK=-1,EMPTY=-2;

export function generatedRowProgram(requestedWidth){
 const width=requestedWidth===0?0:Math.max(140,Math.min(244,requestedWidth&~1));
 const code=[],emit=(kind,...args)=>code.push([kind,...args]);
 const left=32,right=288;
 if(!width){for(let x=left;x<right;x+=8)emit('store',x/4,'ax');emit('return');return code;}
 const edge=160-width/2,span=width+1;
 const indices=Array.from({length:320},(_,x)=>x<edge||x>160+width/2?BLACK:Math.trunc(((x-edge)*185+Math.trunc(span/2))/span));
 for(let x=0;x<left;x++)indices[x]=EMPTY;for(let x=right;x<320;x++)indices[x]=EMPTY;
 for(const [step,reg]of[[8,'ax'],[4,'al']])for(let x=0;x<320;x+=step){
  if(indices.slice(x,x+step).every(value=>value===BLACK)){emit('store',x/4,reg);indices.fill(EMPTY,x,x+step);}
 }
 for(let plane=0;plane<4;plane++){
  emit('immediate','al',1<<plane);emit('out');
  for(let x=plane;x<320;x+=8){
   const a=indices[x],b=indices[x+4];if(a===EMPTY&&b===EMPTY)continue;
   if(a===BLACK&&b===BLACK)emit('zero','ax');
   else{
    if(a===BLACK)emit('zero','al');else if(a!==EMPTY)emit('load','al',a);
    if(b===BLACK)emit('zero','ah');else if(b!==EMPTY)emit('load','ah',b);
   }
   if(b===EMPTY)emit('store',Math.trunc(x/4),'al');
   else if(a===EMPTY)emit('store',Math.trunc(x/4)+1,'ah');
   else emit('store',Math.trunc(x/4),'ax');
  }
 }
 emit('return');return code;
}

function decode(routine){
 const bytes=Buffer.from(routine.hex,'hex'),instructions=[];let i=0;
 while(i<bytes.length){const offset=routine.offset+i,op=bytes[i++];let code;
  if(op===0x26){const instruction=bytes[i++],modrm=bytes[i++];assert.ok(instruction===0x88||instruction===0x89);assert.ok(modrm===0x45||modrm===0x65);code=['store',bytes[i++],instruction===0x89?'ax':modrm===0x45?'al':'ah'];}
  else if(op===0xb0)code=['immediate','al',bytes[i++]];
  else if(op===0xee)code=['out'];
  else if(op===0xc3)code=['return'];
  else if(op===0x32||op===0x33){const modrm=bytes[i++];assert.ok(modrm===0xc0||modrm===0xe4);code=['zero',op===0x33?'ax':modrm===0xc0?'al':'ah'];}
  else if(op===0x8a){
   const modrm=bytes[i++],reg=(modrm&0x38)===0?'al':'ah';assert.equal(modrm&7,4);
   let source=0;if((modrm>>6)===1)source=bytes[i++];else if((modrm>>6)===2){source=bytes.readUInt16LE(i);i+=2;}
   code=['load',reg,source];
  }else throw new Error(`Unknown generated opcode ${op.toString(16)} at${offset.toString(16)}`);
  instructions.push({offset,code});
 }
 assert.deepEqual(instructions.map(i=>i.code),generatedRowProgram(routine.width),`Released DOL.C routine width${routine.width}`);
 return instructions;
}

export const ROW_PROGRAMS=new Map(release.routines.map(r=>[r.width,decode(r)]));
export const WRAPPER_OFFSETS=[0xf9b7,0xf9b8,0xf9b9,0xf9ba,0xf9bd,0xf9c0,0xf9c3,0xf9c7,0xf9cc,0xf9cf,0xf9d2,0xf9d5,0xf9d6,0xf9d7,0xf9d9];

export function rowProgram(width){
 const instructions=ROW_PROGRAMS.get(width===0?0:Math.max(140,Math.min(244,width&~1)));
 return {instructions,physicalToIndex:new Map([...WRAPPER_OFFSETS,...instructions.map(i=>i.offset),0xf9de].map((offset,index)=>[0x2d9f0+offset,index])),length:15+instructions.length};
}

export function rowWrites(width,sourceRow){
 const {instructions}=rowProgram(width);let al=0,ah=0,mask=15;const writes=[];
 for(let i=0;i<instructions.length;i++){
  const[kind,a,b]=instructions[i].code;
  if(kind==='immediate'||kind==='load'||kind==='zero'){
   const value=kind==='zero'?0:kind==='load'?sourceRow[b]:b;
   if(a==='al')al=value;else if(a==='ah')ah=value;else{al=0;ah=0;}
  }else if(kind==='out')mask=al;
  else if(kind==='store')writes.push({instruction:15+i,offset:a,size:b==='ax'?2:1,value:b==='ax'?al|(ah<<8):b==='al'?al:ah,mask});
 }
 return writes;
}

if(process.argv[1]?.endsWith('/program.mjs'))console.log(JSON.stringify({routines:ROW_PROGRAMS.size,instructions:[...ROW_PROGRAMS.values()].reduce((s,p)=>s+p.length,0),width184Instructions:rowProgram(184).length}));
