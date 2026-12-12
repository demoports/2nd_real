import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { instrumentedIbXm, labelModule } from './instrument-ibxm.mjs';
import { extractSecondRealityPack, prepareSecondRealityModule } from '../../js/audio/SecondRealitySoundtrack.js';
import { native486SongSchedule, NATIVE_486_SONGS } from '../../js/audio/SecondRealityNativeClock.js';
import { SECOND_REALITY_TRACKER_OPTIONS, native486StmikInitialChannels } from '../../js/audio/SecondRealityReplay.js';

const fixture = JSON.parse(fs.readFileSync(new URL('../../verification/fixtures/music-keyoff.json', import.meta.url)));
const sources = extractSecondRealityPack(fs.readFileSync(new URL('../../data/MAIN/DATA/REALITY.FC', import.meta.url)))
  .map(prepareSecondRealityModule);
const observed = await instrumentedIbXm();
const modules = sources.map(source => labelModule(new observed.IBXMModule(new Int8Array(source))));
const retained = new Map();
const slots = [0, 8, 1, 9, 2, 10, 3, 11];

for (let songIndex = 0; songIndex < 3; songIndex++) {
  test(`released cuts preserve volume/sample semantics in song ${songIndex}`, () => {
    const song = NATIVE_486_SONGS[songIndex];
    const module = modules[song.moduleIndex];
    const replay = new observed.IBXMReplay(module, 44100, {
      ...native486SongSchedule(songIndex), ...SECOND_REALITY_TRACKER_OPTIONS,
      stmikInitialChannels: native486StmikInitialChannels(modules, songIndex, retained),
    });
    replay.setSequencePos(song.startOrder);
    const cases = fixture.cases.filter(c => c.song === songIndex);
    const last = Math.max(...cases.map(c => c.tick));
    for (let tick = 0; tick <= last; tick++) {
      for (const expected of cases.filter(c => c.tick === tick)) {
        const actual = replay.auditSnapshot().channels[slots.indexOf(expected.slot)];
        assert.equal(actual.stmikInstrumentSelected, expected.input.lastInstrument !== 0);
        assert.equal(actual.stmikSampleAvailable, false);
        assert.equal(actual.keyOn, false);
        assert.equal(actual.volume, expected.after.volume);
        assert.equal(actual.period, expected.after.originalPeriod);
        assert.equal(actual.portamentoTargetPeriod, expected.after.slidePeriod);
        assert.equal(actual.sourceCurrentPeriod, expected.after.period);
        assert.equal(actual.sourceFrequencyHz, expected.after.frequencyHz);
        assert.equal(actual.sourceSpeed, expected.after.speed);
      }
      if (tick < last) replay.auditAdvanceTick();
    }
  });
}

function synthetic(rows, options = SECOND_REALITY_TRACKER_OPTIONS) {
  const module = labelModule(new observed.IBXMModule(new Int8Array(sources[0])));
  module.sequence = new Int32Array([0]); module.sequenceLength = 1; module.defaultSpeed = 1;
  module.patterns[0].data.fill(0); module.patterns[0].s3mEffectParams.fill(0);
  rows.forEach((row, index) => module.patterns[0].data.set(row, index * module.numChannels * 5));
  const replay = new observed.IBXMReplay(module, 44100, options);
  return rows.map((_, index) => {
    if (index) replay.auditAdvanceTick();
    return replay.auditSnapshot().channels[0];
  });
}

test('cut applies explicit volume afterward but requires a new instrument to restore a sample', () => {
  const states = synthetic([[49, 1, 58, 0, 0], [97, 0, 36, 0, 0], [49, 0, 0, 0, 0], [49, 1, 58, 0, 0]]);
  assert.deepEqual(states.map(s => s.volume), [42, 20, 20, 42]);
  assert.deepEqual(states.map(s => s.stmikSampleAvailable), [true, false, false, true]);
  assert.equal(states[1].mixedAmplitude, 0); assert.equal(states[2].mixedAmplitude, 0);
  assert.ok(states[3].mixedAmplitude > 0);
});

test('a cut before instrument selection ignores its explicit volume', () => {
  const [state] = synthetic([[97, 0, 58, 0, 0]]);
  assert.equal(state.volume, 0); assert.equal(state.stmikInstrumentSelected, false);
});

test('generic IBXM key-off retains its original logical volume', () => {
  const states = synthetic([[49, 1, 58, 0, 0], [97, 0, 0, 0, 0]], {});
  assert.deepEqual(states.map(s => s.volume), [42, 42]);
  assert.equal(states[1].keyOn, false);
});
