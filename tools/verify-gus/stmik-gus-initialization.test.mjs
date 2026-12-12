import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import {
  stmikGusProbeWrites, stmikGusHardwareInitializeWrites, stmikGusClearVoiceWrites,
  stmikGusPanWrites, stmikGusColdLogicalClearWrites, stmikGusResetWrites,
} from '../../js/audio/StmikGusInitialization.js';
import { normalStmikGusInitializationRoute } from './stmik-initialization-route.mjs';
import { GravisUltrasound } from '../../js/audio/GravisUltrasound.js';

const fixture = JSON.parse(fs.readFileSync(new URL('../../verification/fixtures/music-gus-initialization.json', import.meta.url)));
const tuples = commands => commands.map(c => [c.voice, c.register, c.value, c.sourceIp]);

test('normal loader route reproduces all 859 independent original initialization writes', () => {
  const route = normalStmikGusInitializationRoute();
  assert.equal(route.length, 21);
  assert.equal(fixture.groups.length, route.length);
  let count = 0;
  for (let index = 0; index < route.length; index++) {
    assert.equal(route[index].routine, fixture.groups[index].routine);
    assert.deepEqual(tuples(route[index].commands), fixture.groups[index].expectedWrites,
      route[index].caller);
    count += route[index].commands.length;
  }
  assert.equal(count, 859);
});

test('hardware initialization stops all 32 engines; voice clearing separately resets the first 16 volumes', () => {
  const gus = new GravisUltrasound({ activeVoices: 32 });
  for (let voice = 0; voice < 32; voice++) {
    gus.writeRegister(0, 8 << 8, voice);
    gus.writeRegister(13, 0, voice);
    gus.writeRegister(9, 0x8000, voice);
  }
  for (const c of stmikGusHardwareInitializeWrites(15)) gus.writeRegister(c.register, c.value, c.voice);
  assert.equal(gus.activeVoices, 16);
  for (let voice = 0; voice < 32; voice++) {
    assert.equal(gus.getVoiceState(voice).control, 3);
    assert.equal(gus.getVoiceState(voice).rampControl, 3);
    assert.equal(gus.getVoiceState(voice).volume, 0x800);
  }
  for (const c of stmikGusClearVoiceWrites()) gus.writeRegister(c.register, c.value, c.voice);
  for (let voice = 0; voice < 32; voice++) assert.equal(gus.getVoiceState(voice).volume, voice < 16 ? 0 : 0x800);
});

test('cold logical clear repeats the real voice-zero command for all 48 source records', () => {
  assert.equal(fixture.initialChannelFields.length, 48);
  for (const record of fixture.initialChannelFields) {
    assert.equal(record.hardwareVoice, 0);
    assert.equal(record.rampMode, 0);
    assert.equal(record.cachedPosition, 0);
  }
  assert.deepEqual(tuples(stmikGusColdLogicalClearWrites()), Array.from({ length: 48 }, () => [0, 1, 0, 0x71c0]));
});

test('pan uses the released BL/BH split, and globals retain the supplied voice annotation', () => {
  assert.deepEqual(stmikGusPanWrites(true).map(c => c.value), [...Array(8).fill(0x0200), ...Array(8).fill(0x0d00)]);
  assert.ok(stmikGusPanWrites(false).every(c => c.value === 0x0700));
  assert.deepEqual(stmikGusHardwareInitializeWrites(15).slice(0, 3).map(c => c.voice), [15, 15, 15]);
  assert.deepEqual(tuples(stmikGusResetWrites(15)), [[15, 0x4c, 0, 0x6484]]);
  for (const value of [-1, 32, 0.5, NaN, undefined]) {
    assert.throws(() => stmikGusHardwareInitializeWrites(value), RangeError);
    assert.throws(() => stmikGusResetWrites(value), RangeError);
  }
  assert.throws(() => stmikGusPanWrites(1), TypeError);
});

test('returned commands are fresh and cannot mutate a later initialization', () => {
  const first = stmikGusProbeWrites();
  first[0].value = 1234;
  first.pop();
  assert.deepEqual(tuples(stmikGusProbeWrites()), [[0, 0x4c, 0, 0x72e9], [0, 0x4c, 256, 0x7313]]);
});

test('comparison fails closed for missing routines or a changed captured write', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stmik-initialization-test-'));
  try {
    for (const mutate of [value => value.groups.pop(), value => value.groups[0].expectedWrites[0][2]++]) {
      const altered = structuredClone(fixture);
      mutate(altered);
      const target = path.join(dir, 'fixture.json'), reportPath = path.join(dir, 'report.json');
      fs.writeFileSync(target, JSON.stringify(altered));
      const run = spawnSync(process.execPath, [new URL('./compare-stmik-initialization.mjs', import.meta.url).pathname,
        target, reportPath], { encoding: 'utf8' });
      assert.equal(run.status, 1, run.stderr);
      const report = JSON.parse(fs.readFileSync(reportPath));
      assert.equal(report.exact, false);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
