#!/usr/bin/env node
// Source and asset audit only; does not alter the replay or fit captured audio.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { extractSecondRealityPack, prepareSecondRealityModule } from '../../js/audio/SecondRealitySoundtrack.js';
import { IBXMModule } from '../../js/audio/IBXM.js';

const root = fileURLToPath(new URL('../..', import.meta.url));
const options = {};
for (let i = 2; i < process.argv.length; i += 2) {
  assert.ok(process.argv[i].startsWith('--') && process.argv[i + 1], 'Use --option VALUE');
  options[process.argv[i].slice(2)] = process.argv[i + 1];
}
const resolve = value => path.resolve(root, value);
const emulator = resolve(options.emulator ?? '.verification/reference/dosbox-x-source');
const configPath = resolve(options.config ?? '.verification/reference/trace-music-final/reference.conf');
const output = resolve(options.output ?? 'verification/waveform-source-audit.json');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const sources = {};
for (const file of ['js/audio/IBXM.js', 'js/audio/SecondRealityReplay.js', 'js/audio/SecondRealityOutput.js',
  'js/audio/SecondRealityNativeClock.js', 'js/audio/SecondRealitySoundtrack.js']) {
  sources[file] = fs.readFileSync(resolve(file), 'utf8');
}
for (const file of ['src/hardware/gus.cpp', 'src/hardware/mixer.cpp', 'src/dosbox.cpp']) {
  sources[`emulator/${file}`] = fs.readFileSync(path.join(emulator, file), 'utf8');
}
const gus = sources['emulator/src/hardware/gus.cpp'], mixer = sources['emulator/src/hardware/mixer.cpp'];
const defaults = sources['emulator/src/dosbox.cpp'], ibxm = sources['js/audio/IBXM.js'];
assert.ok(gus.includes('#define WAVE_FRACT 9'));
assert.ok(gus.includes('out/=1.002709201'));
assert.ok(gus.includes('pantable[i] = pantablePDF[i] * 2048u'));
assert.ok(!gus.includes('SetLowpass'), 'Review new GUS filter configuration before using this audit');
assert.ok(mixer.includes('#define DC_ADJBITS (24u)'));
assert.ok(ibxm.includes('sample.fineTune = Math.round( ( tune - sample.relNote ) * 128 )'));
assert.ok(ibxm.includes('( fineTune >> 1 )'));
const config = {};
let section = '';
for (const raw of fs.readFileSync(configPath, 'utf8').split('\n')) {
  const line = raw.trim();
  if (line.startsWith('[')) section = line.slice(1, -1);
  else if (!line.startsWith('#') && line.includes('=')) {
    const at = line.indexOf('='); config[`${section}.${line.slice(0, at).trim()}`] = line.slice(at + 1).trim();
  }
}
function setting(section, key) {
  if (Object.hasOwn(config, `${section}.${key}`)) return { value: config[`${section}.${key}`], source: 'reference config' };
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = defaults.match(new RegExp(`Add_(?:bool|int|string|double)\\("${escaped}",[^,]+,([^\\)]+)\\)`));
  assert.ok(match, `Missing emulator default for ${key}`);
  return { value: match[1].replace(/^"|"$/g, ''), source: 'emulator default' };
}
const activeConfig = Object.fromEntries([
  ['mixer', 'rate'], ['mixer', 'nosound'], ['mixer', 'sample accurate'], ['mixer', 'dc bias correction'],
  ['gus', 'gus fixed render rate'], ['gus', 'gusrate'], ['gus', 'gus panning table'], ['gus', 'autoamp'], ['gus', 'gus master volume'],
].map(([section, key]) => [`${section}.${key}`, setting(section, key)]));
assert.equal(activeConfig['gus.gus fixed render rate'].value, 'false');
assert.equal(activeConfig['gus.gus panning table'].value, 'default');
assert.equal(activeConfig['mixer.rate'].value, '44100');
const pack = fs.readFileSync(resolve('data/MAIN/DATA/REALITY.FC'));
const modules = extractSecondRealityPack(pack).map((raw, index) => {
  const bytes = Buffer.from(raw), prepared = prepareSecondRealityModule(raw, index);
  const module = new IBXMModule(new Int8Array(prepared.buffer, prepared.byteOffset, prepared.byteLength));
  const instruments = [];
  for (let id = 1; id <= module.numInstruments; id++) {
    const offset = bytes.readUInt16LE(96 + bytes.readUInt16LE(32) + (id - 1) * 2) * 16;
    if (bytes[offset] !== 1) continue;
    const sample = module.instruments[id].samples[0], c2Rate = bytes.readUInt32LE(offset + 32);
    const key = 49 + sample.relNote;
    const period = 29021 * Math.pow(2, -((key << 6) + (sample.fineTune >> 1)) / 768);
    const ibxmC4Hz = Math.round(module.c2Rate * 1712 / period);
    instruments.push({ id, name: module.instruments[id].name.trim(), sourceC2Rate: c2Rate,
      relNote: sample.relNote, fineTune: sample.fineTune, ibxmC4Hz,
      differenceHz: ibxmC4Hz - c2Rate, differenceCents: 1200 * Math.log2(ibxmC4Hz / c2Rate),
      sampleBits: bytes[offset + 31] & 4 ? 16 : 8, looped: Boolean(bytes[offset + 31] & 1),
      sourceSamples: bytes.readUInt32LE(offset + 16) });
  }
  return { index, title: module.songName.trim(), rawSha256: hash(bytes), channels: module.numChannels,
    defaultPanning: [...module.defaultPanning], gain: module.gain, instruments };
});
const panTable = [0, 13, 26, 41, 57, 72, 94, 116, 141, 169, 203, 244, 297, 372, 500, 4095];
const volumeTable = new Uint16Array(4096);
for (let i = 4095, value = 8192; i >= 0; i--, value /= 1.002709201) volumeTable[i] = Math.trunc(value);
const panExamples = [2, 3, 7, 8, 12, 13].map(pan => ({ pan, illustrativeVolumeRegister: 4095,
  gusLeftRelativeToUnpanned: volumeTable[Math.max(0, 4095 - 2 * panTable[pan])] / 8192,
  gusRightRelativeToUnpanned: volumeTable[Math.max(0, 4095 - 2 * panTable[15 - pan])] / 8192,
  ibxmLeft: 1 - pan / 15, ibxmRight: pan / 15 }));
function reference(file, needle, finding) {
  const index = sources[file].indexOf(needle);
  assert.ok(index >= 0, `Missing source anchor ${file}: ${needle}`);
  return { file, line: sources[file].slice(0, index).split('\n').length, finding };
}
const report = {
  scope: 'Code/asset mechanisms for native normal486 audio. No audio alignment or PCM fitting. Observed register values and per-tick comparisons are documented in the linked GUS report.',
  registerObservations: 'verification/gus-waveform-observations.json',
  sourceSha256: Object.fromEntries(Object.entries(sources).map(([file, text]) => [file, hash(text)])),
  referenceConfigSha256: hash(fs.readFileSync(configPath)), packSha256: hash(pack), activeConfig, modules,
  derived: { gusSampleFractionBits: 9, gusWaveFrequencyHzFormula: '(WaveFreq >> 1) * basefreq / 512',
    gusBaseFrequencyFormula: 'round(1000000 / (1.619695497 * ActiveChannels))',
    ibxmNativePitchScale: 1, ibxmMixRateHz: 88200, ibxmOutputRateHz: 44100,
    ibxmDownsampleKernel: [0.25, 0.5, 0.25], ibxmCrossfadeFrames: Math.ceil(44100 / 2048),
    ibxmCrossfadeMilliseconds: Math.ceil(44100 / 2048) * 1000 / 44100,
    mixerDcAdjustmentStep: Math.floor(2 ** 24 / 44100), mixerDcAdjustmentDenominator: 2 ** 24,
    panExamples, panExamplesAreObservedRegisters: false,
    maximumInstrumentTuningErrorCents: Math.max(...modules.flatMap(module => module.instruments.map(instrument => Math.abs(instrument.differenceCents)))),
  },
  references: [
    reference('js/audio/SecondRealityReplay.js', ': { ...native486SongSchedule', 'Native schedule supplies tick durations; oscillator pitchScale remains 1:1.'),
    reference('js/audio/IBXM.js', 'var mixAudio = function()', 'Float32 channel sums at twice the output sample rate, followed by downsampling and tick crossfade.'),
    reference('js/audio/IBXM.js', 'var volumeRamp = function', 'Every tick crossfades from the prior 64-frame lookahead tail for 22 output frames at 44.1 kHz.'),
    reference('js/audio/IBXM.js', 'var downsample = function', 'Three-tap [1/4, 1/2, 1/4] filter precedes 2:1 downsampling.'),
    reference('js/audio/IBXM.js', 'this.resample = function', 'Floating-point sample phase, linear interpolation, and linear left/right gains.'),
    reference('js/audio/IBXM.js', 'var c2Rate = ibxmData.uleInt( instOffset + 32 )', 'S3M instrument rate is quantized through relNote/fineTune.'),
    reference('js/audio/IBXM.js', 'var per = ( key << 6 ) + ( fineTune >> 1 )', 'Arithmetic half-fineTune rounding affects oscillator frequency.'),
    reference('emulator/src/hardware/gus.cpp', 'INLINE int32_t InterpolateSample', 'GUS linear interpolation uses 9 fraction bits and signed integer truncation.'),
    reference('emulator/src/hardware/gus.cpp', 'void WriteWaveFreq', 'Frequency register is quantized to a 512-step denominator; hardware-rate branch is active.'),
    reference('emulator/src/hardware/gus.cpp', 'INLINE void UpdateVolumes', 'Logarithmic volume register minus pan attenuation indexes an integer gain table.'),
    reference('emulator/src/hardware/gus.cpp', 'static void GUS_CallBack', 'Sum integer voices, shift by 14 at default gain, clip to 16 bits, then pass to the global mixer.'),
    reference('emulator/src/hardware/gus.cpp', 'static void MakeTables', 'Logarithmic gain and accurate 16-position panning tables.'),
    reference('emulator/src/hardware/mixer.cpp', 'inline bool MixerChannel::runSampleInterpolation', 'Additional rational-rate integer linear interpolation from GUS rate to 44100 Hz.'),
    reference('emulator/src/hardware/mixer.cpp', 'if (mixer.dc_bias_adj)', 'Stateful DC correction occurs before captured 16-bit PCM; enabled by reference defaults.'),
    reference('emulator/src/hardware/mixer.cpp', 'chan->lowpass_freq = 0', 'Mixer channel lowpass starts disabled; GUS does not enable it.'),
    reference('js/audio/SecondRealityOutput.js', '// Keep one canonical look-ahead sample', 'Non-44100 Hz AudioContext output adds linear rate conversion; canonical 44100 Hz comparison has integer sample offsets.'),
  ],
  limits: [
    'This instrument tuning calculation compares IBXM with the S3M header. The linked GUS report independently compares observed hardware registers.',
    'Actual register timing, voice restart and ramp observations are in the linked GUS report. Instantaneous sample phase and loop-boundary RAM contents are not inferred from this source-only audit.',
    'Accurate GUS panning approximates linear panning; the demonstrated table quantization alone is not evidence of a large stereo-balance error.',
    'Default autoamp is disabled. No GUS analog low-pass filter is configured. Do not attribute mismatch to either.',
    'An identical note/tick sequence is not a claim of identical sample oscillator, DAC, mixer, or capture processing.',
  ],
};
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ output: path.relative(root, output), modules: modules.length,
  instruments: modules.reduce((count, module) => count + module.instruments.length, 0),
  maximumInstrumentTuningErrorCents: report.derived.maximumInstrumentTuningErrorCents,
  activeConfig, panExamples }));
