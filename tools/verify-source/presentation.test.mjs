import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { loadSecondRealityAssets } from '../../js/ASSETS.js';
import { createSecondRealityEffects } from '../../js/SECONDREALITY.js';
import { IndexedFramebuffer } from '../../js/runtime/VGA.js';
import { AnimationFrameRenderGate } from '../../js/runtime/PRESENTATION.js';

const root = fileURLToPath(new URL('../../', import.meta.url));

test('normal 486 playback holds the completed COMAN page between flips', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => new Response(await fs.readFile(path.resolve(root, String(url))));
  let assets;
  try {
    assets = await loadSecondRealityAssets();
  } finally {
    globalThis.fetch = originalFetch;
  }
  const effects = createSecondRealityEffects(assets, { pacing: '486dx33' });
  const screen = new IndexedFramebuffer();
  // COMAN geometry page 228 appears at tick 698 and stays visible through 700.
  effects.coman.render(screen, 698 / 70);
  const completed = screen.pixels.slice();
  assert(completed.some((index) => index !== 0));
  for (const tick of [698.5, 699, 700, 700.5]) {
    effects.coman.render(screen, tick / 70);
    const presentation = effects.coman.presentationFrame(tick / 70, { duration: 30 });
    const displayed = presentation?.pixels ?? screen.pixels;
    assert.deepEqual(displayed, completed, `terrain changed before the next page at tick ${tick}`);
  }
  effects.coman.render(screen, 701 / 70);
  assert.notDeepEqual(screen.pixels, completed, 'the next completed terrain page must become visible');
});

