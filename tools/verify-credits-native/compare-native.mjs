import assert from 'node:assert/strict';
import fs from 'node:fs';
import { resolve, basename } from 'node:path';
import { createRenderer, compare, png, codeState } from '../verify/common.mjs';
import { decodeRgb, videoInventory, nativeRaster } from '../verify/native-reference.mjs';
import { CreditsEffect } from '../../js/parts/CREDITS.js';
import { IndexedFramebuffer, resolveIndexedRaster6, vga6ToRgb8 } from '../../js/runtime/VGA.js';
const [profilePath, captureDirectory, output] = process.argv.slice(2);
if (!output) throw new Error('Usage: node compare-native.mjs PROFILE.json CAPTURE_DIRECTORY OUTPUT_DIRECTORY');
const profile = JSON.parse(fs.readFileSync(profilePath)), { demo } = await createRenderer();
const effect = new CreditsEffect(demo.effects.credits.cards, demo.assets.creditsFontSource,
  { pacing: '486dx33', normal486Scanout: true });
const paletteAudit = [];
for (let card = 0; card < profile.palettes.length; card++) {
  effect.prepareNormalCard(card);
  const used = new Set(effect.normalMemory), differingUnusedComponents = [];
  for (let component = 0; component < 768; component++) {
    const actual = effect.cardPalettes[card][component] >>> 2, expected = profile.palettes[card][component];
    if (used.has(Math.floor(component / 3))) assert.equal(actual, expected, `Used original palette component ${card}:${component}`);
    else if (actual !== expected) differingUnusedComponents.push(component);
  }
  paletteAudit.push({ card, usedColors: used.size, verifiedComponents: used.size * 3, differingUnusedComponents });
}
const screen = new IndexedFramebuffer(), code = codeState(), records = [], examples = [];
fs.mkdirSync(output, { recursive: true });
for (const name of [...new Set(profile.frames.map(frame => frame.capture))]) {
  const reference = resolve(captureDirectory, name), inventory = videoInventory(reference);
  const states = new Map(profile.frames.filter(frame => frame.capture === name).map(frame => [frame.captureFrame, frame]));
  for await (const frame of decodeRgb(reference, inventory)) {
    const entry = states.get(frame.index); if (!entry) continue;
    const state = { processLocalMs: entry.cycle / 12019 };
    effect.render(screen, 0, state);
    const page = effect.presentationFrame(0, state) ?? screen;
    const candidate = nativeRaster({ width: page.width, height: page.height,
      rgb: Buffer.from(resolveIndexedRaster6(page.pixels, screen.palette).map(vga6ToRgb8)) }, inventory.width, inventory.height);
    const original = { width: inventory.width, height: inventory.height, rgb: frame.rgb };
    const { diff, ...metric } = compare(original, candidate);
    records.push({ capture: name, frame: frame.index, card: entry.card, ...metric });
    if (!metric.exact && examples.length < 12) {
      examples.push({ capture: name, frame: frame.index });
      for (const [label, rgb] of [['reference', frame.rgb], ['port', candidate.rgb], ['difference', diff]]) {
        fs.writeFileSync(resolve(output, `${basename(name, '.avi')}-${frame.index}-${label}.png`), png(rgb, inventory.width, inventory.height));
      }
    }
  }
}
assert.equal(records.length, profile.frames.length);
const summary = { provenance: profile.provenance, paletteAudit, code, codeAfter: codeState(), comparedFrames: records.length,
  exactFrames: records.filter(frame => frame.exact).length,
  changedPixels: records.reduce((sum, frame) => sum + frame.changedPixels, 0),
  nativePixelsCompared: records.reduce((sum, frame) => sum + frame.totalPixels, 0), examples };
summary.productionUnchanged = JSON.stringify(summary.code) === JSON.stringify(summary.codeAfter);
summary.exact = summary.exactFrames === summary.comparedFrames && summary.productionUnchanged;
fs.writeFileSync(resolve(output, 'frames.json'), JSON.stringify(records) + '\n');
fs.writeFileSync(resolve(output, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
console.log(JSON.stringify(summary)); process.exitCode = summary.exact ? 0 : 1;
