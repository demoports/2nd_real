import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSecondRealityGusCheckpointIndex } from '../../js/audio/SecondRealityGusCheckpoints.js';
import { packGusSourcePlan } from '../../js/audio/SecondRealityGusPlan.js';
import { SecondRealityGusProvider } from '../../js/audio/SecondRealityGusProvider.js';

const command = (register, value, cpuCycle = 0) => ({ register, value, cpuCycle, voice: 0, sourceIp: 0x1234 });
const group = (...commands) => ({ kind: 'initialization', timing: { supported: true }, commands });
async function plan(durationFrames = 100003) {
  const ram = Uint8Array.from([0,64,127,64,0,192,128,192,...new Array(24).fill(0)]);
  return packGusSourcePlan([
    group(command(0x4c, 0)),
    { kind: 'ram-upload', commands: [], song: 0, uploads: [{ address: 0, bytes: ram, knownMask: new Uint8Array(32).fill(1) }] },
    group(command(0x4c, 0x300), command(5, 16 * 512), command(1, 1024),
      command(9, 0xf000), command(12, 0), command(0, 8 << 8), command(14, 15 << 8, 100)),
  ], { originCpuCycle: 17, durationFrames });
}
const yieldControl = async () => {};
function render(provider, count) { const out = new Float64Array(count * 2); provider.renderFrames(count, out); return out; }

test('one-second index seeks reproduce complete provider state and future PCM including look-ahead', async () => {
  const source = await plan(), progress = [];
  const index = await buildSecondRealityGusCheckpointIndex(source, {
    Provider: SecondRealityGusProvider, yieldControl, onProgress: value => progress.push(value),
  });
  assert.equal(index.metadata.checkpointCount, 4);
  assert.deepEqual(progress.map(value => value.frame), [0, 44100, 88200, source.durationFrames]);
  for (const target of [0, 1, 44099, 44100, 44101, 88199, 88200, source.durationFrames]) {
    const expected = new SecondRealityGusProvider(source); expected.prepare(); render(expected, target);
    const prepared = await index.seek(target, { yieldControl });
    assert.equal(prepared.frame, target);
    assert.ok(prepared.catchUpFrames >= 0 && prepared.catchUpFrames < 44100);
    assert.deepEqual(prepared.state, expected.saveState());
    const restored = new SecondRealityGusProvider(source); restored.restoreState(prepared.state);
    assert.deepEqual(render(restored, 257), render(expected, 257));
    assert.deepEqual(restored.saveState(), expected.saveState());
    prepared.state.core.voices[0].volume = 0;
  }
  const again = await index.seek(44100);
  const expected = new SecondRealityGusProvider(source); render(expected, 44100);
  assert.deepEqual(again.state, expected.saveState(), 'mutating a returned state cannot corrupt the retained index');
});

test('index build and seek cancel cooperatively without replacing the retained checkpoints', async () => {
  const source = await plan(), controller = new AbortController();
  await assert.rejects(buildSecondRealityGusCheckpointIndex(source, {
    Provider: SecondRealityGusProvider, signal: controller.signal, yieldControl,
    onProgress(progress) { if (progress.frame === 44100) controller.abort(); },
  }), { name: 'AbortError' });
  const index = await buildSecondRealityGusCheckpointIndex(source, { Provider: SecondRealityGusProvider, yieldControl });
  const seeking = new AbortController();
  await assert.rejects(index.seek(44099, { signal: seeking.signal, yieldControl,
    onProgress() { seeking.abort(); } }), { name: 'AbortError' });
  assert.equal((await index.seek(44100)).catchUpFrames, 0);
  for (const bad of [-1, 0.5, Infinity, source.durationFrames + 1]) await assert.rejects(index.seek(bad), RangeError);
  index.dispose();
  await assert.rejects(index.seek(0), /disposed/);
});

test('index only retains complete snapshots and no rendered PCM history', async () => {
  const source = await plan(44101);
  let yielded = 0;
  const index = await buildSecondRealityGusCheckpointIndex(source, { Provider: SecondRealityGusProvider,
    yieldControl: async () => { yielded++; } });
  assert.equal(yielded, 3);
  assert.deepEqual(Object.keys(index).sort(), ['dispose', 'metadata', 'seek']);
  const result = await index.seek(44100);
  assert.equal(result.state.core.ram, null, 'immutable RAM is referenced through the plan version');
  assert.deepEqual(Object.keys(result).sort(), ['catchUpFrames', 'checkpointFrame', 'frame', 'planId', 'state']);
});
