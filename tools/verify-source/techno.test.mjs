import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRenderer, readImage, expand, compare, sha256 } from '../verify/common.mjs';
import { vga6ToRgb8 } from '../../js/runtime/VGA.js';
import { TechnoEffect } from '../../js/parts/TECHNO.js';

const fixtureRoot = new URL('../verify-techno/fixtures/', import.meta.url);
const metadata = JSON.parse(readFileSync(new URL('frames.json', fixtureRoot)));

test('normal 486 TECHNO matches original phase gates, palette waits, scroll and partial scanouts', async () => {
  const { demo } = await createRenderer({ program: 'normal' });
  const effect = demo.effects.techno;
  assert.equal(effect.normal486Scanout, true);
  const cases = [...metadata.fixtures, metadata.fixtures.find(entry => entry.frame === 7023),
    metadata.fixtures.find(entry => entry.frame === 5069)];
  for (const entry of cases) {
    const reference = readImage(fileURLToPath(new URL(entry.file, fixtureRoot)));
    assert.equal(sha256(reference.rgb), entry.sha256Rgb);
    for (const processClock of [true, false]) {
      const frame = effect.presentationFrame(entry.localFrame / 70,
        processClock ? { processLocalMs: entry.processLocalMs } : {});
      const rgb = Buffer.from(frame.resolvedRgb6.map(vga6ToRgb8));
      const actual = expand({ width: frame.width, height: frame.height, rgb }, reference.width, reference.height);
      assert.equal(compare(reference, actual, { difference: false }).changedPixels, 0,
        `${entry.capture}:${entry.frame} (${processClock ? 'process' : 'retrace'} clock)`);
    }
  }
});

test('TECHNO calibration is opt-in for 486 and does not replace its inherited framebuffer', async () => {
  const { demo } = await createRenderer();
  const { demo: partial } = await createRenderer({ program: '2', machine: '486dx33' });
  assert.equal(partial.effects.techno.normal486Scanout, false);
  for (const pacing of ['ideal', '386dx33']) {
    const effect = new TechnoEffect({ ...demo.assets.effects.techno, pacing, normal486Scanout: true });
    assert.equal(effect.normal486Scanout, false);
  }
  const effect = demo.effects.techno;
  effect.normal486Scanout = true;
  effect.render(demo.screen, 2000 / 70);
  const inherited = Buffer.from(demo.screen.pixels);
  const palette = Buffer.from(demo.screen.palette);
  for (const entry of metadata.fixtures) effect.presentationFrame(0, { processLocalMs: entry.processLocalMs });
  assert.deepEqual(Buffer.from(demo.screen.pixels), inherited);
  assert.deepEqual(Buffer.from(demo.screen.palette), palette);
});
