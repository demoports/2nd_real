// Stream verified DOSBox-X instruction observations into sparse CPU timing.
// Input may be a FIFO. No video pixels are read, stored, or used for fitting.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { createTunnelWriteStepper, withTunnelInstructionCounts } from './tunnel-write-probe.mjs';

const [input, output, scope] = process.argv.slice(2);
assert.ok(scope === undefined || scope === '--selected', 'Optional mode is --selected');
if (!input || !output) throw new Error('Usage: node compact-tunnel-trace.mjs INPUT_OR_FIFO OUTPUT.json');
const CPU_CYCLES_PER_MS = 12019;
const source = await createTunnelWriteStepper();
const pages = [];
const videos = [];
const traceHash = createHash('sha256');
let rawBytes = 0;
let latestWait;
let current;
let vga;
let operations = 0;
let checkedScanoutStates = 0;
let maximumCycleRoundingError = 0;
let dispatch;
let nextLogicalFrame = 0;
const stream = fs.createReadStream(input);
stream.on('data', chunk => { traceHash.update(chunk); rawBytes += chunk.length; });

function word(event, offset) {
  const bytes = Buffer.from(event.dsBytes, 'hex');
  assert.ok(offset >= event.dsBytesOffset && offset + 2 <= event.dsBytesOffset + bytes.length);
  return bytes.readUInt16LE(offset - event.dsBytesOffset);
}

function validateScanout(event) {
  const timings = {
    horizontalTotalMs: event.horizontalTotalMs,
    singlelineDelayMs: event.singlelineDelayMs,
    renderMax: event.renderMax,
    addressLineTotal: event.addressLineTotal,
    firstRenderedLinePhase: 1.25,
  };
  if (!vga) vga = timings;
  else assert.deepEqual(timings, vga, 'TUNNEL VGA clock/mode changed');
  assert.equal(vga.renderMax, 2);
  assert.equal(vga.addressLineTotal, 2);
  if (event.linesDone === 200) return; // Previous frame finished; currently in blanking.
  const predicted = Math.max(0, Math.min(200, Math.floor(
    (event.picMs - event.verticalMs - 1.25 * vga.horizontalTotalMs)
      / (2 * vga.singlelineDelayMs),
  ) + 1));
  assert.equal(predicted, event.linesDone, `VGA line deadline at ${event.picMs}`);
  checkedScanoutStates += 1;
}

for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
  if (!line.includes('"process":9,') || line.includes('"event":"audio_block"')) continue;
  const event = JSON.parse(line);
  if (event.event === 'loader_dispatch') dispatch = event;
  if (event.event === 'dis_return' && event.function === 1) latestWait = event;
  if (event.event === 'video_frame') {
    videos.push({ frame: event.frame, verticalMs: event.verticalMs, file: event.file });
  }
  if (event.event !== 'instruction') continue;
  if (event.label === 'page_begin') {
    assert.ok(!current, 'Previous page lacks draw_end');
    assert.ok(latestWait, 'Missing wait-return origin');
    if (scope === '--selected') {
      while (nextLogicalFrame < word(event, 0xfcac)) {
        source.next(false);
        nextLogicalFrame += 1;
      }
    }
    const sample = source.next();
    nextLogicalFrame += 1;
    assert.equal(word(event, 0xfcac), sample.logicalFrame, 'Source logical-frame order');
    const counted = withTunnelInstructionCounts(sample.writes);
    current = {
      logicalFrame: sample.logicalFrame,
      waitPicMs: latestWait.picMs,
      pageBeginPicMs: event.picMs,
      expected: counted.writes,
      drawInstructions: counted.drawInstructions,
      cursor: 0,
      overhead: 0,
      stalls: [],
    };
    validateScanout(event);
  } else if (event.label === 'erase' || event.label === 'plot') {
    assert.ok(current, 'VGA write outside page');
    assert.equal(word(event, 0xfcac), current.logicalFrame);
    const expected = current.expected[current.cursor++];
    assert.ok(expected, 'Unexpected extra VGA write');
    assert.equal(event.label, expected.kind, 'VGA operation');
    assert.equal(event.di, expected.address, 'VGA address');
    assert.equal(64 - event.cx, expected.point, 'Point index');
    assert.equal(event.es, 0xa000, 'VGA segment');
    if (event.label === 'plot') {
      const code = Buffer.from(event.csBytes, 'hex');
      assert.equal(code[0x3e1 - event.csBytesOffset], expected.color, 'Self-modified plot color');
    }
    const elapsedCycles = (event.picMs - current.waitPicMs) * CPU_CYCLES_PER_MS;
    const rawOverhead = elapsedCycles - expected.instructions;
    const overhead = Math.round(rawOverhead);
    maximumCycleRoundingError = Math.max(maximumCycleRoundingError, Math.abs(rawOverhead - overhead));
    assert.ok(Math.abs(rawOverhead - overhead) < 0.00001, 'Nonintegral measured CPU stall');
    assert.ok(overhead >= current.overhead, 'CPU overhead moved backwards');
    if (overhead !== current.overhead) {
      current.stalls.push([expected.instructions, overhead - current.overhead]);
      current.overhead = overhead;
    }
    validateScanout(event);
    operations += 1;
  } else if (event.label === 'draw_end') {
    assert.ok(current, 'draw_end outside page');
    assert.equal(current.cursor, current.expected.length, 'Missing VGA writes');
    pages.push({
      logicalFrame: current.logicalFrame,
      waitPicMs: current.waitPicMs,
      pageBeginPicMs: current.pageBeginPicMs,
      drawEndPicMs: event.picMs,
      drawInstructions: current.drawInstructions,
      writeCount: current.cursor,
      stalls: current.stalls,
    });
    current = null;
  }
}
assert.ok(!current, 'Trace ended during a page');
if (scope !== '--selected') assert.equal(pages.length, 1061, 'Incomplete TUNNEL trace');
for (const page of pages) {
  const video = videos.find(frame => frame.verticalMs > page.waitPicMs);
  assert.ok(video, `No scanout frame for source page ${page.logicalFrame}`);
  page.captureFrame = video.frame;
  page.scanoutVerticalMs = video.verticalMs;
  page.waitOffsetCycles = (page.waitPicMs - video.verticalMs) * CPU_CYCLES_PER_MS;
}
const result = {
  schema: 1,
  provenance: {
    route: 'normal', machine: '486dx33', core: 'normal', cyclesPerMs: CPU_CYCLES_PER_MS,
    executable: 'TUNNELI.EXE',
    executableSha256: 'b3dd2778f63594270aa8c148e4b2ce319146d7fff85acfbd874b0a01195551e3',
    process: 9, capture: 'second_004.avi',
    dispatchPicMs: dispatch?.picMs,
    rawTraceSha256: traceHash.digest('hex'), rawTraceBytes: rawBytes,
    method: 'Validated source VGA write sequence; sparse measured CPU stalls, wait origins and VGA clocks. No pixel input.',
  },
  units: {
    instructions: 'Released normal-core instructions since DIS wait returns at CS:0048, including the observed VGA write.',
    stalls: '[source instruction count, additional measured CPU cycles at that write]',
    waitOffsetCycles: 'Wait return minus associated scanout vertical start, multiplied by 12019 cycles/ms.',
    lineDeadline: '(1.25*horizontalTotalMs + 2*y*singlelineDelayMs)*12019 cycles after vertical start.',
  },
  vga,
  validation: { scope: scope === '--selected' ? 'selected diagnostic pages' : 'complete normal route', pages: pages.length, writes: operations, checkedScanoutStates, maximumCycleRoundingError, addressOrColorErrors: 0 },
  pages,
};
fs.writeFileSync(output, `${JSON.stringify(result)}\n`);
console.log(JSON.stringify({ output, ...result.validation, sparseStalls: pages.reduce((sum, page) => sum + page.stalls.length, 0) }));
