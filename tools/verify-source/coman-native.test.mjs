import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createRenderer, sha256 } from '../verify/common.mjs';
import { ComanEffect, COMAN_MAX_TERRAIN_ADVANCES_PER_RENDER } from '../../js/parts/COMAN.js';
import { IndexedFramebuffer, resolveIndexedRaster6, vga6ToRgb8 } from '../../js/runtime/VGA.js';
import { NATIVE_486_CLOCK_PROVENANCE } from '../../js/audio/SecondRealityNativeClock.js';
import { sceneAt } from '../../js/TIMELINE.js';
const fixtureRoot = new URL('./fixtures/', import.meta.url);
const metadata = JSON.parse(fs.readFileSync(new URL('coman-native.json', fixtureRoot)));

test('normal COMAN hidden-page timing and source rise match native fixtures in both seek directions', async () => {
  const { demo } = await createRenderer();
  const effect = new ComanEffect(demo.assets.images.heightFieldBackground, demo.assets.effects.coman,
    { pacing: '486dx33', normal486Scanout: true });
  const screen = new IndexedFramebuffer();
  for (const entry of [...metadata.frames, ...metadata.frames.toReversed()]) {
    const reference = gunzipSync(fs.readFileSync(new URL(entry.file, fixtureRoot)));
    assert.equal(sha256(reference), entry.rgbSha256);
    effect.render(screen, 0, { processLocalMs: entry.processLocalMs });
    const rgb = Buffer.from(resolveIndexedRaster6(screen.pixels, screen.palette).map(vga6ToRgb8));
    assert.deepEqual(rgb, reference, `native frame ${entry.captureFrame}`);
    assert.equal(effect.renderedFrame, entry.geometryFrame);
    assert.ok(effect.lastRenderTerrainAdvanceCount <= COMAN_MAX_TERRAIN_ADVANCES_PER_RENDER);
  }
});

test('global native clock selects every COMAN fixture and its inherited loader hold', async () => {
  const { render } = await createRenderer({ program: 'normal', machine: '486dx33' });
  for (const entry of [...metadata.frames, ...metadata.frames.toReversed()]) {
    const time = (metadata.dispatchPicMs + entry.processLocalMs - NATIVE_486_CLOCK_PROVENANCE.referenceEpochPicMs) / 1000;
    assert.equal(sceneAt(time, 'normal', '486dx33').renderer, 'coman');
    assert.equal(sha256(render(time).rgb), entry.rgbSha256, `global frame ${entry.captureFrame}`);
  }
});

test('COMAN normal native schedule is opt-in and preserves the other machine profiles', async () => {
  const { demo } = await createRenderer();
  for (const pacing of ['ideal', '386dx33']) {
    const effect = new ComanEffect(demo.assets.images.heightFieldBackground, demo.assets.effects.coman,
      { pacing, normal486Scanout: true });
    assert.equal(effect.normal486Scanout, false);
  }
  const { demo: partial } = await createRenderer({ program: 'start3', machine: '486dx33' });
  assert.equal(partial.effects.coman.normal486Scanout, false);
});
