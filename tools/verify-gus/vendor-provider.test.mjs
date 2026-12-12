import test from 'node:test';
import assert from 'node:assert/strict';
import { packGusSourcePlan, exportGusSourcePlan, importGusSourcePlan, importTrustedGusSourcePlan,
  GUS_CANONICAL_FRAME_TIME_UNITS as STEP, GUS_CANONICAL_ORIGIN_CPU_CYCLE,
  GUS_CANONICAL_DURATION_FRAMES } from '../../js/audio/SecondRealityGusPlan.js';
import { NATIVE_486_CLOCK_PROVENANCE } from '../../js/audio/SecondRealityNativeClock.js';
import { SecondRealityGusProvider } from '../../js/audio/SecondRealityGusProvider.js';
import { gf1VolumeGainQ24, GF1_MIX_ONE } from '../../js/audio/GravisUltrasound.js';
const command = (register, value, cpuCycle = 0, voice = 0) => ({ register, value, cpuCycle, voice, sourceIp: 0x1234 });
const group = (...commands) => ({ kind: 'initialization', timing: { supported: true }, commands });
const upload = (bytes, knownMask = new Uint8Array(bytes.length).fill(1)) => ({ kind: 'ram-upload', commands: [],
  uploads: [{ address: 0, bytes: Uint8Array.from(bytes), knownMask }], song: 0 });
const ram = () => Uint8Array.from([0,64,127,64,0,192,128,192,...new Array(24).fill(0)]);
function program(extra = []) {
  return [group(command(0x4c,0)), upload(ram()), group(command(0x4c,0x300),
    command(5,16*512),command(1,1024),command(9,0xf000),command(12,0),command(0,8<<8)),...extra];
}
const make = (groups = program(), options = {}) => packGusSourcePlan(groups,{originCpuCycle:0,durationFrames:100,...options});
function render(provider,count) { const out = new Float64Array(count*2); provider.renderFrames(count,out); return out; }

test('public origin/duration match the existing transport contract',()=>{
  assert.equal(GUS_CANONICAL_ORIGIN_CPU_CYCLE,Math.round(NATIVE_486_CLOCK_PROVENANCE.referenceEpochPicMs*12019));
  assert.equal(GUS_CANONICAL_DURATION_FRAMES,NATIVE_486_CLOCK_PROVENANCE.durationFrames);
  assert.equal(STEP*44100,12019000*441);assert.equal(8585*617400,12019000*441);
});

test('source plan copies source inputs, imports and exports', async () => {
  const source=program(), plan=await make(source), expected=render(new SecondRealityGusProvider(plan),20);
  source[1].uploads[0].bytes.fill(255);
  const record=exportGusSourcePlan(plan), pending=importGusSourcePlan(record,plan.id);
  record.values.fill(0); record.ramVersions[1].bytes.fill(0);
  const imported=await pending;
  assert.deepEqual(render(new SecondRealityGusProvider(imported),20),expected);
  assert.deepEqual(render(new SecondRealityGusProvider(plan),20),expected);
  const bad=exportGusSourcePlan(plan); bad.sourceIps[0]++;
  await assert.rejects(importGusSourcePlan(bad,plan.id),/authentication/);
  bad.id='0'.repeat(64); await assert.rejects(importGusSourcePlan(bad,plan.id),/identity/);
  assert.throws(()=>{plan.metadata.uploads[0].cpuCycle=999;},TypeError);
  const copy=plan.copyRAM(1); copy.fill(0); assert.notDeepEqual(copy,plan.copyRAM(1));
});
test('trusted worker import is explicit, detached and structurally validated',async()=>{
  const plan=await make(),record=exportGusSourcePlan(plan),imported=importTrustedGusSourcePlan(record,plan.id);
  record.values.fill(0);record.ramVersions[1].bytes.fill(0);
  assert.deepEqual(render(new SecondRealityGusProvider(imported),30),render(new SecondRealityGusProvider(plan),30));
  const mutations=[r=>r.times[0]++,r=>r.values[1]++,r=>r.metadata.uploadEventIndices[0]++,
    r=>r.metadata.originCpuCycle=Infinity,r=>r.metadata.durationFrames=-1,r=>r.targets[2]=0xffff,
    r=>r.ramVersions[0].known[0]=2,r=>r.sourceIps=new Uint16Array(1),r=>r.version++,
    r=>r.metadata.writes++,r=>r.metadata.policy='other'];
  for(const mutate of mutations){const bad=exportGusSourcePlan(plan);mutate(bad);
    assert.throws(()=>importTrustedGusSourcePlan(bad,plan.id));}
});
test('source plan rejects untimed, unordered and unsupported commands',async()=>{
  for(const groups of [[{commands:[command(0,0)],timing:{supported:false}}],
    [group(command(0,0,2),command(0,0,1))],[group(command(0,0x400))],
    [group(command(14,14<<8))],[upload(ram())]]) await assert.rejects(make(groups));
});
test('writes at service boundary apply before frame in tied source order',async()=>{
  const p=await make([group(command(0x4c,0)),upload([64,64]),group(command(0x4c,0x300),
    command(12,0),command(9,0x8000,120190),command(9,0xf000,120190))],{durationFrames:444});
  const out=render(new SecondRealityGusProvider(p),444);
  assert.equal(out[440*2],0);
  assert.equal(out[441*2],64*512*gf1VolumeGainQ24(3840)/GF1_MIX_ONE);
  assert.equal(out[441*2+1],0);
});
test('14 to16 rate transition keeps timestamped phase',async()=>{
  const p=await make(program([group(command(14,15<<8,100))]));
  const provider=new SecondRealityGusProvider(p),out=render(provider,3);
  const coefficient=512*gf1VolumeGainQ24(3840)/GF1_MIX_ONE;
  assert.equal(out[0],0); assert.equal(out[2],64*coefficient);
  assert.equal(out[4],(64+63*7/8)*coefficient);
  const s=provider.saveState(); assert.equal(s.left.time,STEP); assert.equal(s.right.time,STEP+16*8585);
  assert.equal(s.nextServiceTime,s.core.clockTicks*8585);
});
test('fractional origin consumes prehistory and retains lookahead',async()=>{
  const plan=await make(program(),{originCpuCycle:17}), provider=new SecondRealityGusProvider(plan);
  provider.prepare(); const state=provider.saveState(); provider.prepare(); assert.deepEqual(provider.saveState(),state);
  assert.equal(state.positionFrames,0); assert.equal(state.core.renderedFrames,2);
  const expected=64*(17*441/STEP)*512*gf1VolumeGainQ24(3840)/GF1_MIX_ONE;
  assert.equal(provider.readFrame().left,expected);
  const restored=new SecondRealityGusProvider(plan);restored.restoreState(state);
  assert.deepEqual(restored.readFrame(),{left:expected,right:0});
});
test('restoration stays identical through rate/reset/upload/lookahead/EOF',async()=>{
  const p=await make(program([group(command(14,15<<8,100),command(0x4c,0,7000)),upload(ram().reverse()),
    group(command(0x4c,0x300,7001),command(12,0,7001),command(9,0xf000,7001),command(5,16*512,7001),
      command(1,1024,7001),command(0,8<<8,7001))]));
  const full=new SecondRealityGusProvider(p),expected=render(full,100);
  for(const position of [0,1,8,20,21,22,40,99,100]){
    const first=new SecondRealityGusProvider(p);render(first,position);
    const checkpoint=first.saveState(),restored=new SecondRealityGusProvider(p);restored.restoreState(checkpoint);
    checkpoint.core.voices[0].volume=0;if(checkpoint.left)checkpoint.left.left=0;
    assert.deepEqual(render(restored,100-position),expected.slice(position*2));
    assert.deepEqual(restored.saveState(),full.saveState());
  }
  const state=full.saveState();assert.equal(full.readFrame(),null);
  assert.deepEqual(render(full,10),new Float64Array(20));assert.deepEqual(full.saveState(),state);
});
test('malformed checkpoint rejection is atomic and binds every frontier',async()=>{
  const p=await make(),provider=new SecondRealityGusProvider(p);render(provider,30);const good=provider.saveState();
  const mutations=[s=>s.version++,s=>s.planId='0'.repeat(64),s=>s.eventCursor--,s=>s.ramVersion=0,
    s=>s.nextServiceTime++,s=>s.core.ram=new Uint8Array(1<<20),s=>s.core.voices[31].rampCounter=1,
    s=>s.left.time++,s=>s.right.left++,s=>s.positionFrames=0,s=>s.core.activeVoices=15,
    s=>s.audibleVoiceFrames=-1,s=>s.left=null,s=>s.right.ordinal++,s=>s.aggregateUploadsApplied=0];
  for(const mutate of mutations){const bad=structuredClone(good);mutate(bad);
    assert.throws(()=>provider.restoreState(bad));assert.deepEqual(provider.saveState(),good);}
});
test('irregular output blocks preserve values and consumed frontier',async()=>{
  const p=await make(),full=new SecondRealityGusProvider(p),split=new SecondRealityGusProvider(p);
  const expected=render(full,100),actual=new Float64Array(200);let offset=0;
  for(const n of [1,3,17,64,15]){assert.equal(split.renderFrames(n,actual,offset),n);offset+=n*2;}
  assert.deepEqual(actual,expected);assert.deepEqual(split.saveState(),full.saveState());
});
test('upload requires stopped zero-gain state even for inactive voice31',async()=>{
  for(const c of [command(9,0xf000,0,31),command(0,0,0,31),command(13,0,0,31)]){
    const p=await make([group(command(0x4c,0),c),upload(ram())]);const provider=new SecondRealityGusProvider(p),empty=provider.saveState();
    assert.throws(()=>provider.readFrame(),/all 32 voices/);assert.throws(()=>provider.readFrame(),/Provider failed/);
    provider.restoreState(empty);assert.deepEqual(provider.saveState(),empty);
  }
});
test('unknown audible RAM fails closed including held stopped samples',async()=>{
  const p=await make([group(command(0x4c,0)),upload([64,64],new Uint8Array([1,0])),
    group(command(0x4c,0x300),command(9,0xf000))]);const provider=new SecondRealityGusProvider(p);
  assert.throws(()=>provider.readFrame(),/Unknown audible/);assert.throws(()=>provider.saveState(),/Provider failed/);
});
