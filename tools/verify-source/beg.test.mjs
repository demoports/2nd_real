import assert from 'node:assert/strict';
import fs from 'node:fs';
import { gunzipSync } from 'node:zlib';
import test from 'node:test';
import { createRenderer, expand, sha256 } from '../verify/common.mjs';
import { NATIVE_486_CLOCK_PROVENANCE } from '../../js/audio/SecondRealityNativeClock.js';
import { BegLogoEffect } from '../../js/parts/BEG.js';
import { IndexedFramebuffer } from '../../js/runtime/VGA.js';

test('BEG title, partial mode change and music-loader hold match native frames through the global clock', async () => {
  const metadata = JSON.parse(fs.readFileSync(new URL('../verify-beg/fixtures/frames.json', import.meta.url)));
  const { render } = await createRenderer();
  for (const entry of [...metadata.frames, ...metadata.frames.toReversed()]) {
    const expected = gunzipSync(fs.readFileSync(new URL(`../verify-beg/fixtures/${entry.file}`, import.meta.url)));
    assert.equal(sha256(expected), entry.rgbSha256);
    const picMs = metadata.provenance.dispatchPicMs + entry.processLocalMs;
    const actual = expand(render((picMs - NATIVE_486_CLOCK_PROVENANCE.referenceEpochPicMs) / 1000), entry.width, entry.height);
    assert.deepEqual(actual.rgb, expected, `${entry.capture}:${entry.frame}`);
  }
});

test('BEG native schedule requires process time and excludes other machines and settled partial starts', async () => {
  const { demo } = await createRenderer();
  const screen = new IndexedFramebuffer(), effect = demo.effects.beg;
  const legacy = new BegLogoEffect(effect.asset, effect.inheritedPamPalette, { pacing: '486dx33' });
  effect.render(screen, 1); const expected = screen.pixels.slice(), palette = screen.palette.slice();
  legacy.render(screen, 1);
  assert.deepEqual(screen.pixels, expected); assert.deepEqual(screen.palette, palette);
  for (const options of [{ pacing: 'ideal' }, { pacing: '386dx33' }, { pacing: '486dx33', settled: true }]) {
    assert.equal(new BegLogoEffect(effect.asset, effect.inheritedPamPalette, { ...options, normal486Scanout: true }).normal486Scanout, false);
  }
});
