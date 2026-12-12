import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createInterface} from 'node:readline';
import {createHash} from 'node:crypto';
import {rowProgram} from './program.mjs';

const[input,output]=process.argv.slice(2);
if(!input||!output)throw new Error('Usage: node reduce-trace.mjs TRACE OUTPUT.json');
const rows=[],videos=[],dac=[],bounces=[],irqs=new Map(),sourceRows=new Map();
let current=null,dispatch,nextDispatch,bounce=0,sourceInstructions=0,missingSlices=0;
const hash=createHash('sha256'),stream=fs.createReadStream(input);stream.on('data',b=>hash.update(b));
function arg(e,offset){const bytes=Buffer.from(e.bpBytes,'hex');return bytes.readUInt16LE(e.bp+offset-e.bpBytesOffset);}
function anchor(e,index,kind,remaining){return{index,kind,picMs:e.picMs,verticalMs:e.verticalMs,line:e.linesDone,remaining,normalInstructions:e.normalInstructions,cpuIoDelayRemoved:e.cpuIoDelayRemoved};}
for await(const line of createInterface({input:stream,crlfDelay:Infinity})){
 if(line.includes('"event":"audio_block"'))continue;
 if(!line.includes('"process":18,')&&!line.includes('"process":19,'))continue;
 const e=JSON.parse(line);
 if(e.process===19){if(e.event==='loader_dispatch')nextDispatch=e;continue;}
 if(e.event==='loader_dispatch')dispatch=e;
 if(e.event==='video_frame')videos.push(e);
 if(e.event==='dac_write')dac.push(e);
 if(e.event==='instruction'&&e.label==='bounce_begin'){bounce=e.di;bounces.push(bounce);}
 if(e.event==='instruction'&&e.label==='row_enter'){
  assert.equal(current,null,'No overlapping source row calls');
  const destination=arg(e,6),segment=arg(e,8),offset=arg(e,10),sourceSegment=arg(e,12),width=arg(e,14);
  assert.equal(segment,0xa000);assert.equal(destination%80,0);assert.ok(destination<32000);
  const y=destination/80,key=`${sourceSegment}:${offset}`;
  if(!bounce){assert.equal(rows.length,y);assert.equal(width,184);sourceRows.set(key,y);}
  const sourceY=width?sourceRows.get(key):null;assert.ok(sourceY!==undefined,'Original source-row pointer');
  const program=rowProgram(width),outs=[{index:11,value:15},...program.instructions.flatMap((op,i)=>op.code[0]==='out'?[{index:15+i,value:program.instructions[i-1].code[2]}]:[])];
  current={y,sourceY,width,bounce,normalBegin:e.normalInstructions,startPicMs:e.picMs,irqInstructions:0,program,outs,planeCursor:0,anchors:[anchor(e,0,'entry',e.cpuCycles+1)]};
 }
 if(e.event==='hardware_irq_enter')irqs.set(e.irqId,e);
 if(e.event==='hardware_irq_return'){
  const begin=irqs.get(e.irqId);assert.ok(begin);irqs.delete(e.irqId);
  if(current){
   const index=current.program.physicalToIndex.get(e.cs*16+e.ip);
   if(index!==undefined){
    current.irqInstructions+=e.normalInstructions-begin.normalInstructions;
    assert.equal(e.normalInstructions-current.normalBegin-current.irqInstructions,index,'IRQ return source instruction');
    current.anchors.push(anchor(e,index,'irq_return',e.cpuCycles));
   }
  }
 }
 if(!current)continue;
 if(e.event==='plane_mask'){
  const out=current.outs[current.planeCursor++];assert.ok(out);assert.equal(e.value,out.value);
  assert.equal(e.normalInstructions-current.normalBegin-current.irqInstructions,out.index+1,'Source plane-switch instruction');
  current.anchors.push(anchor(e,out.index+1,'plane',e.cpuCycles));
 }
 if(e.event==='core_slice'){
  const index=current.program.physicalToIndex.get(e.physical);assert.ok(index!==undefined,'CPU slice in current row routine');
  assert.equal(e.normalInstructions-current.normalBegin-current.irqInstructions,index,'CPU slice source instruction');
  current.anchors.push(anchor(e,index,'slice',e.cpuCycles));
 }
 if(e.event==='instruction'&&e.label==='row_exit'){
  assert.equal(e.normalInstructions-current.normalBegin-current.irqInstructions,current.program.length,'Complete released row instruction count');
  assert.equal(current.planeCursor,current.outs.length,'Complete plane-switch sequence');
  current.anchors.push(anchor(e,current.program.length,'exit',e.cpuCycles+1));
  const expanded=[];
  for(let i=0;i<current.anchors.length;i++){
   const a=current.anchors[i],next=current.anchors[i+1];expanded.push(a);
   if(!next||a.remaining<0)continue;
   const boundary=a.index+a.remaining;
   const pc=[...current.program.physicalToIndex].find(([,index])=>index===boundary)?.[0];
   if(boundary> a.index&&boundary<next.index&&pc>=0x2f1c9&&pc<0x2f1d9){
    // The initial capture range omitted four clear-routine instructions.
    // Its CPU budget identifies the exact missing slice boundary. A clear
    // routine is shorter than one VGA line; the next anchor supplies the
    // unchanged post-callback frontier, independently of reference pixels.
    assert.equal(current.width,0);assert.equal(next.kind,'exit');
    assert.equal(next.verticalMs,a.verticalMs);assert.ok(next.line===a.line||next.line===a.line+1);
    assert.ok(Math.abs((next.picMs-a.picMs)*12019-(next.index-a.index+2))<0.00001,'Missing normal-core slice contributes exactly one failed-loop cycle');
    expanded.push({...next,index:boundary,kind:'inferred_slice_from_cpu_budget'});missingSlices++;
   }
  }
  sourceInstructions+=current.program.length;
  const{program,outs,planeCursor,...row}=current;row.anchors=expanded;rows.push(row);current=null;
 }
}
assert.equal(current,null);assert.equal(rows.length,79884);assert.equal(bounces.length,603);assert.equal(bounces.at(-1),700);assert.ok(dispatch&&nextDispatch);
const result={schema:1,provenance:{traceSha256:hash.digest('hex'),route:'normal',process:18,dispatchPicMs:dispatch.picMs,nextDispatchPicMs:nextDispatch.picMs,method:'Released generated row instructions, source row pointers, CPU slice budgets, plane-switch writes and IRQ boundaries; no pixel input.'},validation:{rows:rows.length,initialRows:400,bounceRows:rows.length-400,bounces:bounces.length,sourceInstructions,missingFirstFourInstructionSlices:missingSlices},rows,videos,dac};
fs.writeFileSync(output,JSON.stringify(result)+'\n');console.log(JSON.stringify(result.validation));
