import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { IBXMModule, IBXMReplay } from '../../js/audio/IBXM.js';
import { SecondRealityReplay, SECOND_REALITY_TRACKER_OPTIONS, native486StmikInitialChannels } from '../../js/audio/SecondRealityReplay.js';
import { extractSecondRealityPack, prepareSecondRealityModule } from '../../js/audio/SecondRealitySoundtrack.js';
import { native486SongSchedule } from '../../js/audio/SecondRealityNativeClock.js';

const fixture = JSON.parse(fs.readFileSync(new URL('../../verification/fixtures/music-retained-state.json', import.meta.url)));
const rawSources = extractSecondRealityPack(fs.readFileSync(new URL('../../data/MAIN/DATA/REALITY.FC', import.meta.url)));
const sources = rawSources.map(prepareSecondRealityModule);
const modules = sources.map(source => new IBXMModule(new Int8Array(source)));
// This historical fixture predates sampleLoop; its four-field proof stays
// frozen. driver-inputs.test.mjs verifies the additional retained loop word.
const historicalFields = states => states.map(({ sampleLoop, ...state }) => state);

test('both native handoffs derive their retained state from prior song execution', () => {
  const cache = new Map();
  assert.equal(native486StmikInitialChannels(modules, 0, cache), null);
  for (const song of fixture.songs.slice(1)) {
    const actual = native486StmikInitialChannels(modules, song.song, cache);
    assert.deepEqual(historicalFields(actual), song.initial);
    assert.equal(native486StmikInitialChannels(modules, song.song, cache), actual);
    assert.ok(Object.isFrozen(actual) && actual.every(Object.isFrozen));
  }
  assert.equal(cache.size, 2);
});

test('a direct finale seek, rewind and sequential handoff use the same native initialization', () => {
  const replay = new SecondRealityReplay(rawSources, 44100, { program: 'normal', pacing: '486dx33', looping: 0 });
  assert.equal(replay.nativeRetainedStateCache.size, 2, 'Both handoffs are ready before live rendering');
  replay.selectSegment('finale');
  assert.deepEqual(historicalFields(replay.replay.getStmikRetainedState()), fixture.songs[2].firstPostTick);
  replay.reset();
  assert.deepEqual(historicalFields(replay.replay.getStmikRetainedState()), fixture.songs[0].firstPostTick);
  replay.seekFrames(replay.segments[0].endFrame - 1);
  replay.render(new Float32Array(1), new Float32Array(1));
  assert.equal(replay.segmentIndex, 1);
  assert.deepEqual(historicalFields(replay.replay.getStmikRetainedState()), fixture.songs[1].firstPostTick);
  replay.seekFrames(replay.segments[2].startFrame);
  assert.deepEqual(historicalFields(replay.replay.getStmikRetainedState()), fixture.songs[2].firstPostTick);
});

test('retained input and returned snapshots cannot mutate replay reset state', () => {
  const initial = structuredClone(fixture.songs[2].initial);
  const replay = new IBXMReplay(modules[0], 44100, {
    ...SECOND_REALITY_TRACKER_OPTIONS, ...native486SongSchedule(2), stmikInitialChannels: initial,
  });
  replay.setSequencePos(18);
  assert.deepEqual(historicalFields(replay.getStmikRetainedState()), fixture.songs[2].firstPostTick);
  initial.forEach(state => { state.volume = 63; state.silentRows = 99; state.sourceFrequencyHz = 123; state.c2Rate = 1; });
  replay.getStmikRetainedState().forEach(state => { state.volume = 0; state.silentRows = 0; state.sourceFrequencyHz = 0; state.c2Rate = 0; });
  replay.setSequencePos(18);
  assert.deepEqual(historicalFields(replay.getStmikRetainedState()), fixture.songs[2].firstPostTick);
});

test('native carry is scoped to the complete normal route with looping disabled', () => {
  for (const options of [
    { program: 'start2', pacing: '486dx33', looping: 0 },
    { program: 'normal', pacing: '486dx33', looping: 1 },
    { program: 'normal', pacing: 'ideal', looping: 0 },
  ]) {
    const replay = new SecondRealityReplay(rawSources, 44100, options);
    replay.selectSegment('finale');
    assert.equal(replay.nativeRetainedStateCache.size, 0);
    const expected = new IBXMReplay(modules[0], 44100, SECOND_REALITY_TRACKER_OPTIONS);
    expected.setSequencePos(18);
    assert.deepEqual(replay.replay.getStmikRetainedState(), expected.getStmikRetainedState());
  }
});

test('invalid retained state and native song indices fail explicitly', () => {
  const initial = fixture.songs[1].initial;
  assert.throws(() => new IBXMReplay(modules[1], 44100, { stmikInitialChannels: initial }), RangeError);
  for (const value of [[], new Array(initial.length), initial.map((s, i) => i ? s : { volume: 64, silentRows: 0 }),
    initial.map((s, i) => i ? s : { volume: 0, silentRows: 256 }), initial.map(() => null),
    initial.map((s, i) => i ? s : { ...s, sourceFrequencyHz: 0x100000000 }),
    initial.map((s, i) => i ? s : { ...s, c2Rate: -1 }),
    initial.map((s, i) => i ? s : { ...s, c2Rate: 65536 })]) {
    assert.throws(() => new IBXMReplay(modules[1], 44100, { ...SECOND_REALITY_TRACKER_OPTIONS, stmikInitialChannels: value }), RangeError);
  }
  for (const index of [-1, 3, 0.5, NaN]) assert.throws(() => native486StmikInitialChannels(modules, index), RangeError);
});
