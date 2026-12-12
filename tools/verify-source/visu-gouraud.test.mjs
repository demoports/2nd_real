import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import test from 'node:test';
import { createRenderer } from '../verify/common.mjs';
import { IndexedFramebuffer, vga6ToRgb8 } from '../../js/runtime/VGA.js';

test('VISU Gouraud fills match three independent native city frames', async () => {
  const manifest = JSON.parse(fs.readFileSync(new URL('./fixtures/visu-gouraud.json', import.meta.url)));
  const { demo } = await createRenderer();
  const effect = demo.effects.u2e;
  const screen = new IndexedFramebuffer();
  for (const sample of manifest.frames) {
    const expected = gunzipSync(fs.readFileSync(new URL(`./fixtures/${sample.file}`, import.meta.url)));
    assert.equal(createHash('sha256').update(expected).digest('hex'), sample.rgbSha256);
    const audioFrame = effect.animationAudioFrame + (sample.activeTick + 0.5) * 630;
    effect.render(screen, audioFrame / 44100);
    assert.equal(effect.cacheKey, `u2e:486dx33:${sample.snapshot}`);
    const actual = Buffer.alloc(320 * 200 * 3);
    for (let pixel = 0; pixel < screen.pixels.length; pixel++) {
      for (let channel = 0; channel < 3; channel++) {
        actual[pixel * 3 + channel] = vga6ToRgb8(screen.palette[screen.pixels[pixel] * 3 + channel] >>> 2);
      }
    }
    assert.deepEqual(actual, expected, `native city frame ${sample.captureFrame}`);
  }
});
