import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { createNormal486StmikGusProgram } from '../../js/audio/SecondRealityGusProgram.js';
import { StmikGusTiming, stmikGusBranchKey } from '../../js/audio/StmikGusTiming.js';
import { createNormal486StmikGusTiming, createTimedNormal486StmikGusProgram } from '../../js/audio/StmikGusTiming486.js';
import { STMIK_GUS_486_PROFILE as metadata, STMIK_GUS_486_PACKED as encoded } from '../../js/audio/StmikGusTiming486Profile.js';
import { decodeStmikGusTimingProfile, decodeStmikGusBase64, stmikGusSliceCount } from '../../js/audio/StmikGusTimingProfileCodec.js';
const root = new URL('../../', import.meta.url);
const pack = fs.readFileSync(new URL('data/MAIN/DATA/REALITY.FC', root));
const counters = JSON.parse(fs.readFileSync(new URL('tools/verify-gus/driver-timing-fixture.json', root)));
const records = await decodeStmikGusTimingProfile(encoded, metadata);
function* supported(program) { for (const group of program) if (['active', 'shutdown'].includes(group.kind)) yield group; }
const tuple = c => [c.voice, c.register, c.value, c.sourceIp];

test('runtime source paths match independent first-two instruction/I/O fixtures', () => {
  const groups = supported(createNormal486StmikGusProgram(pack)), model = new StmikGusTiming({ recordPaths: true });
  for (const expected of counters.cases) {
    const group = groups.next().value, before = structuredClone(group);
    const actual = model.run(group.logical, group.driverStateBefore);
    assert.deepEqual(group, before);
    assert.deepEqual(actual.commands.map(tuple), expected.writes.map(tuple));
    assert.equal(actual.instructions, expected.endpoint.instructions);
    assert.equal(actual.ioCycles, expected.endpoint.ioCycles);
    assert.equal(actual.totalCycles, expected.endpoint.cyclesAfterRemovingObservedSlices);
    for (const [i, c] of actual.commands.entries()) {
      assert.equal(c.instructionOffset, expected.writes[i].instructions);
      assert.equal(c.ioCycleOffset, expected.writes[i].ioCycles);
      assert.equal(c.entryWatchCycleOffset, expected.writes[i].cyclesAfterRemovingObservedSlices);
    }
    assert.equal(stmikGusBranchKey(actual.paths), records[group.tick].branchKey);
  }
});

test('strict write and inclusive endpoint boundaries handle equality and repeated slices', () => {
  const slices = [0, 3, 3, 8];
  for (const [offset, strict, inclusive] of [[0, 0, 1], [3, 1, 3], [8, 3, 4]]) {
    assert.equal(stmikGusSliceCount(slices, offset), strict);
    assert.equal(stmikGusSliceCount(slices, offset, true), inclusive);
  }
});

test('authenticated profile is immutable and safe with complete nonoverlapping counters', () => {
  assert.equal(records.length, 48802);
  assert.equal(records.reduce((sum, r) => sum + r.sliceOffsets.length, 0), 179871);
  assert.equal(new Set(records.map(r => r.branchKey)).size, 6253);
  assert.equal(Object.isFrozen(records), true);
  for (const [i, r] of records.entries()) {
    assert.ok(Object.isFrozen(r) && Object.isFrozen(r.sliceOffsets));
    assert.ok(Number.isSafeInteger(r.entryCpuCycle) && Number.isSafeInteger(r.endpointCpuCycle));
    if (i) assert.ok(r.entryCpuCycle > records[i - 1].endpointCpuCycle);
  }
});

test('changed profile hashes, scope, base64 and noncanonical varints fail', async () => {
  await assert.rejects(decodeStmikGusTimingProfile(encoded, { ...metadata, packedSha256: '0'.repeat(64) }), /SHA-256/);
  await assert.rejects(decodeStmikGusTimingProfile(encoded, { ...metadata, schemaVersion: 2 }), /Unsupported/);
  for (const [text, length] of [['AB==', 1], ['AAB=', 2], ['AA=A', 1], ['!!!!', 3], ['AAAA', 2]]) {
    assert.throws(() => decodeStmikGusBase64(text, length));
  }
  // Canonical dictionary count6253 (ED30), then overlong zero path length.
  const malformed = Uint8Array.from([83, 82, 71, 84, 1, 0xed, 0x30, 0x80, 0]);
  const local = { ...metadata, packedBytes: malformed.length,
    packedSha256: createHash('sha256').update(malformed).digest('hex') };
  await assert.rejects(decodeStmikGusTimingProfile(Buffer.from(malformed).toString('base64'), local), /Noncanonical/);
});

test('score and scope are authenticated before timed output', async () => {
  const wrong = Uint8Array.from(pack); wrong[1000] ^= 1;
  await assert.rejects(createNormal486StmikGusTiming(wrong), /REALITY.FC.*SHA-256/);
  for (const options of [{ program: 'start3' }, { pacing: 'ideal' }, { looping: true }, { delay: 0 }, null]) {
    await assert.rejects(createTimedNormal486StmikGusProgram(pack, options));
  }
  await assert.rejects(createNormal486StmikGusTiming('observed.json'));
});

test('rejected count/order/command/state changes do not advance the profile cursor', async () => {
  const timing = await createNormal486StmikGusTiming(pack), groups = supported(createNormal486StmikGusProgram(pack));
  const first = groups.next().value, second = groups.next().value;
  assert.throws(() => timing.finish(), /Incomplete/);
  assert.throws(() => timing.apply(second), /order/);
  const badCommand = structuredClone(first); badCommand.commands[0].value ^= 1;
  assert.throws(() => timing.apply(badCommand), /command drift/);
  const badState = structuredClone(first); badState.driverStateAfter.cursor ^= 1;
  assert.throws(() => timing.apply(badState), /driver-state drift/);
  assert.deepEqual(timing.getProgress(), { records: 0, writes: 0, complete: false });
  const output = timing.apply(first);
  assert.equal(output.timing.entryCpuCycle, 48108733);
  assert.equal(output.commands[0].cpuCycle, 48108805);
  assert.equal(output.timing.endpointCpuCycle, 48112441);
  assert.throws(() => timing.apply(first), /order/);
  timing.apply(second); assert.equal(timing.getProgress().records, 2);
});

test('equal-cost but different source branch paths cannot reuse timing', async () => {
  const program = supported(createNormal486StmikGusProgram(pack)), seen = new Map(), groups = [];
  let pair;
  for (let i = 0; i < 2000; i++) {
    groups.push(program.next().value);
    const r = records[i], cost = `${r.instructions}:${r.ioCycles}`;
    if (seen.has(cost) && records[seen.get(cost)].branchKey !== r.branchKey) { pair = [seen.get(cost), i]; break; }
    seen.set(cost, i);
  }
  assert.ok(pair, 'Score exercises equal-cost different paths');
  const timing = await createNormal486StmikGusTiming(pack);
  for (let i = 0; i < pair[0]; i++) timing.apply(groups[i]);
  const replacement = { ...groups[pair[1]], kind: groups[pair[0]].kind, song: groups[pair[0]].song, tick: groups[pair[0]].tick };
  const progress = timing.getProgress();
  assert.throws(() => timing.apply(replacement), /branch\/cost drift/);
  assert.deepEqual(timing.getProgress(), progress);
  timing.apply(groups[pair[0]]);
});

test('complete iterator times every active/shutdown call and leaves initialization explicitly untimed', async () => {
  const program = await createTimedNormal486StmikGusProgram(pack);
  let calls = 0, writes = 0, initialization = 0, unsupported = 0, lastEnd = 0;
  for (const group of program) {
    if (group.timing.supported) {
      calls++; writes += group.commands.length;
      assert.ok(group.timing.entryCpuCycle > lastEnd); lastEnd = group.timing.endpointCpuCycle;
      for (const c of group.commands) assert.ok(Number.isSafeInteger(c.cpuCycle)
        && c.cpuCycle >= group.timing.entryCpuCycle && c.cpuCycle < lastEnd);
    } else {
      unsupported++;
      assert.ok(!Object.hasOwn(group.timing, 'entryCpuCycle'));
      assert.ok(group.commands.every(c => !Object.hasOwn(c, 'cpuCycle')));
      if (group.kind === 'initialization') initialization += group.commands.length;
    }
  }
  assert.equal(calls, 48802); assert.equal(writes, 924290); assert.equal(initialization, 859); assert.equal(unsupported, 35);
  assert.deepEqual(program.next(), { done: true, value: undefined });
});
