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

test('the actual animation callback exposes every 70 Hz page on a 140 Hz display', async () => {
  const source = await fs.readFile(path.join(root, 'js/SECONDREALITY.js'), 'utf8');
  const begin = source.indexOf('function frame(animationTime) {');
  const end = source.indexOf('\nasync function stopToTitle()', begin);
  assert(begin >= 0 && end > begin, 'locate the production animation callback');
  const pages = new Set();
  const demo = {
    lastTime: -1,
    render(time) {
      this.lastTime = time;
      pages.add(Math.floor(time * 70 + 1e-7));
    },
  };
  const callback = vm.runInNewContext(`${source.slice(begin, end)}\nframe`, {
    started: true,
    demo,
    music: { positionAtPresentationTime: (timestamp) => timestamp / 1000 },
    presentationClock: { observe: (timestamp) => timestamp },
    // Retain the former gate in the harness so reintroducing it fails through
    // missing source pages, instead of merely failing on an undefined name.
    renderGate: new AnimationFrameRenderGate(),
    performance: { now: () => 0 },
    requestAnimationFrame() {},
    fail(error) { throw error; },
    Math,
  });
  for (let refresh = 0; refresh < 140; refresh += 1) callback(refresh * 1000 / 140);
  assert.deepEqual([...pages], Array.from({ length: 70 }, (_, frame) => frame));
});
