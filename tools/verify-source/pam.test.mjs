import assert from 'node:assert/strict';
import fs from 'node:fs';
import { gunzipSync } from 'node:zlib';
import test from 'node:test';
import { createRenderer, sha256 } from '../verify/common.mjs';
import { vga6ToRgb8 } from '../../js/runtime/VGA.js';
import { PraxisEffect } from '../../js/parts/PAM.js';
import { pamNormal486Frames, pamNormal486StateAt } from '../../js/runtime/PAM_PACING.js';

test('PAM process clock matches native inheritance, clear, pages and washes through reverse seeks', async () => {
  const { demo } = await createRenderer();
  const fixtureRoot = new URL('../verify-pam/fixtures/', import.meta.url);
  const fixture = JSON.parse(fs.readFileSync(new URL('frames.json', fixtureRoot)));
  const effect = new PraxisEffect(demo.assets.pamFli, demo.effects.u2a,
    { pacing: '486dx33', normal486Scanout: true });
  for (const snapshot of [...fixture.frames, ...fixture.frames.toReversed()]) {
    const reference = gunzipSync(fs.readFileSync(new URL(snapshot.file, fixtureRoot)));
    assert.equal(sha256(reference), snapshot.rgbSha256);
    effect.render(demo.screen, 0, { processLocalMs: snapshot.processLocalMs });
    const rgb = Buffer.alloc(192000);
    for (let pixel = 0; pixel < 64000; pixel++) for (let channel = 0; channel < 3; channel++) {
      rgb[pixel * 3 + channel] = vga6ToRgb8(demo.screen.palette[demo.screen.pixels[pixel] * 3 + channel] >>> 2);
    }
    assert.deepEqual(rgb, reference, `native frame ${snapshot.captureFrame}`);
  }
  const frames = pamNormal486Frames();
  for (const index of [184, 189, 190, 194, 349]) {
    assert.equal(pamNormal486StateAt(frames[index].processLocalMs - 0.001), frames[index - 1]);
    assert.equal(pamNormal486StateAt(frames[index].processLocalMs), frames[index]);
  }
  for (const value of [-1, NaN, Infinity]) assert.throws(() => pamNormal486StateAt(value), RangeError);
});

test('PAM source-clock calibration remains limited to its normal 486 route', async () => {
  const { demo } = await createRenderer({ program: '2' });
  assert.equal(demo.effects.outta.normal486Scanout, false);
  for (const pacing of ['ideal', '386dx33']) {
    const effect = new PraxisEffect(demo.assets.pamFli, demo.effects.u2a, { pacing, normal486Scanout: true });
    assert.equal(effect.normal486Scanout, false);
    effect.render(demo.screen, 0.8);
    const before = Buffer.from(demo.screen.pixels);
    effect.render(demo.screen, 0.8, { processLocalMs: 0 });
    assert.deepEqual(Buffer.from(demo.screen.pixels), before);
  }
});
