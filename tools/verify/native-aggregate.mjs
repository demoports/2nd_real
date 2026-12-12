#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { resolve, join } from 'node:path';
import { args } from './common.mjs';
import { fileSha256 } from './native-reference.mjs';

const options = args();
if (!options.out || options.help) {
  console.log('node tools/verify/native-aggregate.mjs --out RUN_DIRECTORY [--manifest .verification/native/manifest.json]');
  process.exit(options.help ? 0 : 2);
}
const out = resolve(options.out), manifestPath = resolve(options.manifest ?? '.verification/native/manifest.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath)), manifestSha256 = await fileSha256(manifestPath);
const names = [...manifest.files.map(file => file.name.replace('.avi', '')), 'healthy-dots'];
const jobs = names.map(name => {
  const path = join(out, name, 'summary.json');
  if (!fs.existsSync(path)) return { job: name, missing: true };
  return { ...JSON.parse(fs.readFileSync(path)), path };
});
const present = jobs.filter(job => !job.missing);
for (const job of present) assert.equal(job.manifestSha256, manifestSha256, 'All jobs use the identical pinned reference manifest');
const sum = entries => {
  const result = { frames: 0, exactFrames: 0, dimensionMismatches: 0, changedPixels: 0, comparablePixels: 0,
    referencePixels: 0, changedChannels: 0, squaredError: 0, maxChannelError: 0 };
  for (const entry of entries) {
    for (const key of Object.keys(result)) if (key !== 'maxChannelError') result[key] += entry[key];
    result.maxChannelError = Math.max(result.maxChannelError, entry.maxChannelError);
  }
  return { ...result, failedFrames: result.frames - result.exactFrames,
    rmse: result.comparablePixels ? Math.sqrt(result.squaredError / (3 * result.comparablePixels)) : null,
    exact: result.frames > 0 && result.frames === result.exactFrames };
};
const normal = present.filter(job => job.job !== 'healthy-dots'), supplemental = present.filter(job => job.job === 'healthy-dots');
const primary = sum(normal.map(job => job.total)), extra = sum(supplemental.map(job => job.total));
const original = sum(normal.map(job => job.originalNormalReference)), substituted = sum(normal.map(job => job.substitutedHealthyReference));
const sameCode = present.length > 0 && present.every(job => JSON.stringify(job.code) === JSON.stringify(present[0].code));
const productionUnchanged = sameCode && present.every(job => job.productionUnchanged);
const harnessUnchanged = present.length > 0 && present.every(job => job.harness && job.harnessUnchanged
  && JSON.stringify(job.harness) === JSON.stringify(present[0].harness));
const coverageComplete = jobs.every(job => !job.missing && job.coverageComplete)
  && primary.frames === manifest.normalFrames && extra.frames === manifest.healthy.supplementalFrames
  && substituted.frames === manifest.healthy.replacedNormalFrames;
const scenes = {};
for (const job of present) for (const [name, stats] of Object.entries(job.scenes)) {
  const key = job.job === 'healthy-dots' ? `${name} (healthy supplemental epochs)` : name;
  (scenes[key] ??= []).push({ stats, job });
}
for (const [name, entries] of Object.entries(scenes)) {
  scenes[name] = { ...sum(entries.map(entry => entry.stats)), streams: entries.map(entry => entry.job.job), examples: [] };
  for (const { stats, job } of entries) for (const kind of ['worstExample', 'midpointExample']) if (stats[kind]) {
    scenes[name].examples.push({ ...stats[kind], job: job.job,
      images: Object.fromEntries(Object.entries(stats[kind].images).map(([key, image]) => [key, join(job.path, '..', image)])) });
  }
}
const report = {
  schema: 1, scope: manifest.scope, manifestPath, manifestSha256,
  clock: manifest.clock, normalization: manifest.normalization,
  coverageComplete, productionUnchanged, harnessUnchanged, harness: harnessUnchanged ? present[0].harness : null,
  code: sameCode ? present[0].code : null,
  primary, originalNormalReference: original, substitutedHealthyReference: substituted,
  supplementalHealthyReference: extra, scenes,
  coverage: { requiredNormalEpochs: manifest.normalFrames, requiredHealthyEpochs: manifest.healthy.supplementalFrames,
    excludedNonGraphics: manifest.excludedNonGraphics, intentionalReferenceSubstitution: {
      policy: manifest.healthy.policy, replacedNormalFrames: manifest.healthy.replacedNormalFrames,
      first: manifest.healthy.replacedFirst, last: manifest.healthy.replacedLast,
      normalSamplesUseDistinctHealthyFrames: new Set(normal.flatMap(job => job.healthyUniqueFrames)).size,
      supplementalDistinctHealthyFrames: new Set(supplemental.flatMap(job => job.healthyUniqueFrames)).size,
      clockFormula: manifest.healthy.formula,
    } },
  jobs: jobs.map(job => ({ job: job.job, path: job.path, missing: Boolean(job.missing), completed: job.completed,
    coverageComplete: job.coverageComplete, productionUnchanged: job.productionUnchanged,
    harness: job.harness, harnessUnchanged: job.harnessUnchanged, exact: job.exact,
    total: job.total, code: job.code, codeAfter: job.codeAfter, error: job.error })),
};
report.exact = coverageComplete && productionUnchanged && harnessUnchanged && primary.exact && extra.exact;
fs.writeFileSync(join(out, 'summary.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ out, coverageComplete, productionUnchanged, normalFrames: primary.frames,
  normalExactFrames: primary.exactFrames, healthyFrames: extra.frames, healthyExactFrames: extra.exactFrames, exact: report.exact }));
process.exitCode = report.exact ? 0 : 1;
