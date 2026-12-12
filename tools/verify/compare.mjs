#!/usr/bin/env node
import { writeFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { args, readImage, compare, expand, commonRaster, png } from './common.mjs';
const options = args();
if (options.help || !options.reference || !options.candidate) {
  console.log('node tools/verify/compare.mjs --reference original.png --candidate port.png [--expand-port] [--out /tmp/comparison]');
  process.exit(options.help ? 0 : 2);
}
let reference = readImage(options.reference);
let candidate = readImage(options.candidate);
if (options['common-raster']) ({ reference, candidate } = commonRaster(reference, candidate));
if (options['expand-port']) candidate = expand(candidate, reference.width, reference.height);
const { diff, ...metrics } = compare(reference, candidate);
const out = resolve(options.out ?? '/tmp/second-reality-comparison');
await mkdir(out, { recursive: true });
if (diff) await writeFile(resolve(out, 'difference.png'), png(diff, reference.width, reference.height));
const summary = { reference: resolve(options.reference), candidate: resolve(options.candidate), referenceExpansion: reference.expansion ?? null, expansion: candidate.expansion ?? null, ...metrics };
await writeFile(resolve(out, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
console.log(JSON.stringify(summary, null, 2));
process.exitCode = metrics.exact ? 0 : 1;
