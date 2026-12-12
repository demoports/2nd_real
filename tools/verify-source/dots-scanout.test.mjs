import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import test from 'node:test';
import { DotsEffect, DOTS_MAX_SCANOUT_ADVANCES_PER_RENDER } from '../../js/parts/DOTS.js';
import { DOTS_HEALTHY_486_PROVENANCE } from '../../js/runtime/DOTS_TIMING.js';
import { IndexedFramebuffer, resolveIndexedRaster6, vga6ToRgb8 } from '../../js/runtime/VGA.js';

test('healthy 486 particle scanout matches native frames while seeking both directions', () => {
  const fixture = JSON.parse(fs.readFileSync(new URL('./fixtures/dots-scanout.json', import.meta.url)));
  assert.equal(DOTS_HEALTHY_486_PROVENANCE.packedSha256, fixture.profilePackedSha256);
  // Prime the completed-state family first: the independently observed heap
  // tail must not leak into or inherit its source checkpoint family.
  const completed = new DotsEffect({ pacing: '486dx33' });
  const effect = new DotsEffect({ pacing: '486dx33', healthy486Scanout: true });
  const screen = new IndexedFramebuffer(320, 200);
  for (const frame of [...fixture.frames, ...fixture.frames.toReversed()]) {
    const reference = gunzipSync(fs.readFileSync(new URL(`./fixtures/${frame.file}`, import.meta.url)));
    assert.equal(createHash('sha256').update(reference).digest('hex'), frame.rgbSha256);
    effect.render(screen, 0, { processLocalMs: frame.processLocalMs });
    const presentation = effect.presentationFrame();
    const rgb6 = resolveIndexedRaster6(presentation.pixels, screen.palette, presentation.paletteEvents);
    const actual = Buffer.alloc(rgb6.length);
    for (let i = 0; i < actual.length; i++) actual[i] = vga6ToRgb8(rgb6[i]);
    assert.deepEqual(actual, reference, `native frame ${frame.captureFrame}`);
    assert.ok(effect.lastReplayFrames <= DOTS_MAX_SCANOUT_ADVANCES_PER_RENDER);
  }
  effect.advanceTo(1994); completed.advanceTo(1994);
  assert.equal(effect.oldShadow[288], 0xbbbb, 'Released invalid-particle path copies the observed background over-read');
  assert.equal(completed.oldShadow[288], 0, 'Completed-state profile keeps its existing initial RAM convention');
  assert.equal(new DotsEffect({ pacing: '386dx33', healthy486Scanout: true }).healthy486Scanout, false);
});
