#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { resolve } from 'node:path';
import { once } from 'node:events';
import { args, createRenderer, compare, png, codeState } from './common.mjs';
import { fileSha256, videoInventory, decodeRgb, nativeRaster, completedFrameAt } from './native-reference.mjs';

const options = args();
if (options.help || (!options.file && !options.healthy)) {
  console.log('node tools/verify/native-compare.mjs --file second_001.avi [--manifest .verification/native/manifest.json] [--out DIRECTORY]\nUse --healthy instead of --file for the supplemental complete healthy-DOTS epoch sweep. Every sample is rendered through the global normal-route native clock. Exit0 requires exact pixels, full coverage and unchanged production files.');
  process.exit(options.help ? 0 : 2);
}
assert.ok(!(options.file && options.healthy), 'Select one comparison stream');
const manifestPath = resolve(options.manifest ?? '.verification/native/manifest.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath));
assert.equal(manifest.schema, 1);
const healthyOnly = Boolean(options.healthy), job = healthyOnly ? 'healthy-dots' : options.file;
const source = healthyOnly ? null : manifest.files.find(file => file.name === options.file);
assert.ok(healthyOnly || source, `Unknown normal reference stream ${options.file}`);
const out = resolve(options.out ?? `.verification/native/comparison/${job.replace('.avi', '')}`);
fs.mkdirSync(out, { recursive: true });
const expectedFrames = healthyOnly ? manifest.healthy.supplementalFrames : source.frames;
const harnessState = async () => Object.fromEntries(await Promise.all(
  ['native-compare.mjs', 'native-reference.mjs', 'common.mjs', 'native-aggregate.mjs', 'native-run.mjs']
    .map(async file => [file, await fileSha256(new URL(file, import.meta.url))]),
));
const harness = await harnessState();
const code = codeState(), renderer = await createRenderer({ program: 'normal', machine: '486dx33' });
const scenes = new Map(renderer.demo.scenes.map(scene => [scene.id, scene]));
const needsHealthy = healthyOnly || source.clock.some(frame => frame.picMs >= manifest.healthy.firstPicMs && frame.picMs < manifest.healthy.endPicMs);
let healthyFd;
if (needsHealthy) {
  assert.equal(await fileSha256(manifest.healthy.cache), manifest.healthy.cacheSha256, 'Healthy reference cache hash');
  assert.equal(fs.statSync(manifest.healthy.cache).size, manifest.healthy.supplementalFrames * 192000);
  healthyFd = fs.openSync(manifest.healthy.cache, 'r');
}
const healthyRgb = frame => {
  const rgb = Buffer.alloc(192000);
  assert.equal(fs.readSync(healthyFd, rgb, 0, rgb.length, frame * rgb.length), rgb.length, 'Complete healthy RGB cache frame');
  return rgb;
};
const emptyStats = () => ({ frames: 0, exactFrames: 0, dimensionMismatches: 0, changedPixels: 0,
  comparablePixels: 0, referencePixels: 0, changedChannels: 0, squaredError: 0, maxChannelError: 0 });
const add = (stats, metric, reference) => {
  stats.frames++; stats.exactFrames += Number(metric.exact);
  stats.dimensionMismatches += Number(Boolean(metric.dimensionMismatch));
  stats.referencePixels += reference.width * reference.height;
  if (!metric.dimensionMismatch) {
    stats.changedPixels += metric.changedPixels; stats.comparablePixels += metric.totalPixels;
    stats.changedChannels += metric.changedChannels;
    stats.squaredError += metric.rmse ** 2 * metric.totalPixels * 3;
    stats.maxChannelError = Math.max(stats.maxChannelError, metric.maxError);
  }
};
const finish = stats => ({ ...stats, failedFrames: stats.frames - stats.exactFrames,
  rmse: stats.comparablePixels ? Math.sqrt(stats.squaredError / (stats.comparablePixels * 3)) : null,
  exact: stats.frames > 0 && stats.exactFrames === stats.frames });
const summary = { schema: 1, job, manifestPath, manifestSha256: await fileSha256(manifestPath),
  code, harness, clock: manifest.clock, normalization: manifest.normalization,
  requestedFrames: expectedFrames, completed: false, coverageComplete: false,
  healthyReferencePolicy: manifest.healthy.policy,
  total: emptyStats(), originalNormalReference: emptyStats(), substitutedHealthyReference: emptyStats(),
  supplementalHealthyReference: emptyStats(), scenes: {}, referenceFiles: healthyOnly
    ? [{ path: manifest.healthy.path, sha256: manifest.healthy.sha256 }]
    : [{ path: source.path, sha256: source.sha256 }],
};
if (!healthyOnly && needsHealthy) summary.referenceFiles.push({ path: manifest.healthy.path, sha256: manifest.healthy.sha256 });
const metrics = fs.createWriteStream(resolve(out, 'frames.jsonl'));
const examples = new Map(), usedHealthyFrames = new Set();
let lastProgress = Date.now(), error;
async function sample(clock, raw, referenceFile, referenceFrame, category) {
  const picMs = healthyOnly ? clock.mappedPicMs : clock.picMs;
  const time = (picMs - manifest.clock.referenceEpochPicMs) / 1000;
  assert.ok(time >= 0 && Number.isFinite(time));
  const reference = { width: clock.width, height: clock.height, rgb: raw };
  const rendered = renderer.render(time), candidate = nativeRaster(rendered, reference.width, reference.height);
  const metric = compare(reference, candidate, { difference: false });
  const record = { captureFile: healthyOnly ? 'healthy-second_003.avi' : source.name,
    frame: clock.frame, picMs, portTime: time, referenceFile, referenceFrame,
    referenceKind: category, scene: rendered.scene, localTime: rendered.localTime,
    sourceRaster: [rendered.width, rendered.height], referenceRaster: [reference.width, reference.height],
    expansion: candidate.expansion ?? null, ...metric };
  if (!metrics.write(JSON.stringify(record) + '\n')) await once(metrics, 'drain');
  add(summary.total, metric, reference); add(summary[category], metric, reference);
  const scene = summary.scenes[rendered.scene] ??= { ...emptyStats(), firstPicMs: picMs, lastPicMs: picMs };
  add(scene, metric, reference); scene.lastPicMs = picMs;
  if (!metric.exact) {
    const sceneSpec = scenes.get(rendered.scene), midpoint = (sceneSpec.startTime + sceneSpec.endTime) / 2;
    const distance = Math.abs(time - midpoint), score = metric.dimensionMismatch ? Infinity : metric.rmse;
    const old = examples.get(rendered.scene) ?? {};
    const save = () => ({ reference: { ...reference, rgb: Buffer.from(reference.rgb) },
      candidate: { width: candidate.width, height: candidate.height, rgb: Buffer.from(candidate.rgb) }, record, distance, score });
    if (!old.worst || score > old.worst.score) old.worst = save();
    if (!old.midpoint || distance < old.midpoint.distance) old.midpoint = save();
    examples.set(rendered.scene, old);
  }
  if (summary.total.frames % 1000 === 0 || Date.now() - lastProgress > 15000) {
    console.error(`${job}: ${summary.total.frames}/${expectedFrames}, ${summary.total.exactFrames} exact; ${rendered.scene}`);
    lastProgress = Date.now();
  }
}
try {
  if (healthyOnly) {
    for (const clock of manifest.healthy.clock) {
      usedHealthyFrames.add(clock.frame);
      await sample(clock, healthyRgb(clock.frame), 'healthy-second_003.avi', clock.frame, 'supplementalHealthyReference');
    }
  } else {
    assert.equal(await fileSha256(source.path), source.sha256, 'Normal reference video hash');
    const inventory = videoInventory(source.path, source.clock);
    for await (const frame of decodeRgb(source.path, inventory)) {
      const clock = source.clock[frame.index];
      if (clock.picMs >= manifest.healthy.firstPicMs && clock.picMs < manifest.healthy.endPicMs) {
        const healthy = completedFrameAt(manifest.healthy.clock, clock.picMs);
        assert.equal(clock.width, healthy.width); assert.equal(clock.height, healthy.height);
        usedHealthyFrames.add(healthy.frame);
        await sample(clock, healthyRgb(healthy.frame), 'healthy-second_003.avi', healthy.frame, 'substitutedHealthyReference');
      } else await sample(clock, frame.rgb, source.name, frame.index, 'originalNormalReference');
    }
  }
  assert.equal(summary.total.frames, expectedFrames, 'Every requested native epoch was compared');
  summary.completed = true; summary.coverageComplete = true;
} catch (caught) {
  error = caught; summary.error = { message: caught.message, stack: caught.stack };
} finally {
  metrics.end(); await once(metrics, 'finish');
  if (healthyFd !== undefined) fs.closeSync(healthyFd);
}
for (const key of ['total', 'originalNormalReference', 'substitutedHealthyReference', 'supplementalHealthyReference']) summary[key] = finish(summary[key]);
for (const [name, stats] of Object.entries(summary.scenes)) {
  summary.scenes[name] = finish(stats);
  for (const [kind, example] of Object.entries(examples.get(name) ?? {})) {
    const prefix = `${name}-${kind}`, images = {};
    for (const [label, frame] of [['reference', example.reference], ['port', example.candidate]]) {
      images[label] = `${prefix}-${label}.png`;
      fs.writeFileSync(resolve(out, images[label]), png(frame.rgb, frame.width, frame.height));
    }
    if (!example.record.dimensionMismatch) {
      images.difference = `${prefix}-difference.png`;
      fs.writeFileSync(resolve(out, images.difference), png(compare(example.reference, example.candidate).diff, example.reference.width, example.reference.height));
    }
    summary.scenes[name][`${kind}Example`] = { ...example.record, images };
  }
}
summary.healthyUniqueFrames = [...usedHealthyFrames].sort((a, b) => a - b);
summary.codeAfter = codeState();
summary.productionUnchanged = JSON.stringify(summary.code) === JSON.stringify(summary.codeAfter);
summary.harnessAfter = await harnessState();
summary.harnessUnchanged = JSON.stringify(summary.harness) === JSON.stringify(summary.harnessAfter);
summary.exact = summary.completed && summary.total.exact && summary.productionUnchanged && summary.harnessUnchanged;
fs.writeFileSync(resolve(out, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
console.log(JSON.stringify({ out, job, frames: summary.total.frames, exactFrames: summary.total.exactFrames,
  dimensionMismatches: summary.total.dimensionMismatches, productionUnchanged: summary.productionUnchanged, exact: summary.exact }));
if (error) console.error(error);
process.exitCode = summary.exact ? 0 : error ? 2 : 1;
