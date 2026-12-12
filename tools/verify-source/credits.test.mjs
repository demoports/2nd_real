import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {createRenderer} from '../verify/common.mjs';
import {IndexedFramebuffer, vga6ToRgb8} from '../../js/runtime/VGA.js';

test('all 21 credit hold pages match the released executable in the 486 capture', async () => {
  const reference = JSON.parse(await readFile(new URL('./fixtures/credits.json', import.meta.url)));
  const {demo} = await createRenderer();
  const effect = demo.effects.credits;
  for (const frame of reference.frames) {
    const screen = new IndexedFramebuffer();
    effect.renderPresentation(screen, {cardIndex: frame.card, cardFrame: reference.sourceCardFrame});
    assert.equal(screen.width, reference.width);
    assert.equal(screen.height, reference.height);
    const rgb = Buffer.alloc(screen.pixels.length * 3);
    for (let pixel = 0; pixel < screen.pixels.length; pixel++) {
      const color = screen.pixels[pixel] * 3;
      for (let channel = 0; channel < 3; channel++) {
        rgb[pixel * 3 + channel] = vga6ToRgb8(screen.palette[color + channel] >>> 2);
      }
    }
    assert.equal(createHash('sha256').update(rgb).digest('hex'), frame.rgbSha256,
      `card ${frame.card}, native capture frame ${frame.captureFrame}`);
  }
});
