import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import test from 'node:test';
import {
  EndScrollEffect, ENDSCROLL_EXIT_RETRACE, ENDSCROLL_RELEASED_SCROLL_CALLS,
  endScrollPresentationAt,
} from '../../js/parts/ENDSCRL.js';
import { IndexedFramebuffer, vga6ToRgb8 } from '../../js/runtime/VGA.js';

const font = {
  width: 1550,
  height: 25,
  pixels: new Uint8Array(Buffer.from(fs.readFileSync(
    new URL('../../data/endscrl-font.b64', import.meta.url), 'utf8',
  ), 'base64')),
};
const text = fs.readFileSync(new URL('../../data/MAIN/DATA/ENDSCROL.TXT', import.meta.url));
const inherited = { renderFinalHandoff() { throw new Error('These probes are after the inherited card'); } };
const effect = (source = text) => new EndScrollEffect(source, font, inherited, { pacing: '486dx33' });

test('ENDSCRL uses released text-mode CR removal while preserving CP437 and directive arithmetic', () => {
  // Released read() at 0x0cbf..0x0cce drops CR. The two-byte directive parser
  // at 0x1662 reads [8 followed by LF as 8*10 + (10-48) = 42 rows.
  const crlf = effect(Buffer.from('\x84\r\n[8\r\nA\r\n%\r\n', 'latin1'));
  const lf = effect(Buffer.from('\x84\n[8\nA\n%\n', 'latin1'));
  assert.deepEqual(crlf.lines, [{ text: '\x84', y: 0 }, { text: 'A', y: 67 }]);
  assert.deepEqual(crlf.lines, lf.lines);
  assert.equal(crlf.contentHeight, 93);
  assert.equal(effect().contentHeight, 11483);
  assert.equal(ENDSCROLL_RELEASED_SCROLL_CALLS, 11483);
  assert.equal(ENDSCROLL_EXIT_RETRACE, 22967);
  assert.equal(endScrollPresentationAt(ENDSCROLL_EXIT_RETRACE).completedScrolls, 11483);
});

test('ENDSCRL matches startup and late native snapshots with one fixed time alignment', () => {
  const manifest = JSON.parse(fs.readFileSync(new URL('./fixtures/endscroll.json', import.meta.url)));
  const scroller = effect();
  const screen = new IndexedFramebuffer();
  // Revisiting startup after a late seek must invalidate the pending-line cache.
  for (const snapshot of [...manifest.frames, ...manifest.frames.slice(0, 3).toReversed()]) {
    const expected = gunzipSync(fs.readFileSync(new URL(`./fixtures/${snapshot.file}`, import.meta.url)));
    assert.equal(createHash('sha256').update(expected).digest('hex'), snapshot.rgbSha256);
    const time = snapshot.localRetrace / 70;
    scroller.render(screen, time);
    const frame = scroller.presentationFrame(time);
    assert.equal(frame.width, snapshot.width);
    assert.equal(frame.height, snapshot.height);
    const actual = Buffer.alloc(frame.pixels.length * 3);
    for (let pixel = 0; pixel < frame.pixels.length; pixel += 1) {
      const color = frame.pixels[pixel] * 3;
      for (let channel = 0; channel < 3; channel += 1) {
        actual[pixel * 3 + channel] = vga6ToRgb8(screen.palette[color + channel] >>> 2);
      }
    }
    assert.deepEqual(actual, expected, `native capture frame ${snapshot.captureFrame}`);
  }
});
