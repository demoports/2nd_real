import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { readNativeTrace } from '../verify/native-reference.mjs';
const [input, clockTrace, output, report] = process.argv.slice(2);
if (!report) throw new Error('Usage: node build-profile.mjs TIMING.json CANONICAL_TRACE.jsonl MODULE.js REPORT.json');
const source = JSON.parse(fs.readFileSync(input)), canonical = await readNativeTrace(clockTrace);
const clockFrames = canonical.videos.get('second_008.avi');
const dispatch = canonical.dispatches.get(17), frames = [], pageStates = new Map([[0, -1], [32768, -1]]);
let cursor = 0, maximumClockDifferenceCycles = 0;
for (const video of source.videos) {
  const clock = clockFrames[video.frame];
  assert.equal(clock.width, 320); assert.equal(clock.height, 200);
  assert.equal(clock.verticalMs, video.verticalMs);
  maximumClockDifferenceCycles = Math.max(maximumClockDifferenceCycles, Math.abs(clock.picMs - video.picMs) * 12019);
  while (cursor < source.pages.length && source.pages[cursor].copyEndPicMs <= video.picMs) {
    const page = source.pages[cursor++]; pageStates.set(page.page, page.geometry);
  }
  const geometryFrame = pageStates.get(video.displayStart);
  assert.ok(geometryFrame !== undefined, 'Only the two released COMAN pages are scanned');
  if (geometryFrame >= 0) assert.ok(source.pages[geometryFrame].copyEndPicMs < video.verticalMs,
    'The selected hidden-page copy completed before the scan began');
  const cycle = (clock.picMs - dispatch) * 12019;
  assert.ok(Math.abs(cycle - Math.round(cycle)) < 1e-5);
  frames.push({ captureFrame: video.frame, cycle: Math.round(cycle), geometryFrame });
}
assert.equal(cursor, source.pages.length, 'Every completed source copy accounted for');
const packed = [], integer = value => {
  assert.ok(Number.isSafeInteger(value) && value >= 0);
  do { const low = value % 128; value = Math.floor(value / 128); packed.push(low | (value ? 128 : 0)); } while (value);
};
integer(source.pages.length); for (const page of source.pages) integer(page.rise);
integer(frames.length); let cycle = 0;
for (const frame of frames) { integer(frame.cycle - cycle); cycle = frame.cycle; integer(frame.geometryFrame + 1); }
const bytes = Buffer.from(packed);
const provenance = { ...source.provenance, observedDispatchPicMs: source.provenance.dispatchPicMs,
  dispatchPicMs: dispatch, clockTraceSha256: canonical.sha256, maximumClockDifferenceCycles,
  validation: source.validation, firstCaptureFrame: frames[0].captureFrame, lastCaptureFrame: frames.at(-1).captureFrame,
  cyclesPerMs: 12019, firstFrameCycle: frames[0].cycle, frames: frames.length,
  packedBytes: bytes.length, packedSha256: createHash('sha256').update(bytes).digest('hex') };
const template = fs.readFileSync(new URL('./timing.template.js', import.meta.url), 'utf8');
fs.writeFileSync(output, template.replace('PROVENANCE_PLACEHOLDER', JSON.stringify(provenance, null, 2)).replace('PACKED_PLACEHOLDER', bytes.toString('base64')));
fs.writeFileSync(report, JSON.stringify({ provenance, frames }, null, 2) + '\n');
console.log(JSON.stringify(provenance));
