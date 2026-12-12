// Diagnostic source-state comparison. Timing comes only from guest events.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createInterface } from 'node:readline';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRenderer, compare, png, sha256 } from '../verify/common.mjs';
import { vga6ToRgb8 } from '../../js/runtime/VGA.js';
import { PAM_NORMAL_486_PROVENANCE } from '../../js/runtime/PAM_PACING.js';
const production = process.argv.includes('--production');
const { demo } = await createRenderer(), effect = demo.effects.outta;
if (production) effect.normal486Scanout = true;
effect.inherited.render(demo.screen, 1000 / 70);
const inherited = demo.screen.pixels.slice();
const palette = Uint8Array.from(demo.screen.palette, value => value >>> 2);
const frames = [], pages = new Map([[0, -2], [16384, -2]]);
const palettes = [], paletteIndex = new Map();
let dispatch, currentRgb = [], clear;
for await (const line of createInterface({ input: fs.createReadStream('.verification/reference/trace-pam2/events.jsonl'), crlfDelay: Infinity })) {
  if (!line.includes('"process":5,')) continue;
  const e = JSON.parse(line);
  if (e.event === 'loader_dispatch') dispatch = e.picMs;
  if (e.event === 'instruction') {
    const bytes = Buffer.from(e.bpBytes, 'hex');
    const word = offset => bytes.readUInt16LE(e.bp + offset - e.bpBytesOffset);
    if (e.label === 'pam_clear_done') { pages.set(0, -1); pages.set(16384, -1); clear = e; }
    if (e.label === 'pam_page_done' && word(-4) <= 40) pages.set(word(-6) ? 0 : 16384, word(-4) - 1);
  }
  if (e.event === 'dac_write') {
    assert.equal(e.fullLoad, true);
    assert.equal(e.linesDone, 200);
    currentRgb[e.component] = e.value;
    if (e.component === 2) palette.set(currentRgb, e.index * 3);
  }
  if (e.event === 'video_frame') {
    const key = Buffer.from(palette).toString('base64');
    if (!paletteIndex.has(key)) { paletteIndex.set(key, palettes.length); palettes.push([...palette]); }
    assert.ok(pages.has(e.displayStart), `Unknown page ${e.displayStart}`);
    frames.push({ frame: e.frame, processLocalMs: e.picMs - dispatch,
      sourceFrame: pages.get(e.displayStart), palette: paletteIndex.get(key) });
  }
}
assert.equal(frames.length, 365);
fs.mkdirSync('.verification/comparison-pam', { recursive: true });
fs.writeFileSync('.verification/comparison-pam/states.json', JSON.stringify({ dispatch, frames, palettes, clear }));
const decoder = spawn('ffmpeg', ['-v', 'error', '-i', '.verification/reference/capture/second_002.avi',
  '-vf', 'select=between(n\\,1482\\,1846)', '-fps_mode', 'passthrough', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1']);
const done = once(decoder, 'close'); let pending = Buffer.alloc(0), index = 0, error = '';
decoder.stderr.on('data', bytes => { error += bytes; });
const failures = [], black = new Uint8Array(64000);
for await (const chunk of decoder.stdout) {
  pending = Buffer.concat([pending, chunk]);
  while (pending.length >= 192000) {
    const state = frames[index];
    if (production) effect.render(demo.screen, 0, { processLocalMs: state.processLocalMs });
    const pixels = production ? demo.screen.pixels
      : state.sourceFrame === -2 ? inherited : state.sourceFrame === -1 ? black : effect.animation.frames[state.sourceFrame].pixels;
    const pal = production ? Uint8Array.from(demo.screen.palette, value => value >>> 2) : palettes[state.palette];
    const rgb = Buffer.alloc(192000);
    for (let p = 0; p < 64000; p++) for (let c = 0; c < 3; c++) rgb[p * 3 + c] = vga6ToRgb8(pal[pixels[p] * 3 + c]);
    const metrics = compare({ width: 320, height: 200, rgb: pending.subarray(0, 192000) }, { width: 320, height: 200, rgb }, { difference: false });
    if (!metrics.exact) {
      failures.push({ ...state, changedPixels: metrics.changedPixels });
      if (failures.length < 12) {
        fs.writeFileSync(`.verification/comparison-pam/${state.frame}-reference.png`, png(pending.subarray(0, 192000), 320, 200));
        fs.writeFileSync(`.verification/comparison-pam/${state.frame}-port.png`, png(rgb, 320, 200));
      }
    }
    index++; pending = pending.subarray(192000);
  }
}
assert.equal((await done)[0], 0, error); assert.equal(index, 365); assert.equal(pending.length, 0);
const result = { renderer: production ? 'Production PraxisEffect' : 'Independent traced source-page model',
  scope: 'All365 normal486 PAM frames at original VGA completion times, including inherited page, clear, animation and final hold; no fitted phase.',
  provenance: PAM_NORMAL_486_PROVENANCE,
  capture: 'second_002.avi', captureFrames: [1482, 1846],
  captureSha256: sha256(fs.readFileSync('.verification/reference/capture/second_002.avi')),
  frames: index, exact: index - failures.length, totalPixels: index * 64000,
  changedPixels: failures.reduce((sum, frame) => sum + frame.changedPixels, 0), failures,
  observerEquivalence: JSON.parse(fs.readFileSync('.verification/reference/trace-pam2/equivalence.json')),
};
fs.writeFileSync(production ? 'verification/pam-process-comparison.json' : '.verification/comparison-pam/summary.json', JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify({ frames: index, exact: result.exact, failures }));
if (failures.length) process.exitCode = 1;
