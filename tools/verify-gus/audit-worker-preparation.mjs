// Full normal-route worker backend smoke check; no captured PCM is consumed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { secondRealityGusEagerPreparationBackend as backend } from '../../js/audio/SecondRealityGusWorker.js';
import { secondRealityGusTransferables } from '../../js/audio/SecondRealityGusWorkerProtocol.js';
import { importTrustedGusSourcePlan } from '../../js/audio/SecondRealityGusPlan.js';
import { SecondRealityGusProvider } from '../../js/audio/SecondRealityGusProvider.js';
import { yieldSecondRealityGusPreparation } from '../../js/audio/SecondRealityGusCheckpoints.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const files = ['SecondRealityGusWorker.js', 'SecondRealityGusWorkerClient.js', 'SecondRealityGusWorkerProtocol.js',
  'SecondRealityGusCheckpoints.js', 'SecondRealityGusPlan.js', 'SecondRealityGusProvider.js',
  'SecondRealityGusReplayMetadata.js', 'GravisUltrasound.js'];
const fingerprint = () => Object.fromEntries(files.map(name => [name, sha(fs.readFileSync(path.join(root, 'js/audio', name)))]));
const before = fingerprint(), pack = fs.readFileSync(path.join(root, 'data/MAIN/DATA/REALITY.FC'));
let checkpoints = 0, lastFrame = -1, progressEvents = 0;
const context = { signal: new AbortController().signal, yieldControl: yieldSecondRealityGusPreparation,
  onProgress(progress) {
    progressEvents++;
    if (progress.phase === 'checkpoints') {
      assert.ok(progress.frame > lastFrame); lastFrame = progress.frame; checkpoints = progress.checkpoints;
    }
  } };
const start = performance.now();
const session = await backend.prepare(pack, context), preparationMs = performance.now() - start;
const metadata = backend.metadata(session);
assert.equal(metadata.durationFrames, 43488678); assert.equal(metadata.checkpointCount, 988);
assert.equal(checkpoints, 988); assert.equal(lastFrame, metadata.durationFrames);
assert.equal(metadata.checkpointIntervalFrames, 44100);
assert.ok(metadata.replayMetadata);
const assetRecord = backend.assets(session);
const buffers = secondRealityGusTransferables(assetRecord), transferredBytes = buffers.reduce((n, buffer) => n + buffer.byteLength, 0);
const received = structuredClone(assetRecord, { transfer: buffers });
assert.ok(buffers.every(buffer => buffer.byteLength === 0));
const imported = importTrustedGusSourcePlan(received, metadata.planId);
const seekResults = [];
for (const frame of [0, 1, 44099, 44100, 44101, 5000123, 21500099, 43000123, metadata.durationFrames - 1, metadata.durationFrames]) {
  const begin = performance.now();
  const result = await backend.seek(session, frame, { ...context, onProgress() {} });
  const elapsedMs = performance.now() - begin;
  assert.equal(result.frame, frame); assert.equal(result.planId, imported.id);
  assert.ok(result.catchUpFrames >= 0 && result.catchUpFrames < 44100);
  const renderer = new SecondRealityGusProvider(imported);
  renderer.restoreState(result.state);
  assert.deepEqual(renderer.saveState(), result.state);
  const output = new Float64Array(257 * 2), outputFrames = renderer.renderFrames(257, output);
  assert.equal(outputFrames, Math.min(257, metadata.durationFrames - frame));
  seekResults.push({ frame, checkpointFrame: result.checkpointFrame, catchUpFrames: result.catchUpFrames,
    elapsedMs, serializedCheckpointBytes: Buffer.byteLength(JSON.stringify(result.state)),
    consumedNativeFrames: result.state.core.renderedFrames, nextServiceTime: result.state.nextServiceTime,
    future257FramesSha256: sha(new Uint8Array(output.buffer)) });
}
backend.dispose(session);
const after = fingerprint();
assert.deepEqual(after, before, 'Code changed during full worker preparation check');
const result = { schemaVersion: 1, complete: true,
  scope: 'Full normal source-plan/index preparation and transferred-asset/checkpoint restoration smoke check. Synthetic protocol and continuation tests are separate; this is not physical-card or original-PCM equivalence.',
  planId: metadata.planId, canonicalFrames: metadata.durationFrames, checkpoints,
  checkpointIntervalFrames: 44100, progressEvents, preparationMs, transferredAssetBytes: transferredBytes,
  seekResults, codeUnchangedDuringRun: true, codeSha256: before, scorePackSha256: sha(pack),
  auditSha256: sha(fs.readFileSync(fileURLToPath(import.meta.url))),
  runtime: { node: process.version, platform: process.platform, architecture: process.arch },
  limits: ['Timing measurements use Node on this host, not browser audio deadlines.',
    'Plan generation currently has a synchronous phase; cancellation is observed at its next cooperative boundary.',
    'Checkpoints retain state and immutable RAM versions, not rendered PCM history.'] };
const output = process.argv[2] || path.join(root, '.verification/native-gus-worker-preparation-current.json');
fs.writeFileSync(output, JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify({ complete: true, preparationMs, checkpoints, transferredAssetBytes: transferredBytes,
  maximumCatchUpFrames: Math.max(...seekResults.map(item => item.catchUpFrames)), output }));
