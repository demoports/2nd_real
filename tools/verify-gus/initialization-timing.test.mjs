import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import test from 'node:test';
import { normalStmikGusInitializationTimings, stmikInitializationTiming } from './stmik-initialization-timing.mjs';

const fixture = JSON.parse(fs.readFileSync(new URL('../../verification/fixtures/music-gus-initialization-timing.json', import.meta.url)));

test('initialization timing fixture is bound to the complete independently controlled trace and source tools', () => {
  assert.equal(fixture.schemaVersion, 1);
  assert.equal(fixture.traceSha256, 'bec18b0ff0df8bcf713154a6226dd389abb1298d83e3cdb4d9d3fad58d03e26a');
  for (const [name, expected] of Object.entries(fixture.sourceToolsSha256)) {
    const data = fs.readFileSync(new URL(name, import.meta.url));
    assert.equal(createHash('sha256').update(data).digest('hex'), expected, name);
  }
  const comparator = fs.readFileSync(new URL('./compare-initialization-timing.py', import.meta.url));
  assert.equal(createHash('sha256').update(comparator).digest('hex'), fixture.comparatorSha256);
  const valuesGenerator = fs.readFileSync(new URL('../../js/audio/StmikGusInitialization.js', import.meta.url));
  assert.equal(createHash('sha256').update(valuesGenerator).digest('hex'), fixture.productionInitializationSha256);
  assert.equal(fixture.groups.length, 21);
  assert.equal(fixture.groups.reduce((sum, group) => sum + group.writes.length, 0), 859);
});

test('all initialization writes match independent instruction, I/O and slice-accounted cycle targets', () => {
  const generated = normalStmikGusInitializationTimings();
  assert.equal(generated.length, fixture.groups.length);
  let writes = 0, slices = 0;
  for (const [groupIndex, expected] of fixture.groups.entries()) {
    const actual = generated[groupIndex];
    assert.equal(actual.routine, expected.routine);
    assert.equal(actual.commands.length, expected.writes.length);
    assert.deepEqual(expected.interrupts, [], 'No unaccounted interrupt interval may pass');
    slices += expected.sliceInstructionOffsets.length;
    for (const [index, command] of actual.commands.entries()) {
      const reference = expected.writes[index];
      const label = `${groupIndex}:${actual.routine}:${index}`;
      for (const key of ['voice', 'register', 'value', 'sourceIp']) assert.equal(command[key], reference[key], `${label}:${key}`);
      assert.equal(command.instructionOffset, reference.instructions, `${label}:instructions`);
      assert.equal(command.ioCycleOffset, reference.ioCycles, `${label}:ioCycles`);
      const sliceCount = expected.sliceInstructionOffsets.filter(offset => offset < command.instructionOffset).length;
      assert.equal(sliceCount, reference.sliceIdDelta, `${label}:slice completeness`);
      assert.equal(command.firstWriteRelativeCycles + sliceCount, reference.cycles, `${label}:cycles`);
      assert.equal(command.firstWriteRelativeCycles, command.instructionOffset + command.ioCycleOffset);
      writes++;
    }
  }
  assert.equal(writes, 859);
  assert.equal(slices, 71);
});

test('first-write anchoring does not invent a routine-entry time', () => {
  for (const group of normalStmikGusInitializationTimings()) {
    assert.equal(group.anchorKind, 'first-data-write');
    assert.equal(group.commands[0].instructionOffset, 0);
    assert.equal(group.commands[0].ioCycleOffset, 0);
    assert.equal(group.commands[0].firstWriteRelativeCycles, 0);
    assert.equal('entryCpuCycle' in group, false);
    assert.equal('firstWriteCpuCycle' in group, false, 'Source generator contains no calibration');
  }
});

test('pan midpoint branch and the complete 48-record cold scan are retained', () => {
  const pan = stmikInitializationTiming('pan').commands;
  const cycles = pan.slice(1).map((command, index) => command.firstWriteRelativeCycles - pan[index].firstWriteRelativeCycles);
  assert.equal(cycles[7], cycles[6] + 1, 'The BL=BH source instruction runs only at voice8');
  assert.deepEqual(cycles.filter((_, index) => index !== 7), Array(14).fill(cycles[0]));
  const cold = stmikInitializationTiming('coldLogicalClear').commands;
  assert.equal(cold.length, 48);
  assert.ok(cold.every(command => command.sourceIp === 0x71c0));
  assert.equal(cold.at(-1).instructionOffset, 2397);
  assert.equal(cold.at(-1).ioCycleOffset, 1081);
  assert.equal(cold.at(-1).firstWriteRelativeCycles, 3478);
});

test('generated paths reject unknown routines and do not share mutable output state', () => {
  assert.throws(() => stmikInitializationTiming('unknown'), RangeError);
  const first = stmikInitializationTiming('probe');
  first.commands[1].firstWriteRelativeCycles = -1;
  assert.equal(stmikInitializationTiming('probe').commands[1].firstWriteRelativeCycles, 242);
});
