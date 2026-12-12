import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { decodeIndexedAsset } from '../../js/runtime/ASSETS.js';
import {
  JellyEffect, JPLOGO_FIRST_BOUNCE_RETRACE, JPLOGO_PACING_SCHEDULES,
} from '../../js/parts/JPLOGO.js';
import { JPLOGO_PROCESS_LEAD_AUDIO_FRAMES } from '../../js/runtime/LOADER_TIMING.js';
import { IndexedFramebuffer, vga6ToRgb8 } from '../../js/runtime/VGA.js';

// Literal JP.C row-cache reference, checked against the released executable.
// MAIN/DATA/JPLOGO.EXE SHA256:
// eb7363f84e687990868ba14ca6ca07d4e84dd1f49d6392a796ec16d58727a214
// De-PKLITE output equals JPLOGO/JP.EXE byte for byte. After de-EXEPACK:
// code 0x243..0x25d tests lasty/lasts; 0x28b..0x29e updates that cache;
// 0x2a6..0x2bc clears a row without updating either cached value.
const asset = decodeIndexedAsset(fs.readFileSync(
  new URL('../../data/JPLOGO/ICEKNGDM.LBM', import.meta.url),
));

test('normal 486 JPLOGO terminal page matches the independent pre-return capture', () => {
  const fixture = JSON.parse(fs.readFileSync(new URL('./fixtures/jplogo-normal-terminal.json', import.meta.url)));
  const reference = gunzipSync(fs.readFileSync(new URL(`./fixtures/${fixture.file}`, import.meta.url)));
  assert.equal(createHash('sha256').update(reference).digest('hex'), fixture.rgbSha256);
  const effect = new JellyEffect(asset, { pacing: '486dx33' });
  const ordinary = effect.terminalPresentationFrame();
  const partialCopy = ordinary.pixels.slice();
  const normal = effect.terminalPresentationFrame({ normal486: true });
  const actual = Buffer.alloc(reference.length);
  for (let y = 0; y < 400; y++) {
    for (let x = 0; x < 640; x++) {
      const color = normal.pixels[y * 320 + (x >> 1)] * 3;
      for (let channel = 0; channel < 3; channel++) {
        actual[(y * 640 + x) * 3 + channel] = vga6ToRgb8(effect.palette[color + channel] >>> 2);
      }
    }
  }
  assert.deepEqual(actual, reference);
  assert.deepEqual(ordinary.pixels, partialCopy, 'normal history must not mutate the partial-start page');
  assert.notDeepEqual(normal.pixels.subarray(399 * 320), partialCopy.subarray(399 * 320));
});

function sourceBounds() {
  let top = 0;
  let topVelocity = 500;
  let bottom = 399 * 16;
  let bottomVelocity = 500;
  let error = 200;
  let restitution = 1;
  let halted = false;
  const tops = [];
  const bottoms = [];
  for (let frame = 0; frame < 200; frame += 1) {
    if (!halted) {
      top += topVelocity;
      bottom += bottomVelocity;
      bottomVelocity += 16;
      if (bottom > 6400) {
        bottom -= bottomVelocity;
        bottomVelocity = Math.trunc(-bottomVelocity * restitution / 8);
        if (restitution < 4) restitution += 3;
      }
      topVelocity += 16;
      const previousError = error;
      error = bottom - top - 6400;
      if ((error & 32768) ^ (previousError & 32768)) {
        topVelocity = Math.trunc(topVelocity * 7 / 8);
      }
      topVelocity += Math.trunc(error / 8);
      bottomVelocity -= Math.trunc(error / 8);
    }
    if (frame > 90) {
      if (bottom >= 6384) {
        bottom = 6400;
        halted = true;
      } else bottomVelocity = 8;
      top = bottom - 6400;
    }
    tops.push(top);
    bottoms.push(bottom);
  }
  return (frame) => {
    const base = Math.floor(frame / 4);
    const part = frame & 3;
    return [tops, bottoms].map((values) => Math.trunc(
      Math.trunc((values[base] * (3 - part) + values[base + 1] * part) / 3) / 16,
    ));
  };
}

const boundsAt = sourceBounds();

function sourceLinezoom(target, y, sourceY, requestedWidth) {
  const row = y * 320;
  // The generated ZOOM.INC touches columns 32..287, clearing margins.
  target.fill(0, row + 32, row + 288);
  if (!requestedWidth) return;
  const width = Math.max(140, Math.min(244, requestedWidth));
  const span = width + 1;
  const left = 160 - width / 2;
  for (let x = 0; x < span; x += 1) {
    const sourceX = Math.trunc((x * 185 + Math.trunc(span / 2)) / span);
    const color = sourceX === 184 ? 65 : asset.pixels[sourceY * 320 + 70 + sourceX];
    target[row + left + x] = color === 0 ? 64 : color;
  }
}

for (const profile of ['ideal', '486dx33', '386dx33']) {
  test(`JPLOGO ${profile} matches release row-cache history, including random seeks`, () => {
    const effect = new JellyEffect(asset, { pacing: profile });
    const reference = new Uint8Array(320 * 400);
    for (let y = 0; y < 400; y += 1) sourceLinezoom(reference, y, y, 184);
    const lastSourceY = new Int16Array(400).fill(-1);
    const lastWidth = new Int16Array(400).fill(-1);
    const first = profile === 'ideal' ? JPLOGO_FIRST_BOUNCE_RETRACE
      : JPLOGO_PACING_SCHEDULES[profile].bounceFirstRetrace;
    const last = profile === 'ideal' ? first + 510
      : JPLOGO_PACING_SCHEDULES[profile].finalSettledRetrace;
    let previousFrame = -1;
    const seekPages = [];
    for (let tick = first; tick <= last; tick += 1) {
      const time = tick / 70 + (profile === 'ideal' ? JPLOGO_PROCESS_LEAD_AUDIO_FRAMES / 44100 : 0);
      const frame = effect.sourceFrameAt(time) - (JPLOGO_FIRST_BOUNCE_RETRACE - 1);
      if (frame === previousFrame) continue;
      previousFrame = frame;
      const [top, bottom] = boundsAt(frame);
      const xScale = Math.trunc((400 - bottom + top) / 8);
      for (let y = 0; y < 400; y += 1) {
        if (y < top || y >= bottom) {
          sourceLinezoom(reference, y, 0, 0);
          continue;
        }
        const sourceY = Math.trunc((y - top) * 400 / (bottom - top));
        const sine = Math.max(-255, Math.min(255, Math.trunc(
          Math.sin(Math.trunc(sourceY * 32 / 25) * Math.PI * 2 / 1024) * 256,
        )));
        const width = (184 + Math.trunc((sine * xScale + 32) / 64)) & ~1;
        if (lastSourceY[y] !== sourceY || lastWidth[y] !== width) {
          sourceLinezoom(reference, y, sourceY, width);
          lastSourceY[y] = sourceY;
          lastWidth[y] = width;
        }
      }
      assert.deepEqual(effect.presentationFrame(time).pixels, reference, `bounce frame ${frame}`);
      if ([25, 78, 126, 360, 370].includes(frame)) {
        seekPages.push({ time, pixels: reference.slice() });
      }
    }
    const inherited = new IndexedFramebuffer();
    for (const page of seekPages.reverse()) {
      assert.deepEqual(effect.presentationFrame(page.time).pixels, page.pixels);
      effect.render(inherited, page.time);
      for (let y = 0; y < 200; y += 1) {
        assert.deepEqual(
          inherited.pixels.subarray(y * 320, (y + 1) * 320),
          page.pixels.subarray(y * 640, y * 640 + 320),
        );
      }
    }
  });
}
