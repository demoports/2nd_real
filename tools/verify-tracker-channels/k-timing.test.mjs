import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { instrumentedIbXm, labelModule } from './instrument-ibxm.mjs';
import { extractSecondRealityPack, prepareSecondRealityModule } from '../../js/audio/SecondRealitySoundtrack.js';
import { native486SongSchedule, NATIVE_486_SONGS } from '../../js/audio/SecondRealityNativeClock.js';
import { SECOND_REALITY_TRACKER_OPTIONS } from '../../js/audio/SecondRealityReplay.js';

const fixture = JSON.parse(fs.readFileSync(new URL('../../verification/fixtures/music-k-timing.json', import.meta.url)));
const sources = extractSecondRealityPack(fs.readFileSync(new URL('../../data/MAIN/DATA/REALITY.FC', import.meta.url)))
  .map(prepareSecondRealityModule);
const observed = await instrumentedIbXm();
const snapshots = new Map();
for (const songIndex of new Set(fixture.episodes.map(e => e.song))) {
  const song = NATIVE_486_SONGS[songIndex];
  const module = labelModule(new observed.IBXMModule(new Int8Array(sources[song.moduleIndex])));
  const replay = new observed.IBXMReplay(module, 44100, {
    ...native486SongSchedule(songIndex), pitchScale: { numerator: 1, denominator: 1 },
    ...SECOND_REALITY_TRACKER_OPTIONS,
  });
  replay.setSequencePos(song.startOrder);
  const episodes = fixture.episodes.filter(e => e.song === songIndex);
  const last = Math.max(...episodes.map(e => e.lastTick));
  for (let tick = 0; tick <= last; tick++) {
    if (episodes.some(e => e.firstTick <= tick && tick <= e.lastTick)) snapshots.set(`${songIndex}:${tick}`, replay.auditSnapshot());
    if (tick < last) replay.auditAdvanceTick();
  }
}

for (const episode of fixture.episodes) {
  test(`released K timing: ${episode.kind}`, () => {
    for (const expected of episode.rows) {
      const state = snapshots.get(`${episode.song}:${expected.tick}`);
      assert.equal(state.order, expected.order); assert.equal(state.row, expected.row);
      assert.equal(state.channels[episode.channel].volume, expected.nativeVolume,
        `${episode.kind} at source tick ${expected.tick}`);
    }
  });
}

test('source L tick-zero return also suppresses a fast slide; generic playback is unchanged', () => {
  // L is absent from the released songs. Exercise its independently verified
  // tick-zero RET dispatch with one synthetic row, not a captured-song claim.
  function firstTwoVolumes(options) {
    const module = labelModule(new observed.IBXMModule(new Int8Array(sources[0])));
    module.sequence = new Int32Array([0]); module.sequenceLength = 1;
    module.fastVolSlides = true;
    module.patterns[0].data.fill(0);
    module.patterns[0].s3mEffectParams.fill(0);
    module.patterns[0].data.set([49, 1, 48, 0x8C, 1], 0);
    module.patterns[0].s3mEffectParams[0] = 1;
    const replay = new observed.IBXMReplay(module, 44100, options);
    const first = replay.auditSnapshot().channels[0].volume;
    replay.auditAdvanceTick();
    return [first, replay.auditSnapshot().channels[0].volume];
  }
  assert.deepEqual(firstTwoVolumes(SECOND_REALITY_TRACKER_OPTIONS), [32, 31]);
  assert.deepEqual(firstTwoVolumes({}), [31, 30]);
});
