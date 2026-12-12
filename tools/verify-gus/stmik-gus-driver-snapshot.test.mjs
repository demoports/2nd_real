// Internal command/state continuation checks; no captured data is a runtime input.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { StmikGusDriver } from '../../js/audio/StmikGusDriver.js';
import { IBXMReplay } from '../../js/audio/IBXM.js';
import { extractSecondRealityPack } from '../../js/audio/SecondRealitySoundtrack.js';
import { createSecondRealityModules, native486StmikInitialChannels } from '../../js/audio/SecondRealityReplay.js';
import { NATIVE_486_SONGS, native486SongSchedule } from '../../js/audio/SecondRealityNativeClock.js';

function records(changes = {}) {
  return Array.from({ length: 16 }, (_, slot) => ({
    dirty: false, resetPositionCache: false, physicalChannel: slot,
    mixedVolume: slot === 5 ? 1 : slot === 9 ? 63 : 32,
    commandPosition: 0, sampleEnd: 1000, sampleLoop: slot === 9 ? 0xffff : 0,
    speed: 123456 + slot * 512, sampleBase: 32 + slot * 64,
    ...changes[slot],
  }));
}
const active = extra => records(Object.fromEntries([0, 5, 9].map(slot => [slot, { dirty: true, ...extra }])));

function actions() {
  return [
    driver => driver.commit(records({ 0: { resetPositionCache: true } })),
    driver => driver.commit(active({ resetPositionCache: true })),
    driver => driver.commit(active()), // First allocation bypassed the cache store.
    driver => driver.commit(active()),
    driver => driver.commit(records({ 0: { dirty: true, mixedVolume: 0 }, 5: { dirty: true, mixedVolume: 63 }, 9: { dirty: true, mixedVolume: 1 } })),
    driver => driver.commit(records({ 0: { dirty: true, commandPosition: 0x1ffff } })),
    driver => driver.commit(records({ 0: { dirty: true, commandPosition: 1, sampleEnd: 0 } })),
    driver => driver.commit(records({ 0: { dirty: true, resetPositionCache: true } })),
    driver => driver.shutdown(),
    driver => driver.reset(),
    ...Array.from({ length: 19 }, () => driver => driver.commit(records({ 0: { dirty: true, resetPositionCache: true } }))),
    driver => driver.commit(records({ 0: { dirty: true, commandPosition: 1, sampleEnd: 0 } })),
    driver => driver.shutdown(),
    driver => driver.reset(),
    driver => driver.shutdown(),
  ];
}

test('restored commands and full state equal uninterrupted execution at every completed boundary', () => {
  const steps = actions(), prefix = new StmikGusDriver();
  for (let boundary = 0; boundary <= steps.length; boundary++) {
    const snapshot = prefix.saveState();
    const uninterrupted = new StmikGusDriver(), restored = new StmikGusDriver();
    for (const step of steps.slice(0, boundary)) step(uninterrupted);
    restored.restoreState(structuredClone(snapshot));
    assert.deepEqual(restored.getState(), uninterrupted.getState());
    for (const step of steps.slice(boundary)) {
      assert.deepEqual(step(restored), step(uninterrupted));
      assert.deepEqual(restored.getState(), uninterrupted.getState());
    }
    assert.deepEqual(restored.saveState(), uninterrupted.saveState());
    if (boundary < steps.length) steps[boundary](prefix);
  }
});

test('first-cache restart, quiet sentinel, cursor and all48 shutdown records survive restoration', () => {
  const driver = new StmikGusDriver();
  driver.commit(active({ resetPositionCache: true }));
  const checkpoint = driver.saveState(), restored = new StmikGusDriver();
  assert.deepEqual(checkpoint.channels.filter(c => c.hardwareVoice !== 255).map(c => c.cachedPosition), Array(3).fill(0xffffffff));
  restored.restoreState(checkpoint);
  assert.deepEqual(restored.commit(active()), driver.commit(active()));
  assert.equal(restored.getStatistics().deferredCacheRestarts, 3);
  const before = restored.getStatistics().emptyAllocations;
  assert.deepEqual(restored.shutdown(), driver.shutdown());
  assert.equal(restored.getStatistics().emptyAllocations - before, 45);
  assert.equal(restored.getState().busy.filter(Boolean).length, 3);
  const statistics = restored.getStatistics();
  restored.reset();
  assert.deepEqual(restored.getStatistics(), statistics, 'Source reset preserves audit counters');
  assert.deepEqual(restored.getChannels(), Array.from({ length: 16 }, () => ({ hardwareVoice: 255, rampMode: 255, cachedPosition: 0 })));
  const emptied = new StmikGusDriver();
  emptied.restoreState(restored.saveState());
  emptied.shutdown();
  assert.equal(emptied.getStatistics().emptyAllocations - statistics.emptyAllocations, 48);
  assert.equal(emptied.getState().cursor, 0);
});

test('existing getState shape is unchanged and checkpoint values never alias the driver', () => {
  const driver = new StmikGusDriver(); driver.commit(active({ resetPositionCache: true }));
  assert.deepEqual(Object.keys(driver.getState()).sort(), ['busy', 'channels', 'cursor', 'statistics']);
  const expected = driver.getState(), snapshot = driver.saveState();
  snapshot.busy.fill(false); snapshot.channels[0].hardwareVoice = 255;
  snapshot.statistics.allocations = 0; snapshot.pendingStarts[0] = 8;
  assert.deepEqual(driver.getState(), expected);
  const input = driver.saveState(), restored = new StmikGusDriver(); restored.restoreState(input);
  input.busy.fill(false); input.channels[0].cachedPosition = 12; input.statistics.emptyAllocations = 999;
  input.pendingStarts[0] = 0;
  assert.deepEqual(restored.getState(), expected);
  const output = restored.commit(records());
  assert.deepEqual(output.commands, [], 'The scheduler owns the earlier returned commands; restore must not replay them');
  assert.ok(restored.saveState().pendingStarts.every(value => value === null));
});

test('incomplete allocation-pressure calls cannot be checkpointed or continued', () => {
  const driver = new StmikGusDriver();
  driver.commit(records(Object.fromEntries(Array.from({ length: 16 }, (_, slot) => [slot, { dirty: true }]))));
  const complete = driver.saveState();
  assert.ok(complete.busy.every(Boolean));
  assert.throws(() => driver.shutdown(), /hardware-status polling/);
  // Shutdown has no deferred starts here, so readiness cannot be inferred just
  // by looking for a nonempty pending-start table.
  assert.throws(() => driver.saveState(), /incomplete/);
  assert.throws(() => driver.commit(records()), /Reset or restore/);
  driver.restoreState(complete);
  assert.deepEqual(driver.saveState(), complete);
  driver.reset();
  assert.doesNotThrow(() => driver.saveState());
});

test('invalid and unsupported checkpoints leave all live fields unchanged', () => {
  const driver = new StmikGusDriver(); driver.commit(active({ resetPositionCache: true }));
  const before = driver.saveState();
  const changes = [
    s => { s.version = 2; }, s => { delete s.version; }, s => { s.boundary = 'inCommit'; },
    s => { s.commands = []; }, s => { s.cursor = 16; }, s => { s.cursor = -1; },
    s => { s.pendingStarts[0] = 8; }, s => { s.pendingStarts.pop(); }, s => { delete s.pendingStarts[3]; },
    s => { s.busy[0] = 1; }, s => { delete s.busy[0]; }, s => { s.busy.pop(); },
    s => { s.busy[1] = false; }, s => { s.busy[0] = true; },
    s => { s.channels.pop(); }, s => { delete s.channels[2]; }, s => { s.channels[15] = null; },
    s => { s.channels[0].hardwareVoice = 16; },
    s => { s.channels[5].hardwareVoice = s.channels[0].hardwareVoice; },
    s => { s.channels[0].rampMode = 64; }, s => { s.channels[15].rampMode = 0; },
    s => { s.channels[0].cachedPosition = 2 ** 32; }, s => { s.channels[0].cachedPosition = 0.5; },
    s => { s.statistics.allocations = NaN; }, s => { s.statistics.emptyAllocations = -1; },
    s => { s.statistics.deferredCacheRestarts = Number.MAX_SAFE_INTEGER + 1; },
    s => { s.statistics.allocations = 2; }, s => { s.statistics.deferredCacheRestarts = 4; },
    s => { delete s.statistics.emptyAllocations; },
  ];
  for (const change of changes) {
    const invalid = structuredClone(before); change(invalid);
    assert.throws(() => driver.restoreState(invalid));
    assert.deepEqual(driver.saveState(), before);
  }
  for (const value of [null, [], 1]) assert.throws(() => driver.restoreState(value));
  assert.deepEqual(driver.saveState(), before);
});

test('counter capacity is checked before a call can lose integer precision or mutate state', () => {
  const driver = new StmikGusDriver(), nearLimit = driver.saveState();
  nearLimit.statistics.allocations = Number.MAX_SAFE_INTEGER - 15;
  driver.restoreState(nearLimit);
  assert.throws(() => driver.commit(active()), /exact-integer capacity/);
  assert.deepEqual(driver.saveState(), nearLimit);
  const nearShutdown = new StmikGusDriver().saveState();
  nearShutdown.statistics.emptyAllocations = Number.MAX_SAFE_INTEGER - 47;
  driver.restoreState(nearShutdown);
  assert.throws(() => driver.shutdown(), /exact-integer capacity/);
  assert.deepEqual(driver.saveState(), nearShutdown);
});

test('all generated native-route ticks retain exact driver continuations after every restore', () => {
  const modules = createSecondRealityModules(extractSecondRealityPack(
    fs.readFileSync(new URL('../../data/MAIN/DATA/REALITY.FC', import.meta.url))));
  const cache = new Map(), uninterrupted = new StmikGusDriver(), resumed = new StmikGusDriver();
  let ticks = 0, writes = 0, restores = 0;
  for (const [index, song] of NATIVE_486_SONGS.entries()) {
    const module = modules[song.moduleIndex], schedule = native486SongSchedule(index);
    const replay = new IBXMReplay(module, 44100, {
      stmikCompatibility: true, ...schedule, stmikGusSamples: module.stmikGusSamples,
      stmikInitialChannels: native486StmikInitialChannels(modules, index, cache),
    });
    replay.setSequencePos(song.startOrder); uninterrupted.reset(); resumed.reset();
    for (let tick = 0; tick < song.tickCount; tick++) {
      const inputs = replay.getStmikDriverInputs();
      const expected = uninterrupted.commit(inputs), actual = resumed.commit(inputs);
      assert.deepEqual(actual, expected, `${index}:${tick}`);
      assert.deepEqual(resumed.getState(), uninterrupted.getState());
      resumed.restoreState(structuredClone(uninterrupted.saveState()));
      ticks++; restores++; writes += expected.commands.length;
      if (tick + 1 < song.tickCount) replay.advanceStmikTick();
    }
    const expected = uninterrupted.shutdown(), actual = resumed.shutdown();
    assert.deepEqual(actual, expected); writes += expected.commands.length;
    resumed.restoreState(uninterrupted.saveState()); restores++;
  }
  assert.equal(ticks, 48799); assert.equal(writes, 924290); assert.equal(restores, 48802);
});
