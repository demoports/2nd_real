import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import test from 'node:test';
import { createRenderer } from '../verify/common.mjs';
import { U2EEffect, VISU_INTERNALS } from '../../js/parts/VISU.js';
import { IndexedFramebuffer, vga6ToRgb8 } from '../../js/runtime/VGA.js';

test('VISU hidden clip state skips boundary vertices until reaching the interior', () => {
  const points = [
    { px: -2, py: 10, color: 0 },
    { px: 0, py: 20, color: 256 },
    { px: 0, py: 30, color: 512 },
    { px: 4, py: 40, color: 768 },
  ];
  const result = VISU_INTERNALS.clipOneScreenEdge(points, 'px', 0, true);
  assert.equal(result.some(point => point.py === 20), false);
  assert.deepEqual(result[0], { px: 0, py: 30, color: 512 });
});

test('completed U2E geometry matches native capture at both clip-edge regressions', async () => {
  const manifest = JSON.parse(fs.readFileSync(new URL('./fixtures/u2e-edge.json', import.meta.url)));
  const { demo } = await createRenderer();
  const effect = new U2EEffect(demo.assets.scene.u2e, demo.assets.images.jelly,
    { pacing: 'ideal' });
  const screen = new IndexedFramebuffer();
  for (const sample of [...manifest.frames, ...manifest.frames.toReversed()]) {
    const expected = gunzipSync(fs.readFileSync(new URL(`./fixtures/${sample.file}`, import.meta.url)));
    assert.equal(createHash('sha256').update(expected).digest('hex'), sample.rgbSha256);
    // Render the completed source snapshot through the ideal schedule. This
    // geometry regression does not depend on the new normal-route timing.
    const audioFrame = effect.animationAudioFrame + sample.snapshot * 2 * 630;
    effect.render(screen, audioFrame / 44100);
    const actual = Buffer.alloc(320 * 200 * 3);
    for (let pixel = 0; pixel < screen.pixels.length; pixel++) {
      for (let channel = 0; channel < 3; channel++) {
        actual[pixel * 3 + channel] = vga6ToRgb8(screen.palette[screen.pixels[pixel] * 3 + channel] >>> 2);
      }
    }
    assert.deepEqual(actual, expected, `native city frame ${sample.captureFrame}`);
  }
});
