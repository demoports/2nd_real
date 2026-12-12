import assert from 'node:assert/strict';
import fs from 'node:fs';
import { resolve } from 'node:path';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { createGzip } from 'node:zlib';
import { instrumentedIbXm, labelModule } from './instrument-ibxm.mjs';
import { parseS3m } from './parse-s3m.mjs';
import { IBXMReplay } from '../../js/audio/IBXM.js';
import { extractSecondRealityPack, prepareSecondRealityModule } from '../../js/audio/SecondRealitySoundtrack.js';
import { native486SongSchedule, NATIVE_486_SONGS, NATIVE_486_CLOCK_PROVENANCE } from '../../js/audio/SecondRealityNativeClock.js';
import { SECOND_REALITY_TRACKER_OPTIONS, native486StmikInitialChannels } from '../../js/audio/SecondRealityReplay.js';

const args = process.argv.slice(2);
const legacy = args.includes('--legacy');
const positional = args.filter(arg => arg !== '--legacy');
assert.ok(positional.length <= 2 && positional.every(arg => !arg.startsWith('--')), 'Expected [output] [calibration] [--legacy]');
const [output = '.verification/tracker-channels-current/ibxm', calibrationPath = '.verification/reference/native-clock-calibration.json'] = positional;
assert.ok(!fs.existsSync(output) || fs.readdirSync(output).length === 0,
  `Refusing to overwrite existing audit evidence: ${output}`);
fs.mkdirSync(output, { recursive: true });
const native = JSON.parse(fs.readFileSync(calibrationPath));
assert.equal(native.provenance.traceSha256, NATIVE_486_CLOCK_PROVENANCE.traceSha256);
const observed = await instrumentedIbXm();
const sources = extractSecondRealityPack(fs.readFileSync('data/MAIN/DATA/REALITY.FC'))
  .map(prepareSecondRealityModule);
const raw = sources.map(parseS3m);
const modules = sources.map(source => labelModule(new observed.IBXMModule(new Int8Array(source))));
fs.writeFileSync(resolve(output, 'modules.json'), JSON.stringify(raw.map((module, index) => ({
  module: index, sha256: module.sha256, channels: module.channels, instruments: module.instruments,
  defaultPanning: Array.from(modules[index].defaultPanning), gain: modules[index].gain,
  ibxmTuning: modules[index].instruments.map(instrument => instrument.samples.map(sample => ({ relNote: sample.relNote, fineTune: sample.fineTune }))),
})), null, 2) + '\n');

function expectedInput(raw) {
  let key = raw?.note ?? 255;
  key = key < 254 ? (key >> 4) * 12 + (key & 15) + 1 : key === 255 ? 0 : 254;
  let volume = raw?.volume === null || raw?.volume === undefined ? 0 : (raw.volume & 127) + 16;
  if (volume > 80) volume = 0;
  let effect = raw?.effect ?? 0, parameter = raw?.parameter ?? 0;
  if (effect < 1 || effect >= 64) effect = parameter = 0;
  else effect += 128;
  if (effect === 0x93) { effect = 0xf0 | (parameter >> 4); parameter &= 15; }
  return { key, instrument: raw?.instrument ?? 0, volume, effect, parameter };
}

const results = [];
const retainedStateCache = new Map();
for (const [songIndex, song] of NATIVE_486_SONGS.entries()) {
  const module = modules[song.moduleIndex], original = raw[song.moduleIndex];
  const schedule = native486SongSchedule(songIndex);
  const options = { ...schedule, pitchScale: { numerator: 1, denominator: 1 },
    ...(legacy ? {} : { ...SECOND_REALITY_TRACKER_OPTIONS,
      stmikInitialChannels: native486StmikInitialChannels(modules, songIndex, retainedStateCache) }) };
  const fast = new observed.IBXMReplay(module, 44100, options);
  const mixed = new observed.IBXMReplay(module, 44100, options);
  const control = new IBXMReplay(module, 44100, options);
  let events = [];
  fast.auditEvent = event => events.push(event);
  for (const replay of [fast, mixed, control]) replay.setSequencePos(song.startOrder);
  const gzip = createGzip({ level: 6 });
  const destination = fs.createWriteStream(resolve(output, `song-${songIndex}.jsonl.gz`));
  const done = once(destination, 'finish');
  gzip.pipe(destination);
  const lineHash = createHash('sha256'), pcmHash = createHash('sha256');
  const counters = {}, effects = {}, maxTick = Math.max(...schedule.tickFrames);
  const left = new Float32Array(maxTick), right = new Float32Array(maxTick);
  const controlLeft = new Float32Array(maxTick), controlRight = new Float32Array(maxTick);
  let rowInputs = 0, renderedSamples = 0;
  for (let tick = 0; tick < song.tickCount; tick++) {
    const state = fast.auditSnapshot();
    assert.equal(state.tickIndex, tick);
    // Fast export uses precisely the sample-index advance used by the mixer.
    // Check the complete state against uninterrupted instrumented PCM playback.
    assert.deepEqual(state, mixed.auditSnapshot(), `Continuous versus fast state at ${songIndex}:${tick}`);
    const source = native.songs[songIndex].ticks[tick];
    const rows = events.filter(event => event.type === 'row');
    const pattern = original.orders[state.order];
    const rawInputs = rows.length ? original.patterns[pattern][state.row] : null;
    if (rows.length) {
      assert.equal(rows.length, original.channels.length);
      for (const event of rows) {
        assert.deepEqual(event.input, expectedInput(rawInputs[event.channel]), `Raw row ${songIndex}:${state.order}:${state.row}:${event.channel}`);
        const effect = rawInputs[event.channel]?.effect ?? 0;
        if (effect) effects[String.fromCharCode(64 + effect)] = (effects[String.fromCharCode(64 + effect)] ?? 0) + 1;
        rowInputs++;
      }
    }
    for (const event of events) counters[event.type] = (counters[event.type] ?? 0) + 1;
    const line = JSON.stringify({ song: songIndex, tick, nativeCallStartMs: source.startMs,
      nativeCallEndMs: source.endMs, canonicalStartSample: schedule.starts[tick],
      canonicalLengthSamples: schedule.tickFrames[tick], pattern, rawInputs, events, ...state }) + '\n';
    lineHash.update(line);
    if (!gzip.write(line)) await once(gzip, 'drain');
    const count = schedule.tickFrames[tick];
    mixed.getAudio(left, right, count);
    control.getAudio(controlLeft, controlRight, count);
    assert.deepEqual(left.subarray(0, count), controlLeft.subarray(0, count), `Observer changes left PCM at ${songIndex}:${tick}`);
    assert.deepEqual(right.subarray(0, count), controlRight.subarray(0, count), `Observer changes right PCM at ${songIndex}:${tick}`);
    // Hash each complete tick, left then right; exact equality checked above.
    pcmHash.update(Buffer.from(left.buffer, 0, count * 4));
    pcmHash.update(Buffer.from(right.buffer, 0, count * 4));
    renderedSamples += count;
    events = [];
    if (tick + 1 < song.tickCount) assert.equal(fast.auditAdvanceTick(), count);
  }
  gzip.end(); await done;
  const result = { song: songIndex, id: song.id, ticks: song.tickCount,
    channelStates: song.tickCount * module.numChannels, independentlyDecodedRowInputs: rowInputs,
    events: counters, effects, renderedSamples, observerPcmIdentical: true,
    continuousStateIdentical: true, jsonlSha256: lineHash.digest('hex'),
    pcmPerTickLeftThenRightSha256: pcmHash.digest('hex') };
  results.push(result); console.log(JSON.stringify(result));
}
const summary = { schema: 1, scope: 'All native normal-route active ticks. Post-tick port state and row inputs are separate. Observer PCM and fast-state equivalence are exact; this export alone does not assert original STMIK state equality.',
  sourceSha256: observed.sourceSha256, instrumentedSha256: observed.instrumentedSha256,
  retainedStateSourceSha256: createHash('sha256').update(fs.readFileSync(new URL('../../js/audio/SecondRealityReplay.js', import.meta.url))).digest('hex'),
  trackerOptions: legacy ? {} : SECOND_REALITY_TRACKER_OPTIONS,
  sourceTraceSha256: native.provenance.traceSha256, sampleRate: 44100,
  units: { key: 'IBXM C0=1; raw S3M note and field presence retained separately',
    period: legacy ? 'IBXM floating base period' : 'Native integer base period; current and target are separate fields',
    frequencyHz: 'Sample playback Hz before oscillator scale; zero when native sourceSpeed is zero',
    sourceCurrentPeriod: 'Native aspd unsigned16-bit word including held modulation',
    sourceFrequencyHz: 'Native stored frequency, which can remain nonzero with sourceSpeed zero',
    sourceSpeed: 'Native unsigned16.16 playback speed using divisor38587', sourceC2Rate: 'Native retained instrument C2-rate lowword',
    vibratoPhase: legacy ? 'IBXM waveform index' : 'Native waveform byte offset plus bit128 reset request',
    vibratoAdd: legacy ? 'IBXM temporary vibrato period delta' : 'Current minus base period, including native arpeggio or held modulation',
    volume: 'Logical channel volume before global volume and mixer gain',
    panning: 'Channel 0..255 before panning envelope', mixedAmplitude: 'IBXM post-envelope/global/module gain scalar', samplePosition: 'Floating source sample index at tick entry',
    eventOffset: 'Source sample index, not bytes; sample bit depth and loop fields in modules.json' },
  results, originalStateComparisonComplete: false };
fs.writeFileSync(resolve(output, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
