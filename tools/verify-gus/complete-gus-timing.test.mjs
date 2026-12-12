import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { createNormal486StmikGusProgram } from '../../js/audio/SecondRealityGusProgram.js';
import { createCompleteNormal486StmikGusProgram, createCompleteNormal486StmikGusTiming } from '../../js/audio/SecondRealityTimedGusProgram.js';
const pack = fs.readFileSync(new URL('../../data/MAIN/DATA/REALITY.FC', import.meta.url));

test('both profiles authenticate the fixed score and scope before output', async () => {
  const changed = Uint8Array.from(pack); changed[2000] ^= 1;
  await assert.rejects(createCompleteNormal486StmikGusProgram(changed), /SHA-256/);
  await assert.rejects(createCompleteNormal486StmikGusTiming(pack, { program: 'start3' }));
  await assert.rejects(createCompleteNormal486StmikGusProgram(pack, { looping: true }));
  await assert.rejects(createCompleteNormal486StmikGusProgram(null));
});

test('missing, duplicated, skipped or changed prefix groups fail without consuming state', async () => {
  const timing = await createCompleteNormal486StmikGusTiming(pack);
  const source = createNormal486StmikGusProgram(pack);
  const first = source.next().value, second = source.next().value;
  assert.throws(() => timing.finish(), /Incomplete/);
  assert.throws(() => timing.apply(second), /order/);
  const invalid = structuredClone(first); invalid.commands[0].value ^= 1;
  assert.throws(() => timing.apply(invalid), /command drift/);
  assert.deepEqual(timing.getProgress(), { groups: 0, writes: 0, timedGroups: 0, complete: false });
  const output = timing.apply(first);
  assert.equal(output.timing.anchorKind, 'first-data-write');
  assert.equal(output.commands[0].cpuCycle, output.timing.firstWriteCpuCycle);
  assert.equal(output.commands.at(-1).cpuCycle, output.timing.lastWriteCpuCycle);
  assert.ok(!Object.hasOwn(output.timing, 'endpointCpuCycle'));
  assert.throws(() => timing.apply(first), /order/);
  timing.apply(second);
});

test('full source route enforces every loading/lifecycle boundary and requires final completion', async () => {
  const timing = await createCompleteNormal486StmikGusTiming(pack);
  const source = createNormal486StmikGusProgram(pack);
  let writes = 0, groups = 0, untimed = 0, lastWrite = -1, finalGroup;
  for (const group of source) {
    if (group.kind === 'lifecycle' && group.label === 'complete') { finalGroup = group; break; }
    if (['lifecycle', 'ram-upload'].includes(group.kind)) {
      const before = timing.getProgress();
      assert.throws(() => timing.apply({ ...group, song: group.song + 1 }), /order/);
      assert.throws(() => timing.apply({ ...group, commands: [{ value: 0 }] }), /cannot contain/);
      if (group.kind === 'ram-upload') {
        assert.throws(() => timing.apply({ ...group, clearsOtherRam: true }), /upload semantics/);
      }
      if (group.label === 'sample-allocator-reset') {
        assert.throws(() => timing.apply({ ...group, clearsRam: true }), /allocator reset/);
      }
      assert.deepEqual(timing.getProgress(), before);
    }
    const output = timing.apply(group); groups++;
    if (!output.timing.supported) {
      untimed++; assert.equal(output.commands.length, 0);
      assert.ok(!Object.hasOwn(output.timing, 'entryCpuCycle'));
      if (group.kind === 'ram-upload') assert.equal(output.uploadTiming, 'aggregate-per-module');
    }
    for (const command of output.commands) {
      assert.equal(output.timing.supported, true);
      assert.ok(Number.isSafeInteger(command.cpuCycle) && command.cpuCycle > lastWrite);
      lastWrite = command.cpuCycle; writes++;
    }
  }
  assert.ok(finalGroup);
  assert.equal(groups, 48836); assert.equal(writes, 925149); assert.equal(untimed, 13);
  assert.throws(() => timing.finish(), /Incomplete/);
  assert.equal(timing.getProgress().complete, false);
  timing.apply(finalGroup);
  assert.deepEqual(timing.finish(), { groups: 48837, writes: 925149, timedGroups: 48823, complete: true });
  assert.throws(() => timing.apply(finalGroup), /count/);
});

test('complete factory copies source bytes and yields all timed register groups', async () => {
  const bytes = Uint8Array.from(pack), pending = createCompleteNormal486StmikGusProgram(bytes);
  bytes.fill(0);
  const program = await pending;
  let groups = 0, timedGroups = 0, writes = 0, untimedGroups = 0;
  for (const group of program) {
    groups++; writes += group.commands.length;
    if (group.timing.supported) timedGroups++;
    else { untimedGroups++; assert.equal(group.commands.length, 0); }
  }
  assert.deepEqual({ groups, timedGroups, writes, untimedGroups },
    { groups: 48837, timedGroups: 48823, writes: 925149, untimedGroups: 14 });
  assert.deepEqual(program.next(), { value: undefined, done: true });
});
