import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRenderer, readImage, compare, expand, sha256 } from '../verify/common.mjs';
import { PanicEffect } from '../../js/parts/PANIC.js';
import { vga6ToRgb8 } from '../../js/runtime/VGA.js';
import { NATIVE_486_CLOCK_PROVENANCE } from '../../js/audio/SecondRealityNativeClock.js';
import { sceneAt } from '../../js/TIMELINE.js';

const fixtureRoot = new URL('../verify-panic/fixtures/', import.meta.url);
const metadata = JSON.parse(readFileSync(new URL('frames.json', fixtureRoot)));

test('normal 486 PANIC matches inherited raster, VGA word latches, overlapping copies, close and pulse', async () => {
  const { demo } = await createRenderer();
  const effect = new PanicEffect(demo.effects.panic.troll, { pacing: '486dx33', normal486Scanout: true });
  const cases = [...metadata.fixtures, metadata.fixtures[5], metadata.fixtures[0]];
  for (const entry of cases) {
    const reference = readImage(fileURLToPath(new URL(entry.file, fixtureRoot)));
    assert.equal(sha256(reference.rgb), entry.sha256Rgb);
    const scanout = effect.presentationFrame(0, { processLocalMs: entry.processLocalMs });
    const rgb = Buffer.from(scanout.resolvedRgb6.map(vga6ToRgb8));
    const actual = expand({ width: scanout.width, height: scanout.height, rgb }, entry.width, entry.height);
    assert.equal(compare(reference, actual, { difference: false }).changedPixels, 0, `native ${entry.capture}:${entry.frame}`);
  }
});

test('PANIC calibrated presentation requires normal 486 opt-in and leaves the completed page untouched', async () => {
  const { demo } = await createRenderer();
  for (const pacing of ['ideal', '386dx33']) {
    const effect = new PanicEffect(demo.effects.panic.troll, { pacing, normal486Scanout: true });
    assert.equal(effect.normal486Scanout, false);
    assert.equal(effect.presentationFrame(20, { processLocalMs: 2000 }), null);
  }
  const effect = new PanicEffect(demo.effects.panic.troll, { pacing: '486dx33', normal486Scanout: true });
  assert.equal(effect.presentationFrame(20), null);
  effect.render(demo.screen, 2);
  const pixels = Buffer.from(demo.screen.pixels), palette = Buffer.from(demo.screen.palette);
  for (const entry of metadata.fixtures) effect.presentationFrame(0, { processLocalMs: entry.processLocalMs });
  assert.deepEqual(Buffer.from(demo.screen.pixels), pixels);
  assert.deepEqual(Buffer.from(demo.screen.palette), palette);
});

test('global native clock selects PANIC fixtures at original capture epochs', async () => {
  const { render } = await createRenderer({ program: 'normal', machine: '486dx33' });
  for (const entry of metadata.fixtures) {
    const picMs = metadata.dispatchPicMs + entry.processLocalMs;
    const time = (picMs - NATIVE_486_CLOCK_PROVENANCE.referenceEpochPicMs) / 1000;
    const scene = sceneAt(time, 'normal', '486dx33');
    assert.equal(scene.renderer, 'panic');
    assert.ok(Math.abs(scene.processLocalMs - entry.processLocalMs) < 1e-7);
    const actual = expand(render(time), entry.width, entry.height);
    assert.equal(sha256(actual.rgb), entry.sha256Rgb, `global native ${entry.capture}:${entry.frame}`);
  }
});
