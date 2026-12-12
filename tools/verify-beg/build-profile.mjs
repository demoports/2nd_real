// Source-validated palette uploads and canonical completed scans; no media input.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createInterface } from 'node:readline';
import { basename } from 'node:path';
import { createRenderer, sha256 } from '../verify/common.mjs';
const trace = process.argv[2] ?? '.verification/reference/trace-beg/events.jsonl';
const output = process.argv[3] ?? 'js/runtime/BEG_PACING.js';
const { demo } = await createRenderer(), effect = demo.effects.beg;
const sourcePalette = Uint8Array.from(effect.assetPalette, value => value >>> 2);
assert.ok(effect.asset.pixels.every(value => value < 80));
const frames = [], canonical = new Map();
for await (const line of createInterface({ input: fs.createReadStream('.verification/reference/trace-enabled/analysis/frames.jsonl'), crlfDelay: Infinity })) {
  const e = JSON.parse(line);
  if (e.process === 6 || e.process === 7) canonical.set(`${basename(e.file)}:${e.frame}`, e);
}
const dispatches = JSON.parse(fs.readFileSync('.verification/reference/trace-enabled/analysis/dispatches.json'));
const dispatch = dispatches.find(e => e.process === 6).picMs;
let waits = 0, uploads = 0, writes = 0, pass = -2, completeVisible = false;
let nextComponent = 0, initialWhiteComplete = null;
for await (const line of createInterface({ input: fs.createReadStream(trace), crlfDelay: Infinity })) {
  if (!line.includes('"process":6,') && !line.includes('"process":7,')) continue;
  const e = JSON.parse(line);
  if (e.event === 'dis_return' && e.process === 6 && e.function === 1) waits++;
  if (e.event === 'dac_write') {
    assert.equal(e.process, 6); assert.equal(e.fullLoad, true);
    const component = e.index * 3 + e.component;
    if (component === 0) {
      assert.equal(nextComponent, 0);
      pass = uploads === 0 ? -1 : Math.min(128, uploads - 1);
      assert.equal(waits, pass === -1 ? 32 : pass + 33);
      uploads++; completeVisible = false;
    }
    assert.equal(component, nextComponent);
    const expected = pass === -1 ? (e.index === 255 ? 0 : 63)
      : Math.trunc(((128 - pass) * 63 + sourcePalette[component] * pass) / 128);
    assert.equal(e.value, expected, `DAC upload ${uploads}, component ${component}`);
    if (pass >= 0) assert.equal(e.linesDone, 400, 'Title fade uploads must be in blanking');
    writes++; nextComponent = (nextComponent + 1) % (pass === -1 ? 768 : 508);
    if (component === 239) completeVisible = true;
    if (pass === -1 && nextComponent === 0) initialWhiteComplete = e.picMs;
  }
  if (e.event === 'video_frame') {
    const key = `${basename(e.file)}:${e.frame}`, clock = canonical.get(key);
    assert.ok(clock, key); assert.equal(clock.verticalMs, e.verticalMs);
    assert.equal(clock.width, e.width); assert.equal(clock.height, e.height);
    // All title indices are below80. The interrupted mode200 scan is still
    // the cleared index15 page, whose DAC entry completed in blanking.
    if (e.height === 400) assert.ok(completeVisible);
    if (pass >= 0) assert.equal(nextComponent, 0);
    if (e.linesDone < e.height) {
      assert.equal(e.height, 200); assert.equal(pass, -1);
      assert.equal(frames.at(-1).pass, -2);
    }
    frames.push({ capture: basename(e.file), frame: e.frame, height: e.height,
      processLocalMs: clock.picMs - dispatch, pass, retainedFromRow: e.linesDone });
  }
}
assert.equal(frames.length, 280); assert.equal(waits, 161);
assert.equal(uploads, 130); assert.equal(writes, 66300); assert.equal(nextComponent, 0);
assert.equal(frames.filter(e => e.height === 200).length, 38);
assert.equal(frames[38].frame, 0); assert.equal(frames.at(-1).frame, 241);
const packed = Buffer.alloc(frames.length * 13);
for (const [i, frame] of frames.entries()) {
  packed.writeDoubleLE(frame.processLocalMs, i * 13);
  packed.writeInt16LE(frame.pass, i * 13 + 8); packed[i * 13 + 10] = frame.height === 400 ? 1 : 0;
  packed.writeUInt16LE(frame.retainedFromRow, i * 13 + 11);
}
const provenance = { route: 'normal', pacing: '486dx33', process: 6,
  dispatchPicMs: dispatch, nextDispatchPicMs: dispatches.find(e => e.process === 7).picMs,
  nextVisualDispatchPicMs: dispatches.find(e => e.process === 8).picMs,
  frames: frames.length, waits, paletteUploads: uploads, validatedDacComponents: writes,
  initialWhiteCompletePicMs: initialWhiteComplete, traceSha256: sha256(fs.readFileSync(trace)),
  canonicalClockSha256: sha256(fs.readFileSync('.verification/reference/trace-enabled/analysis/frames.jsonl')),
  sourceImageSha256: sha256(effect.asset.pixels), packedBytes: packed.length, packedSha256: sha256(packed) };
fs.mkdirSync('.verification/comparison-beg', { recursive: true });
fs.writeFileSync('.verification/comparison-beg/states.json', JSON.stringify({ provenance, frames }, null, 2));
fs.writeFileSync(output, fs.readFileSync(new URL('./profile.template.js', import.meta.url), 'utf8')
  .replace('__PROVENANCE__', JSON.stringify(provenance, null, 2)).replace('__PACKED__', packed.toString('base64')));
console.log(JSON.stringify(provenance));
