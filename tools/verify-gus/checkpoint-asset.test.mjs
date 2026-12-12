import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { loadSecondRealityGusCheckpointIndex } from '../../js/audio/SecondRealityGusCheckpointAsset.js';
import { SECOND_REALITY_GUS_CHECKPOINT_ASSET as profile } from '../../js/audio/SecondRealityGusCheckpointAssetProfile.js';

const root = new URL('../../', import.meta.url), sha = data => createHash('sha256').update(data).digest('hex');
const encoded = fs.readFileSync(new URL('data/audio/normal-486-gus-checkpoints.json.gz', root));
const decoded = gunzipSync(encoded), source = { id: profile.planId, durationFrames: profile.durationFrames };
const yieldControl = async () => {};
class NeverConstructProvider { constructor() { throw new Error('Index loading constructed a synth'); } }

test('checkpoint artifact matches pinned content and current synth/provider/schema dependencies', () => {
  assert.equal(encoded.length, profile.encodedBytes); assert.equal(sha(encoded), profile.encodedSha256);
  assert.equal(decoded.length, profile.decodedBytes); assert.equal(sha(decoded), profile.sha256);
  assert.equal(profile.checkpointCount, 988); assert.equal(profile.checkpointIntervalFrames, 44100);
  assert.deepEqual(Object.keys(profile.checkpointDependencies).sort(),
    ['GravisUltrasound.js', 'SecondRealityGusCheckpoints.js', 'SecondRealityGusProvider.js']);
  for (const [file, expected] of Object.entries(profile.checkpointDependencies)) {
    assert.equal(sha(fs.readFileSync(new URL(`js/audio/${file}`, root))), expected,
      `${file} changed; regenerate with node tools/verify-gus/build-checkpoint-asset.mjs`);
  }
  const report = JSON.parse(fs.readFileSync(new URL('verification/native-gus-checkpoint-asset.json', root)));
  assert.equal(report.generatorSha256, sha(fs.readFileSync(new URL('tools/verify-gus/build-checkpoint-asset.mjs', root))));
  assert.equal(report.statesContainRAM, false); assert.equal(report.statesContainPCMHistory, false);
});

test('compressed and HTTP-expanded assets load all checkpoints without creating or rendering a synth', async t => {
  for (const bytes of [encoded, decoded]) {
    t.mock.method(globalThis, 'fetch', async () => new Response(bytes));
    const progress = [];
    const index = await loadSecondRealityGusCheckpointIndex(source, { Provider: NeverConstructProvider, yieldControl,
      onProgress: p => progress.push(p) });
    assert.equal(index.metadata.checkpointCount, 988); assert.equal(index.metadata.durationFrames, 43488678);
    assert.equal(progress[0].frame, 0); assert.equal(progress.at(-1).frame, 43488678);
    assert.equal(progress.at(-1).fraction, 1);
    await assert.rejects(index.seek(-1), RangeError);
    index.dispose(); await assert.rejects(index.seek(0), /disposed/);
    t.mock.restoreAll();
  }
});

test('asset integrity, identity, HTTP and cancellation failures never return an index', async t => {
  const changed = Buffer.from(decoded); changed[100] ^= 1;
  for (const bytes of [changed, decoded.subarray(1), encoded.subarray(0, -8)]) {
    t.mock.method(globalThis, 'fetch', async () => new Response(bytes));
    await assert.rejects(loadSecondRealityGusCheckpointIndex(source, { Provider: NeverConstructProvider, yieldControl }));
    t.mock.restoreAll();
  }
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async () => { requests++; return new Response(encoded); });
  await assert.rejects(loadSecondRealityGusCheckpointIndex({ ...source, id: 'wrong' }), /pinned source plan/);
  assert.equal(requests, 0);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(loadSecondRealityGusCheckpointIndex(source, { signal: controller.signal }), { name: 'AbortError' });
  t.mock.restoreAll();
  t.mock.method(globalThis, 'fetch', async () => new Response('missing', { status: 404 }));
  await assert.rejects(loadSecondRealityGusCheckpointIndex(source), /HTTP 404/);
});
