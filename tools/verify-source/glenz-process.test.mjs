import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import test from 'node:test';
import { GlenzEffect } from '../../js/parts/GLENZ.js';
import { glenzNormal486ProcessStateAt, glenzNormal486CompletedScans, GLENZ_NORMAL_486_PROCESS_PROVENANCE } from '../../js/runtime/GLENZ_PROCESS.js';
import { decodeIndexedAsset } from '../../js/runtime/ASSETS.js';
import { IndexedFramebuffer, vga6ToRgb8 } from '../../js/runtime/VGA.js';

function renderer(options = { pacing: '486dx33', normal486Scanout: true }) {
  const background = decodeIndexedAsset(fs.readFileSync(new URL('../../data/GLENZ/FC.LBM', import.meta.url)));
  const title = decodeIndexedAsset(fs.readFileSync(new URL('../../data/BEG/SRTITLE.LBM', import.meta.url)));
  return new GlenzEffect(background, title, options);
}

test('GLENZ process clock matches independent title, partial wipe, mode transition, backdrop, and vector fixtures', () => {
  const manifest = JSON.parse(fs.readFileSync(new URL('./fixtures/glenz-process.json', import.meta.url)));
  const effect = renderer(), screen = new IndexedFramebuffer();
  for (const snapshot of [...manifest.frames, ...manifest.frames.toReversed()]) {
    const expected = gunzipSync(fs.readFileSync(new URL(`./fixtures/${snapshot.file}`, import.meta.url)));
    assert.equal(expected.length, snapshot.width * snapshot.height * 3);
    assert.equal(createHash('sha256').update(expected).digest('hex'), snapshot.rgbSha256);
    const state = { processLocalMs: snapshot.processLocalMs };
    // Local time is deliberately unrelated: the explicit process clock owns
    // this API, while legacy local-retrace fixtures cover the other path.
    effect.render(screen, 0, state);
    const frame = effect.presentationFrame(0, state);
    assert.equal(frame.width, snapshot.width); assert.equal(frame.height, snapshot.height);
    const actual = Buffer.from(Uint8Array.from(frame.resolvedRgb6, vga6ToRgb8));
    assert.deepEqual(actual, expected, `${snapshot.capture}:${snapshot.captureFrame}`);
  }
  const snapshot = manifest.frames.at(-2);
  const state = { processLocalMs: snapshot.processLocalMs };
  effect.render(screen, 0, state);
  effect.render(screen, 546 / 70);
  effect.render(screen, 0, state);
  const rgb = Uint8Array.from(effect.presentationFrame(0, state).resolvedRgb6, vga6ToRgb8);
  assert.deepEqual(Buffer.from(rgb), gunzipSync(fs.readFileSync(new URL(`./fixtures/${snapshot.file}`, import.meta.url))), 'Switching clock APIs invalidates cached scanout');
});

test('GLENZ completed-scan clock retains the prior scan until completion and ends ownership at TUNNEL dispatch', () => {
  const scans = glenzNormal486CompletedScans();
  assert.equal(scans.length, 3054);
  for (const index of [452, 453, 499, 500, 504, 902, 903, 3053]) {
    assert.equal(glenzNormal486ProcessStateAt(scans[index] - 0.001).index, index - 1);
    assert.equal(glenzNormal486ProcessStateAt(scans[index]).index, index);
    assert.equal(glenzNormal486ProcessStateAt(scans[index] + 0.001).index, index);
  }
  assert.equal(glenzNormal486ProcessStateAt(0).phase, 'title');
  const end = GLENZ_NORMAL_486_PROCESS_PROVENANCE.processDurationMs;
  assert.equal(glenzNormal486ProcessStateAt(end - 0.001).owned, true);
  assert.equal(glenzNormal486ProcessStateAt(end).owned, false);
  for (const value of [-1, NaN, Infinity]) assert.throws(() => glenzNormal486ProcessStateAt(value), RangeError);
});

test('uncalibrated GLENZ profiles ignore the optional normal-process clock', () => {
  const a = new IndexedFramebuffer(), b = new IndexedFramebuffer();
  for (const options of [{ pacing: '486dx33' }, { pacing: 'ideal', normal486Scanout: true }, { pacing: '386dx33', normal486Scanout: true }]) {
    const effect = renderer(options);
    effect.render(a, 100 / 70);
    effect.render(b, 100 / 70, { processLocalMs: 0 });
    assert.deepEqual(a.pixels, b.pixels);
    assert.deepEqual(a.palette, b.palette);
    assert.equal(effect.presentationFrame(100 / 70, { processLocalMs: 0 }), null);
  }
});
