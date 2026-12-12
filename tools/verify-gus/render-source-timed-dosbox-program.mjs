// Offline end-to-end diagnostic with source-generated values AND write times.
// Captured commands/cycles/PCM are assertion targets, never scheduler inputs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { createCompleteNormal486StmikGusProgram } from '../../js/audio/SecondRealityTimedGusProgram.js';
import { STMIK_GUS_TIMING_MICROCODE } from '../../js/audio/StmikGusTimingMicrocode.js';
import { STMIK_GUS_INIT_TIMING_MICROCODE } from '../../js/audio/StmikGusInitializationTimingMicrocode.js';
import { DosboxXProgramScheduler, DOSBOX_NORMAL_CYCLES_PER_MS as CYCLES } from './DosboxXProgramScheduler.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const args = process.argv.slice(2);
const options = {};
for (let i = 0; i < args.length; i += 2) {
  assert.ok(['--seconds', '--out', '--commands', '--wave'].includes(args[i]) && args[i + 1], 'Invalid argument');
  assert.ok(!(args[i] in options), 'Duplicate argument');
  options[args[i]] = args[i + 1];
}
const endTick = options['--seconds'] === undefined ? 990999 : Math.round(Number(options['--seconds']) * 1000);
assert.ok(Number.isSafeInteger(endTick) && endTick > 1 && endTick <= 990999);
const completeRequested = endTick === 990999;
const outPath = options['--out'] ?? path.join(root, '.verification/dosbox-program/source-timed-render.json');
const assertionPath = options['--commands'] ?? path.join(root, '.verification/dosbox-program/calibration.bin');
const wavePath = options['--wave'] ?? path.join(root, '.verification/reference/gus-timing-full/enabled/second_000.wav');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const fileSha = file => sha(fs.readFileSync(file));
const referenceCommands = fs.readFileSync(assertionPath);
const metadata = JSON.parse(fs.readFileSync(assertionPath.replace(/\.bin$/, '.json')));
const EXPECTED_CACHE_SHA = 'cb34bc77d0607919307cd4d74e5016539e9827a8cb96ab1fdf3dc5a35dd495f6';
assert.equal(sha(referenceCommands), EXPECTED_CACHE_SHA);
assert.equal(metadata.calibrationSha256, EXPECTED_CACHE_SHA);
assert.equal(metadata.traceSha256, 'bec18b0ff0df8bcf713154a6226dd389abb1298d83e3cdb4d9d3fad58d03e26a');
assert.equal(metadata.sourceSegmentSha256, '294f0bcdd96b9ddc9605178e1d954504f4227a7d27e3efee82e30eb56865d92e');
assert.equal(sha(JSON.stringify(metadata.ioDelayBySourceIp)), '02c10c00f67dd799999e87de5a0abdce79eed4ae454a82cbea4e1010d567cd77');
assert.equal(referenceCommands.length, 925149 * 16);
const sourceInstructions = new Map([
  ...STMIK_GUS_TIMING_MICROCODE.instructions,
  ...STMIK_GUS_INIT_TIMING_MICROCODE.instructions,
].map(instruction => [instruction[0], instruction]));

// Read expected PCM as a stream. It never enters any synthesis component.
class WaveTarget {
  constructor(file) {
    this.fd = fs.openSync(file, 'r');
    const header = Buffer.alloc(12);
    assert.equal(fs.readSync(this.fd, header, 0, 12, 0), 12);
    assert.equal(header.toString('ascii', 0, 4), 'RIFF');
    assert.equal(header.toString('ascii', 8), 'WAVE');
    let cursor = 12, format = null;
    for (;;) {
      const chunk = Buffer.alloc(8);
      assert.equal(fs.readSync(this.fd, chunk, 0, 8, cursor), 8);
      const id = chunk.toString('ascii', 0, 4), length = chunk.readUInt32LE(4);
      cursor += 8;
      if (id === 'fmt ') {
        const bytes = Buffer.alloc(length);
        assert.equal(fs.readSync(this.fd, bytes, 0, length, cursor), length);
        format = [bytes.readUInt16LE(0), bytes.readUInt16LE(2), bytes.readUInt32LE(4), bytes.readUInt16LE(14)];
      } else if (id === 'data') {
        assert.deepEqual(format, [1, 2, 44100, 16]);
        assert.equal(length, 43703011 * 4);
        this.dataOffset = this.filePosition = cursor;
        this.dataBytes = length;
        break;
      }
      cursor += length + (length & 1);
    }
    this.buffer = Buffer.allocUnsafe(65536);
    this.position = this.available = this.consumed = 0;
    this.digest = createHash('sha256');
  }
  sample() {
    if (this.position === this.available) {
      this.available = fs.readSync(this.fd, this.buffer, 0,
        Math.min(this.buffer.length, this.dataBytes - this.consumed), this.filePosition);
      assert.ok(this.available > 0 && !(this.available & 3), 'Truncated target PCM');
      this.filePosition += this.available;
      this.position = 0;
    }
    const value = this.buffer.readInt16LE(this.position);
    this.digest.update(this.buffer.subarray(this.position, this.position + 2));
    this.position += 2;
    this.consumed += 2;
    return value;
  }
}

const target = new WaveTarget(wavePath), generatedDigest = createHash('sha256');
const differences = { samples: 0, frames: 0, sumSquared: 0, maxAbsolute: 0,
  firstWaveFrame: null, lastWaveFrame: null, examples: [], perSecond: {} };
let compared = 0;
function consumeOutput(samples, start, context) {
  const first = Math.max(0, 44 - start);
  const last = Math.min(samples.length / 2, 43703055 - start);
  if (first >= last) return;
  const encoded = Buffer.allocUnsafe((last - first) * 4);
  for (let frame = first; frame < last; frame++) {
    let differs = false;
    const expected = [], actual = [];
    for (let side = 0; side < 2; side++) {
      const sample = samples[frame * 2 + side], original = target.sample(), delta = sample - original;
      encoded.writeInt16LE(sample, (frame - first) * 4 + side * 2);
      expected.push(original); actual.push(sample);
      if (delta) { differences.samples++; differs = true; }
      differences.sumSquared += delta * delta;
      differences.maxAbsolute = Math.max(differences.maxAbsolute, Math.abs(delta));
    }
    if (differs) {
      differences.frames++;
      differences.firstWaveFrame ??= compared;
      differences.lastWaveFrame = compared;
      const second = Math.floor(compared / 44100);
      differences.perSecond[second] = (differences.perSecond[second] ?? 0) + 1;
      if (differences.examples.length < 16) differences.examples.push({ waveFrame: compared,
        globalFrame: start + frame, actual, expected, ...context });
    }
    compared++;
  }
  generatedDigest.update(encoded);
}

const knownRam = new Uint8Array(1 << 20);
const safety = { audibleVoiceFrames: 0, unknownAudibleReads: 0, examples: [] };
function checkReads(core, nativeFrame, cycle) {
  if ((core.resetControl & 3) !== 3) return;
  for (let voice = 0; voice < core.activeVoices; voice++) {
    const v = core.voices[voice];
    if (!(v.VolLeft || v.VolRight)) continue;
    safety.audibleVoiceFrames++;
    const address = (v.WaveAddr >>> 9) & 0xfffff;
    if (!(knownRam[address] && knownRam[(address + 1) & 0xfffff])) {
      safety.unknownAudibleReads++;
      if (safety.examples.length < 12) safety.examples.push({ nativeFrame, cycle, voice, address,
        volumeLeft: v.VolLeft, volumeRight: v.VolRight });
    }
  }
}
const scheduler = new DosboxXProgramScheduler({ onOutput: consumeOutput, onNativeFrame: checkReads });
const packPath = path.join(root, 'data/MAIN/DATA/REALITY.FC');
const program = await createCompleteNormal486StmikGusProgram(fs.readFileSync(packPath));
const groups = {}, uploads = [];
let group = null, commandIndex = 0, row = 0, exhausted = false;
function nextCommand() {
  while (!group || commandIndex === group.commands.length) {
    const next = program.next();
    if (next.done) { exhausted = true; return null; }
    group = next.value; commandIndex = 0;
    groups[group.kind] = (groups[group.kind] ?? 0) + 1;
    if (group.commands.length) assert.equal(group.timing.supported, true, 'Every register group requires source timing');
    if (group.kind === 'ram-upload') {
      assert.ok(scheduler.core.voices.every(v => (v.WaveCtrl & 3) && (v.RampCtrl & 3)
        && v.VolLeft === 0 && v.VolRight === 0), 'Aggregate upload requires all voices muted and stopped');
      let known = 0, unknown = 0;
      for (const upload of group.uploads) {
        assert.ok(upload.unknownNormalReadRanges.length === 0);
        scheduler.core.upload(upload.bytes, upload.address);
        knownRam.set(upload.knownMask, upload.address);
        const count = upload.knownMask.reduce((sum, flag) => sum + flag, 0);
        known += count; unknown += upload.bytes.length - count;
      }
      uploads.push({ song: group.song, afterWriteCount: row, cycle: scheduler.previousCommitCycle,
        uploads: group.uploads.length, knownBytes: known, unknownBytes: unknown,
        all32VoicesMutedAndStopped: true, timing: 'aggregate immediately after source module clear',
        unknownBytePolicy: group.unknownBytePolicy });
    }
  }
  return group.commands[commandIndex++];
}

let failure = null;
try {
  while (row < 925149) {
    const base = row * 16;
    const command = nextCommand();
    assert.ok(command, 'Original has extra command');
    const cycle = command.cpuCycle;
    assert.ok(Number.isSafeInteger(cycle), 'Missing source-derived CPU cycle');
    assert.equal(cycle, Number(referenceCommands.readBigUInt64LE(base)), `Source write time differs at write ${row}`);
    assert.deepEqual([command.voice, command.register, command.value, command.sourceIp],
      [referenceCommands[base + 8], referenceCommands[base + 9], referenceCommands.readUInt16LE(base + 10), referenceCommands.readUInt32LE(base + 12)],
      `Source command differs at write ${row}`);
    const instruction = sourceInstructions.get(command.sourceIp);
    assert.equal(instruction?.[2], 'out', 'Source write requires a decoded OUT instruction');
    const delay = instruction[4] - 1;
    assert.equal(delay, metadata.ioDelayBySourceIp[command.sourceIp], 'Independent source I/O cost assertion');
    const tick = Math.floor((cycle - delay - 1) / CYCLES);
    if (tick >= endTick) break;
    scheduler.write(command, cycle, delay);
    row++;
  }
  if (completeRequested) assert.equal(nextCommand(), null, 'Source program has extra commands');
  scheduler.advance(endTick);
} catch (error) {
  failure = { name: error.name, message: error.message, write: row, group: group && {
    kind: group.kind, song: group.song, tick: group.tick, initializationIndex: group.initializationIndex } };
}
fs.closeSync(target.fd);
const expectedPcmSha256 = target.digest.digest('hex'), generatedPcmSha256 = generatedDigest.digest('hex');
const state = scheduler.getState();
const complete = failure === null && completeRequested && exhausted && row === 925149
  && compared === 43703011 && state.output === 43703055
  && state.callbacks === 1069818 && state.native === 38262430
  && groups.active === 48799 && groups.initialization === 21 && groups.shutdown === 3
  && groups['ram-upload'] === 3 && groups.lifecycle === 11
  && uploads.reduce((sum, upload) => sum + upload.knownBytes, 0) === 1184196
  && uploads.reduce((sum, upload) => sum + upload.unknownBytes, 0) === 12;
if (complete) assert.equal(expectedPcmSha256, '232f7a39af0552f3c7a6d5ad943474cd16b667abbcd753ae341ecfb12010a442');
const exactComparedFrames = failure === null && differences.samples === 0 && safety.unknownAudibleReads === 0;
const code = ['js/audio/SecondRealityGusProgram.js', 'js/audio/IBXM.js', 'js/audio/StmikGusDriver.js',
  'js/audio/StmikGusSamples.js', 'js/audio/StmikGusInitialization.js', 'js/audio/SecondRealitySoundtrack.js',
  'js/audio/SecondRealityNativeClock.js', 'tools/verify-gus/DosboxXGf1.mjs',
  'tools/verify-gus/DosboxXCaptureMixer.mjs', 'tools/verify-gus/DosboxXProgramScheduler.mjs',
  'js/audio/StmikGusTiming.js', 'js/audio/StmikGusTimingMicrocode.js',
  'js/audio/StmikGusTiming486.js', 'js/audio/StmikGusTiming486Profile.js',
  'js/audio/StmikGusTimingProfileCodec.js', 'js/audio/StmikGusInitializationTiming.js',
  'js/audio/SecondRealityTimedGusProgram.js', 'js/audio/StmikGusInitializationTiming486.js',
  'js/audio/StmikGusInitializationTimingMicrocode.js', 'js/audio/StmikGusInitializationTiming486Profile.js',
  'tools/verify-gus/render-source-timed-dosbox-program.mjs'];
const report = { schema: 1, complete, exactComparedFrames, fullPcmExact: complete && exactComparedFrames,
  endTick, writes: row, groups, comparedFrames: compared, expectedPcmSha256, generatedPcmSha256,
  differences: { ...differences, rmse: compared ? Math.sqrt(differences.sumSquared / (compared * 2)) : null },
  failure, uploads, readSafety: safety, finalScheduler: state,
  provenance: { assertionCacheSha256: EXPECTED_CACHE_SHA, assertionMetadataSha256: fileSha(assertionPath.replace(/\.bin$/, '.json')),
    traceSha256: metadata.traceSha256, sourceSegmentSha256: metadata.sourceSegmentSha256,
    packSha256: fileSha(packPath), codeSha256: Object.fromEntries(code.map(file => [file, fileSha(path.join(root, file))])) },
  scope: 'Offline pinned DOSBox-X diagnostic. Source-generated commands, RAM and instruction-relative write times, dispatcher-entry/initialization-anchor/slice execution profile, independent tuple and absolute-cycle assertions, source mixer schedule and native/DSP arithmetic, source capture crop [44,43703055).',
  limitations: ['Absolute dispatcher entries, initialization first-write anchors and CPU slice placement remain measured execution-environment inputs; per-write timestamps are assertion targets only.',
    'Aggregate source RAM uploads move inside an asserted fully muted, stopped interval; byte-upload timing is not generated.',
    'Twelve unknown heap bytes use source preparation signed-zero placeholders; all audible RAM reads are checked against known bytes.',
    'Initial DRAM probe scratch writes are omitted; their inaudibility requires the reported all-frame RAM read-safety check.',
    'This models the pinned emulator and does not alter browser playback or establish physical GF1 PCM equality.'] };
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify({ complete, exactComparedFrames, writes: row, comparedFrames: compared,
  generatedPcmSha256, expectedPcmSha256, differingFrames: differences.frames, firstDifference: differences.examples[0],
  unknownAudibleReads: safety.unknownAudibleReads, failure, finalCounters: { callbacks: state.callbacks, native: state.native, output: state.output } }));
process.exitCode = exactComparedFrames && (!completeRequested || complete) ? 0 : 1;
if (failure || !exactComparedFrames || (completeRequested && !complete)) process.exitCode = 1;
