import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createRenderer, sha256 } from '../verify/common.mjs';
import { nativeRaster } from '../verify/native-reference.mjs';
import { CreditsEffect } from '../../js/parts/CREDITS.js';
import { creditsNormal486StateAt, CREDITS_NORMAL_486_PROVENANCE } from '../../js/runtime/CREDITS_TIMING.js';
import { IndexedFramebuffer, resolveIndexedRaster6, vga6ToRgb8 } from '../../js/runtime/VGA.js';
import { NATIVE_486_CLOCK_PROVENANCE } from '../../js/audio/SecondRealityNativeClock.js';
import { sceneAt } from '../../js/TIMELINE.js';
const fixtureRoot = new URL('./fixtures/', import.meta.url);
const metadata = JSON.parse(fs.readFileSync(new URL('credits-native.json', fixtureRoot)));

test('native credits reproduce all nine transient double splits and their neighbors in both seek directions', async () => {
  const { demo } = await createRenderer();
  const effect = new CreditsEffect(demo.effects.credits.cards, demo.assets.creditsFontSource,
    { pacing: '486dx33', normal486Scanout: true });
  const screen = new IndexedFramebuffer();
  assert.equal(metadata.frames.filter(frame => frame.resets.length === 2).length, 9);
  for (const entry of [...metadata.frames, ...metadata.frames.toReversed()]) {
    const reference = gunzipSync(fs.readFileSync(new URL(entry.file, fixtureRoot)));
    assert.equal(sha256(reference), entry.rgbSha256);
    const state = { processLocalMs: entry.processLocalMs };
    effect.render(screen, 0, state);
    const page = effect.presentationFrame(0, state) ?? screen;
    const actual = nativeRaster({ width: page.width, height: page.height,
      rgb: Buffer.from(resolveIndexedRaster6(page.pixels, screen.palette).map(vga6ToRgb8)) }, entry.width, entry.height);
    assert.deepEqual(actual.rgb, reference, `${entry.capture} frame ${entry.captureFrame}`);
    const native = creditsNormal486StateAt(entry.processLocalMs);
    assert.equal(native.card, entry.card);
    assert.deepEqual(native.resets, entry.resets);
  }
});

test('global native clock preserves credits mode changes and transient split scans', async () => {
  const { render } = await createRenderer({ program: 'normal', machine: '486dx33' });
  for (const entry of [...metadata.frames, ...metadata.frames.toReversed()]) {
    const time = (metadata.dispatchPicMs + entry.processLocalMs - NATIVE_486_CLOCK_PROVENANCE.referenceEpochPicMs) / 1000;
    assert.equal(sceneAt(time, 'normal', '486dx33').renderer, 'credits');
    const actual = nativeRaster(render(time), entry.width, entry.height);
    assert.equal(sha256(actual.rgb), entry.rgbSha256, `global ${entry.capture} frame ${entry.captureFrame}`);
  }
});

test('credits terminal handoff and machine isolation use the explicit native profile', async () => {
  const { demo } = await createRenderer();
  const options = { pacing: '486dx33', normal486Scanout: true };
  const effect = new CreditsEffect(demo.effects.credits.cards, demo.assets.creditsFontSource, options);
  const screen = new IndexedFramebuffer();
  effect.renderFinalHandoff(screen);
  const final = metadata.frames.at(-1);
  assert.equal(sha256(Buffer.from(resolveIndexedRaster6(screen.pixels, screen.palette).map(vga6ToRgb8))), final.rgbSha256);
  assert.equal(creditsNormal486StateAt(final.processLocalMs + 1000).cycle, CREDITS_NORMAL_486_PROVENANCE.lastFrameCycle);
  const authored = new CreditsEffect(demo.effects.credits.cards, demo.assets.creditsFontSource, { pacing: '486dx33' });
  const other = new IndexedFramebuffer();
  effect.render(screen, 1); authored.render(other, 1);
  assert.deepEqual(screen.pixels, other.pixels);
  assert.deepEqual(screen.palette, other.palette);
  assert.equal(effect.presentationFrame(1), null);
  for (const pacing of ['ideal', '386dx33']) {
    assert.equal(new CreditsEffect(demo.effects.credits.cards, demo.assets.creditsFontSource,
      { pacing, normal486Scanout: true }).normal486Scanout, false);
  }
  const { demo: partial } = await createRenderer({ program: 'start3', machine: '486dx33' });
  assert.equal(partial.effects.credits.normal486Scanout, false);
});
