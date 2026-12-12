import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { IBXMModule, IBXMReplay } from '../../js/audio/IBXM.js';
import { prepareStmikGusSamples } from '../../js/audio/StmikGusSamples.js';
import { extractSecondRealityPack, prepareSecondRealityModule } from '../../js/audio/SecondRealitySoundtrack.js';
import { native486SongSchedule, NATIVE_486_SONGS } from '../../js/audio/SecondRealityNativeClock.js';
import { SECOND_REALITY_TRACKER_OPTIONS, native486StmikInitialChannels } from '../../js/audio/SecondRealityReplay.js';
import { instrumentedIbXm, labelModule } from './instrument-ibxm.mjs';

const fixture = JSON.parse(fs.readFileSync(new URL('../../verification/fixtures/music-driver-inputs.json', import.meta.url)));
const sources = extractSecondRealityPack(fs.readFileSync(new URL('../../data/MAIN/DATA/REALITY.FC', import.meta.url))).map(prepareSecondRealityModule);
const modules = sources.map(source => new IBXMModule(new Int8Array(source)));
const samples = sources.map(prepareStmikGusSamples);
const retainedCache = new Map();
function replayFor(songIndex = 0, extra = {}) {
  const song = NATIVE_486_SONGS[songIndex];
  const replay = new IBXMReplay(modules[song.moduleIndex], 44100, {
    ...SECOND_REALITY_TRACKER_OPTIONS, ...native486SongSchedule(songIndex),
    stmikGusSamples: samples[song.moduleIndex],
    stmikInitialChannels: native486StmikInitialChannels(modules, songIndex, retainedCache), ...extra,
  });
  replay.setSequencePos(song.startOrder);
  return replay;
}

for (let songIndex = 0; songIndex < 3; songIndex++) {
  test(`original command snapshots and source loop carry in song ${songIndex}`, () => {
    const song = fixture.songs[songIndex], schedule = native486SongSchedule(songIndex);
    const initial = native486StmikInitialChannels(modules, songIndex, retainedCache);
    assert.deepEqual(initial ? initial.map(s => s.sampleLoop) : Array(8).fill(0), song.initial);
    assert.ok(modules.every(m => m.stmikGusSamples === undefined), 'Direct module constructors need no upload association for loop carry');
    const replay = replayFor(songIndex);
    assert.deepEqual(replay.getStmikRetainedState().map(s => s.sampleLoop), song.firstPostTick);
    const cases = new Map(fixture.cases.filter(c => c.song === songIndex).map(c => [c.tick, c]));
    for (let tick = 0; tick < schedule.tickFrames.length; tick++) {
      if (cases.has(tick)) assert.deepEqual(replay.getStmikDriverInputs(), cases.get(tick).channels, `Original ${songIndex}:${tick}`);
      if (tick + 1 < schedule.tickFrames.length) assert.equal(replay.advanceStmikTick(), schedule.tickFrames[tick]);
    }
    assert.deepEqual(replay.getStmikRetainedState().map(s => s.sampleLoop), song.final);
  });
}

test('snapshots are copies and repeated reads do not consume source intent', () => {
  const replay = replayFor(), expected = replay.getStmikDriverInputs();
  const snapshot = replay.getStmikDriverInputs();
  snapshot.forEach(s => { s.dirty = false; s.resetPositionCache = false; s.sampleLoop = 123; });
  assert.deepEqual(replay.getStmikDriverInputs(), expected);
  assert.ok(expected.some(s => s.resetPositionCache));
  replay.advanceStmikTick();
  assert.ok(replay.getStmikDriverInputs().every(s => !s.resetPositionCache), 'New tick clears consumed prior intent');
  assert.ok(replay.getStmikDriverInputs().some(s => s.dirty), 'No-op effects still produce dirty writes');
});

test('prepared metadata and retained input cannot mutate an active or reset replay', () => {
  const metadata = structuredClone(samples[0]);
  const initial = Array.from({ length: 8 }, () => ({ volume: 0, silentRows: 0, sampleLoop: 123 }));
  const replay = replayFor(0, { stmikGusSamples: metadata, stmikInitialChannels: initial });
  const expected = replay.getStmikDriverInputs();
  metadata.instruments.forEach(s => { if (s) { s.sampleBase = 0; s.sampleLoop = 77; } });
  initial.forEach(s => { s.sampleLoop = 88; });
  assert.throws(() => { replay.stmikGusSamples = null; }, TypeError);
  assert.throws(() => { replay.stmikGusSamples[1].sampleEnd = 0; }, TypeError);
  replay.setSequencePos(0);
  assert.deepEqual(replay.getStmikDriverInputs(), expected);
});

test('sequencer-only and mixed PCM modes cannot interleave without reset', () => {
  const replay = replayFor(), left = new Float32Array(1), right = new Float32Array(1);
  replay.advanceStmikTick();
  assert.throws(() => replay.getAudio(left, right, 1), /Reset before switching/);
  replay.setSequencePos(0); replay.getAudio(left, right, 1);
  assert.throws(() => replay.advanceStmikTick(), /Reset before switching/);
  replay.setSequencePos(0);
  assert.equal(replay.advanceStmikTick(), native486SongSchedule(0).tickFrames[0]);
});

test('final scheduled tick rejects advance before changing any state or playback mode', () => {
  const replay = replayFor(0, { tickFrames: [882], tickGlobalVolumes: [64] });
  const expected = replay.getStmikDriverInputs(), retained = replay.getStmikRetainedState();
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.throws(() => replay.advanceStmikTick(), /final scheduled STMIK tick/);
    assert.deepEqual(replay.getStmikDriverInputs(), expected);
    assert.deepEqual(replay.getStmikRetainedState(), retained);
    assert.equal(replay.getSequencePos(), 0); assert.equal(replay.getRow(), 0);
  }
  assert.doesNotThrow(() => replay.getAudio(new Float32Array(1), new Float32Array(1), 1));
});

test('sequencer stepping leaves the existing PCM oscillator position untouched', async () => {
  const observed = await instrumentedIbXm();
  const replay = new observed.IBXMReplay(labelModule(new observed.IBXMModule(new Int8Array(sources[0]))), 44100, {
    ...SECOND_REALITY_TRACKER_OPTIONS, ...native486SongSchedule(0), stmikGusSamples: samples[0],
  });
  const before = replay.auditSnapshot().channels.map(c => c.samplePosition);
  replay.advanceStmikTick();
  assert.deepEqual(replay.auditSnapshot().channels.map(c => c.samplePosition), before);
});

test('unsupported metadata and invalid retained loop input fail explicitly', () => {
  const plain = new IBXMReplay(modules[0], 44100, SECOND_REALITY_TRACKER_OPTIONS);
  assert.throws(() => plain.getStmikDriverInputs(), /prepared/);
  assert.throws(() => plain.advanceStmikTick(), /prepared/);
  assert.throws(() => new IBXMReplay(modules[0], 44100, { stmikGusSamples: samples[0] }), RangeError);
  for (const sampleLoop of [-1, 65536, NaN, 1.5]) {
    assert.throws(() => replayFor(0, { stmikInitialChannels: Array.from({ length: 8 }, () => ({ volume: 0, silentRows: 0, sampleLoop })) }), RangeError);
  }
  const metadata = structuredClone(samples[0]); metadata.instruments[1].sampleEnd = -1;
  assert.throws(() => replayFor(0, { stmikGusSamples: metadata }), RangeError);
});
