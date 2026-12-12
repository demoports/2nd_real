import assert from 'node:assert/strict';
import test from 'node:test';
import { createRenderer } from '../verify/common.mjs';

test('PLZ scanout alternates the original copper line-compare phase', async () => {
  const { demo } = await createRenderer();
  const effect = demo.effects.plz;
  // PLZPART/COPPER.ASM pompota writes CRTC18=60 on even retraces,
  // 61 on odd retraces. The first visible row follows the compare line.
  // Frames 400..403 are outside the drop/fade overrides.
  const expected = new Map([[400, 61], [401, 62], [402, 61], [403, 62]]);
  for (const frame of [400, 401, 402, 403, 401, 400]) {
    const raster = effect.presentationFrame(frame / 70);
    let firstNonzeroRow = -1;
    for (let y = 0; y < raster.height; y++) {
      if (raster.pixels.subarray(y * raster.width, (y + 1) * raster.width).some(value => value !== 0)) {
        firstNonzeroRow = y;
        break;
      }
    }
    assert.equal(firstNonzeroRow, expected.get(frame), `source retrace ${frame}`);
  }
});
