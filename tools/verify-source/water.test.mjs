import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRenderer, readImage, compare, sha256 } from '../verify/common.mjs';
import { WaterEffect } from '../../js/parts/SCROLLERS.js';
import { vga6ToRgb8 } from '../../js/runtime/VGA.js';
import { WATER_NORMAL_486_PROVENANCE } from '../../js/runtime/WATER_PACING.js';

const fixtureRoot = new URL('../verify-water/fixtures/', import.meta.url);
const metadata = JSON.parse(readFileSync(new URL('frames.json', fixtureRoot)));

test('normal 486 WATER matches original scattered writes and partial palette uploads', async () => {
  const { demo } = await createRenderer();
  const effect = new WaterEffect(demo.assets, { pacing: '486dx33', normal486Scanout: true });
  const cases = [...metadata.fixtures,
    metadata.fixtures.find(entry => entry.frame === 3601),
    metadata.fixtures.find(entry => entry.frame === 2600)];
  for (const entry of cases) {
    const reference = readImage(fileURLToPath(new URL(entry.file, fixtureRoot)));
    assert.equal(sha256(reference.rgb), entry.sha256Rgb);
    const scanout = effect.presentationFrame(0, { processLocalMs: entry.processLocalMs });
    const rgb = Buffer.from(scanout.resolvedRgb6.map(vga6ToRgb8));
    assert.equal(compare(reference, { width: scanout.width, height: scanout.height, rgb },
      { difference: false }).changedPixels, 0, `native frame${entry.frame}`);
  }
  assert.equal(WATER_NORMAL_486_PROVENANCE.firstVisiblePicMs,
    metadata.dispatchPicMs + metadata.fixtures.find(entry => entry.frame === 2600).processLocalMs);
});

test('WATER scanout requires explicit normal 486 process time and preserves its completed page', async () => {
  const { demo } = await createRenderer();
  for (const pacing of ['ideal', '386dx33']) {
    const effect = new WaterEffect(demo.assets, { pacing, normal486Scanout: true });
    assert.equal(effect.normal486Scanout, false);
    assert.equal(effect.presentationFrame(20, { processLocalMs: 40000 }), null);
  }
  const effect = new WaterEffect(demo.assets, { pacing: '486dx33', normal486Scanout: true });
  assert.equal(effect.presentationFrame(20), null);
  effect.render(demo.screen, 20);
  const pixels = Buffer.from(demo.screen.pixels), palette = Buffer.from(demo.screen.palette);
  for (const entry of metadata.fixtures) effect.presentationFrame(0, { processLocalMs: entry.processLocalMs });
  assert.deepEqual(Buffer.from(demo.screen.pixels), pixels);
  assert.deepEqual(Buffer.from(demo.screen.palette), palette);
});
