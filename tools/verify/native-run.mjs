#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { resolve, join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { args, codeState } from './common.mjs';
const options = args();
if (!options.out || options.help) {
  console.log('node tools/verify/native-run.mjs --out NEW_RUN_DIRECTORY [--workers 2] [--manifest .verification/native/manifest.json]\nCompare every normal frame and every healthy-DOTS frame, retaining each failed metric and at most two image examples per scene per stream.');
  process.exit(options.help ? 0 : 2);
}
const out = resolve(options.out), manifestPath = resolve(options.manifest ?? '.verification/native/manifest.json');
const workers = Number(options.workers ?? 2);
assert.ok(Number.isSafeInteger(workers) && workers >= 1 && workers <= 4, 'Use one to four workers');
assert.ok(!fs.existsSync(out) || fs.readdirSync(out).length === 0, 'Use an empty run directory to prevent mixed results');
fs.mkdirSync(out, { recursive: true });
const manifest = JSON.parse(fs.readFileSync(manifestPath));
const jobs = [...manifest.files.map(file => ({ name: file.name.replace('.avi', ''), args: ['--file', file.name] })),
  { name: 'healthy-dots', args: ['--healthy'] }];
const run = { manifestPath, workers, codeAtStart: codeState(), jobs: jobs.map(job => ({ name: job.name, status: 'queued' })) };
const save = () => fs.writeFileSync(join(out, 'run.json'), JSON.stringify(run, null, 2) + '\n');
save(); let cursor = 0;
async function worker() {
  while (cursor < jobs.length) {
    const index = cursor++, job = jobs[index], log = fs.createWriteStream(join(out, `${job.name}.log`));
    const process = spawn('node', ['tools/verify/native-compare.mjs', '--manifest', manifestPath,
      '--out', join(out, job.name), ...job.args], { stdio: ['ignore', 'pipe', 'pipe'] });
    run.jobs[index].status = 'running'; save();
    process.stdout.pipe(log, { end: false }); process.stderr.pipe(log, { end: false });
    const [exitCode] = await once(process, 'close'); log.end();
    run.jobs[index].status = 'finished'; run.jobs[index].exitCode = exitCode; save();
    const reportPath = join(out, job.name, 'summary.json');
    if (fs.existsSync(reportPath)) {
      const report = JSON.parse(fs.readFileSync(reportPath));
      console.error(`${job.name}: ${report.total.exactFrames}/${report.total.frames} exact, ${report.total.dimensionMismatches} dimension mismatches`);
    } else console.error(`${job.name}: no completed metrics; exit ${exitCode}`);
  }
}
await Promise.all(Array.from({ length: workers }, worker));
run.codeAtEnd = codeState(); save();
const aggregate = spawn('node', ['tools/verify/native-aggregate.mjs', '--manifest', manifestPath, '--out', out], { stdio: 'inherit' });
process.exitCode = (await once(aggregate, 'close'))[0] ?? 2;
