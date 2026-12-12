import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import test from 'node:test';
import { GlenzEffect } from '../../js/parts/GLENZ.js';
import { decodeIndexedAsset } from '../../js/runtime/ASSETS.js';
import { IndexedFramebuffer, vga6ToRgb8 } from '../../js/runtime/VGA.js';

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
