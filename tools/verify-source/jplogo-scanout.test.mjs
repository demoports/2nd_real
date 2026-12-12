import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { decodeIndexedAsset } from '../../js/runtime/ASSETS.js';
import { JellyEffect } from '../../js/parts/JPLOGO.js';
import { IndexedFramebuffer, resolveIndexedRaster6, vga6ToRgb8 } from '../../js/runtime/VGA.js';
import { JPLOGO_NORMAL_486_PROVENANCE, jpLogoNormal486StateAt } from '../../js/runtime/JPLOGO_TIMING.js';
import { createRenderer } from '../verify/common.mjs';
import { NATIVE_486_CLOCK_PROVENANCE } from '../../js/audio/SecondRealityNativeClock.js';
import { NORMAL_486_JPLOGO_FIRST_VISIBLE_DELAY_MS } from '../../js/runtime/LOADER_TIMING.js';
import { sceneAt } from '../../js/TIMELINE.js';

const fixtureRoot = new URL('./fixtures/', import.meta.url);
const metadata = JSON.parse(fs.readFileSync(new URL('jplogo-scanout.json', fixtureRoot)));
const asset = decodeIndexedAsset(fs.readFileSync(new URL('../../data/JPLOGO/ICEKNGDM.LBM', import.meta.url)));
const sha256 = data => createHash('sha256').update(data).digest('hex');

test('normal 486 JPLOGO source stores match palette upload and partial-row scanout in both seek directions', () => {
  const effect = new JellyEffect(asset, { pacing: '486dx33', normal486Scanout: true });
  const screen = new IndexedFramebuffer(320, 200);
  for (const entry of [...metadata.frames, ...metadata.frames.toReversed()]) {
    const state = { processLocalMs: entry.processLocalMs };
    const reference = gunzipSync(fs.readFileSync(new URL(entry.file, fixtureRoot)));
    assert.equal(sha256(reference), entry.rgbSha256);
    effect.render(screen, 0, state);
    const scanout = effect.presentationFrame(0, state);
    const actual = Buffer.from(resolveIndexedRaster6(scanout.pixels, screen.palette, scanout.paletteEvents).map(vga6ToRgb8));
    assert.equal(jpLogoNormal486StateAt(entry.processLocalMs).captureFrame, entry.captureFrame);
    assert.deepEqual(actual, reference, `native frame ${entry.captureFrame}`);
    for (let y = 0; y < 200; y++) {
      assert.deepEqual(screen.pixels.subarray(y * 320, (y + 1) * 320), scanout.pixels.subarray(y * 640, y * 640 + 320));
    }
  }
  assert.ok(effect.normalRowCache.size <= JPLOGO_NORMAL_486_PROVENANCE.rowDescriptors);
});

test('normal JPLOGO terminal scanout agrees with the independent completed source history', () => {
  const effect = new JellyEffect(asset, { pacing: '486dx33', normal486Scanout: true });
  const final = metadata.frames.at(-1);
  const page = effect.presentationFrame(0, { processLocalMs: final.processLocalMs });
  assert.deepEqual(page.pixels, effect.terminalPresentationFrame({ normal486: true }).pixels);
  assert.equal(jpLogoNormal486StateAt(final.processLocalMs + 1000).captureFrame, 799);
});

test('native JPLOGO profile is explicitly enabled only for the 486 machine', () => {
  for (const pacing of ['ideal', '386dx33']) {
    assert.equal(new JellyEffect(asset, { pacing, normal486Scanout: true }).normal486Scanout, false);
  }
  assert.equal(new JellyEffect(asset, { pacing: '486dx33' }).normal486Scanout, false);
});

test('global native clock preserves COMAN inheritance, JPLOGO partial rows and U2E handoff in both directions', async () => {
  assert.equal(NORMAL_486_JPLOGO_FIRST_VISIBLE_DELAY_MS, JPLOGO_NORMAL_486_PROVENANCE.firstFrameCycle / JPLOGO_NORMAL_486_PROVENANCE.cyclesPerMs);
  const { render } = await createRenderer({ program: 'normal', machine: '486dx33' });
  const cases = [
    ...metadata.inheritedFrames.map(entry => ({ ...entry, renderer: 'coman', width: 320, height: 200 })),
    metadata.boundaryFrames[0],
    ...metadata.frames.map(entry => ({ ...entry, picMs: metadata.dispatchPicMs + entry.processLocalMs, renderer: 'jplogo' })),
    ...metadata.heldFrames.map(entry => ({ ...entry, renderer: 'jplogo' })),
    metadata.boundaryFrames[1],
  ];
  for (const entry of [...cases, ...cases.toReversed()]) {
    const time = (entry.picMs - NATIVE_486_CLOCK_PROVENANCE.referenceEpochPicMs) / 1000;
    const scene = sceneAt(time, 'normal', '486dx33');
    assert.equal(scene.renderer, entry.renderer, `renderer at native frame ${entry.captureFrame}`);
    const actual = render(time);
    assert.equal(actual.width, entry.width ?? 320);
    assert.equal(actual.height, entry.height ?? 400);
    assert.equal(sha256(actual.rgb), entry.rgbSha256, `global native frame ${entry.captureFrame}`);
  }
});
