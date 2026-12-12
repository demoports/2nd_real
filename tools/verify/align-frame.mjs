#!/usr/bin/env node
// Diagnostic search only: never use these independent matches as an all-frame fidelity score.
import { writeFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { args, number, createRenderer, readImage, commonRaster, compare, png } from './common.mjs';
const options = args();
if (options.help || !options.reference || options.time === undefined) {
  console.log('node tools/verify/align-frame.mjs --reference original.png --time 40 --radius 1 --step 0.014285714285714 [--out /tmp/anchor]\nDiagnostic local time search only; does not count as a frame-accurate timeline comparison.');
  process.exit(options.help ? 0 : 2);
}
const center = number(options.time, 0, 'time'), radius = number(options.radius, 1, 'radius');
const step = number(options.step, 1 / 70, 'step');
if (radius < 0 || step <= 0) throw new Error('radius must be nonnegative and step positive');
const source = readImage(options.reference), renderer = await createRenderer(options);
const extent = Math.floor(radius / step), points = [];
let best;
for (let i = -extent; i <= extent; i++) {
  const time = center + i * step;
  if (time < 0) continue;
  let candidate = renderer.render(time), reference = source;
  try { ({ reference, candidate } = commonRaster(reference, candidate)); } catch { continue; }
  const { diff, ...metrics } = compare(reference, candidate, { difference: false });
  const record = { time, delta: time - center, scene: candidate.scene, ...metrics };
  points.push(record);
  if (!best || metrics.rmse < best.metrics.rmse
      || (metrics.rmse === best.metrics.rmse && Math.abs(record.delta) < Math.abs(best.metrics.delta))) {
    best = { reference, candidate, metrics: record };
  }
}
if (!best) throw new Error('No compatible frames in requested time window');
const out = resolve(options.out ?? '/tmp/second-reality-frame-anchor');
await mkdir(out, { recursive: true });
const diff = compare(best.reference, best.candidate).diff;
for (const [name, rgb] of [['reference', best.reference.rgb], ['port', best.candidate.rgb], ['difference', diff]]) {
  await writeFile(resolve(out, `${name}.png`), png(rgb, best.reference.width, best.reference.height));
}
const summary = { diagnosticOnly: true, reference: resolve(options.reference), center, radius, step,
  warning: 'An independent time search does not verify sync or the whole timeline; retain the fixed-alignment comparison.', best: best.metrics, points };
await writeFile(resolve(out, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
console.log(JSON.stringify({ out, best: best.metrics }));
