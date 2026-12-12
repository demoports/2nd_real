import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { instrumentedIbXm, labelModule } from './instrument-ibxm.mjs';
import { extractSecondRealityPack, prepareSecondRealityModule } from '../../js/audio/SecondRealitySoundtrack.js';
import { native486SongSchedule, NATIVE_486_SONGS } from '../../js/audio/SecondRealityNativeClock.js';
import { SECOND_REALITY_TRACKER_OPTIONS, native486StmikInitialChannels } from '../../js/audio/SecondRealityReplay.js';

const fixture = JSON.parse(fs.readFileSync(new URL('../../verification/fixtures/music-integer-pitch.json', import.meta.url)));
const sources = extractSecondRealityPack(fs.readFileSync(new URL('../../data/MAIN/DATA/REALITY.FC', import.meta.url)))
  .map(prepareSecondRealityModule);
const observed = await instrumentedIbXm();
const modules = sources.map(source => labelModule(new observed.IBXMModule(new Int8Array(source))));
const slots = [0, 8, 1, 9, 2, 10, 3, 11], cache = new Map();
const fields = { frequency: 'sourceFrequencyHz', slideCurrentPeriod: 'sourceCurrentPeriod', slideBasePeriod: 'period',
  toneCurrentPeriod: 'sourceCurrentPeriod', toneBasePeriod: 'period', vibratoPeriod: 'sourceCurrentPeriod',
  vibratoPhase: 'vibratoPhase', arpeggioPeriod: 'sourceCurrentPeriod' };

for (let songIndex = 0; songIndex < 3; songIndex++) {
  test(`released pitch transitions, modulation and frequency in song ${songIndex}`, () => {
    const cases = Object.entries(fields).flatMap(([kind, field]) => fixture.cases[kind]
      .filter(c => c.song === songIndex).map(c => ({ ...c, kind, field })));
    assert.ok(cases.length);
    const song = NATIVE_486_SONGS[songIndex];
    const replay = new observed.IBXMReplay(modules[song.moduleIndex], 44100, {
      ...native486SongSchedule(songIndex), ...SECOND_REALITY_TRACKER_OPTIONS,
      stmikInitialChannels: native486StmikInitialChannels(modules, songIndex, cache),
    });
    replay.setSequencePos(song.startOrder);
    const last = Math.max(...cases.map(c => c.tick));
    for (let tick = 0; tick <= last; tick++) {
      for (const expected of cases.filter(c => c.tick === tick)) {
        const actual = replay.auditSnapshot().channels[slots.indexOf(expected.slot)];
        assert.equal(actual[expected.field], expected.expected, `${expected.kind} ${songIndex}:${tick}:${expected.slot}`);
        if (expected.kind === 'vibratoPhase') assert.equal((actual.vibratoSpeed << 4) | actual.vibratoDepth, expected.inputs.parameter);
        if (expected.kind === 'toneCurrentPeriod') assert.equal(actual.effectMemory.tonePortaParam, expected.inputs.parameter);
      }
      if (tick < last) replay.auditAdvanceTick();
    }
  });
}

function synthetic(rows, { speed = 3, rate = 16000, native = true } = {}) {
  const module = labelModule(new observed.IBXMModule(new Int8Array(sources[0])));
  module.sequence = new Int32Array([0]); module.sequenceLength = 1; module.defaultSpeed = speed;
  const pattern = module.patterns[0];
  pattern.data.fill(0); pattern.s3mEffectParams.fill(0); pattern.s3mTokenPresent.fill(0);
  rows.forEach((row, index) => {
    if (!row) return;
    const cell = index * module.numChannels;
    pattern.data.set(row, cell * 5); pattern.s3mEffectParams[cell] = row[4]; pattern.s3mTokenPresent[cell] = 1;
  });
  module.instruments[1].samples[0].stmikC2Rate = rate;
  const replay = new observed.IBXMReplay(module, 44100, native ? SECOND_REALITY_TRACKER_OPTIONS : {});
  const states = [], events = [];
  let tick = 0;
  replay.auditEvent = event => events.push({ tick, ...event });
  for (; tick < rows.length * speed; tick++) {
    if (tick) replay.auditAdvanceTick();
    states.push(replay.auditSnapshot().channels[0]);
  }
  return { states, events };
}

test('H reads phase before increment and A holds its current period until an empty row restores base', () => {
  const { states } = synthetic([[49, 1, 48, 0x88, 0x14], [0, 0, 0, 0x81, 3], null]);
  assert.deepEqual(states.map(s => s.sourceCurrentPeriod), [894, 894, 897, 897, 897, 897, 894, 894, 894]);
  assert.deepEqual(states.slice(0, 3).map(s => s.vibratoPhase), [0, 2, 4]);
  assert.deepEqual(states.slice(0, 3).map(s => (s.vibratoSpeed << 4) | s.vibratoDepth), [0, 0x14, 0x14]);
  assert.ok(states.every(s => s.period === 894));
});

test('a speed-one H row does not update vibrato memory at tick zero', () => {
  const { states } = synthetic([[49, 1, 48, 0x88, 0x14], [0, 0, 0, 0x88, 3]], { speed: 1 });
  assert.deepEqual(states.map(s => [s.vibratoSpeed, s.vibratoDepth]), [[0, 0], [0, 0]]);
});

test('F wraps source period words while conversion clamps only its divisor', () => {
  const { states } = synthetic([[96, 1, 48, 0x86, 1]], { speed: 6, rate: 65535 });
  assert.deepEqual(states.map(s => s.period), [14, 10, 6, 2, 65534, 65530]);
  assert.deepEqual(states.map(s => s.sourceCurrentPeriod), states.map(s => s.period));
  assert.equal(states[3].sourceFrequencyHz, 223704); assert.equal(states[4].sourceFrequencyHz, 436);
  assert.equal(states[4].sourceSpeed, 740);
});

test('raw G with no previous base starts a note; L with a note also restarts it', () => {
  const first = synthetic([[49, 1, 48, 0x87, 2]]).states[0];
  assert.equal(first.sourceCurrentPeriod, 894); assert.equal(first.frequencyHz, 16014);
  const rows = [[49, 1, 48, 0, 0], [61, 1, 48, 0x8C, 1]];
  const native = synthetic(rows), generic = synthetic(rows, { native: false });
  assert.equal(native.states[3].sourceCurrentPeriod, 447);
  assert.ok(native.events.some(e => e.tick === 3 && e.type === 'sample-start' && e.channel === 0));
  assert.ok(!generic.events.some(e => e.tick === 3 && e.type === 'sample-start' && e.channel === 0));
});
