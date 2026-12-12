#!/usr/bin/env node
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { args, number } from './common.mjs';

const options = args();
if (options.help || !options.manifest) {
  console.log('node tools/verify/compare-capture.mjs --manifest alignment.json --out /tmp/capture-comparison [--jobs 2]\nManifest: { notes, program, machine, commonRaster:true, segments:[{name,video,offset,scaleTime,startFrame?,frames?}] }. Relative video paths resolve against the manifest. Each segment is compared once with its fixed mapping.');
  process.exit(options.help ? 0 : 2);
}
const manifestPath = resolve(options.manifest);
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
const out = resolve(options.out ?? '/tmp/second-reality-capture-comparison');
const jobs = number(options.jobs, 2, 'jobs');
if (!Number.isInteger(jobs) || jobs < 1 || jobs > 8) throw new Error('jobs must be an integer from 1 to 8');
if (!Array.isArray(manifest.segments) || !manifest.segments.length) throw new Error('No manifest segments');
const names = manifest.segments.map((segment, index) => segment.name ?? String(index).padStart(3, '0'));
if (new Set(names).size !== names.length) throw new Error('Segment output names must be unique');
await mkdir(out, { recursive: true });
await writeFile(resolve(out, 'alignment.json'), `${JSON.stringify(manifest, null, 2)}\n`);
const tool = resolve(dirname(fileURLToPath(import.meta.url)), 'compare-video.mjs');
const results = new Array(manifest.segments.length);
let next = 0;
async function worker() {
  while (next < manifest.segments.length) {
    const index = next++, segment = manifest.segments[index];
    const name = segment.name ?? String(index).padStart(3, '0');
    if (!/^[a-zA-Z0-9_-]+$/.test(name)) throw new Error(`Invalid segment name: ${name}`);
    const directory = resolve(out, name);
    const command = [tool, '--video', resolve(dirname(manifestPath), segment.video), '--offset', String(segment.offset), '--scale-time', String(segment.scaleTime ?? 1), '--out', directory,
      '--program', manifest.program ?? '1', '--machine', manifest.machine ?? '486dx33'];
    if (manifest.commonRaster) command.push('--common-raster');
    else if (manifest.expandPort) command.push('--expand-port');
    if (manifest.page) command.push('--page');
    if (segment.startFrame !== undefined) command.push('--start-frame', String(segment.startFrame));
    if (segment.frames !== undefined) command.push('--frames', String(segment.frames));
    const log = createWriteStream(resolve(out, `${name}.log`));
    const child = spawn(process.execPath, command, { stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.pipe(log, { end: false }); child.stderr.pipe(log, { end: false });
    const [code] = await once(child, 'close'); log.end();
    if (code !== 0 && code !== 1) throw new Error(`Segment ${name} failed; see ${name}.log`);
    results[index] = { name, ...JSON.parse(await readFile(resolve(directory, 'summary.json'), 'utf8')) };
    console.log(`${name}: ${results[index].exactFrames}/${results[index].comparedFrames} exact`);
  }
}
await Promise.all(Array.from({ length: Math.min(jobs, manifest.segments.length) }, worker));
const summary = { version: 1, manifest: manifestPath, notes: manifest.notes ?? null,
  excludedReferenceFiles: manifest.excludedReferenceFiles ?? [],
  comparedFrames: 0, exactFrames: 0, dimensionMismatches: 0, changedPixels: 0, totalPixels: 0,
  segments: results,
};
for (const segment of results) for (const key of ['comparedFrames', 'exactFrames', 'dimensionMismatches', 'changedPixels', 'totalPixels']) summary[key] += segment[key];
summary.exact = summary.exactFrames === summary.comparedFrames;
summary.productionCodeConsistent = new Set(results.map(s => JSON.stringify(s.code))).size === 1;
const videos = new Map();
for (const segment of results) {
  const coverage = videos.get(segment.video) ?? { video: segment.video, referenceFrames: segment.referenceFrameCount, ranges: [] };
  if (coverage.referenceFrames !== segment.referenceFrameCount) throw new Error('Reference changed between segment comparisons');
  coverage.ranges.push([segment.coverage.firstComparedFrame, segment.coverage.lastComparedFrame]);
  videos.set(segment.video, coverage);
}
summary.referenceCoverage = [...videos.values()].map(coverage => {
  coverage.ranges.sort((a, b) => a[0] - b[0]);
  let nextFrame = 0;
  coverage.gaps = []; coverage.overlaps = [];
  for (const [first, last] of coverage.ranges) {
    if (first > nextFrame) coverage.gaps.push([nextFrame, first - 1]);
    if (first < nextFrame) coverage.overlaps.push([first, Math.min(last, nextFrame - 1)]);
    nextFrame = Math.max(nextFrame, last + 1);
  }
  if (nextFrame < coverage.referenceFrames) coverage.gaps.push([nextFrame, coverage.referenceFrames - 1]);
  coverage.allFramesComparedExactlyOnce = coverage.gaps.length === 0 && coverage.overlaps.length === 0;
  return coverage;
});
summary.allSelectedVideosFullyCompared = summary.referenceCoverage.every(coverage => coverage.allFramesComparedExactlyOnce);
await writeFile(resolve(out, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
console.log(JSON.stringify({ out, comparedFrames: summary.comparedFrames, exactFrames: summary.exactFrames, exact: summary.exact, productionCodeConsistent: summary.productionCodeConsistent }));
process.exitCode = summary.exact && summary.productionCodeConsistent ? 0 : 1;
