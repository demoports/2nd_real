import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRenderer, readImage, compare, sha256 } from '../verify/common.mjs';
import { ForestEffect } from '../../js/parts/SCROLLERS.js';
import { vga6ToRgb8 } from '../../js/runtime/VGA.js';
import { NATIVE_486_CLOCK_PROVENANCE } from '../../js/audio/SecondRealityNativeClock.js';
import { sceneAt } from '../../js/TIMELINE.js';

const fixtureRoot = new URL('../verify-forest/fixtures/', import.meta.url);
const metadata = JSON.parse(readFileSync(new URL('frames.json', fixtureRoot)));

test('normal 486 FOREST matches inherited PANIC, scattered writes, released text tail and dim fade', async () => {
  const { demo } = await createRenderer();
  const effect = new ForestEffect(demo.assets, {
    pacing: '486dx33', normal486Scanout: true, inherited: demo.effects.panic,
  });
  const cases = [...metadata.fixtures,
    metadata.fixtures.find(entry => entry.frame === 2100),
    metadata.fixtures.find(entry => entry.frame === 437)];
  for (const entry of cases) {
    const reference = readImage(fileURLToPath(new URL(entry.file, fixtureRoot)));
    assert.equal(sha256(reference.rgb), entry.sha256Rgb);
    const scanout = effect.presentationFrame(0, { processLocalMs: entry.processLocalMs });
    const rgb = Buffer.from(scanout.resolvedRgb6.map(vga6ToRgb8));
    assert.equal(compare(reference, { width: scanout.width, height: scanout.height, rgb },
      { difference: false }).changedPixels, 0, `native frame ${entry.frame}`);
  }
});

test('FOREST calibrated presentation is normal-route 486 only and preserves its completed page', async () => {
  const { demo } = await createRenderer();
  for (const options of [{ pacing: 'ideal' }, { pacing: '386dx33' }, { pacing: '486dx33', standalone: true }]) {
    const effect = new ForestEffect(demo.assets, { ...options, normal486Scanout: true });
    assert.equal(effect.normal486Scanout, false);
    assert.equal(effect.presentationFrame(20, { processLocalMs: 20000 }), null);
  }
  const effect = new ForestEffect(demo.assets, { pacing: '486dx33', normal486Scanout: true, inherited: demo.effects.panic });
  assert.equal(effect.presentationFrame(20), null);
  effect.render(demo.screen, 20);
  const pixels = Buffer.from(demo.screen.pixels), palette = Buffer.from(demo.screen.palette);
  for (const entry of metadata.fixtures) effect.presentationFrame(0, { processLocalMs: entry.processLocalMs });
  assert.deepEqual(Buffer.from(demo.screen.pixels), pixels);
  assert.deepEqual(Buffer.from(demo.screen.palette), palette);
});


test('global native music clock selects FOREST fixtures at their independent capture epochs', async () => {
  const { render } = await createRenderer({ program: 'normal', machine: '486dx33' });
  for (const entry of metadata.fixtures) {
    const picMs = metadata.dispatchPicMs + entry.processLocalMs;
    const time = (picMs - NATIVE_486_CLOCK_PROVENANCE.referenceEpochPicMs) / 1000;
    const scene = sceneAt(time, 'normal', '486dx33');
    assert.equal(scene.renderer, 'forest');
    assert.ok(Math.abs(scene.processLocalMs - entry.processLocalMs) < 1e-7);
    const actual = render(time);
    assert.equal(sha256(actual.rgb), entry.sha256Rgb, `global native frame ${entry.frame}`);
  }
});
