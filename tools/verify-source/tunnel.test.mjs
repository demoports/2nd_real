import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import test from 'node:test';
import { TunnelEffect } from '../../js/parts/TUNNEL.js';
import { IndexedFramebuffer, vga6ToRgb8 } from '../../js/runtime/VGA.js';
import { createSecondRealityEffects } from '../../js/SECONDREALITY.js';
import { createRenderer } from '../verify/common.mjs';

test('TUNNEL matches three independent native emulator snapshots with one fixed source-state phase', () => {
  const manifest = JSON.parse(fs.readFileSync(new URL('./fixtures/tunnel.json', import.meta.url)));
  const effect = new TunnelEffect({ pacing: '486dx33' });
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

test('normal-route 486 TUNNEL reproduces in-place scanout through forward and checkpoint-boundary seeks', () => {
  const manifest = JSON.parse(fs.readFileSync(new URL('./fixtures/tunnel-scanout.json', import.meta.url)));
  const effect = new TunnelEffect({ pacing: '486dx33', normal486Scanout: true });
  const screen = new IndexedFramebuffer();
  // Source page63 is the first fixture; revisiting it after page570 exercises
  // the completed-page checkpoint boundary while scanout needs its predecessor.
  for (const snapshot of [...manifest.frames, ...manifest.frames.toReversed(), manifest.frames[0]]) {
    const expected = gunzipSync(fs.readFileSync(new URL(`./fixtures/${snapshot.file}`, import.meta.url)));
    assert.equal(createHash('sha256').update(expected).digest('hex'), snapshot.rgbSha256);
    effect.render(screen, snapshot.localRetrace / 70);
    const frame = effect.presentationFrame(snapshot.localRetrace / 70);
    assert.ok(frame);
    const actual = Buffer.alloc(expected.length);
    for (let pixel = 0; pixel < frame.pixels.length; pixel += 1) {
      const color = frame.pixels[pixel] * 3;
      for (let channel = 0; channel < 3; channel += 1) {
        actual[pixel * 3 + channel] = vga6ToRgb8(screen.palette[color + channel] >>> 2);
      }
    }
    assert.deepEqual(actual, expected, `native capture frame ${snapshot.captureFrame}`);
  }
});

test('TUNNEL scanout preserves completed VRAM and is limited to its calibrated route/profile', () => {
  const calibrated = new TunnelEffect({ pacing: '486dx33', normal486Scanout: true });
  const completed = new TunnelEffect({ pacing: '486dx33' });
  const a = new IndexedFramebuffer();
  const b = new IndexedFramebuffer();
  calibrated.render(a, 536 / 70);
  completed.render(b, 536 / 70);
  assert.deepEqual(a.pixels, b.pixels);
  assert.deepEqual(a.palette, b.palette);
  assert.notDeepEqual(calibrated.presentationFrame(536 / 70).pixels, a.pixels);
  assert.equal(completed.presentationFrame(536 / 70), null);
  for (const pacing of ['ideal', '386dx33']) {
    const effect = new TunnelEffect({ pacing, normal486Scanout: true });
    effect.render(a, 536 / 70);
    assert.equal(effect.presentationFrame(536 / 70), null);
  }
});

test('registry enables measured TUNNEL scanout only on normal 486 and replaces partial-route dependencies', async () => {
  const { demo } = await createRenderer({ program: '2', machine: '486dx33' });
  const partial = demo.effects;
  assert.equal(partial.tunnel.normal486Scanout, false);
  const normal = createSecondRealityEffects(demo.assets, {
    program: 'normal', pacing: '486dx33', reuse: partial, reuseProgram: 'start2',
  });
  assert.equal(normal.tunnel.normal486Scanout, true);
  assert.notEqual(normal.tunnel, partial.tunnel);
  assert.notEqual(normal.techno, partial.techno);
  assert.equal(normal.techno.inherited, normal.tunnel);
  assert.equal(partial.techno.inherited, partial.tunnel);
  for (const pacing of ['ideal', '386dx33']) {
    const effects = createSecondRealityEffects(demo.assets, { program: 'normal', pacing });
    assert.equal(effects.tunnel.normal486Scanout, false);
  }
});
