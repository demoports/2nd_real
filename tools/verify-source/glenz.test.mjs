import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import test from 'node:test';
import { GlenzEffect } from '../../js/parts/GLENZ.js';
import { decodeIndexedAsset } from '../../js/runtime/ASSETS.js';
import { IndexedFramebuffer, vga6ToRgb8 } from '../../js/runtime/VGA.js';
import { createSecondRealityEffects } from '../../js/SECONDREALITY.js';
import { createRenderer } from '../verify/common.mjs';

test('GLENZ matches three independent native emulator snapshots with one fixed source-state phase', () => {
  const manifest = JSON.parse(fs.readFileSync(new URL('./fixtures/glenz.json', import.meta.url)));
  const background = decodeIndexedAsset(fs.readFileSync(new URL('../../data/GLENZ/FC.LBM', import.meta.url)));
  const title = decodeIndexedAsset(fs.readFileSync(new URL('../../data/BEG/SRTITLE.LBM', import.meta.url)));
  const effect = new GlenzEffect(background, title, { pacing: '486dx33' });
  const screen = new IndexedFramebuffer();
  for (const snapshot of manifest.frames) {
    const expected = gunzipSync(fs.readFileSync(new URL(`./fixtures/${snapshot.file}`, import.meta.url)));
    assert.equal(createHash('sha256').update(expected).digest('hex'), snapshot.rgbSha256);
    assert.equal(expected.length, snapshot.width * snapshot.height * 3);
    effect.render(screen, snapshot.localRetrace / 70);
    const actual = Buffer.alloc(expected.length);
    for (let pixel = 0; pixel < screen.pixels.length; pixel += 1) {
      const color = screen.pixels[pixel] * 3;
      for (let channel = 0; channel < 3; channel += 1) {
        actual[pixel * 3 + channel] = vga6ToRgb8(screen.palette[color + channel] >>> 2);
      }
    }
    assert.deepEqual(actual, expected, `native capture frame ${snapshot.captureFrame}`);
  }
});

test('normal486 GLENZ reproduces independent native scanout fixtures through forward, backward, and cold seeks', () => {
  const manifest = JSON.parse(fs.readFileSync(new URL('./fixtures/glenz-scanout.json', import.meta.url)));
  const background = decodeIndexedAsset(fs.readFileSync(new URL('../../data/GLENZ/FC.LBM', import.meta.url)));
  const title = decodeIndexedAsset(fs.readFileSync(new URL('../../data/BEG/SRTITLE.LBM', import.meta.url)));
  const effect = new GlenzEffect(background, title, { pacing: '486dx33', normal486Scanout: true });
  const screen = new IndexedFramebuffer();
  // The first render is a cold seek near the scene end. Reverse traversal
  // then crosses the skipped-pass, framebuffer-clear, and palette-fade phases.
  const sequence = [manifest.frames.at(-2), ...manifest.frames, ...manifest.frames.toReversed()];
  for (const snapshot of sequence) {
    const expected = gunzipSync(fs.readFileSync(new URL(`./fixtures/${snapshot.file}`, import.meta.url)));
    assert.equal(expected.length, snapshot.width * snapshot.height * 3);
    assert.equal(createHash('sha256').update(expected).digest('hex'), snapshot.rgbSha256);
    const time = snapshot.localRetrace / 70;
    effect.render(screen, time);
    const frame = effect.presentationFrame(time);
    assert.ok(frame?.resolvedRgb6);
    const actual = Buffer.alloc(frame.resolvedRgb6.length);
    for (let channel = 0; channel < actual.length; channel += 1) actual[channel] = vga6ToRgb8(frame.resolvedRgb6[channel]);
    assert.deepEqual(actual, expected, `native capture frame ${snapshot.captureFrame}`);
    assert.ok(effect.scanout.pending.size <= 2, 'Only active source spans are retained');
  }
  effect.reset();
  const snapshot = manifest.frames[4];
  effect.render(screen, snapshot.localRetrace / 70);
  const rgb = Uint8Array.from(effect.presentationFrame(snapshot.localRetrace / 70).resolvedRgb6, vga6ToRgb8);
  assert.deepEqual(Buffer.from(rgb), gunzipSync(fs.readFileSync(new URL(`./fixtures/${snapshot.file}`, import.meta.url))));
});

test('GLENZ scanout is opt-in for the normal486 profile and preserves the zoom presentation', () => {
  const background = decodeIndexedAsset(fs.readFileSync(new URL('../../data/GLENZ/FC.LBM', import.meta.url)));
  const title = decodeIndexedAsset(fs.readFileSync(new URL('../../data/BEG/SRTITLE.LBM', import.meta.url)));
  const screen = new IndexedFramebuffer();
  for (const options of [{ pacing: '486dx33' }, { pacing: 'ideal', normal486Scanout: true }, { pacing: '386dx33', normal486Scanout: true }]) {
    const effect = new GlenzEffect(background, title, options);
    effect.render(screen, 600 / 70);
    assert.equal(effect.normal486Scanout, false);
    assert.equal(effect.presentationFrame(600 / 70), null);
    assert.equal(effect.scanout, null);
  }
  const normal = new GlenzEffect(background, title, { pacing: '486dx33', normal486Scanout: true });
  normal.render(screen, 0);
  assert.equal(normal.presentationFrame(0).height, 400);
  assert.equal(normal.scanout, null);
});

test('registry scopes GLENZ timing to normal486 and replaces a reused partial-route effect', async () => {
  const { demo } = await createRenderer({ program: '2', machine: '486dx33' });
  assert.equal(demo.effects.glenz.normal486Scanout, false);
  const normal = createSecondRealityEffects(demo.assets, {
    program: 'normal', pacing: '486dx33', reuse: demo.effects, reuseProgram: 'start2',
  });
  assert.equal(normal.glenz.normal486Scanout, true);
  assert.notEqual(normal.glenz, demo.effects.glenz);
  for (const pacing of ['ideal', '386dx33']) {
    const effects = createSecondRealityEffects(demo.assets, { program: 'normal', pacing });
    assert.equal(effects.glenz.normal486Scanout, false);
  }
});
