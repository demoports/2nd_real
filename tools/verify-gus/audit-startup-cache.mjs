// Independent source-synthesis oracle versus the actual cached worker backend.
// The oracle consumes no cached plan/checkpoint bytes or captured device/PCM data.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { execFileSync } from 'node:child_process';

const root = fileURLToPath(new URL('../../', import.meta.url));
const script = fileURLToPath(import.meta.url), sha = bytes => createHash('sha256').update(bytes).digest('hex');
const options = {};
for (let i = 2; i < process.argv.length; i++) {
  const name = process.argv[i];
  if (['--oracle-only', '--reuse-oracle', '--benchmark-only'].includes(name)) options[name] = true;
  else if (['--directory', '--output'].includes(name) && process.argv[i + 1]) options[name] = process.argv[++i];
  else throw new Error(`Unknown/incomplete option: ${name}`);
}
const directory = path.resolve(options['--directory'] ?? path.join(root, '.verification/gus-startup-cache'));
const output = path.resolve(options['--output'] ?? path.join(root, 'verification/native-gus-startup-cache.json'));
const oracleFile = path.join(directory, 'oracle.json'), statesFile = path.join(directory, 'oracle-states.jsonl.gz');
const pack = fs.readFileSync(path.join(root, 'data/MAIN/DATA/REALITY.FC'));
const baselineFile = 'verification/native-gus-vendor-provider.json';
const historicalFile = 'verification/native-gus-worker-preparation.json';
const baseline = JSON.parse(fs.readFileSync(path.join(root, baselineFile)));
const historical = JSON.parse(fs.readFileSync(path.join(root, historicalFile)));
const dependencyFiles = [...new Set([
  ...Object.keys(JSON.parse(fs.readFileSync(path.join(root, 'verification/native-stmik-gus-source-timed-waveform.json'))).provenance.codeSha256)
    .filter(file => file.startsWith('js/audio/')),
  'js/audio/SecondRealityGusPlan.js', 'js/audio/SecondRealityGusProvider.js', 'js/audio/GravisUltrasound.js',
  'js/audio/SecondRealityGusReplayMetadata.js',
])].sort();
const fingerprint = files => Object.fromEntries(files.map(file => [file, sha(fs.readFileSync(path.join(root, file)))]));
const canonical = value => JSON.stringify(value, (_key, v) => {
  if (ArrayBuffer.isView(v)) return [...v];
  if (v && typeof v === 'object' && !Array.isArray(v)) return Object.fromEntries(Object.keys(v).sort().map(key => [key, v[key]]));
  return v;
});
const digestState = state => sha(canonical(state));
const moduleAt = file => import(pathToFileURL(path.join(root, file)));
assert.equal(new Uint8Array(new Uint16Array([1]).buffer)[0], 1, 'PCM digest requires a little-endian host');
assert.equal(sha(pack), baseline.inputs.packSha256);

function localAssetFetch(log) {
  return async (resource, init = {}) => {
    if (init.signal?.aborted) throw init.signal.reason;
    const url = new URL(resource instanceof Request ? resource.url : resource, pathToFileURL(root));
    if (url.protocol !== 'file:') throw new Error(`Unexpected network dependency: ${url}`);
    const file = fileURLToPath(url);
    if (!file.startsWith(root)) throw new Error('Asset escaped repository');
    const start = performance.now(), bytes = await fs.promises.readFile(file);
    if (init.signal?.aborted) throw init.signal.reason;
    log.push({ file: path.relative(root, file), bytes: bytes.length, sha256: sha(bytes), readMs: performance.now() - start });
    return new Response(bytes, { status: 200 });
  };
}
async function cachedSession() {
  const fetches = [], progress = [], previousFetch = globalThis.fetch;
  globalThis.fetch = localAssetFetch(fetches);
  const start = performance.now();
  try {
    const { secondRealityGusPreparationBackend: backend } = await moduleAt('js/audio/SecondRealityGusWorker.js');
    const context = { signal: new AbortController().signal, onProgress: p => progress.push({ ...p }),
      yieldControl: () => new Promise(resolve => setImmediate(resolve)), fetch: globalThis.fetch };
    const session = await backend.prepare(pack, context), prepareMs = performance.now() - start;
    const metadata = backend.metadata(session);
    assert.equal(metadata.planId, baseline.inputs.planId);
    assert.equal(metadata.durationFrames, baseline.output.frames);
    assert.equal(metadata.checkpointCount, 988);
    assert.ok(fetches.length >= 2, 'Audit requires the actual compiled-plan and checkpoint asset loading path');
    return { backend, session, context, metadata, fetches, progress, prepareMs };
  } finally { globalThis.fetch = previousFetch; }
}

if (options['--benchmark-only']) {
  const run = await cachedSession();
  const start = performance.now(), initial = await run.backend.seek(run.session, 0, run.context);
  assert.equal(initial.frame, 0);
  run.backend.dispose(run.session);
  console.log(JSON.stringify({ prepareMs: run.prepareMs, initialSeekMs: performance.now() - start,
    checkpointCount: run.metadata.checkpointCount, planId: run.metadata.planId, fetches: run.fetches }));
} else {
  fs.mkdirSync(directory, { recursive: true });
  let oracle, states;
  if (!options['--reuse-oracle']) {
    const before = fingerprint(dependencyFiles), began = performance.now();
    const { prepareNormal486GusPlan } = await moduleAt('js/audio/SecondRealityGusPlan.js');
    const { SecondRealityGusProvider } = await moduleAt('js/audio/SecondRealityGusProvider.js');
    const { createSecondRealityGusReplayMetadata } = await moduleAt('js/audio/SecondRealityGusReplayMetadata.js');
    const plan = await prepareNormal486GusPlan(pack), sourcePlanMs = performance.now() - began;
    assert.equal(plan.id, baseline.inputs.planId);
    const metadataStart = performance.now(), replayMetadata = await createSecondRealityGusReplayMetadata(pack);
    const replayMetadataMs = performance.now() - metadataStart;
    const prehistoryStart = performance.now(), provider = new SecondRealityGusProvider(plan); provider.prepare();
    const prehistoryMs = performance.now() - prehistoryStart, renderStart = performance.now();
    const scratch = new Float64Array(44100 * 2), pcm = createHash('sha256');
    states = [];
    for (;;) {
      const frame = provider.positionFrames, state = provider.saveState();
      states.push({ frame, state, stateSha256: digestState(state) });
      if (provider.ended) break;
      const count = Math.min(44100, plan.durationFrames - frame);
      assert.equal(provider.renderFrames(count, scratch), count);
      pcm.update(Buffer.from(scratch.buffer, 0, count * 16));
      if (states.length % 200 === 0) console.log(JSON.stringify({ phase: 'source-oracle', checkpoints: states.length, frame: provider.positionFrames }));
    }
    assert.equal(states.length, 988); assert.equal(provider.positionFrames, baseline.output.frames);
    const pcmSha256 = pcm.digest('hex'); assert.equal(pcmSha256, baseline.output.sha256);
    assert.equal(provider.statistics.unknownAudibleRAMReads, 0);
    assert.deepEqual(fingerprint(dependencyFiles), before, 'Source model changed during oracle generation');
    const bytes = gzipSync(states.map(record => `${JSON.stringify(record)}\n`).join(''), { level: 9 });
    fs.writeFileSync(statesFile, bytes);
    oracle = { schema: 1, complete: true, planId: plan.id, durationFrames: plan.durationFrames, checkpoints: states.length,
      packSha256: sha(pack), sourceFiles: before, pcmSha256, statesSha256: sha(bytes),
      checkpointDigest: sha(states.map(s => `${s.frame}:${s.stateSha256}\n`).join('')),
      replayMetadataSha256: sha(canonical(replayMetadata)), providerStatistics: provider.statistics,
      sourcePlanMs, replayMetadataMs, prehistoryMs, sourceSynthesisMs: performance.now() - renderStart,
      totalOracleMs: performance.now() - began,
      referenceVendorReportSha256: sha(fs.readFileSync(path.join(root, baselineFile))),
      scope: 'Fresh source-generated plan, direct uninterrupted provider synthesis, one-second snapshots; no startup cache or captured audio/state input.' };
    fs.writeFileSync(oracleFile, `${JSON.stringify(oracle, null, 2)}\n`);
    console.log(JSON.stringify({ phase: 'source-oracle-complete', checkpoints: states.length, pcmSha256, totalOracleMs: oracle.totalOracleMs }));
  } else {
    oracle = JSON.parse(fs.readFileSync(oracleFile));
    const bytes = fs.readFileSync(statesFile); assert.equal(sha(bytes), oracle.statesSha256);
    assert.equal(oracle.complete, true); assert.equal(oracle.packSha256, sha(pack));
    assert.equal(oracle.referenceVendorReportSha256, sha(fs.readFileSync(path.join(root, baselineFile))));
    assert.deepEqual(fingerprint(dependencyFiles), oracle.sourceFiles);
    assert.equal(oracle.pcmSha256, baseline.output.sha256);
    states = gunzipSync(bytes).toString().trimEnd().split('\n').map(line => JSON.parse(line));
    assert.equal(states.length, 988);
    for (const record of states) assert.equal(digestState(record.state), record.stateSha256);
  }
  if (!options['--oracle-only']) {
    // Backend imports its real authenticated artifact decoders. Local fetch only
    // replaces HTTP delivery; no decoded values or checkpoint targets are fed in.
    const files = fs.readdirSync(path.join(root, 'js/audio')).filter(name => name.endsWith('.js')).map(name => `js/audio/${name}`);
    const before = fingerprint(files), run = await cachedSession();
    assert.equal(sha(canonical(run.metadata.replayMetadata)), oracle.replayMetadataSha256);
    const { importTrustedGusSourcePlan } = await moduleAt('js/audio/SecondRealityGusPlan.js');
    const { SecondRealityGusProvider } = await moduleAt('js/audio/SecondRealityGusProvider.js');
    const plan = importTrustedGusSourcePlan(run.backend.assets(run.session), run.metadata.planId);
    const renderer = new SecondRealityGusProvider(plan), outputFrames = new Float64Array(44100 * 2);
    const pcm = createHash('sha256'), checkpointHash = createHash('sha256');
    let comparedFrames = 0, exactStates = 0, exactNextStates = 0;
    const compareStart = performance.now();
    for (let index = 0; index < states.length; index++) {
      const expected = states[index], result = await run.backend.seek(run.session, expected.frame, run.context);
      assert.equal(result.checkpointFrame, expected.frame); assert.equal(result.catchUpFrames, 0);
      assert.deepEqual(result.state, expected.state, `Checkpoint at ${expected.frame}`);
      checkpointHash.update(`${expected.frame}:${digestState(result.state)}\n`); exactStates++;
      renderer.restoreState(result.state);
      const count = index + 1 < states.length ? states[index + 1].frame - expected.frame : 0;
      assert.equal(renderer.renderFrames(count, outputFrames), count);
      pcm.update(Buffer.from(outputFrames.buffer, 0, count * 16)); comparedFrames += count;
      assert.deepEqual(renderer.saveState(), states[Math.min(index + 1, states.length - 1)].state,
        `Checkpoint continuation after ${expected.frame}`); exactNextStates++;
      if (index % 200 === 0) console.log(JSON.stringify({ phase: 'cached-continuation', checkpoints: exactStates, comparedFrames }));
    }
    const pcmSha256 = pcm.digest('hex'), checkpointDigest = checkpointHash.digest('hex');
    assert.equal(comparedFrames, oracle.durationFrames); assert.equal(pcmSha256, oracle.pcmSha256);
    assert.equal(checkpointDigest, oracle.checkpointDigest);
    const continuations = [];
    for (const prior of historical.seekResults) {
      const begin = performance.now(), result = await run.backend.seek(run.session, prior.frame, run.context);
      const seekMs = performance.now() - begin;
      assert.equal(result.checkpointFrame, prior.checkpointFrame); assert.equal(result.catchUpFrames, prior.catchUpFrames);
      renderer.restoreState(result.state);
      const samples = new Float64Array(514); renderer.renderFrames(257, samples);
      const hash = sha(Buffer.from(samples.buffer)); assert.equal(hash, prior.future257FramesSha256);
      continuations.push({ frame: prior.frame, checkpointFrame: result.checkpointFrame, catchUpFrames: result.catchUpFrames,
        stateSha256: digestState(result.state), future257FramesSha256: hash, seekMs });
    }
    run.backend.dispose(run.session);
    const cachedCompareMs = performance.now() - compareStart;
    const freshProcesses = [];
    for (let trial = 0; trial < 3; trial++) {
      const start = performance.now();
      const stdout = execFileSync(process.execPath, ['--no-warnings', script, '--benchmark-only'], { cwd: root, encoding: 'utf8' });
      freshProcesses.push({ trial, processWallMs: performance.now() - start, ...JSON.parse(stdout.trim()) });
    }
    assert.deepEqual(fingerprint(files), before, 'Audio code changed during cached backend audit');
    const report = { schema: 1, complete: true, exact: true,
      scope: 'Actual cached worker backend versus fresh source-only eager synthesis; all saved states and the entire Float64 PCM stream via consecutive checkpoint continuations.',
      planId: plan.id, canonicalFrames: comparedFrames, checkpointCount: exactStates, exactNextStates,
      pcmSha256, checkpointDigest, metadataExact: true, arbitrarySeekContinuations: continuations,
      performance: { currentCachedPrepareMs: run.prepareMs, cachedCompareMs,
        sourceOracle: { planMs: oracle.sourcePlanMs, prehistoryMs: oracle.prehistoryMs, synthesisMs: oracle.sourceSynthesisMs, totalMs: oracle.totalOracleMs },
        historicalEagerPreparationMs: historical.preparationMs, freshProcesses },
      artifactFetches: run.fetches, progress: run.progress,
      provenance: { packSha256: sha(pack), sourceOracleSha256: sha(fs.readFileSync(oracleFile)),
        sourceStatesSha256: oracle.statesSha256, referenceVendorReportSha256: sha(fs.readFileSync(path.join(root, baselineFile))),
        historicalEagerReportSha256: sha(fs.readFileSync(path.join(root, historicalFile))),
        artifactGenerators: fingerprint(['tools/verify-gus/build-compiled-plan.mjs', 'tools/verify-gus/build-checkpoint-asset.mjs']),
        artifactProfiles: fingerprint(['js/audio/SecondRealityGusCompiledPlanManifest.js', 'js/audio/SecondRealityGusCheckpointAssetProfile.js']),
        checkpointGenerationReportSha256: sha(fs.readFileSync(path.join(root, 'verification/native-gus-checkpoint-asset.json'))),
        sourceFiles: oracle.sourceFiles, audioFiles: before, auditSha256: sha(fs.readFileSync(script)) },
      runtime: { node: process.version, platform: process.platform, architecture: process.arch },
      limits: ['Fresh-process timings include Node startup and local asset delivery, not browser networking or cold OS disk caches.',
        'Oracle and cached continuations use the same declared vendor GF1 arithmetic; this checks cache preservation, not physical-card PCM identity.',
        'Historical reports are read-only targets; no cached state is an oracle input. Startup assets contain no PCM stream; checkpoints retain the two consumed look-ahead samples required for exact adapter restoration.'] };
    fs.mkdirSync(path.dirname(output), { recursive: true }); fs.writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`);
    console.log(JSON.stringify({ complete: true, exact: true, checkpointCount: exactStates, comparedFrames, pcmSha256,
      cachedPrepareMs: run.prepareMs, freshProcessMs: freshProcesses.map(p => p.processWallMs), output }));
  }
}
