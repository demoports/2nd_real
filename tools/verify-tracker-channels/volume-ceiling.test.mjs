import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { instrumentedIbXm, labelModule } from './instrument-ibxm.mjs';
import { extractSecondRealityPack, prepareSecondRealityModule } from '../../js/audio/SecondRealitySoundtrack.js';
import { native486SongSchedule, NATIVE_486_SONGS } from '../../js/audio/SecondRealityNativeClock.js';
import { SECOND_REALITY_TRACKER_OPTIONS } from '../../js/audio/SecondRealityReplay.js';

const fixture = JSON.parse(fs.readFileSync(new URL('../../verification/fixtures/music-volume-ceiling.json', import.meta.url)));
const sources = extractSecondRealityPack(fs.readFileSync(new URL('../../data/MAIN/DATA/REALITY.FC', import.meta.url)))
  .map(prepareSecondRealityModule);
const observed = await instrumentedIbXm();
const snapshots = new Map();
for (const songIndex of new Set(fixture.cases.map(c => c.song))) {
  const song = NATIVE_486_SONGS[songIndex];
  const module = labelModule(new observed.IBXMModule(new Int8Array(sources[song.moduleIndex])));
  const replay = new observed.IBXMReplay(module, 44100, {
    ...native486SongSchedule(songIndex), pitchScale: { numerator: 1, denominator: 1 },
    ...SECOND_REALITY_TRACKER_OPTIONS,
  });
  replay.setSequencePos(song.startOrder);
  const cases = fixture.cases.filter(c => c.song === songIndex);
  const last = Math.max(...cases.map(c => c.tick));
  for (let tick = 0; tick <= last; tick++) {
    if (cases.some(c => c.tick === tick)) snapshots.set(`${songIndex}:${tick}`, replay.auditSnapshot());
    if (tick < last) replay.auditAdvanceTick();
  }
}

for (const expected of fixture.cases) {
  test(`released volume: ${expected.kind}`, () => {
    const state = snapshots.get(`${expected.song}:${expected.tick}`);
    assert.equal(state.order, expected.order); assert.equal(state.row, expected.row);
    assert.equal(state.channels[expected.channel].volume, expected.nativeVolume);
  });
}
