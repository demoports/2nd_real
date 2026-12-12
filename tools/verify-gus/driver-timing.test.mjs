import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { StmikDriverTiming } from './stmik-driver-timing.mjs';
import { StmikGusDriver } from '../../js/audio/StmikGusDriver.js';
const original = JSON.parse(fs.readFileSync(new URL('../../verification/fixtures/music-gus-driver.json', import.meta.url)));
const counters = JSON.parse(fs.readFileSync(new URL('./driver-timing-fixture.json', import.meta.url)));
const tuple = c => [c.voice,c.register,c.value,c.sourceIp];
function logical(tick) {
  return tick.logicalInputs.map((r,i) => ({ dirty: Boolean(r.channelUsed&128),
    resetPositionCache: tick.cacheResetCommands.includes(i), physicalChannel:r.physicalChannel,
    mixedVolume:r.mixedVolume,commandPosition:r.commandPosition,sampleEnd:r.sampleEnd,
    sampleLoop:r.sampleLoop,sampleBase:r.sampleBase&65535,speed:r.speed }));
}
const empty = () => Array.from({length:16},(_,physicalChannel)=>({physicalChannel,dirty:false,
  resetPositionCache:false,mixedVolume:0,commandPosition:0,sampleEnd:0,sampleLoop:0,sampleBase:0,speed:0}));

test('first two source paths match independent instruction and I/O counters at every write', () => {
  const driver=new StmikGusDriver(), model=new StmikDriverTiming();
  for(const [index,tick] of original.ticks.entries()){
    const input=logical(tick), state=driver.getState(), before=structuredClone({input,state});
    const actual=model.run(input,state), observed=counters.cases[index];
    assert.deepEqual({input,state},before,'Timing inspection must not mutate the provider');
    assert.deepEqual(actual.commands.map(tuple),tick.expectedWrites);
    assert.deepEqual(actual.commands.map(tuple),driver.commit(input).commands.map(tuple));
    assert.equal(actual.instructions,observed.endpoint.instructions);
    assert.equal(actual.ioCycles,observed.endpoint.ioCycles);
    assert.equal(actual.totalCycles,observed.endpoint.cyclesAfterRemovingObservedSlices);
    for(const [i,write] of actual.commands.entries()){
      const expected=observed.writes[i];
      assert.deepEqual(tuple(write),tuple(expected));
      assert.equal(write.instructionOffset,expected.instructions);
      assert.equal(write.ioCycleOffset,expected.ioCycles);
      assert.equal(write.entryWatchCycleOffset,expected.cyclesAfterRemovingObservedSlices);
    }
  }
});

test('an empty active dispatch still scans 48 records and 32 deferred slots', () => {
  const model=new StmikDriverTiming({recordPaths:true});
  const result=model.run(empty(),new StmikGusDriver().getState());
  assert.equal(result.commands.length,0);
  assert.equal(result.paths.filter(([start])=>start===0x578b).length,48);
  assert.equal(result.paths.filter(([start])=>start>=0x6826&&start<=0x6f6a&&(start-0x6826)%60===0).length,32);
  // 4 setup + 48*4 scan + 1 call + 5 wrapper + 4 far dispatch +
  // 2 SI test + 3 index OUT + 32*4 deferred checks + 3 returns.
  assert.equal(result.instructions,342);
  assert.equal(result.outputs,1); assert.equal(result.inputs,0);
  assert.equal(result.ioCycles,9); assert.equal(result.totalCycles,351);
});

test('source fixed paths preserve dummy reads and byte-versus-word I/O costs', () => {
  const result=new StmikDriverTiming().run(logical(original.ticks[0]),new StmikGusDriver().getState());
  const firstVoice=result.commands.filter(c=>c.voice===1);
  const byIp=new Map(firstVoice.map(c=>[c.sourceIp,c]));
  for(const [a,b,cycles,instructions,io] of [[0x7037,0x7048,20,6,14],[0x7048,0x7060,117,16,101],[0x711a,0x712a,20,6,14]]){
    assert.equal(byIp.get(b).cycleOffset-byIp.get(a).cycleOffset,cycles);
    assert.equal(byIp.get(b).instructionOffset-byIp.get(a).instructionOffset,instructions);
    assert.equal(byIp.get(b).ioCycleOffset-byIp.get(a).ioCycleOffset,io);
  }
});

test('allocation pressure rejects unsupported hardware reads rather than inventing latency', () => {
  const records=empty();records[0].dirty=true;records[0].sampleEnd=100;
  const state=new StmikGusDriver().getState();state.busy.fill(true);
  assert.throws(()=>new StmikDriverTiming().run(records,state),/allocation-pressure hardware-status poll/);
});
