import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { createSecondRealityGusReplayMetadata, copySecondRealityGusReplayMetadata, secondRealityGusReplayCue } from '../../js/audio/SecondRealityGusReplayMetadata.js';
import { SecondRealityGusReplay } from '../../js/audio/SecondRealityGusReplay.js';
import { SecondRealityReplay } from '../../js/audio/SecondRealityReplay.js';
import { SecondRealityOutput } from '../../js/audio/SecondRealityOutput.js';
import { prepareNormal486GusPlan } from '../../js/audio/SecondRealityGusPlan.js';
import { SecondRealityGusProvider } from '../../js/audio/SecondRealityGusProvider.js';
import { extractSecondRealityPack } from '../../js/audio/SecondRealitySoundtrack.js';
import { NATIVE_486_SONGS, native486SongSchedule } from '../../js/audio/SecondRealityNativeClock.js';

const pack = fs.readFileSync(new URL('../../data/MAIN/DATA/REALITY.FC', import.meta.url));
const metadata = await createSecondRealityGusReplayMetadata(pack);
let shared;
async function setup() {
  if (!shared) shared = prepareNormal486GusPlan(pack).then(plan => {
    const provider = new SecondRealityGusProvider(plan); provider.prepare();
    return { plan, initial: { planId: plan.id, frame: 0, state: provider.saveState() } };
  });
  return shared;
}
function interleaved(provider, count) {
  const out = new Float32Array(count * 2); provider.renderFrames(count, out); return out;
}
function stereo(replay, count) {
  const left = new Float32Array(count), right = new Float32Array(count);
  assert.equal(replay.render(left, right), count);
  const out = new Float32Array(count * 2);
  for (let i = 0; i < count; i++) { out[i * 2] = left[i]; out[i * 2 + 1] = right[i]; }
  return out;
}

test('source metadata matches canonical layout and every tick boundary/display transition', () => {
  const replay = new SecondRealityReplay(extractSecondRealityPack(pack), 44100,
    { program: 'normal', pacing: '486dx33', looping: 0 });
  assert.deepEqual(metadata.metadata, replay.metadata);
  assert.deepEqual(metadata.segments, replay.segments);
  assert.equal(metadata.durationFrames, replay.durationFrames);
  const points = new Set([0, replay.durationFrames]);
  for (let song = 0; song < 3; song++) {
    const s = NATIVE_486_SONGS[song];
    for (const frame of native486SongSchedule(song).starts) { points.add(frame); points.add(frame + 1); }
    for (const frame of [s.startFrame, s.endFrame, s.startFrame + s.activeEndFrames]) {
      if (frame) points.add(frame - 1);
      points.add(frame);
      if (frame < replay.durationFrames) points.add(frame + 1);
    }
  }
  const left = new Float32Array(4096), right = new Float32Array(4096);
  assert.equal(points.size, 97617);
  for (const frame of [...points].sort((a, b) => a - b)) {
    while (replay.positionFrames < frame) replay.render(left, right, Math.min(left.length, frame - replay.positionFrames));
    const cue = secondRealityGusReplayCue(metadata, frame), state = replay.state;
    assert.deepEqual([cue.order, cue.row, cue.segmentIndex, cue.segmentPositionFrames],
      [state.order, state.row, state.segmentIndex, replay.segmentPositionFrames], `frame ${frame}`);
  }
});

test('display cues also match direct legacy seeks at song and tick edges', () => {
  const replay = new SecondRealityReplay(extractSecondRealityPack(pack), 44100,
    { program: 'normal', pacing: '486dx33', looping: 0 });
  const points = [0, replay.durationFrames - 1, replay.durationFrames];
  for (let song = 0; song < 3; song++) {
    const starts = native486SongSchedule(song).starts, s = NATIVE_486_SONGS[song];
    for (const tick of [0, 5, 51, 1000, Math.floor(starts.length / 2), starts.length - 1]) {
      for (const delta of [-1, 0, 1]) points.push(starts[tick] + delta);
    }
    points.push(s.startFrame, s.endFrame, s.startFrame + s.activeEndFrames);
  }
  for (const frame of points) {
    replay.seekFrames(frame);
    const cue = secondRealityGusReplayCue(metadata, frame), state = replay.state;
    assert.deepEqual([cue.order, cue.row, cue.segmentIndex], [state.order, state.row, state.segmentIndex], `seek ${frame}`);
  }
});

test('metadata owns data and rejects invalid scope/layout/counts/row values', async () => {
  const dto = structuredClone(metadata), copied = copySecondRealityGusReplayMetadata(dto);
  dto.songs[0].orders.fill(77); dto.metadata[0].title = 'changed';
  assert.equal(copied.songs[0].orders[0], 0); assert.notEqual(copied.metadata[0].title, 'changed');
  for (const mutate of [m => m.schema++, m => m.program = 'hidden', m => m.looping = 1,
    m => m.durationFrames--, m => m.segments[0].endFrame++, m => m.songs.pop(),
    m => m.songs[0].orders = m.songs[0].orders.slice(1), m => m.songs[1].rows[1] = 64,
    m => m.songs[0].followingOrder = 255]) {
    const bad = structuredClone(metadata); mutate(bad); assert.throws(() => copySecondRealityGusReplayMetadata(bad));
  }
  const changed = new Uint8Array(pack); changed[0] ^= 1;
  await assert.rejects(createSecondRealityGusReplayMetadata(changed), /authenticated/);
});

test('prepared continuation, split blocks, mute advancement and reset match the provider', async () => {
  const { plan, initial } = await setup();
  const reference = new SecondRealityGusProvider(plan); reference.restoreState(initial.state);
  const expected = interleaved(reference, 20000);
  const replay = new SecondRealityGusReplay(plan, { metadata, preparedState: initial });
  assert.deepEqual(stereo(replay, 3217), expected.slice(0, 6434));
  const prepared = replay.savePreparedState();
  const restored = new SecondRealityGusReplay(plan, { metadata, preparedState: prepared, initialState: initial });
  prepared.state.core.voices[0].volume = 0;
  assert.deepEqual(stereo(restored, 17), expected.slice(6434, 6468));
  assert.deepEqual(stereo(restored, 7666), expected.slice(6468, 21800));
  restored.setMuted(true); assert.deepEqual(stereo(restored, 123), new Float32Array(246));
  restored.setMuted(false);
  assert.deepEqual(stereo(restored, 20000 - restored.positionFrames), expected.slice(22046));
  assert.deepEqual(restored.savePreparedState().state, reference.saveState());
  restored.reset(); assert.equal(restored.positionFrames, 0);
  assert.deepEqual(stereo(restored, 4099), expected.slice(0, 8198));
});

test('seeking requires an exact installed worker position and invalid installs are atomic', async () => {
  const { plan, initial } = await setup();
  const replay = new SecondRealityGusReplay(plan, { metadata, preparedState: initial });
  stereo(replay, 1400); const before = replay.savePreparedState();
  for (const target of [0, 1399, 1401, -1, Infinity, NaN, 1.5]) assert.throws(() => replay.seekFrames(target));
  assert.deepEqual(replay.savePreparedState(), before);
  assert.equal(replay.seekFrames(1400), 1400); assert.equal(replay.seek(1400 / 44100), 1400 / 44100);
  for (const mutate of [p => p.frame++, p => p.planId = '0'.repeat(64), p => p.state.left = null,
    p => p.state.core.voices[0].pan = 99, p => p.state.right.time++]) {
    const bad = structuredClone(before); mutate(bad); assert.throws(() => replay.installPreparedState(bad));
    assert.deepEqual(replay.savePreparedState(), before);
  }
  const provider = new SecondRealityGusProvider(plan); provider.restoreState(initial.state); interleaved(provider, 3137);
  const prepared = { planId: plan.id, frame: 3137, state: provider.saveState() };
  assert.equal(replay.installPreparedState(prepared), 3137);
  assert.equal(replay.seekFrames(3137), 3137);
  assert.deepEqual(stereo(replay, 73), interleaved(provider, 73));
  const withoutInitial = new SecondRealityGusReplay(plan, { metadata, preparedState: prepared });
  assert.throws(() => withoutInitial.reset(), /initial/);
  assert.throws(() => replay.exitHidden(), /nonloop/);
  assert.throws(() => new SecondRealityGusReplay(plan, { metadata, preparedState: initial, looping: 1 }), /options/);
  assert.throws(() => new SecondRealityGusReplay(plan, { metadata, preparedState: {
    planId: plan.id, frame: 0, state: new SecondRealityGusProvider(plan).saveState(),
  } }), /prepared/);
});

test('existing output adapter resumes a prepared fractional position without hidden replay', async () => {
  const { plan, initial } = await setup();
  const replay = new SecondRealityGusReplay(plan, { metadata, preparedState: initial });
  const output = SecondRealityOutput.fromReplay(replay, 48000);
  assert.equal(output.timeScaleNumerator, 1); assert.equal(output.timeScaleDenominator, 1);
  output.render(new Float32Array(160), new Float32Array(160));
  const before = { state: output.state, phase: output.phase, streamFrame: output.streamFrame,
    cacheLeft: output.cacheLeft.slice(), cacheRight: output.cacheRight.slice(), cacheLength: output.cacheLength };
  assert.throws(() => output.setSourcePosition(3217, 12000), /worker-prepared/);
  assert.deepEqual({ state: output.state, phase: output.phase, streamFrame: output.streamFrame,
    cacheLeft: output.cacheLeft.slice(), cacheRight: output.cacheRight.slice(), cacheLength: output.cacheLength }, before);
  const provider = new SecondRealityGusProvider(plan); provider.restoreState(initial.state); interleaved(provider, 3217);
  replay.installPreparedState({ planId: plan.id, frame: 3217, state: provider.saveState() });
  output.setSourcePosition(3217, 12000);
  const canonical = interleaved(provider, 121), left = new Float32Array(128), right = new Float32Array(128);
  output.render(left, right);
  for (let i = 0; i < 128; i++) {
    const rational = 12000n + BigInt(i) * 44100n, n = Number(rational / 48000n), f = Number(rational % 48000n) / 48000;
    assert.equal(left[i], Math.fround(canonical[n * 2] + (canonical[(n + 1) * 2] - canonical[n * 2]) * f));
    assert.equal(right[i], Math.fround(canonical[n * 2 + 1] + (canonical[(n + 1) * 2 + 1] - canonical[n * 2 + 1]) * f));
  }
});

test('canonical EOF clamps time, zero extends and restores prepared final continuation', async () => {
  const { plan, initial } = await setup();
  const provider = new SecondRealityGusProvider(plan); provider.restoreState(initial.state);
  const scratch = new Float32Array(16384);
  const landing = plan.durationFrames - 3;
  while (provider.positionFrames < landing) provider.renderFrames(Math.min(8192, landing - provider.positionFrames), scratch);
  const checkpoint = { planId: plan.id, frame: landing, state: provider.saveState() };
  const replay = new SecondRealityGusReplay(plan, { metadata, preparedState: checkpoint, initialState: initial });
  assert.deepEqual(stereo(replay, 29), interleaved(provider, 29));
  assert.equal(replay.positionFrames, plan.durationFrames); assert.equal(replay.ended, true);
  const terminal = replay.savePreparedState();
  assert.deepEqual(stereo(replay, 131), new Float32Array(262));
  assert.deepEqual(replay.savePreparedState(), terminal);
  assert.equal(replay.seekFrames(plan.durationFrames), plan.durationFrames);
  replay.installPreparedState(checkpoint);
  assert.equal(replay.ended, false);
  assert.deepEqual(stereo(replay, 3), new Float32Array(6));
  assert.deepEqual(replay.savePreparedState(), terminal);
  replay.reset(); assert.equal(replay.positionFrames, 0); assert.equal(replay.ended, false);
});
