import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import test from 'node:test';
import { stmikGusInitializationTiming } from '../../js/audio/StmikGusInitializationTiming.js';
import { createNormal486StmikInitializationTiming, decodeStmikGusInitializationTimingProfile } from '../../js/audio/StmikGusInitializationTiming486.js';
import { STMIK_GUS_INIT_486_PROFILE as metadata, STMIK_GUS_INIT_486_PACKED as packed } from '../../js/audio/StmikGusInitializationTiming486Profile.js';
import { stmikInitializationTiming } from './stmik-initialization-timing.mjs';
import { normalStmikGusInitializationRoute } from './stmik-initialization-route.mjs';

const pack = fs.readFileSync(new URL('../../data/MAIN/DATA/REALITY.FC', import.meta.url));
const fixture = JSON.parse(fs.readFileSync(new URL('../../verification/fixtures/music-gus-initialization-timing.json', import.meta.url)));
const report = JSON.parse(fs.readFileSync(new URL('../../verification/native-stmik-gus-initialization-timing.json', import.meta.url)));
const groups = () => normalStmikGusInitializationRoute().map((group, initializationIndex) => ({ ...group, initializationIndex, kind: 'initialization' }));

test('browser source traversal matches the independently audited instruction paths', () => {
  for (const routine of new Set(groups().map(group => group.routine))) {
    assert.deepEqual(stmikGusInitializationTiming(routine), stmikInitializationTiming(routine));
  }
  assert.throws(() => stmikGusInitializationTiming('unknown'), RangeError);
});

test('all 859 runtime initialization times and tuples match independent observations', async () => {
  const timing = await createNormal486StmikInitializationTiming(pack);
  let writes = 0;
  for (const [index, group] of groups().entries()) {
    const result = timing.apply(group), observed = fixture.groups[index];
    assert.equal(result.timing.supported, true);
    assert.equal(result.timing.anchorKind, 'first-data-write');
    assert.equal('entryCpuCycle' in result.timing, false);
    for (const [writeIndex, command] of result.commands.entries()) {
      const reference = observed.writes[writeIndex];
      for (const key of ['voice', 'register', 'value', 'sourceIp']) assert.equal(command[key], reference[key]);
      assert.equal(command.cpuCycle, report.groups[index].firstWriteCpuCycle + reference.cycles);
      assert.equal(command.instructionOffset, reference.instructions);
      assert.equal(command.ioCycleOffset, reference.ioCycles);
      assert.equal(command.precedingCpuSlices, reference.sliceIdDelta);
      writes++;
    }
  }
  assert.equal(writes, 859);
  assert.deepEqual(timing.finish(), { records: 21, writes: 859, complete: true });
  assert.deepEqual(timing.getProgress(), timing.finish());
  assert.throws(() => timing.apply(groups()[0]), /order\/count/);
});

test('score, options and timing profile authenticate before use', async () => {
  const changed = Uint8Array.from(pack); changed[17] ^= 1;
  await assert.rejects(createNormal486StmikInitializationTiming(changed), /SHA-256/);
  for (const options of [null, [], 'normal', { unknown: true }]) {
    await assert.rejects(createNormal486StmikInitializationTiming(pack, options), TypeError);
  }
  for (const options of [{ program: 'start3' }, { pacing: 'fast' }, { looping: true }]) {
    await assert.rejects(createNormal486StmikInitializationTiming(pack, options), RangeError);
  }
  await assert.rejects(createNormal486StmikInitializationTiming('bytes'), TypeError);
  await assert.rejects(decodeStmikGusInitializationTimingProfile(packed + ' ', metadata), /SHA-256/);
  await assert.rejects(decodeStmikGusInitializationTimingProfile(packed, { ...metadata, historicalTableSha256: '0'.repeat(64) }), /fingerprint/);
  await assert.rejects(decodeStmikGusInitializationTimingProfile(packed, { ...metadata, anchorKind: 'entry' }), /Unsupported/);
});

test('structural checks reject rehashed malformed calibration instead of accepting extra timing inputs', async () => {
  async function corrupt(edit) {
    const records = JSON.parse(packed); edit(records);
    const encoded = JSON.stringify(records), bytes = Buffer.from(encoded);
    await assert.rejects(decodeStmikGusInitializationTimingProfile(encoded, { ...metadata,
      packedBytes: bytes.length, packedSha256: createHash('sha256').update(bytes).digest('hex') }));
  }
  await corrupt(records => records.pop());
  await corrupt(records => { records[0].routine = 'reset'; });
  await corrupt(records => { records[0].capturedWriteTimes = [1, 2]; });
  await corrupt(records => { records[1].firstWriteCpuCycle = records[0].firstWriteCpuCycle; });
  await corrupt(records => { records[2].sliceInstructionOffsets[0] = -1; });
  await corrupt(records => { records[2].sliceInstructionOffsets[0] = 0.5; });
  await corrupt(records => { records[2].sliceInstructionOffsets = [2, 1]; });
  await corrupt(records => { records[2].sliceInstructionOffsets = [99999]; });
  await corrupt(records => { records[2].sliceInstructionOffsets.pop(); });
  const records = await decodeStmikGusInitializationTimingProfile(packed, metadata);
  assert.ok(Object.isFrozen(records) && Object.isFrozen(records[2]) && Object.isFrozen(records[2].sliceInstructionOffsets));
});

test('rejected groups leave the cursor unchanged and returned writes are detached', async () => {
  const timing = await createNormal486StmikInitializationTiming(pack), route = groups();
  const start = timing.getProgress();
  for (const bad of [route[1], { ...route[0], routine: 'reset' },
    { ...route[0], commands: route[0].commands.slice(1) },
    { ...route[0], commands: route[0].commands.map((command, index) => index ? command : { ...command, value: 1 }) }]) {
    assert.throws(() => timing.apply(bad));
    assert.deepEqual(timing.getProgress(), start);
  }
  assert.throws(() => timing.finish(), /Incomplete/);
  const first = timing.apply(route[0]); first.commands[0].cpuCycle = -1; first.commands[0].value = 0xffff;
  assert.equal(timing.apply(route[1]).commands[0].value, 0);
  assert.equal(route[0].commands[0].value, 0);
  assert.equal('cpuCycle' in route[0].commands[0], false);
});

test('non-initialization groups and their existing timing are preserved', async () => {
  const timing = await createNormal486StmikInitializationTiming(pack);
  for (const kind of ['active', 'shutdown', 'ram-upload', 'lifecycle']) {
    const group = { kind, commands: [], timing: { supported: true, source: 'other attacher' } };
    assert.equal(timing.apply(group), group);
  }
  assert.throws(() => timing.apply({ kind: 'unknown', commands: [] }), RangeError);
  assert.deepEqual(timing.getProgress(), { records: 0, writes: 0, complete: false });
});

test('authentication snapshots caller-owned pack bytes before yielding', async () => {
  const mutable = Uint8Array.from(pack), promise = createNormal486StmikInitializationTiming(mutable);
  mutable.fill(0);
  const timing = await promise;
  assert.equal(timing.apply(groups()[0]).commands[0].cpuCycle, report.groups[0].firstWriteCpuCycle);
});
