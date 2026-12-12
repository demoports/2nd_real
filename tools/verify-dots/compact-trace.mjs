// Validates every original VGA store against source execution, retaining only
// sparse CPU stalls, exact draw origins, scanout clocks, and DAC operations.
// Accepts a FIFO; reference pixels are never read or used by this reducer.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { createDotsWriteStepper } from './write-probe.mjs';

const [input, output, heapPath] = process.argv.slice(2);
if (!input || !output || !heapPath) throw new Error('Usage: node compact-trace.mjs INPUT_OR_FIFO OUTPUT.json HEAP.json');
const cyclesPerMs = 12019;
const heap = heapPath ? JSON.parse(fs.readFileSync(heapPath)) : null;
const source = await createDotsWriteStepper({ backgroundTail: heap ? Buffer.from(heap.bytes, 'hex') : null });
const pages = [], videos = [], dac = [], waits = [];
let dispatch, current, expected, writeCursor = 0, dotCursor = 0, operations = 0, checkedScanoutStates = 0;
let roundingError = 0, rawBytes = 0, nextDispatch, vga;
const clockExceptions = [];
const hash = createHash('sha256');
const stream = fs.createReadStream(input);
stream.on('data', chunk => { hash.update(chunk); rawBytes += chunk.length; });

function validateScanout(e) {
  const layout = { horizontalTotalMs: e.horizontalTotalMs, singlelineDelayMs: e.singlelineDelayMs,
    renderMax: e.renderMax, addressLineTotal: e.addressLineTotal, firstRenderedLinePhase: 1.25 };
  if (!vga) vga = layout;
  else assert.deepEqual(layout, vga, 'VGA scanout layout changed');
  assert.equal(e.renderMax, 2); assert.equal(e.addressLineTotal, 2);
  if (e.linesDone === 200) return;
  const lines = Math.max(0, Math.min(200, Math.floor((e.picMs - e.verticalMs - 1.25 * e.horizontalTotalMs) / (2 * e.singlelineDelayMs)) + 1));
  if (lines !== e.linesDone) clockExceptions.push({picMs:e.picMs,verticalMs:e.verticalMs,label:e.label,frame:e.physicalFilterValue,scheduledLines:lines,actualLines:e.linesDone});
  checkedScanoutStates++;
  return lines !== e.linesDone;
}

function finishPage() {
  if (!current) return;
  assert.equal(dotCursor, 512, 'Complete particle loop');
  assert.equal(writeCursor, expected.writes.length, 'Complete source VGA store sequence');
  current.writeCount = writeCursor; current.instructions = expected.instructions;
  delete current.overhead; pages.push(current); current = null;
  if (pages.length % 250 === 0) console.error(`DOTS ${pages.length}/2450 draws; ${operations} stores validated`);
}

for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
  if (line.includes('"event":"audio_block"')) continue;
  if (!line.includes('"process":7,') && !line.includes('"process":8,')) continue;
  const e = JSON.parse(line);
  if (e.process === 8) { if (e.event === 'loader_dispatch') nextDispatch = e; continue; }
  if (e.event === 'loader_dispatch') dispatch = e;
  if (e.event === 'video_frame') videos.push(e);
  if (e.event === 'dis_return' && e.function === 1) waits.push({ picMs: e.picMs, count: e.ax });
  if (e.event === 'dac_write') dac.push({ picMs: e.picMs, verticalMs: e.verticalMs, linesDone: e.linesDone, index: e.index, component: e.component, value: e.value, fullLoad: e.fullLoad });
  if (e.event !== 'instruction') continue;
  const rowException = validateScanout(e);
  if (e.label === 'dot') {
    if (e.si === 0x1a4) {
      finishPage(); expected = source.next(); writeCursor = 0; dotCursor = 0;
      assert.equal(e.physicalFilterValue, expected.frame, 'Source logical frame');
      current = { frame: expected.frame, startPicMs: e.picMs, startNormalInstructions: e.normalInstructions, overhead: 0, stalls: [], rowOverrides: [] };
    }
    assert.ok(current, 'First observed particle must be index0');
    const dot = expected.dots[dotCursor++]; assert.ok(dot, 'Unexpected extra particle');
    assert.equal(e.si, 0x1a4 + dot.index * 16, 'Particle record address');
    assert.equal(e.cx, 512 - dot.index, 'Remaining particle count');
    continue;
  }
  assert.ok(current, 'VGA store outside draw');
  const write = expected.writes[writeCursor++]; assert.ok(write, 'Unexpected extra VGA store');
  if(rowException)current.rowOverrides.push({instruction:write.instructions,verticalMs:e.verticalMs,linesDone:e.linesDone});
  assert.equal(e.label, write.kind, 'VGA store kind');
  assert.equal((e.si - 0x1a4) / 16, write.dot, 'Particle store owner');
  assert.equal(e.es, 0xa000, 'VGA segment');
  const address = e.label === 'shadow_draw' ? e.bx
    : e.label === 'ball_draw0' ? (e.bx + 1) & 65535
      : e.label === 'ball_draw1' ? (e.bx + 320) & 65535
        : e.label === 'ball_draw2' ? (e.bx + 641) & 65535 : e.di;
  assert.equal(address, write.address, `VGA address frame${current.frame} dot${write.dot}`);
  if((write.size === 4 ? e.eax : e.ax)!==write.value)fs.writeFileSync(`${output}.failure.json`,JSON.stringify({event:e,expected:write},null,2));
  assert.equal(write.size === 4 ? e.eax : e.ax, write.value, `VGA value frame${current.frame} dot${write.dot}`);
  assert.equal(e.physicalFilterValue, current.frame, 'Logical frame remained fixed during draw');
  const rawOverhead = (e.picMs - current.startPicMs) * cyclesPerMs - write.instructions;
  const overhead = Math.round(rawOverhead); roundingError = Math.max(roundingError, Math.abs(rawOverhead - overhead));
  assert.ok(Math.abs(rawOverhead - overhead) < 0.00001, 'Integral source CPU stall');
  assert.ok(overhead >= current.overhead, 'CPU overhead monotonic');
  if (overhead !== current.overhead) { current.stalls.push([write.instructions, overhead - current.overhead]); current.overhead = overhead; }
  operations++;
}
finishPage();
assert.equal(pages.length, 2450, 'Full healthy particle sequence');
assert.ok(dispatch && nextDispatch && videos.length && dac.length, 'Complete process and palette coverage');
const result = { schema: 1, provenance: { route: 'start3', process: 7, machine: '486dx33', executable: 'MINVBALL.EXE',
  cyclesPerMs, initialCursor: 20, dispatchPicMs: dispatch.picMs, nextDispatchPicMs: nextDispatch.picMs,
  rawTraceSha256: hash.digest('hex'), rawTraceBytes: rawBytes,
    method: 'Every source VGA store address and value validated against released instructions; sparse measured CPU stalls. No pixel input.',
    backgroundTail: heap },
  validation: { draws: pages.length, writes: operations, checkedScanoutStates, maximumCycleRoundingError: roundingError, addressOrValueErrors: 0, actualRowOverrides: pages.reduce((s,p)=>s+p.rowOverrides.length,0) },
  units: { instructions: 'Normal-core instruction index before the observed VGA store, relative to first dot push CX.',
    stalls: '[instruction index, additional measured CPU cycles at that store]',
    scanline: 'verticalMs + 1.25*horizontalTotalMs + 2*y*singlelineDelayMs; when a pending callback executes after its nominal deadline, exact observed linesDone overrides the scheduled row.' }, vga, pages, videos, dac, waits, clockExceptions };
fs.writeFileSync(output, `${JSON.stringify(result)}\n`);
console.log(JSON.stringify({ output, ...result.validation, stalls: pages.reduce((sum, p) => sum + p.stalls.length, 0) }));
