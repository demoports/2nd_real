import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRenderer, readImage, compare, sha256 } from '../verify/common.mjs';
import { LensEffect } from '../../js/parts/LENS.js';
import { vga6ToRgb8 } from '../../js/runtime/VGA.js';
import { NATIVE_486_CLOCK_PROVENANCE } from '../../js/audio/SecondRealityNativeClock.js';
import { sceneAt } from '../../js/TIMELINE.js';

const fixtureRoot = new URL('../verify-lens/fixtures/', import.meta.url);
const metadata = JSON.parse(readFileSync(new URL('frames.json', fixtureRoot)));

test('normal 486 LENS matches inherited FOREST, source write order, partial mode frames and palettes', async () => {
  const { demo } = await createRenderer();
  const effect = new LensEffect(demo.assets.effects.lens, {
    pacing: '486dx33', normal486Scanout: true, inherited: demo.effects.forest,
  });
  const cases = [...metadata.fixtures,
    metadata.fixtures.find(entry => entry.frame === 2971),
    metadata.fixtures.find(entry => entry.frame === 2447)];
  for (const entry of cases) {
    const reference = readImage(fileURLToPath(new URL(entry.file, fixtureRoot)));
    assert.equal(sha256(reference.rgb), entry.sha256Rgb);
    const scanout = effect.presentationFrame(0, { processLocalMs: entry.processLocalMs });
    const rgb = Buffer.from(scanout.resolvedRgb6.map(vga6ToRgb8));
    assert.equal(compare(reference, { width: scanout.width, height: scanout.height, rgb },
      { difference: false }).changedPixels, 0, `native frame ${entry.frame}`);
  }
});

test('LENS calibrated presentation is normal-route 486 only and preserves its completed page', async () => {
  const { demo } = await createRenderer();
  for (const options of [{ pacing: 'ideal' }, { pacing: '386dx33' }, { pacing: '486dx33', standalone: true }]) {
    const effect = new LensEffect(demo.assets.effects.lens, { ...options, normal486Scanout: true });
    assert.equal(effect.normal486Scanout, false);
    assert.equal(effect.presentationFrame(20, { processLocalMs: 20000 }), null);
  }
  const effect = new LensEffect(demo.assets.effects.lens, { pacing: '486dx33', normal486Scanout: true, inherited: demo.effects.forest });
  assert.equal(effect.presentationFrame(20), null);
  effect.render(demo.screen, 20);
  const pixels = Buffer.from(demo.screen.pixels), palette = Buffer.from(demo.screen.palette);
  for (const entry of metadata.fixtures) effect.presentationFrame(0, { processLocalMs: entry.processLocalMs });
  assert.deepEqual(Buffer.from(demo.screen.pixels), pixels);
  assert.deepEqual(Buffer.from(demo.screen.palette), palette);
});


test('global native music clock selects LENS fixtures at their independent capture epochs', async () => {
  const { render } = await createRenderer({ program: 'normal', machine: '486dx33' });
  for (const entry of metadata.fixtures) {
    const picMs = metadata.dispatchPicMs + entry.processLocalMs;
    const time = (picMs - NATIVE_486_CLOCK_PROVENANCE.referenceEpochPicMs) / 1000;
    const scene = sceneAt(time, 'normal', '486dx33');
    assert.equal(scene.renderer, 'lens');
    assert.ok(Math.abs(scene.processLocalMs - entry.processLocalMs) < 1e-7);
    const actual = render(time);
    assert.equal(sha256(actual.rgb), entry.sha256Rgb, `global native frame ${entry.frame}`);
  }
});
