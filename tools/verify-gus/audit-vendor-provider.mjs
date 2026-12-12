// Entire declared-policy route. No captured PCM/voice/RAM state is an input.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { prepareNormal486GusPlan, exportGusSourcePlan, importGusSourcePlan,
  GUS_VENDOR_SERVICE_POLICY, GUS_CANONICAL_ORIGIN_CPU_CYCLE } from '../../js/audio/SecondRealityGusPlan.js';
import { SecondRealityGusProvider } from '../../js/audio/SecondRealityGusProvider.js';

const root=fileURLToPath(new URL('../../',import.meta.url));
const output=process.argv[2]??path.join(root,'verification/native-gus-vendor-provider.json');
if(process.argv.length>3)throw new Error('Usage: node audit-vendor-provider.mjs [report.json]');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const before=performance.now(),pack=fs.readFileSync(path.join(root,'data/MAIN/DATA/REALITY.FC'));
const plan=await prepareNormal486GusPlan(pack),preparedMs=performance.now()-before;
const exported=exportGusSourcePlan(plan),imported=await importGusSourcePlan(exported,plan.id);
const payloadBytes=exported.times.byteLength+exported.targets.byteLength+exported.values.byteLength+exported.sourceIps.byteLength
  +exported.ramVersions.reduce((n,v)=>n+v.bytes.byteLength+v.known.byteLength,0);
const provider=new SecondRealityGusProvider(plan);provider.prepare();
const initial=provider.saveState(),digest=createHash('sha256'),gain=0.5503638706;
const nativeOutput=new Float64Array(44100*2),checks=[],restored=new SecondRealityGusProvider(imported);
const selected=new Set([0,1,109,110,111,112,113,480,481,482,483,484,985,986]);
const metrics=()=>({peak:0,sumSquares:0,overUnitySamples:0,overUnityFrames:0,channelPeak:[0,0],channelSumSquares:[0,0]});
const raw=metrics(),scaled=metrics();let checkpoints=0,checkpointJsonBytes=0;
assert.equal(new Uint8Array(new Uint16Array([1]).buffer)[0],1,'Audit float64 stream requires little-endian host');
function measure(m,left,right){
  let over=false;
  for(const [channel,value]of [left,right].entries()){
    assert.ok(Number.isFinite(value));const magnitude=Math.abs(value);
    m.peak=Math.max(m.peak,magnitude);m.channelPeak[channel]=Math.max(m.channelPeak[channel],magnitude);
    m.sumSquares+=value*value;m.channelSumSquares[channel]+=value*value;
    if(magnitude>1){m.overUnitySamples++;over=true;}
  }
  if(over)m.overUnityFrames++;
}
console.log(JSON.stringify({stage:'prepared',planId:plan.id,preparedMs,payloadBytes,initialNativeFrames:initial.core.renderedFrames}));
const renderStart=performance.now();
while(!provider.ended){
  const state=provider.saveState(),second=Math.floor(provider.positionFrames/44100);
  checkpoints++;checkpointJsonBytes+=JSON.stringify(state).length;
  const count=Math.min(44100,provider.durationFrames-provider.positionFrames);
  assert.equal(provider.renderFrames(count,nativeOutput),count);
  digest.update(Buffer.from(nativeOutput.buffer,0,count*16));
  for(let i=0;i<count*2;i+=2){measure(raw,nativeOutput[i],nativeOutput[i+1]);measure(scaled,nativeOutput[i]*gain,nativeOutput[i+1]*gain);}
  if(selected.has(second)){
    restored.restoreState(state);
    const check=new Float64Array(count*2);assert.equal(restored.renderFrames(count,check),count);
    assert.deepEqual(check,nativeOutput.subarray(0,count*2));assert.deepEqual(restored.saveState(),provider.saveState());
    checks.push({positionFrames:state.positionFrames,frames:count,ramVersion:state.ramVersion});
  }
  if(second%100===0)console.log(JSON.stringify({stage:'render',second,elapsedMs:performance.now()-renderStart}));
}
const final=provider.saveState();checkpoints++;checkpointJsonBytes+=JSON.stringify(final).length;
assert.equal(final.eventCursor,plan.eventCount);assert.equal(final.ramVersion,3);
assert.equal(provider.statistics.unknownAudibleRAMReads,0);assert.equal(provider.statistics.aggregateUploadsApplied,3);
assert.equal(provider.readFrame(),null);assert.equal(provider.renderFrames(64,nativeOutput),0);
assert.deepEqual(nativeOutput.subarray(0,128),new Float64Array(128));assert.deepEqual(provider.saveState(),final);
restored.restoreState(final);assert.equal(restored.readFrame(),null);assert.deepEqual(restored.saveState(),final);
function result(m){return{peak:m.peak,rms:Math.sqrt(m.sumSquares/(plan.durationFrames*2)),
  channelPeak:m.channelPeak,channelRms:m.channelSumSquares.map(s=>Math.sqrt(s/plan.durationFrames)),
  overUnitySamples:m.overUnitySamples,overUnityFrames:m.overUnityFrames};}
const files=['js/audio/SecondRealityGusPlan.js','js/audio/SecondRealityGusProvider.js','js/audio/GravisUltrasound.js',
  'js/audio/SecondRealityTimedGusProgram.js','tools/verify-gus/audit-vendor-provider.mjs'];
const report={schema:1,scope:'normal 486 nonloop, isolated vendor provider; no browser integration',
  policy:GUS_VENDOR_SERVICE_POLICY,sourceProgram:'createCompleteNormal486StmikGusProgram',
  physicalAccuracy:'Service epoch/write latch and linear reconstruction are declared conventions, not measured physical-card behavior.',
  inputs:{packSha256:sha(pack),planId:plan.id,sourceFiles:Object.fromEntries(files.map(f=>[f,sha(fs.readFileSync(path.join(root,f)))]))},
  clock:{cpuHz:12019000,serviceEpochCpuCycle:0,timeUnitsPerCpuCycle:441,voiceSlotTimeUnits:8585,
    canonicalRate:44100,canonicalFrameTimeUnits:120190,publicOriginCpuCycle:GUS_CANONICAL_ORIGIN_CPU_CYCLE,
    durationFrames:plan.durationFrames,interpolation:'timestamped linear; future whole native frame consumed'},
  plan:{events:plan.eventCount,writes:plan.metadata.writes,ramVersions:plan.ramVersionCount,payloadBytes,uploads:plan.metadata.uploads},
  prehistory:{nativeFrames:initial.core.renderedFrames,eventCursor:initial.eventCursor,leftTime:initial.left.time,rightTime:initial.right.time},
  output:{frames:plan.durationFrames,scalarSamples:plan.durationFrames*2,encoding:'interleaved IEEE754 float64 little endian',
    sha256:digest.digest('hex'),beforeApplicationGain:result(raw),existingApplicationGain:gain,afterApplicationGain:result(scaled)},
  validation:{...provider.statistics,detachedPlanImport:true,restoredWindows:checks,finiteEofNoMutation:true,
    checkpointGridSeconds:1,checkpointCount:checkpoints,checkpointJsonBytes,checkpointRAMBytes:0},
  performance:{planBuildMs:preparedMs,renderAndAuditMs:performance.now()-renderStart},
  limits:['No DOSBox DSP, automatic gain fitting, clipping or DC removal.',
    'Aggregate uploads placed after preceding clear final data OUT, not an observed function return; all32 voices stopped and zero-gain checked.',
    'Only full output and known audible RAM are measured; no original or physical PCM equality is claimed.']};
fs.mkdirSync(path.dirname(output),{recursive:true});fs.writeFileSync(output,JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify({report:output,output:report.output,validation:report.validation,performance:report.performance}));
