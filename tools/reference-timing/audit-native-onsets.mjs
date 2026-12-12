// Compare defined PCM attack detectors without fitting or shifting playback.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { dirname, resolve } from 'node:path';
import { SecondRealityReplay } from '../../js/audio/SecondRealityReplay.js';
import { extractSecondRealityPack } from '../../js/audio/SecondRealitySoundtrack.js';
import { NATIVE_486_CLOCK_PROVENANCE, NATIVE_486_SONGS } from '../../js/audio/SecondRealityNativeClock.js';
const [input = 'tools/verify-source/fixtures/native-audio-onsets.json', output = 'verification/native-audio-onsets.json'] = process.argv.slice(2);
const bytes = fs.readFileSync(input), source = JSON.parse(bytes);
assert.equal(source.sequencerTraceSha256, NATIVE_486_CLOCK_PROVENANCE.traceSha256);
const replay = new SecondRealityReplay(extractSecondRealityPack(fs.readFileSync('data/MAIN/DATA/REALITY.FC')),
  44100, { program: 'normal', pacing: '486dx33' });
const quantizationMs = 0.5 / 44.1;
const frames = source.frames.map(fixture => {
  const pcm = gunzipSync(fs.readFileSync(resolve(dirname(input), fixture.file)));
  assert.equal(createHash('sha256').update(pcm).digest('hex'), fixture.pcmSha256);
  let nativeSample = -1;
  for (let frame = 1; frame < pcm.length / 4; frame++) {
    if ([0, 1].some(channel => Math.abs(pcm.readInt16LE(frame * 4 + channel * 2)
      - pcm.readInt16LE((frame - 1) * 4 + channel * 2)) > 1)) {
      nativeSample = fixture.wavStartSample + frame; break;
    }
  }
  assert.equal(nativeSample, fixture.nativeActivitySample);
  const song = NATIVE_486_SONGS[fixture.songIndex];
  replay.seekFrames(song.startFrame);
  const left = new Float32Array(15435), right = new Float32Array(15435);
  replay.render(left, right, left.length);
  const first = left.findIndex((value, index) => value !== 0 || right[index] !== 0);
  assert.ok(first >= 0);
  const portPicMs = NATIVE_486_CLOCK_PROVENANCE.referenceEpochPicMs + (song.startFrame + first) / 44.1;
  const tick = fixture.sourceTick, interval = fixture.nativeActivityPicMsRange;
  assert.ok(portPicMs >= tick.startMs - quantizationMs && portPicMs <= tick.endMs + quantizationMs);
  assert.ok(interval[0] >= tick.startMs && interval[1] < tick.nextStartMs);
  return { song: song.id, sourceTick: tick, portFirstNonzeroSample: song.startFrame + first,
    portPicMs, nativeActivitySample: nativeSample, nativeActivityPicMsRange: interval,
    nativeMinusPortMsRange: interval.map(value => value - portPicMs),
    originalSampleCellWidthMs: fixture.sampleCellWidthMs,
    sourceReturnToDetectedAttackMsRange: fixture.sourceReturnToDetectedAttackMsRange,
    audioBlock: fixture.audioBlock };
});
const report = { schema: 1, fixtureManifestSha256: createHash('sha256').update(bytes).digest('hex'),
  nativeCapture: source.capture, nativeCaptureSha256: source.captureSha256,
  pcmControlPrefixSha256: source.pcmControlPrefixSha256, clock: source.clock,
  sequencerTraceSha256: source.sequencerTraceSha256, referenceEpochPicMs: NATIVE_486_CLOCK_PROVENANCE.referenceEpochPicMs,
  sourceTickQuantizationMs: quantizationMs, sourceTickChecksPassed: true,
  method: 'Original first adjacent-sample change greater than one PCM16 unit versus replay first nonzero float sample. Original sample cells follow the validated mixer accumulator. The replay attack must lie within that original source sequencer call (plus half-sample quantization); the original threshold crossing must lie within the same source tick. No image/audio offset is fitted.',
  waveformIdentity: false,
  limitations: ['The two detectors operate on different renderers and quantization; these are defined threshold crossings, not a proof of exact acoustic or individual voice onset.',
    'Original GUS updates can follow sequencer return. Call span alone does not bound the measured GUS/IBXM waveform difference; per-register observations and mixer behavior must be considered separately.',
    'The 22.7-microsecond intervals bound mixer sample coordinates, not GUS envelope/interpolation or physical speaker/display delay.'],
  frames };
fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(frames.map(frame => ({ song: frame.song, nativeMinusPortMsRange: frame.nativeMinusPortMsRange }))));
