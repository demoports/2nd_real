import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createInterface } from 'node:readline';
import { createHash } from 'node:crypto';
import { readNativeTrace } from '../verify/native-reference.mjs';
const [tracePath, clockTracePath, modulePath, reportPath] = process.argv.slice(2);
if (!reportPath) throw new Error('Usage: node build-profile.mjs RASTER_TRACE CANONICAL_TRACE MODULE.js REPORT.json');
const canonical = await readNativeTrace(clockTracePath), dispatchPicMs = canonical.dispatches.get(22);
const frames = [], palettes = [], hash = createHash('sha256'), stream = fs.createReadStream(tracePath);
stream.on('data', chunk => hash.update(chunk));
let card = -1, waits = 0, sourceDacWrites = 0, biosDacWrites = 0, raster = null, resets = [], replacedStarts = 0;
let paletteComponent = 768, maximumClockDifferenceCycles = 0;
for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
  if (!line.includes('"process":22,')) continue;
  const e = JSON.parse(line);
  if (e.event === 'dis_return' && e.function === 1) waits++;
  if (e.event === 'dac_write') {
    if (e.cs === 0xf000) { biosDacWrites++; continue; }
    if (e.index === 0 && e.component === 0) {
      assert.equal(paletteComponent, 768); card++;
      assert.equal(waits, 1 + 362 * card, 'Released per-card source wait count');
      palettes.push(new Array(768)); paletteComponent = 0;
    }
    assert.equal(e.index * 3 + e.component, paletteComponent, 'Complete ordered source palette upload');
    palettes[card][paletteComponent++] = e.value; sourceDacWrites++;
  }
  if (e.event === 'vga_scanout') {
    if (raster) { assert.ok(card < 0, 'Only BIOS setup may restart an uncaptured scan'); replacedStarts++; }
    raster = e; resets = [];
  }
  if (e.event === 'vga_split' && raster) {
    assert.equal(e.verticalMs, raster.verticalMs);
    assert.ok(e.attributeMode & 0x20, 'Released split resets both address and panning');
    if (resets.length) assert.ok(e.linesDone > resets.at(-1).row);
    resets.push({ row: e.linesDone, lineCompare: e.lineCompare, splitLine: e.splitLine,
      picMs: e.picMs, addressBefore: e.drawAddress, panningBefore: e.drawPanning });
  }
  if (e.event !== 'video_frame') continue;
  const capture = e.file.split('/').at(-1), clock = canonical.videos.get(capture)?.[e.frame];
  assert.ok(clock); assert.equal(clock.width, e.width); assert.equal(clock.height, e.height);
  maximumClockDifferenceCycles = Math.max(maximumClockDifferenceCycles, Math.abs(clock.picMs - e.picMs) * 12019);
  let address = 0, pitch = 640;
  if (card >= 0 && e.height === 200) {
    assert.ok(raster, 'Every active frame has an observed scanout start');
    assert.equal(raster.verticalMs, e.verticalMs);
    assert.equal(raster.drawAddress, e.displayStart * 4 + raster.drawPanning, 'VGA start address includes latched panning');
    address = raster.drawAddress;
    pitch = raster.addressAdd * raster.renderMax / raster.addressLineTotal;
    assert.equal(pitch, 640, 'Released display pitch');
  } else assert.equal(card, -1, 'Only loading frames retain the prior mode');
  const rawCycle = (clock.picMs - dispatchPicMs) * 12019;
  assert.ok(Math.abs(rawCycle - Math.round(rawCycle)) < 1e-5);
  frames.push({ capture, captureFrame: e.frame, cycle: Math.round(rawCycle), card, height: e.height,
    address, pitch, resets: resets.filter(reset => reset.row < e.height),
    finalLineCompare: e.lineCompare, initialPanning: raster?.drawPanning ?? 0 });
  raster = null; resets = [];
}
assert.equal(card, 20); assert.equal(paletteComponent, 768); assert.equal(sourceDacWrites, 21 * 768);
assert.equal(frames.length, 7794);
assert.equal(maximumClockDifferenceCycles, 0, 'Instrumented frame times equal the canonical unmodified execution');
const packed = [], integer = value => { assert.ok(Number.isSafeInteger(value) && value >= 0);
  do { const byte = value % 128; value = Math.floor(value / 128); packed.push(byte | (value ? 128 : 0)); } while (value);
};
integer(frames.length); let cycle = 0;
for (const frame of frames) {
  integer(frame.cycle - cycle); cycle = frame.cycle;
  integer(frame.card + 1); integer(frame.height === 400 ? 1 : 0); integer(frame.address); integer(frame.pitch);
  integer(frame.resets.length); for (const reset of frame.resets) integer(reset.row);
}
const bytes = Buffer.from(packed), provenance = {
  traceSha256: hash.digest('hex'), clockTraceSha256: canonical.sha256,
  route: 'normal', process: 22, cyclesPerMs: 12019, dispatchPicMs,
  method: 'Released per-card waits and DAC uploads; actual VGA scanout-start addresses and split callbacks; canonical frame clock. No image input.',
  maximumClockDifferenceCycles, frames: frames.length, inheritedTallFrames: frames.filter(frame => frame.height === 400).length,
  sourceDacWrites, biosDacWrites, palettes: palettes.length, replacedStarts,
  multipleSplitFrames: frames.filter(frame => frame.resets.length > 1).map(frame => ({ capture: frame.capture, frame: frame.captureFrame,
    card: frame.card, rows: frame.resets.map(reset => reset.row), lineCompares: frame.resets.map(reset => reset.lineCompare) })),
  firstFrameCycle: frames[0].cycle, lastFrameCycle: frames.at(-1).cycle,
  packedBytes: bytes.length, packedSha256: createHash('sha256').update(bytes).digest('hex'),
};
const template = fs.readFileSync(new URL('./timing.template.js', import.meta.url), 'utf8');
fs.writeFileSync(modulePath, template.replace('PROVENANCE_PLACEHOLDER', JSON.stringify(provenance, null, 2)).replace('PACKED_PLACEHOLDER', bytes.toString('base64')));
fs.writeFileSync(reportPath, JSON.stringify({ provenance, palettes, frames }) + '\n');
console.log(JSON.stringify(provenance));
