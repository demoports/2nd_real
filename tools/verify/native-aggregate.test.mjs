import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const root = fileURLToPath(new URL('../..', import.meta.url));
const counts = [5599, 1885, 742, 7024, 601, 5712, 4636, 6690, 935, 3835, 617, 7779, 23036];
const stats = frames => ({ frames, exactFrames: frames, dimensionMismatches: 0, changedPixels: 0,
  comparablePixels: frames * 64000, referencePixels: frames * 64000, changedChannels: 0,
  squaredError: 0, maxChannelError: 0, exact: frames > 0 });

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'native-aggregate-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const manifest = {
    schema: 1, normalFrames: 69091,
    files: counts.map((frames, index) => ({ name: `second_${String(index + 1).padStart(3, '0')}.avi`, frames })),
    healthy: { supplementalFrames: 2586, replacedNormalFrames: 2600 },
  };
  const manifestPath = path.join(directory, 'manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  const manifestSha256 = createHash('sha256').update(fs.readFileSync(manifestPath)).digest('hex');
  const harness = Object.fromEntries(['native-compare.mjs', 'native-reference.mjs', 'common.mjs', 'native-aggregate.mjs', 'native-run.mjs']
    .map(file => [file, createHash('sha256').update(fs.readFileSync(new URL(file, import.meta.url))).digest('hex')]));
  const reports = new Map();
  for (const source of [...manifest.files, { name: 'healthy-dots', frames: 2586 }]) {
    const supplemental = source.name === 'healthy-dots', substituted = source.name === 'second_008.avi' ? 2600 : 0;
    reports.set(source.name, {
      job: source.name, manifestSha256, requestedFrames: source.frames,
      completed: true, coverageComplete: true, exact: true, productionUnchanged: true, harnessUnchanged: true,
      code: { revision: 'one-frozen-revision' }, codeAfter: { revision: 'one-frozen-revision' },
      harness: structuredClone(harness), harnessAfter: structuredClone(harness),
      total: stats(source.frames), originalNormalReference: stats(supplemental ? 0 : source.frames - substituted),
      substitutedHealthyReference: stats(substituted), supplementalHealthyReference: stats(supplemental ? source.frames : 0),
      healthyUniqueFrames: supplemental ? Array.from({ length: 2586 }, (_, index) => index) : [], scenes: {},
    });
  }
  return {
    reports,
    run() {
      const out = path.join(directory, 'run');
      fs.mkdirSync(out, { recursive: true });
      for (const [name, report] of reports) {
        const folder = path.join(out, name.replace('.avi', ''));
        fs.mkdirSync(folder, { recursive: true });
        fs.writeFileSync(path.join(folder, 'summary.json'), JSON.stringify(report));
      }
      const result = spawnSync(process.execPath, ['tools/verify/native-aggregate.mjs', '--manifest', manifestPath, '--out', out],
        { cwd: root, encoding: 'utf8' });
      assert.ok(result.status === 0 || result.status === 1, result.stderr || 'Aggregator did not write a diagnostic result');
      return { status: result.status, report: JSON.parse(fs.readFileSync(path.join(out, 'summary.json'))) };
    },
  };
}

test('aggregate accepts all 69,091 normal and 2,586 healthy epochs under one frozen revision', t => {
  const { status, report } = fixture(t).run();
  assert.equal(status, 0); assert.equal(report.exact, true); assert.equal(report.coverageComplete, true);
  assert.equal(report.primary.frames, 69091); assert.equal(report.supplementalHealthyReference.frames, 2586);
  assert.deepEqual(report.coverage.validationErrors, []);
  assert.deepEqual(Object.keys(report.harness), ['native-compare.mjs', 'native-reference.mjs', 'common.mjs', 'native-aggregate.mjs', 'native-run.mjs']);
  assert.deepEqual(report.currentHarness, report.harness);
});

test('duplicate summaries cannot conceal five omitted streams even when combined totals match', t => {
  const run = fixture(t);
  const names = [...run.reports.keys()].filter(name => name !== 'second_008.avi' && name !== 'healthy-dots');
  const originals = names.map(name => structuredClone(run.reports.get(name)));
  // This multiset preserves 69,091 normal epochs but repeats 001 four times and 011 three times.
  const copies = [0, 0, 0, 0, 5, 6, 7, 8, 9, 9, 9, 11];
  names.forEach((name, index) => run.reports.set(name, structuredClone(originals[copies[index]])));
  const { status, report } = run.run();
  assert.equal(report.primary.frames, 69091); assert.equal(report.supplementalHealthyReference.frames, 2586);
  assert.equal(status, 1); assert.equal(report.exact, false); assert.equal(report.coverageComplete, false);
  assert.ok(report.coverage.validationErrors.some(item => item.errors.some(error => error.includes('Duplicate job identity'))));
  assert.ok(report.coverage.validationErrors.some(item => item.errors.some(error => error.includes('Expected job second_002.avi'))));
});

test('incomplete, miscounted, missing and differently pinned stream reports retain diagnostics and fail coverage', async t => {
  const cases = {
    'requested count': run => { run.reports.get('second_001.avi').requestedFrames--; },
    'balanced wrong per-stream counts': run => {
      run.reports.get('second_001.avi').total.frames--;
      run.reports.get('second_002.avi').total.frames++;
    },
    'missing report': run => { run.reports.delete('second_001.avi'); },
    'incomplete status': run => { run.reports.get('second_001.avi').completed = false; },
    'recorded execution error': run => { run.reports.get('second_001.avi').error = { message: 'Interrupted decoder' }; },
    'different manifest': run => { run.reports.get('second_001.avi').manifestSha256 = 'another-manifest'; },
  };
  for (const [name, mutate] of Object.entries(cases)) await t.test(name, child => {
    const run = fixture(child); mutate(run);
    const { status, report } = run.run();
    assert.equal(status, 1); assert.equal(report.exact, false); assert.equal(report.coverageComplete, false);
    assert.ok(report.coverage.validationErrors.length > 0);
    assert.equal(report.jobs.length, 14);
  });
});

test('supplemental healthy indices reject omissions, duplicates and out-of-range replacements', async t => {
  const cases = {
    omission: frames => frames.pop(),
    duplicate: frames => { frames[100] = 99; },
    'out of range': frames => { frames[2585] = 2586; },
  };
  for (const [name, mutate] of Object.entries(cases)) await t.test(name, child => {
    const run = fixture(child); mutate(run.reports.get('healthy-dots').healthyUniqueFrames);
    const { status, report } = run.run();
    assert.equal(status, 1); assert.equal(report.coverageComplete, false); assert.equal(report.exact, false);
    assert.match(report.coverage.validationErrors.at(-1).errors.join(' '), /every index 0\.\.2585 exactly once/);
  });
});

test('exact status is required even when the numeric frame totals claim equality', t => {
  const run = fixture(t); run.reports.get('second_001.avi').exact = false;
  const { status, report } = run.run();
  assert.equal(status, 1); assert.equal(report.exact, false); assert.equal(report.jobStatusesExact, false);
});

test('a complete pixel mismatch keeps its coverage and error metrics but cannot pass', t => {
  const run = fixture(t), job = run.reports.get('second_001.avi');
  job.exact = false;
  for (const metric of [job.total, job.originalNormalReference]) {
    metric.exact = false; metric.exactFrames--; metric.changedPixels = 1;
    metric.changedChannels = 1; metric.squaredError = 1; metric.maxChannelError = 1;
  }
  const { status, report } = run.run();
  assert.equal(status, 1); assert.equal(report.exact, false); assert.equal(report.coverageComplete, true);
  assert.equal(report.primary.changedPixels, 1); assert.equal(report.primary.failedFrames, 1);
});

test('different production or harness fingerprints cannot pass complete matching metrics', async t => {
  for (const field of ['code', 'harness']) await t.test(field, child => {
    const run = fixture(child); run.reports.get('second_001.avi')[field] = { changed: true };
    const { status, report } = run.run();
    assert.equal(status, 1); assert.equal(report.exact, false);
    assert.equal(field === 'code' ? report.productionUnchanged : report.harnessUnchanged, false);
  });
  for (const field of ['codeAfter', 'harnessAfter']) await t.test(`${field} missing`, child => {
    const run = fixture(child); delete run.reports.get('second_001.avi')[field];
    const { status, report } = run.run();
    assert.equal(status, 1); assert.equal(report.exact, false);
    assert.equal(field === 'codeAfter' ? report.productionUnchanged : report.harnessUnchanged, false);
  });
  await t.test('all jobs consistently used an older aggregator', child => {
    const run = fixture(child);
    for (const job of run.reports.values()) {
      job.harness['native-aggregate.mjs'] = 'old-validator';
      job.harnessAfter['native-aggregate.mjs'] = 'old-validator';
    }
    const { status, report } = run.run();
    assert.equal(status, 1); assert.equal(report.exact, false); assert.equal(report.harnessUnchanged, false);
    assert.notEqual(report.currentHarness['native-aggregate.mjs'], 'old-validator');
  });
});
