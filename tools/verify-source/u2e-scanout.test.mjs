import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import test from 'node:test';
import { createRenderer } from '../verify/common.mjs';
import { U2EEffect } from '../../js/parts/VISU.js';
import { IndexedFramebuffer, resolveIndexedRaster6, vga6ToRgb8 } from '../../js/runtime/VGA.js';
import { u2eNormal486StateAt } from '../../js/runtime/U2E_PACING.js';

test('normal U2E source clock and DAC scanout match native frames after reverse seeks', async () => {
  const geometry = JSON.parse(fs.readFileSync(new URL('./fixtures/u2e-edge.json', import.meta.url))).frames;
  const palette = JSON.parse(fs.readFileSync(new URL('./fixtures/u2e-palette.json', import.meta.url)));
  const { demo } = await createRenderer();
  const effect = new U2EEffect(demo.assets.scene.u2e, demo.assets.images.jelly,
    { pacing: '486dx33', normal486Scanout: true });
  const screen = new IndexedFramebuffer();
  const samples = [palette, ...geometry];
  for (const sample of [...samples, ...samples.toReversed()]) {
    const expected = gunzipSync(fs.readFileSync(new URL(`./fixtures/${sample.file}`, import.meta.url)));
    assert.equal(createHash('sha256').update(expected).digest('hex'), sample.rgbSha256);
    const processLocalMs = sample.processCycle / 12019;
    if (sample.snapshot !== undefined) assert.equal(u2eNormal486StateAt(processLocalMs).snapshot, sample.snapshot);
    effect.render(screen, processLocalMs / 1000);
    const frame = effect.presentationFrame(processLocalMs / 1000) ?? screen;
    const rgb6 = resolveIndexedRaster6(frame.pixels, screen.palette, frame.paletteEvents ?? []);
    const actual = Buffer.from(rgb6);
    for (let channel = 0; channel < actual.length; channel++) actual[channel] = vga6ToRgb8(rgb6[channel]);
    assert.deepEqual(actual, expected, `native city frame ${sample.captureFrame}`);
    if (sample === palette) assert.ok(frame.paletteEvents.some(event => event.index === 252 && event.pixelOffset === 9 * 320));
  }
  assert.deepEqual(effect.terminalVramState().pageSnapshots, [1799, 1800, 1801, 1798]);
  assert.equal(effect.terminalVramState().completedPageCount, 1831);
});
