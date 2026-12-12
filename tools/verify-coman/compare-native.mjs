import assert from 'node:assert/strict';
import fs from 'node:fs';
import { resolve } from 'node:path';
import { createRenderer, compare, png, codeState } from '../verify/common.mjs';
import { decodeRgb, videoInventory } from '../verify/native-reference.mjs';
import { ComanEffect } from '../../js/parts/COMAN.js';
import { IndexedFramebuffer, resolveIndexedRaster6, vga6ToRgb8 } from '../../js/runtime/VGA.js';
const [profilePath, reference, output] = process.argv.slice(2);
if (!output) throw new Error('Usage: node compare-native.mjs PROFILE.json REFERENCE.avi OUTPUT_DIRECTORY');
const profile = JSON.parse(fs.readFileSync(profilePath)), { demo } = await createRenderer();
const effect = new ComanEffect(demo.assets.images.heightFieldBackground, demo.assets.effects.coman,
  { pacing: '486dx33', normal486Scanout: true });
const screen = new IndexedFramebuffer(), states = new Map(profile.frames.map(frame => [frame.captureFrame, frame]));
const inventory = videoInventory(reference), code = codeState(), records = [], examples = [];
fs.mkdirSync(output, { recursive: true });
for await (const frame of decodeRgb(reference, inventory)) {
  const state = states.get(frame.index); if (!state) continue;
  effect.render(screen, 0, { processLocalMs: state.cycle / 12019 });
  assert.equal(effect.renderedFrame, state.geometryFrame);
  const candidate = { width: screen.width, height: screen.height,
    rgb: Buffer.from(resolveIndexedRaster6(screen.pixels, screen.palette).map(vga6ToRgb8)) };
  const original = { width: inventory.width, height: inventory.height, rgb: frame.rgb };
  const { diff, ...metric } = compare(original, candidate);
  records.push({ frame: frame.index, geometryFrame: state.geometryFrame, ...metric });
  if (!metric.exact && examples.length < 8) {
    examples.push(frame.index);
    for (const [label, rgb] of [['reference', frame.rgb], ['port', candidate.rgb], ['difference', diff]]) {
      fs.writeFileSync(resolve(output, `${frame.index}-${label}.png`), png(rgb, screen.width, screen.height));
    }
  }
}
assert.equal(records.length, states.size);
const summary = { provenance: profile.provenance, code, codeAfter: codeState(), comparedFrames: records.length,
  exactFrames: records.filter(frame => frame.exact).length,
  changedPixels: records.reduce((sum, frame) => sum + frame.changedPixels, 0),
  nativePixelsCompared: records.length * 320 * 200, examples };
summary.productionUnchanged = JSON.stringify(summary.code) === JSON.stringify(summary.codeAfter);
summary.exact = summary.exactFrames === summary.comparedFrames && summary.productionUnchanged;
fs.writeFileSync(resolve(output, 'frames.json'), JSON.stringify(records) + '\n');
fs.writeFileSync(resolve(output, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
console.log(JSON.stringify(summary)); process.exitCode = summary.exact ? 0 : 1;
