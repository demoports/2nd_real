import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import test from 'node:test';
import { createRenderer, expand } from '../verify/common.mjs';
import { IndexedFramebuffer, vga6ToRgb8 } from '../../js/runtime/VGA.js';

const fixtureRoot = new URL('../verify-alku/fixtures/', import.meta.url);
const metadata = JSON.parse(fs.readFileSync(new URL('frames.json', fixtureRoot)));

test('ALKU card holds and inclusive terminal scroll page match independent native scanouts', async () => {
  const { demo } = await createRenderer();
  const effect = demo.effects.alku, screen = new IndexedFramebuffer();
  for (const entry of [...metadata.frames, ...metadata.frames.toReversed()]) {
    const expected = gunzipSync(fs.readFileSync(new URL(entry.file, fixtureRoot)));
    assert.equal(createHash('sha256').update(expected).digest('hex'), entry.rgbSha256);
    let pixels, palette, height;
    if (entry.phase === 'card') {
      pixels = effect.cards[entry.card].physicalPixels;
      palette = effect.cardFadeIn[63]; height = 400;
    } else {
      effect.render(screen, 100);
      pixels = entry.phase === 'inherited' ? screen.pixels : effect.presentationFrame(100).pixels;
      palette = screen.palette; height = entry.phase === 'inherited' ? 200 : 400;
    }
    const rgb = Buffer.alloc(pixels.length * 3);
    for (let pixel = 0; pixel < pixels.length; pixel++) {
      for (let channel = 0; channel < 3; channel++) rgb[pixel * 3 + channel] = vga6ToRgb8(palette[pixels[pixel] * 3 + channel] >>> 2);
    }
    const actual = expand({ width: 320, height, rgb }, entry.width, entry.height);
    assert.deepEqual(actual.rgb, expected, `${entry.capture}:${entry.captureFrame}`);
  }
});
