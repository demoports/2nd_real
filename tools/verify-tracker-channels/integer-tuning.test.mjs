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
const slots = [0, 8, 1, 9, 2, 10, 3, 11];
const cache = new Map();

for (let songIndex = 0; songIndex < 3; songIndex++) {
  const cases = fixture.cases.noteTarget.filter(c => c.song === songIndex);
  if (!cases.length) continue;
  test(`released integer note targets and unmodulated frequencies in song ${songIndex}`, () => {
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
        const label = `${songIndex}:${tick}:${expected.slot}`;
        assert.equal(actual.selectedInstrumentC2Rate, expected.inputs.c2Rate, label);
        assert.equal(actual.portamentoTargetPeriod, expected.expected, label);
        if (![7, 8, 10, 11].includes(expected.inputs.effect)
          && expected.inputs.currentPeriod === expected.expected) {
          assert.equal(actual.frequencyHz, expected.inputs.frequencyHz, label);
        }
      }
      if (tick < last) replay.auditAdvanceTick();
    }
  });
}

function oneNote(key, rate, native = true) {
  const module = labelModule(new observed.IBXMModule(new Int8Array(sources[0])));
  module.sequence = new Int32Array([0]); module.sequenceLength = 1;
  const pattern = module.patterns[0];
  pattern.data.fill(0); pattern.s3mEffectParams.fill(0); pattern.s3mTokenPresent.fill(0);
  pattern.data.set([key, 1, 48, 0, 0]); pattern.s3mTokenPresent[0] = 1;
  module.instruments[1].samples[0].stmikC2Rate = rate;
  return new observed.IBXMReplay(module, 44100, native ? SECOND_REALITY_TRACKER_OPTIONS : {})
    .auditSnapshot().channels[0];
}

test('native C2 division truncates before frequency division and ignores rounded tuning metadata', () => {
  const state = oneNote(49, 16000);
  assert.equal(state.period, 894);
  assert.equal(state.frequencyHz, 16014);
});

test('native frequency bounds preserve the stored note period', () => {
  const high = oneNote(96, 65535);
  assert.equal(high.period, 14);
  assert.equal(high.frequencyHz, Math.floor(14317056 / 64));
  for (const rate of [0, 1]) {
    const low = oneNote(1, rate);
    assert.equal(low.period, 32767);
    assert.equal(low.frequencyHz, Math.floor(14317056 / 32767));
  }
});

test('generic IBXM ignores native raw-rate metadata', () => {
  const a = oneNote(49, 16000, false), b = oneNote(49, 1234, false);
  assert.equal(a.period, b.period); assert.equal(a.frequencyHz, b.frequencyHz);
});
