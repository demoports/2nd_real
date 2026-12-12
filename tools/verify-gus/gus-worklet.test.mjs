import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {prepareNormal486GusPlan,exportGusSourcePlan} from '../../js/audio/SecondRealityGusPlan.js';
import {SecondRealityGusProvider} from '../../js/audio/SecondRealityGusProvider.js';
import {SecondRealityGusReplay} from '../../js/audio/SecondRealityGusReplay.js';
import {createSecondRealityGusReplayMetadata} from '../../js/audio/SecondRealityGusReplayMetadata.js';
import {SecondRealityOutput} from '../../js/audio/SecondRealityOutput.js';
import {extractSecondRealityPack} from '../../js/audio/SecondRealitySoundtrack.js';

// Actual processor module, no source rewriting or fake synthesis provider.
// Source plan and selected checkpoints are prepared in one forward pass.
const clone=globalThis.structuredClone;
const originals=new Map(['AudioWorkletProcessor','registerProcessor','sampleRate','currentFrame','crypto','structuredClone']
  .map(name=>[name,Object.getOwnPropertyDescriptor(globalThis,name)]));
let Processor,plan,metadata,initial,states,modules;
before(async()=>{
  const pack=fs.readFileSync(new URL('../../data/MAIN/DATA/REALITY.FC',import.meta.url));
  modules=extractSecondRealityPack(pack);
  [plan,metadata]=await Promise.all([prepareNormal486GusPlan(pack),createSecondRealityGusReplayMetadata(pack)]);
  const provider=new SecondRealityGusProvider(plan),scratch=new Float64Array(16384);provider.prepare();states=new Map();
  for(const frame of [0,3217,44100,132300,4895100,plan.durationFrames-3,plan.durationFrames]){
    while(provider.positionFrames<frame)provider.renderFrames(Math.min(8192,frame-provider.positionFrames),scratch);
    states.set(frame,{planId:plan.id,frame,state:provider.saveState()});
  }
  initial=states.get(0);
  globalThis.AudioWorkletProcessor=class{constructor(){this.port={messages:[],postMessage(m){this.messages.push(clone(m));}};}};
  globalThis.registerProcessor=(name,constructor)=>{assert.equal(name,'second-reality-s3m-processor');Processor=constructor;};
  globalThis.sampleRate=48000;globalThis.currentFrame=0;
  Object.defineProperty(globalThis,'crypto',{configurable:true,value:undefined});
  Object.defineProperty(globalThis,'structuredClone',{configurable:true,value:undefined});
  await import('../../js/audio/SecondRealityWorklet.js');
});
after(()=>{for(const[name,descriptor]of originals){if(descriptor)Object.defineProperty(globalThis,name,descriptor);else delete globalThis[name];}});
function command(p,message){p.port.onmessage({data:{generation:1,requestId:1,...message}});}
function load(rate=48000){
  globalThis.sampleRate=rate;globalThis.currentFrame=0;const p=new Processor();
  command(p,{type:'load',program:'normal',pacing:'486dx33',looping:0,
    gusPrepared:{planId:plan.id,assets:exportGusSourcePlan(plan),replayMetadata:metadata,frame:0,state:initial.state}});
  assert.equal(p.port.messages.at(-1).type,'loaded',JSON.stringify(p.port.messages.at(-1)));return p;
}
function processBlock(p,count=128,channels=2){
  const output=Array.from({length:channels},()=>new Float32Array(count).fill(NaN));
  assert.equal(p.process([],[output]),true);globalThis.currentFrame+=count;return output;
}
function install(p,frame,{phase=0,playing=false,operation='seek',generation=1,requestId=2}={}){
  const prepared=states.get(frame);assert.ok(prepared);
  command(p,{type:'installPrepared',operation,prepared,coordinate:{sourceFrame:frame,phase},playing,generation,requestId});
  assert.notEqual(p.port.messages.at(-1).type,'error',JSON.stringify(p.port.messages.at(-1)));
}
function reference(frame=0,phase=0,rate=48000){
  const replay=new SecondRealityGusReplay(plan,{metadata,preparedState:initial}),output=SecondRealityOutput.fromReplay(replay,rate);
  if(frame||phase){replay.installPreparedState(states.get(frame));output.setSourcePosition(frame,phase);}return output;
}
function referenceBlock(output,count){const l=new Float32Array(count),r=new Float32Array(count);output.render(l,r);return[l,r];}
function zero(channels){for(const c of channels)assert.deepEqual(c,new Float32Array(c.length));}

test('prepared load/install need no WebCrypto, structuredClone or hidden synthesis',()=>{
  assert.equal(globalThis.crypto,undefined);assert.equal(globalThis.structuredClone,undefined);
  const oldPrepare=SecondRealityGusProvider.prototype.prepare,oldRender=SecondRealityGusProvider.prototype.renderFrames;
  SecondRealityGusProvider.prototype.prepare=()=>{throw new Error('Unexpected prehistory in worklet');};
  SecondRealityGusProvider.prototype.renderFrames=()=>{throw new Error('Unexpected catch-up in worklet command');};
  try{const p=load();install(p,3217,{phase:12000,playing:true});assert.equal(p.program.sourceFrame,3217);assert.equal(p.program.phase,12000);}
  finally{SecondRealityGusProvider.prototype.prepare=oldPrepare;SecondRealityGusProvider.prototype.renderFrames=oldRender;}
});
test('prepared fractional seek matches output windows at device rates',()=>{
  for(const rate of [44100,48000,96000]){
    const p=load(rate),phase=rate===44100?0:Math.floor(rate/7);install(p,3217,{phase,playing:true});
    const control=reference(3217,phase,rate);
    for(const n of [1,127,128,33])assert.deepEqual(processBlock(p,n),referenceBlock(control,n));
    assert.equal(p.program.sourceFrame,control.sourceFrame);assert.equal(p.program.phase,control.phase);
  }
});
test('stale generations cannot replace loaded or playing prepared state',()=>{
  const p=load();install(p,44100,{playing:true,generation:9,requestId:10});
  const before={state:p.program.state,phase:p.program.phase,messages:p.port.messages.length};
  for(const type of ['installPrepared','pause','reset','load'])command(p,{type,generation:8,requestId:11,
    operation:'seek',prepared:states.get(0),coordinate:{sourceFrame:0,phase:0},playing:false});
  assert.deepEqual({state:p.program.state,phase:p.program.phase,messages:p.port.messages.length},before);
  assert.equal(p.playing,true);assert.equal(p.generation,9);
});
test('prepared pause rewinds render-ahead to exact fraction and resumes there',()=>{
  const p=load();install(p,44100,{playing:true});processBlock(p,128);const phase=12345;
  command(p,{type:'arm',startFrame:currentFrame+2000,requestId:3});
  install(p,3217,{phase,operation:'pause',playing:false,requestId:4});
  assert.equal(p.playing,false);assert.equal(p.armedStartFrame,null);assert.equal(p.scheduledStartFrame,null);
  const paused={state:p.program.state,phase:p.program.phase};zero(processBlock(p));
  assert.deepEqual({state:p.program.state,phase:p.program.phase},paused);
  command(p,{type:'arm',startFrame:currentFrame,requestId:5});command(p,{type:'play',requestId:6});
  const start=p.scheduledStartFrame;assert.ok(start>=currentFrame+960);
  currentFrame=start-64;const got=processBlock(p),expected=referenceBlock(reference(3217,phase),64);
  for(let c=0;c<2;c++){assert.deepEqual(got[c].slice(0,64),new Float32Array(64));assert.deepEqual(got[c].slice(64),expected[c]);}
});
test('hold stops immediately without acknowledgement while worker preparation is pending',()=>{
  const p=load();install(p,44100,{playing:true});processBlock(p);
  const before={state:p.program.state,phase:p.program.phase,messages:p.port.messages.length};
  command(p,{type:'hold',generation:2,requestId:3});
  assert.equal(p.playing,false);assert.equal(p.port.messages.length,before.messages);zero(processBlock(p));
  assert.deepEqual(p.program.state,before.state);assert.equal(p.program.phase,before.phase);
  install(p,3217,{operation:'pause',phase:1234,generation:2,requestId:4});
  assert.equal(p.program.phase,1234);assert.equal(p.program.sourceFrame,3217);
});
test('seek/select preserve a scheduled start and explicit playing intent',()=>{
  for(const operation of ['seek','select']){
    const p=load();command(p,{type:'arm',startFrame:2000,requestId:2});command(p,{type:'play',requestId:3});
    const start=p.scheduledStartFrame;install(p,132300,{operation,playing:true,requestId:4});
    assert.equal(p.scheduledStartFrame,start);assert.equal(p.playing,true);
    const message=p.port.messages.at(-1);assert.equal(message.scheduledStartFrame,start);
    currentFrame=start-128;zero(processBlock(p));assert.equal(p.program.sourceFrame,132300);
    assert.deepEqual(processBlock(p),referenceBlock(reference(132300),128));
  }
});
test('EOF stops once, async prepared seek revives playing intent and reset restores initial',()=>{
  const p=load();install(p,plan.durationFrames-3,{playing:true});
  zero(processBlock(p));assert.equal(p.program.ended,true);assert.equal(p.playing,false);
  assert.equal(p.program.sourceFrame,plan.durationFrames);assert.equal(p.program.phase,0);
  const completions=p.port.messages.filter(m=>m.type==='state'&&m.ended).length;assert.equal(completions,1);
  zero(processBlock(p));assert.equal(p.port.messages.filter(m=>m.type==='state'&&m.ended).length,completions);
  install(p,44100,{playing:true,requestId:3});assert.equal(p.playing,true);assert.equal(p.program.ended,false);
  assert.deepEqual(processBlock(p),referenceBlock(reference(44100),128));
  command(p,{type:'reset',requestId:4});assert.equal(p.program.sourceFrame,0);assert.equal(p.program.phase,0);
  assert.equal(p.playing,false);assert.equal(p.completionReported,false);zero(processBlock(p));
});
test('mono host output advances both channels and exact transport once',()=>{
  const p=load();install(p,3217,{playing:true,phase:13000});const control=reference(3217,13000);
  for(const n of [128,1,127,128]){
    assert.deepEqual(processBlock(p,n,1)[0],referenceBlock(control,n)[0]);
    assert.equal(p.program.sourceFrame,control.sourceFrame);assert.equal(p.program.phase,control.phase);
  }
  assert.deepEqual(processBlock(p),referenceBlock(control,128));
});
test('invalid prepared identity/frame/phase/operation fails without installing partial state',()=>{
  const mutations=[m=>m.prepared.planId='0'.repeat(64),m=>m.prepared.frame++,m=>m.coordinate.sourceFrame++,
    m=>m.coordinate.phase=-1,m=>m.coordinate.phase=48000,m=>m.coordinate.phase=0.5,
    m=>m.operation='unknown',m=>m.prepared.state.right.time++,m=>m.playing='yes'];
  for(const mutate of mutations){
    const p=load();install(p,44100,{playing:true});processBlock(p);
    const before={state:p.program.state,phase:p.program.phase,prepared:p.program.replay.savePreparedState()};
    const message={type:'installPrepared',operation:'seek',prepared:clone(states.get(3217)),
      coordinate:{sourceFrame:3217,phase:123},playing:true,requestId:3};mutate(message);command(p,message);
    assert.equal(p.port.messages.at(-1).type,'error');assert.equal(p.playing,false);
    assert.deepEqual({state:p.program.state,phase:p.program.phase,prepared:p.program.replay.savePreparedState()},before);
  }
});
test('legacy loading and seek/select/pause commands still render without preparation',()=>{
  sampleRate=48000;currentFrame=0;const p=new Processor();
  command(p,{type:'load',music0:modules[0],music1:modules[1],program:'normal',pacing:'ideal',looping:0});
  assert.equal(p.port.messages.at(-1).type,'loaded');assert.equal(p.engine,'ibxm');
  const control=new SecondRealityOutput(modules,48000,{program:'normal',pacing:'ideal',looping:0});
  command(p,{type:'seek',position:0.123,requestId:2});control.seek(0.123);
  command(p,{type:'arm',startFrame:0,requestId:3});command(p,{type:'play',requestId:4});
  currentFrame=p.scheduledStartFrame;assert.deepEqual(processBlock(p),referenceBlock(control,128));
  command(p,{type:'pause',position:0.321,requestId:5});control.seek(0.321);
  assert.equal(p.playing,false);assert.deepEqual(p.program.state,control.state);zero(processBlock(p));
  const segment=p.program.segments[0];
  command(p,{type:'select',segment:segment.id,localTime:0.012,requestId:6});control.selectSegment(segment.id,0.012);
  assert.deepEqual(p.program.state,control.state);assert.notEqual(p.port.messages.at(-1).type,'error');
});
