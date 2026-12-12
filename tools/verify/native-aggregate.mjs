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
const expected = [...manifest.files.map(file => ({ job: file.name, directory: file.name.replace('.avi', ''), frames: file.frames })),
  { job: 'healthy-dots', directory: 'healthy-dots', frames: manifest.healthy.supplementalFrames }];
assert.equal(new Set(expected.map(job => job.job)).size, expected.length, 'Unique expected stream identities');
assert.equal(new Set(expected.map(job => job.directory)).size, expected.length, 'Unique expected stream directories');
const jobs = expected.map(({ job: expectedJob, directory, frames: expectedFrames }) => {
  const path = join(out, directory, 'summary.json');
  const binding = { path, expectedJob, expectedFrames };
  if (!fs.existsSync(path)) return { ...binding, job: expectedJob, missing: true };
  return { ...JSON.parse(fs.readFileSync(path)), ...binding, missing: false };
});
const present = jobs.filter(job => !job.missing);
const identityCounts = new Map();
for (const job of present) identityCounts.set(job.job, (identityCounts.get(job.job) ?? 0) + 1);
for (const job of jobs) {
  job.validationErrors = [];
  const check = (condition, message) => { if (!condition) job.validationErrors.push(message); };
  check(!job.missing, 'Missing stream summary');
  if (job.missing) continue;
  check(job.job === job.expectedJob, `Expected job ${job.expectedJob}, received ${job.job}`);
  check(identityCounts.get(job.job) === 1, `Duplicate job identity ${job.job}`);
  check(job.manifestSha256 === manifestSha256, 'Reference manifest hash differs');
  check(job.requestedFrames === job.expectedFrames, `Expected ${job.expectedFrames} requested frames`);
  check(job.total?.frames === job.expectedFrames, `Expected ${job.expectedFrames} completed frames`);
  check(job.completed === true && job.coverageComplete === true && !job.error, 'Stream comparison did not complete successfully');
  if (job.expectedJob === 'healthy-dots') {
    check(Array.isArray(job.healthyUniqueFrames)
      && job.healthyUniqueFrames.length === job.expectedFrames
      && job.healthyUniqueFrames.every((frame, index) => frame === index),
      `Healthy frame indices must contain every index 0..${job.expectedFrames - 1} exactly once`);
  }
}
const sum = entries => {
  const result = { frames: 0, exactFrames: 0, dimensionMismatches: 0, changedPixels: 0, comparablePixels: 0,
    referencePixels: 0, changedChannels: 0, squaredError: 0, maxChannelError: 0 };
  for (const entry of entries) {
    for (const key of Object.keys(result)) if (key !== 'maxChannelError') result[key] += entry?.[key] ?? 0;
    result.maxChannelError = Math.max(result.maxChannelError, entry?.maxChannelError ?? 0);
  }
  return { ...result, failedFrames: result.frames - result.exactFrames,
    rmse: result.comparablePixels ? Math.sqrt(result.squaredError / (3 * result.comparablePixels)) : null,
    exact: result.frames > 0 && result.frames === result.exactFrames };
};
const normal = present.filter(job => job.expectedJob !== 'healthy-dots'), supplemental = present.filter(job => job.expectedJob === 'healthy-dots');
const primary = sum(normal.map(job => job.total)), extra = sum(supplemental.map(job => job.total));
const original = sum(normal.map(job => job.originalNormalReference)), substituted = sum(normal.map(job => job.substitutedHealthyReference));
const sameCode = present.length > 0 && present.every(job => job.code && JSON.stringify(job.code) === JSON.stringify(present[0].code));
const productionUnchanged = sameCode && present.every(job => job.productionUnchanged === true
  && JSON.stringify(job.code) === JSON.stringify(job.codeAfter));
const currentHarness = Object.fromEntries(await Promise.all(
  ['native-compare.mjs', 'native-reference.mjs', 'common.mjs', 'native-aggregate.mjs', 'native-run.mjs']
    .map(async file => [file, await fileSha256(new URL(file, import.meta.url))]),
));
const harnessUnchanged = present.length > 0 && present.every(job => job.harness && job.harnessUnchanged === true
  && JSON.stringify(job.harness) === JSON.stringify(job.harnessAfter)
  && JSON.stringify(job.harness) === JSON.stringify(currentHarness)
  && JSON.stringify(job.harness) === JSON.stringify(present[0].harness));
const coverageComplete = jobs.every(job => job.validationErrors.length === 0)
  && primary.frames === manifest.normalFrames && extra.frames === manifest.healthy.supplementalFrames
  && substituted.frames === manifest.healthy.replacedNormalFrames;
const jobStatusesExact = jobs.every(job => !job.missing && job.completed === true && job.exact === true && job.total?.exact === true && !job.error);
const scenes = {};
for (const job of present) for (const [name, stats] of Object.entries(job.scenes ?? {})) {
  const key = job.expectedJob === 'healthy-dots' ? `${name} (healthy supplemental epochs)` : name;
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
  coverageComplete, jobStatusesExact, productionUnchanged, harnessUnchanged, currentHarness,
  harness: harnessUnchanged ? present[0].harness : null,
  code: sameCode ? present[0].code : null,
  primary, originalNormalReference: original, substitutedHealthyReference: substituted,
  supplementalHealthyReference: extra, scenes,
  coverage: { requiredNormalEpochs: manifest.normalFrames, requiredHealthyEpochs: manifest.healthy.supplementalFrames,
    validationErrors: jobs.filter(job => job.validationErrors.length).map(job => ({ expectedJob: job.expectedJob, job: job.job, errors: job.validationErrors })),
    excludedNonGraphics: manifest.excludedNonGraphics, intentionalReferenceSubstitution: {
      policy: manifest.healthy.policy, replacedNormalFrames: manifest.healthy.replacedNormalFrames,
      first: manifest.healthy.replacedFirst, last: manifest.healthy.replacedLast,
      normalSamplesUseDistinctHealthyFrames: new Set(normal.flatMap(job => job.healthyUniqueFrames ?? [])).size,
      supplementalDistinctHealthyFrames: new Set(supplemental.flatMap(job => job.healthyUniqueFrames ?? [])).size,
      clockFormula: manifest.healthy.formula,
    } },
  jobs: jobs.map(job => ({ job: job.job, expectedJob: job.expectedJob, expectedFrames: job.expectedFrames,
    requestedFrames: job.requestedFrames, validationErrors: job.validationErrors,
    path: job.path, missing: Boolean(job.missing), completed: job.completed,
    coverageComplete: job.coverageComplete, productionUnchanged: job.productionUnchanged,
    harness: job.harness, harnessUnchanged: job.harnessUnchanged, exact: job.exact,
    total: job.total, code: job.code, codeAfter: job.codeAfter, error: job.error })),
};
report.exact = coverageComplete && jobStatusesExact && productionUnchanged && harnessUnchanged && primary.exact && extra.exact;
fs.writeFileSync(join(out, 'summary.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ out, coverageComplete, productionUnchanged, normalFrames: primary.frames,
  normalExactFrames: primary.exactFrames, healthyFrames: extra.frames, healthyExactFrames: extra.exactFrames, exact: report.exact }));
process.exitCode = report.exact ? 0 : 1;
