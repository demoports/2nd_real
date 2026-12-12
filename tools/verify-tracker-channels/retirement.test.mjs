import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { instrumentedIbXm, labelModule } from './instrument-ibxm.mjs';
import { extractSecondRealityPack, prepareSecondRealityModule } from '../../js/audio/SecondRealitySoundtrack.js';
import { native486SongSchedule, NATIVE_486_SONGS } from '../../js/audio/SecondRealityNativeClock.js';
import { SECOND_REALITY_TRACKER_OPTIONS } from '../../js/audio/SecondRealityReplay.js';

const fixture = JSON.parse(fs.readFileSync(new URL('../../verification/fixtures/music-silent-retirement.json', import.meta.url)));
const sources = extractSecondRealityPack(fs.readFileSync(new URL('../../data/MAIN/DATA/REALITY.FC', import.meta.url)))
  .map(prepareSecondRealityModule);
const observed = await instrumentedIbXm();
const slots = [0, 8, 1, 9, 2, 10, 3, 11];

for (let songIndex = 0; songIndex < 3; songIndex++) {
  test(`released retirement and reactivation states in song ${songIndex}`, () => {
    const song = NATIVE_486_SONGS[songIndex];
    const module = labelModule(new observed.IBXMModule(new Int8Array(sources[song.moduleIndex])));
    const replay = new observed.IBXMReplay(module, 44100, {
      ...native486SongSchedule(songIndex), ...SECOND_REALITY_TRACKER_OPTIONS,
    });
    replay.setSequencePos(song.startOrder);
    const cases = [...fixture.cases, ...fixture.episodes].filter(c => c.song === songIndex);
    const last = Math.max(...cases.map(c => c.tick));
    for (let tick = 0; tick <= last; tick++) {
      for (const expected of cases.filter(c => c.tick === tick)) {
        const actual = replay.auditSnapshot().channels[slots.indexOf(expected.slot)];
        const source = expected.after;
        const label = `${songIndex}:${tick}:${expected.slot}`;
        assert.equal(actual.volume, source.volume, label);
        assert.equal(actual.stmikChannelActive, Boolean(source.channelUsed), label);
        assert.equal(actual.stmikSilentRows, Buffer.from(source.bytes, 'hex')[0x31], label);
        assert.equal(actual.stmikSampleAvailable, source.sampleEnd !== 0, label);
        assert.equal(actual.effectMemory.stmikLastEffectParam, source.lastNonzeroEffectParam, label);
      }
      if (tick < last) replay.auditAdvanceTick();
    }
  });
}

function synthetic(options = SECOND_REALITY_TRACKER_OPTIONS) {
  const module = labelModule(new observed.IBXMModule(new Int8Array(sources[0])));
  module.sequence = new Int32Array([0]); module.sequenceLength = 1; module.defaultSpeed = 1;
  const pattern = module.patterns[0];
  pattern.data.fill(0); pattern.s3mEffectParams.fill(0); pattern.s3mTokenPresent.fill(0);
  const rows = [[49, 1, 16, 0x85, 1], null, null, [0, 0, 0, 0x85, 16], null,
    [0, 0, 0, 0, 0], [0, 0, 0, 0x84, 0], [49, 1, 48, 0, 0]];
  rows.forEach((row, index) => {
    if (!row) return;
    const cell = index * module.numChannels;
    pattern.data.set(row, cell * 5); pattern.s3mEffectParams[cell] = row[4]; pattern.s3mTokenPresent[cell] = 1;
  });
  const replay = new observed.IBXMReplay(module, 44100, options);
  const states = []; const lengths = [];
  rows.forEach((_, index) => {
    if (index) lengths.push(replay.auditAdvanceTick());
    states.push(replay.auditSnapshot().channels[0]);
  });
  return { states, lengths };
}

test('three eligible rows retire before effects; an empty packed token wraps the counter', () => {
  const { states } = synthetic();
  assert.deepEqual(states.map(s => s.stmikSilentRows), [3, 2, 1, 0, 0, 255, 254, 3]);
  assert.deepEqual(states.map(s => s.stmikChannelActive), [true, true, true, false, false, true, true, true]);
  assert.deepEqual(states.map(s => s.stmikSampleAvailable), [true, true, true, false, false, false, false, true]);
  assert.deepEqual(states.map(s => s.effectMemory.stmikLastEffectParam), Array(8).fill(1));
});

test('logical retirement preserves oscillator phase advance', () => {
  const { states, lengths } = synthetic();
  const before = states[2]; const after = states[3];
  let position = before.samplePosition + before.frequencyHz * lengths[2] / 44100;
  if (position > before.loopStart) position = before.loopLength > 1
    ? before.loopStart + (position - before.loopStart) % before.loopLength : before.loopStart;
  assert.equal(after.samplePosition, position);
  assert.equal(after.frequencyHz, before.frequencyHz);
});

test('general IBXM still applies the effect on the third silent row', () => {
  const { states } = synthetic({});
  assert.equal(states[3].effectMemory.portaDownParam, 16);
});
