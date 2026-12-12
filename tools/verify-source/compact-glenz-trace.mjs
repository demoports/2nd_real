// Independently measured GLENZ source passes, VGA stores and DAC latch timing.
// Calibration contains time/indices/source references, never pixel/color data.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { createGlenzWriteStepper } from './glenz-write-probe.mjs';

const [input, output, selectedSchedulePath] = process.argv.slice(2);
if (!input || !output) throw new Error('Usage: node compact-glenz-trace.mjs INPUT_OR_FIFO OUTPUT.json [SELECTED_DRAW_SCHEDULE.json]');
const source = await createGlenzWriteStepper();
const selectedSchedule = selectedSchedulePath ? JSON.parse(fs.readFileSync(selectedSchedulePath)) : null;
let scheduleCursor = 0;
let lastSourceFrame = 0;
let current;
let filling = false;
let pendingDac = [];
let dacTriple = [];
const passes = [];
const paletteLatches = [];
const clears = [];
const videos = [];
let vga;
let writes = 0;
let dacComponents = 0;
let checkedScanoutStates = 0;
let maximumCycleRoundingError = 0;
const hash = createHash('sha256');
let rawBytes = 0;
const stream = fs.createReadStream(input);
stream.on('data', bytes => { hash.update(bytes); rawBytes += bytes.length; });

function scanout(event) {
  const clock = { horizontalTotalMs: event.horizontalTotalMs, singlelineDelayMs: event.singlelineDelayMs, renderMax: event.renderMax, addressLineTotal: event.addressLineTotal };
  if (!vga) vga = clock;
  else assert.deepEqual(clock, vga);
  assert.equal(clock.renderMax, 2);
  if (event.linesDone === 200) return;
  const predicted = Math.max(0, Math.min(200, Math.floor(
    (event.picMs - event.verticalMs - 1.25 * clock.horizontalTotalMs) / (2 * clock.singlelineDelayMs),
  ) + 1));
  assert.equal(event.linesDone, predicted, `GLENZ scanout deadline at ${event.picMs}`);
  checkedScanoutStates += 1;
}

function latch(events) {
  const first = events[0], last = events[2];
  assert.equal(events.length, 3);
  for (let component = 0; component < 3; component += 1) {
    assert.equal(events[component].component, component);
    assert.equal(events[component].index, first.index);
    assert.equal(events[component].fullLoad, true);
  }
  const frame = last.physicalFilterValue;
  // Released VEC code lives at load segment2d9f +6d6. MAIN/copper base
  // uploads call the C runtime and retain the low16-color palette in pal[].
  const surface = first.cs === 0x3475;
  if (surface && current?.frame !== frame) { pendingDac.push(events); return; }
  let sourceFrame = frame;
  let sourceKind;
  let expected;
  if (surface) {
    sourceKind = 'surface';
    expected = Uint8Array.from(current.sample.palette, value => value >>> 2);
  } else {
    sourceKind = 'base';
    assert.ok(first.index < 16, 'Unexpected non-vector DAC range');
    expected = source.basePaletteAt(frame);
    if (events.some((event, component) => expected[first.index * 3 + component] !== event.value)) {
      // An IRQ can interrupt the repeat loop after frame++ but before its
      // pal[] update. The only other source state then available is frame-1.
      sourceFrame = frame - 1;
      expected = source.basePaletteAt(sourceFrame);
    }
  }
  for (const event of events) assert.equal(event.value, expected[event.index * 3 + event.component], `DAC source ${frame}/${event.index}/${event.component}`);
  paletteLatches.push({ picMs: last.picMs, index: last.index, sourceKind, sourceFrame });
  dacComponents += 3;
}

for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
  if (!line.includes('"process":8,') || line.includes('"event":"audio_block"')) continue;
  const event = JSON.parse(line);
  if (event.event === 'video_frame' && event.file.endsWith('second_004.avi')) {
    videos.push({ captureFrame: event.frame, verticalMs: event.verticalMs });
  }
  const frame = event.physicalFilterValue;
  if (!frame || frame > 2200) continue;
  if (event.event === 'dac_write') {
    if (event.component === 0) dacTriple = [];
    dacTriple.push(event);
    if (event.component === 2) { latch(dacTriple); dacTriple = []; }
    continue;
  }
  if (event.event !== 'instruction') continue;
  if (event.label === 'pass2_begin') {
    assert.ok(!filling);
    if (selectedSchedule) {
      while (scheduleCursor < selectedSchedule.length && selectedSchedule[scheduleCursor] < frame) {
        const skipped = selectedSchedule[scheduleCursor++];
        if (skipped > lastSourceFrame) { source.next(skipped, false); lastSourceFrame = skipped; }
      }
      if (selectedSchedule[scheduleCursor] === frame) scheduleCursor += 1;
    }
    assert.ok(frame > lastSourceFrame);
    const sample = source.next(frame);
    lastSourceFrame = frame;
    current = { frame, sample, cursor: 0, overhead: 0, stalls: [], pass2PicMs: event.picMs };
    const queued = pendingDac;
    pendingDac = [];
    for (const entry of queued) latch(entry);
  } else if (event.label === 'fill_begin') {
    assert.equal(current?.frame, frame);
    assert.ok(!filling);
    filling = true;
    current.fillBeginMs = event.picMs;
    scanout(event);
  } else if (event.label === 'fill_a' || event.label === 'fill_b') {
    assert.ok(filling);
    assert.equal(current.frame, frame);
    const expected = current.sample.writes[current.cursor++];
    assert.ok(expected, 'Unexpected extra GLENZ store');
    assert.equal(event.label, expected.kind);
    assert.equal(event.di, expected.address);
    assert.equal(event.ax >>> 8, expected.color);
    assert.equal(event.es, 0xa000);
    const measured = (event.picMs - current.fillBeginMs) * 12019 - expected.instructions;
    const cycles = Math.round(measured);
    maximumCycleRoundingError = Math.max(maximumCycleRoundingError, Math.abs(measured - cycles));
    assert.ok(Math.abs(measured - cycles) < 0.00001);
    assert.ok(cycles >= current.overhead);
    if (cycles !== current.overhead) {
      current.stalls.push([expected.instructions, cycles - current.overhead]);
      current.overhead = cycles;
    }
    scanout(event);
    writes += 1;
  } else if (event.label === 'fill_end') {
    assert.ok(filling);
    assert.equal(current.cursor, current.sample.writes.length);
    passes.push({ frame, pass2PicMs: current.pass2PicMs, fillBeginMs: current.fillBeginMs, fillEndMs: event.picMs, writeCount: current.cursor, stalls: current.stalls });
    filling = false;
  } else if (event.label === 'clear_done') {
    assert.ok(frame >= 765 && frame <= 789);
    const firstRow = 150 + (frame - 765) * 2;
    clears.push({ frame, picMs: event.picMs, firstRow, rows: 2, linesDone: event.linesDone, verticalMs: event.verticalMs });
  }
}
assert.ok(!filling);
assert.equal(dacTriple.length, 0, 'Incomplete DAC component triple');
assert.equal(pendingDac.length, 0, 'Unvalidated surface DAC packets');
if (!selectedSchedule) {
  assert.equal(passes[0]?.frame, 1);
  assert.equal(passes.at(-1)?.frame, 2150, 'Incomplete GLENZ vector tail');
  assert.equal(passes.length, 1542, 'Incomplete native drawing schedule');
  assert.deepEqual(clears.map(clear => clear.frame), Array.from({ length: 25 }, (_, index) => 765 + index));
}
paletteLatches.sort((a, b) => a.picMs - b.picMs);
const result = {
  schema: 1,
  provenance: { route: 'normal', pacing: '486dx33', process: 8, core: 'normal', cyclesPerMs: 12019, executableSha256: '78851b8516036a43c71c9f834bb01a850d827983c07719185b0944706a89568c', rawTraceSha256: hash.digest('hex'), rawTraceBytes: rawBytes, guestWrites: false, pixelInput: false },
  validation: { scope: selectedSchedule ? 'selected diagnostic passes' : 'complete normal-route vector passes', passes: passes.length, writes, dacComponents, checkedScanoutStates, maximumCycleRoundingError, sourceOperationErrors: 0 },
  vga, videos, passes, paletteLatches, clears,
};
fs.writeFileSync(output, `${JSON.stringify(result)}\n`);
console.log(JSON.stringify({ output, ...result.validation, paletteLatches: paletteLatches.length, sparseStalls: passes.reduce((sum, pass) => sum + pass.stalls.length, 0) }));
