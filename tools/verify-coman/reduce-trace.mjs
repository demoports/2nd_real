import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
const [input, output] = process.argv.slice(2);
if (!input || !output) throw new Error('Usage: node reduce-trace.mjs TRACE.jsonl OUTPUT.json');
const release = JSON.parse(fs.readFileSync(new URL('./released.json', import.meta.url)));
const sineBytes = Buffer.from(release.sine, 'hex');
const sine = Array.from({ length: 1024 }, (_, i) => sineBytes.readInt16LE(i * 2));
for (let i = 0; i < 1024; i++) assert.equal(sine[i], Math.trunc(Math.sin(i * Math.PI * 2 / 1024) * 256), `Released sine ${i}`);
const signed = n => (n << 16) >> 16;
const local = (e, offset) => Buffer.from(e.bpBytes, 'hex').readInt16LE(e.bp + offset - e.bpBytesOffset);
const word = (e, offset) => local(e, offset) & 65535;
const state = { frame: 0, repeats: 1, rise: 160, rot: 0, rot2: 0, x: 0, y: 0 };
const pages = [], videos = [], dac = [], waits = [];
let current = null, dispatchPicMs, nextDispatchPicMs, columns = 0;
const hash = createHash('sha256'), stream = fs.createReadStream(input);
stream.on('data', chunk => hash.update(chunk));
for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
  if (!line.includes('"process":17,') && !line.includes('"process":18,')) continue;
  const e = JSON.parse(line);
  if (e.event === 'loader_dispatch') {
    if (e.process === 17) dispatchPicMs = e.picMs;
    else nextDispatchPicMs = e.picMs;
  }
  if (e.event === 'video_frame' && e.file.endsWith('/second_008.avi')) videos.push(e);
  if (e.process !== 17) continue;
  if (e.event === 'dac_write') dac.push(e);
  if (e.event === 'dis_return' && e.function === 1) {
    waits.push(e);
    if (current) { assert.equal(current.wait, undefined, 'One copy wait per geometry'); current.wait = e; }
  }
  if (e.event !== 'instruction') continue;
  if (e.label === 'control') {
    assert.equal(current, null, 'Previous hidden copy completed');
    for (const [field, offset] of [['frame', -0x12], ['repeats', -0x14], ['rise', -0x1a], ['rot', -0x1e], ['rot2', -0x1c], ['x', -0x18], ['y', -0x16]]) {
      assert.equal(local(e, offset), signed(state[field]), `Released ${field} before geometry ${pages.length}`);
    }
    const musplus = signed(e.di);
    assert.ok(!(musplus > -8 && musplus < 0), 'Exit gate does not enter geometry');
    for (let repeat = 0; repeat < state.repeats; repeat++) {
      if (musplus > -30 && musplus < 0 && state.rise < 160) state.rise++;
      if (state.frame < 400 && state.rise > 0) {
        assert.notEqual(state.frame, 4, 'Pinned normal route does not hit the ignored frame4 palette wait');
        state.rise--;
      }
    }
    state.rot2 = signed(state.rot2 + 4);
    state.rot = signed(state.rot + Math.trunc(sine[state.rot2 & 1023] / 15));
    const rotation = state.rot >> 3;
    current = { geometry: pages.length, controlPicMs: e.picMs, sourceFrame: state.frame,
      repeats: state.repeats, musplus, rise: state.rise, x: state.x, y: state.y, rotation, columns: 0,
      rsin: sine[rotation & 1023], rcos: sine[(rotation + 256) & 1023],
      rsin2: sine[(rotation + 177) & 1023], rcos2: sine[(rotation + 433) & 1023] };
  } else if (e.label === 'column') {
    assert.ok(current); const x = current.columns - 80;
    const xa = Math.trunc((x * current.rcos + 160 * current.rsin) / 256) | 0;
    const ya = Math.trunc((160 * current.rcos2 - x * current.rsin2) / 256) | 0;
    assert.equal(local(e, 6), signed(current.x)); assert.equal(local(e, 8), signed(current.y));
    assert.equal(local(e, 10), xa); assert.equal(local(e, 12), ya);
    assert.equal(word(e, 14), (current.columns & 1) * 80 + (current.columns >> 1) + 199 * 160);
    if (current.columns === 80) { state.x = signed(state.x + xa * 4); state.y = signed(state.y + ya * 4); }
    current.columns++; columns++;
  } else if (e.label === 'copy_enter') {
    assert.ok(current); assert.equal(current.columns, 160); assert.ok(current.wait);
    current.copyStartPicMs = e.picMs;
    current.page = word(e, 6) - current.rise * 5 - 0xa000;
    assert.equal(current.page, current.geometry % 2 ? 0 : 0x800, 'Released hidden-page alternation');
    assert.equal(e.displayStart, current.page ? 0 : 0x8000, 'Copy targets the hidden page');
    current.page *= 16;
  } else if (e.label === 'copy_exit') {
    assert.ok(current?.copyStartPicMs); current.copyEndPicMs = e.picMs;
    state.frame += current.wait.ax; state.repeats = current.wait.ax;
    pages.push(current); current = null;
  }
}
assert.equal(current, null); assert.ok(Number.isFinite(dispatchPicMs) && Number.isFinite(nextDispatchPicMs));
assert.equal(pages.length, 666); assert.equal(columns, 106560); assert.equal(waits.length, 669);
assert.equal(videos.length, 2021);
const result = { schema: 1, provenance: { traceSha256: hash.digest('hex'), releaseImageSha256: release.imageSha256,
  route: 'normal', process: 17, dispatchPicMs, nextDispatchPicMs,
  method: 'Released MAIN.C scalar controls and every docol argument independently reconstructed; original hidden-page copy entry/exit and VGA frame state. No image input.' },
  validation: { pages: pages.length, columns, sourceArguments: columns * 5, waits: waits.length,
    waitReturns: [...new Set(pages.map(page => page.wait.ax))], frames: videos.length }, pages, videos, dac };
fs.writeFileSync(output, JSON.stringify(result) + '\n');
console.log(JSON.stringify(result.validation));
