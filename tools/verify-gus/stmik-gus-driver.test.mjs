import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { StmikGusDriver, STMIK_GUS_VOLUME_TABLE } from '../../js/audio/StmikGusDriver.js';

const fixture = JSON.parse(fs.readFileSync(new URL('../../verification/fixtures/music-gus-driver.json', import.meta.url)));
const tuples = commands => commands.map(c => [c.voice, c.register, c.value, c.sourceIp]);
const inputs = () => Array.from({ length: 16 }, (_, slot) => ({
  dirty: false, resetPositionCache: false, physicalChannel: slot, mixedVolume: 2,
  commandPosition: 0, sampleEnd: 1000, sampleLoop: 0, speed: 123456, sampleBase: 32,
}));

test('volume table binds all 130 source bytes, including the quiet sentinel', () => {
  assert.deepEqual(STMIK_GUS_VOLUME_TABLE, fixture.sourceVolumeTable);
  const bytes = Buffer.alloc(130);
  STMIK_GUS_VOLUME_TABLE.forEach((value, i) => bytes.writeUInt16LE(value, i * 2));
  assert.equal(createHash('sha256').update(bytes).digest('hex'),
    '4fcb5c391b718b2ffd4ac659a9a81b4f72d28da1a05b1e04e10b9210a036c2e4');
  assert.equal(STMIK_GUS_VOLUME_TABLE[64], 256);
  assert.ok(STMIK_GUS_VOLUME_TABLE[0] > STMIK_GUS_VOLUME_TABLE[64]);
});

test('independent first-two-tick fixture reproduces all 159 writes and carried state', () => {
  const driver = new StmikGusDriver();
  let count = 0;
  for (const tick of fixture.ticks) {
    const resets = new Set(tick.cacheResetCommands);
    const logical = tick.logicalInputs.map((r, slot) => ({
      dirty: Boolean(r.channelUsed & 128), resetPositionCache: resets.has(slot),
      physicalChannel: r.physicalChannel, mixedVolume: r.mixedVolume,
      commandPosition: r.commandPosition, sampleEnd: r.sampleEnd,
      sampleLoop: r.sampleLoop, speed: r.speed, sampleBase: r.sampleBase,
    }));
    const result = driver.commit(logical);
    assert.deepEqual(tuples(result.commands), tick.expectedWrites);
    assert.deepEqual(result.channels, tick.expectedDriverState);
    count += result.commands.length;
  }
  assert.equal(count, 159);
  assert.equal(driver.getStatistics().deferredCacheRestarts, 3);
});

test('dirty and reset-cache intent are separate; first allocation keeps the sentinel', () => {
  const driver = new StmikGusDriver(), logical = inputs();
  logical[0].resetPositionCache = true;
  assert.deepEqual(driver.commit(logical).commands, []);
  assert.equal(driver.getChannels()[0].cachedPosition, 0xffffffff);
  logical[0].dirty = true;
  logical[0].resetPositionCache = false;
  driver.commit(logical);
  assert.equal(driver.getChannels()[0].hardwareVoice, 1);
  assert.equal(driver.getChannels()[0].cachedPosition, 0xffffffff);
  driver.commit(logical); // No note reset; source intentionally reallocates.
  assert.equal(driver.getChannels()[0].hardwareVoice, 2);
  assert.equal(driver.getChannels()[0].cachedPosition, 0);
  assert.equal(driver.getStatistics().deferredCacheRestarts, 1);
  const third = driver.commit(logical).commands;
  assert.deepEqual(tuples(third), [[2, 1, 123456 >>> 6, 0x71c0]]);
});

test('deferred starts preserve duplicate writes and ascending hardware voice order across wrap', () => {
  const driver = new StmikGusDriver(), logical = inputs();
  logical[0].dirty = logical[0].resetPositionCache = true;
  for (let i = 0; i < 14; i++) driver.commit(logical);
  logical[1].dirty = logical[1].resetPositionCache = true;
  logical[1].sampleLoop = 0xffff;
  const result = driver.commit(logical);
  assert.equal(result.channels[0].hardwareVoice, 15);
  assert.equal(result.channels[1].hardwareVoice, 0);
  assert.deepEqual(tuples(result.commands.slice(-4)), [
    [0, 0, 0, 0x684a], [0, 0, 0, 0x6861],
    [15, 0, 8 << 8, 0x684a + 60 * 15], [15, 0, 8 << 8, 0x6861 + 60 * 15],
  ]);
  for (const voice of [0, 15]) {
    const zeros = result.commands.filter(c => c.voice === voice && c.register === 9 && c.value === 0);
    assert.deepEqual(zeros.map(c => c.sourceIp), [0x7048, 0x7060]);
    const positions = result.commands.filter(c => c.voice === voice && c.register === 10);
    assert.equal(positions.length, 2);
    assert.equal(positions[0].value, positions[1].value);
  }
});

test('global RAM addresses preserve oversized Oxx starts and source integer masks', () => {
  const driver = new StmikGusDriver(), logical = inputs();
  Object.assign(logical[0], { dirty: true, resetPositionCache: true,
    sampleBase: 0x12340020, commandPosition: 61440, sampleEnd: 59466,
    sampleLoop: 123, speed: 0xffffffff });
  const commands = driver.commit(logical).commands;
  const read = reg => commands.find(c => c.register === reg).value;
  const base = BigInt(0x20) << 14n;
  const position = (base + (61440n << 9n)) & 0xffffffffn;
  const end = (base + (59466n << 9n)) & 0xffffffffn;
  assert.ok(position > end);
  assert.equal(read(10), Number(position >> 16n));
  assert.equal(read(11), Number(position & 0xffffn));
  assert.equal(read(4), Number(end >> 16n));
  assert.equal(read(5), Number(end & 0xffffn));
  assert.equal(read(1), 0xffff);
  assert.equal(driver.getChannels()[0].cachedPosition, 0xffffffff);
  const wide = inputs();
  Object.assign(wide[0], { dirty: true, commandPosition: 0xffffffff,
    sampleEnd: 0xffffffff, sampleLoop: 0x1234ffff });
  const result = new StmikGusDriver().commit(wide).commands;
  const loopHigh = result.find(c => c.register === 2).value;
  const loopLow = result.find(c => c.register === 3).value;
  assert.equal((loopHigh * 65536 + loopLow), Number(base)); // Low-word FFFF sentinel.
  assert.deepEqual(result.slice(-2).map(c => c.value), [0, 0]);
});

test('empty allocation still advances cursor but emits no register writes', () => {
  const driver = new StmikGusDriver(), logical = inputs();
  Object.assign(logical[0], { dirty: true, sampleEnd: 0x10000 }); // Source tests low word.
  assert.deepEqual(driver.commit(logical).commands, []);
  assert.equal(driver.getState().cursor, 1);
  assert.equal(driver.getChannels()[0].hardwareVoice, 255);
  assert.equal(driver.getStatistics().emptyAllocations, 1);
});

test('shutdown traverses all 48 slots, including empty allocations that skip busy voices', () => {
  const driver = new StmikGusDriver(), logical = inputs();
  logical[0].dirty = logical[0].resetPositionCache = true;
  driver.commit(logical);
  const result = driver.shutdown();
  assert.equal(result.channels[0].hardwareVoice, 1);
  assert.equal(result.channels[0].cachedPosition, 0);
  assert.equal(result.channels[0].rampMode, 0);
  assert.deepEqual(tuples(result.commands)[0], [1, 1, 0, 0x71c0]);
  // 47 allocations cycle through the 15 free voices [2..15,0], ending at3.
  assert.equal(driver.getState().cursor, 3);
  assert.equal(driver.getStatistics().emptyAllocations, 47);
  assert.deepEqual(driver.getState().busy, Array.from({ length: 16 }, (_, i) => i === 1));
  driver.reset();
  assert.equal(driver.getState().cursor, 0);
  assert.ok(driver.getState().busy.every(value => value === false));
  assert.ok(driver.getChannels().every(c => c.hardwareVoice === 255 && c.rampMode === 255 && c.cachedPosition === 0));
});

test('allocation-pressure branch fails explicitly instead of fabricating hardware status', () => {
  const logical = inputs();
  for (const channel of logical) channel.dirty = true;
  const driver = new StmikGusDriver();
  driver.commit(logical);
  assert.ok(driver.getState().busy.every(Boolean));
  assert.throws(() => driver.shutdown(), /hardware-status polling/);
  driver.reset();
  assert.equal(driver.getState().cursor, 0);
});

test('invalid logical inputs and hardware-state injection fail before commit mutation', () => {
  const driver = new StmikGusDriver(), logical = inputs();
  logical[0].dirty = true;
  const initial = driver.getState();
  for (const patch of [{ dirty: 1 }, { resetPositionCache: undefined }, { speed: -1 },
    { mixedVolume: 64 }, { physicalChannel: 16 }, { sampleBase: 2 ** 32 }, { hardwareVoice: 4 },
    { rampMode: 0 }, { cachedPosition: 0 }]) {
    const bad = inputs(); bad[0].dirty = true; Object.assign(bad[15], patch);
    assert.throws(() => driver.commit(bad));
    assert.deepEqual(driver.getState(), initial);
  }
  const sparse = inputs(); delete sparse[10]; sparse[0].dirty = true;
  assert.throws(() => driver.commit(sparse));
  assert.deepEqual(driver.getState(), initial);
  const detached = driver.getState();
  detached.busy[0] = true; detached.channels[0].hardwareVoice = 3;
  assert.deepEqual(driver.getState(), initial);
  const original = structuredClone(logical);
  driver.commit(logical);
  assert.deepEqual(logical, original);
});
