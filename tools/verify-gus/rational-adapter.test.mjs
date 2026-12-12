import assert from 'node:assert/strict';
import test from 'node:test';
import { Gf1SampleRateAdapter } from '../../js/audio/Gf1SampleRateAdapter.js';
import { GravisUltrasound, GF1_MIX_ONE } from '../../js/audio/GravisUltrasound.js';

function provider(signal, length = Infinity) {
  return {
    sampleRateNumerator: 617400, sampleRateDenominator: 16, index: 0, calls: 0,
    readFrame() { this.calls++; return this.index < length ? signal(this.index++) : null; },
    save() { return { index: this.index, calls: this.calls }; },
    restore(state) { Object.assign(this, state); },
  };
}

const wave = index => ({ left: ((index * 13) % 101 - 50) / 16, right: ((index * 7) % 23 - 11) / 8 });

// Independent direct-coordinate reference: no adapter phase/cache or core DSP.
function oracle(signal, rate, count, length = Infinity, start = 0) {
  const result = new Float64Array(count * 2);
  for (let n = 0; n < count; n++) {
    const coordinate = BigInt(n + start) * 617400n;
    const denominator = 16n * BigInt(rate);
    const index = Number(coordinate / denominator);
    const remainder = Number(coordinate % denominator);
    const a = index < length ? signal(index) : { left: 0, right: 0 };
    const b = index + 1 < length ? signal(index + 1) : { left: 0, right: 0 };
    for (const [channel, side] of ['left', 'right'].entries()) {
      result[n * 2 + channel] = (a[side] * (Number(denominator) - remainder)
        + b[side] * remainder) / Number(denominator);
    }
  }
  return result;
}

function near(actual, expected) {
  assert.equal(actual.length, expected.length);
  for (let i = 0; i < actual.length; i++) {
    const tolerance = 4 * Number.EPSILON * Math.max(1, Math.abs(expected[i]));
    assert.ok(Math.abs(actual[i] - expected[i]) <= tolerance,
      `sample ${i}: ${actual[i]} versus ${expected[i]}`);
  }
}

test('constant stereo DC is exact, unclipped and independent of output rate', () => {
  for (const rate of [8000, 11025, 44100, 48000, 96000, 384000]) {
    const input = provider(() => ({ left: 2.25, right: -0.1 }));
    const adapter = new Gf1SampleRateAdapter(input, rate);
    const output = adapter.renderFrames(2000);
    for (let i = 0; i < output.length; i += 2) {
      assert.equal(output[i], 2.25);
      assert.equal(output[i + 1], -0.1);
    }
  }
});

test('independent ramp and impulse equations establish phase and interpolation', () => {
  const ramp = i => ({ left: i / 8 - 2, right: 3 - i / 16 });
  const impulse = i => ({ left: i === 0 ? 1 : 0, right: i === 17 ? -2 : 0 });
  for (const signal of [ramp, impulse]) {
    for (const rate of [8000, 44100, 48000, 96000]) {
      near(new Gf1SampleRateAdapter(provider(signal), rate).renderFrames(300), oracle(signal, rate, 300));
    }
  }
  const output = new Gf1SampleRateAdapter(provider(impulse), 44100).renderFrames(3);
  assert.deepEqual(Array.from(output), [1, 0, 0.125, 0, 0, 0]);
});

test('7/8 and 1029/1280 phase returns follow the nominal fractional clock exactly', () => {
  for (const [rate, numerator, denominator] of [[44100, 7, 8], [48000, 1029, 1280]]) {
    const adapter = new Gf1SampleRateAdapter(provider(wave), rate);
    assert.equal(adapter.stepNumerator, numerator);
    assert.equal(adapter.stepDenominator, denominator);
    for (let period = 1; period <= 30; period++) {
      adapter.renderFrames(denominator - 1);
      assert.equal(adapter.phase, denominator - numerator);
      adapter.renderFrames(1);
      assert.equal(adapter.phase, 0);
      assert.equal(adapter.sourceFrame, numerator * period);
      assert.equal(adapter.outputFrames, denominator * period);
    }
  }
});

test('arbitrary block partitions retain bit-identical samples, phase and provider state', () => {
  for (const rate of [8000, 44100, 48000, 384000]) {
    const wholeSource = provider(wave), splitSource = provider(wave);
    const whole = new Gf1SampleRateAdapter(wholeSource, rate);
    const split = new Gf1SampleRateAdapter(splitSource, rate);
    const expected = whole.renderFrames(10007);
    const actual = new Float64Array(expected.length);
    let offset = 0, random = 12345;
    while (offset < 10007) {
      random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
      const count = Math.min(10007 - offset, 1 + random % 251);
      split.renderFrames(0);
      split.renderFrames(count, actual, offset);
      offset += count;
    }
    assert.deepEqual(actual, expected);
    assert.deepEqual(split.getState(), whole.getState());
    assert.deepEqual(splitSource.save(), wholeSource.save());
    near(actual, oracle(wave, rate, 10007));
  }
});

test('frame zero, one-frame look-ahead and terminal zero extension are explicit', () => {
  const source = provider(() => ({ left: 3, right: -2 }), 1);
  const adapter = new Gf1SampleRateAdapter(source, 44100);
  adapter.renderFrames(0);
  assert.equal(source.calls, 0);
  assert.deepEqual(Array.from(adapter.renderFrames(1)), [3, -2]);
  assert.equal(source.calls, 2); // One value and the terminal read.
  assert.equal(adapter.inputFrames, 1);
  assert.equal(adapter.inputEnded, true);
  assert.equal(adapter.ended, false);
  assert.deepEqual(Array.from(adapter.renderFrames(1)), [0.375, -0.25]);
  assert.equal(adapter.ended, true);
  assert.ok(adapter.renderFrames(100).every(value => value === 0));
  assert.equal(source.calls, 2);
  const empty = provider(wave, 0);
  const silence = new Gf1SampleRateAdapter(empty, 48000);
  assert.ok(silence.renderFrames(20).every(value => value === 0));
  assert.equal(empty.calls, 1);
  assert.equal(silence.ended, true);
});

test('generator providers and reusable frame objects are copied into the cache', () => {
  function* frames() {
    const value = { left: 0, right: 0 };
    for (let i = 0; i < 23; i++) { Object.assign(value, wave(i)); yield value; }
  }
  const iterator = Object.assign(frames(), { sampleRateNumerator: 617400, sampleRateDenominator: 16 });
  const adapter = new Gf1SampleRateAdapter(iterator, 48000);
  near(adapter.renderFrames(50), oracle(wave, 48000, 50, 23));
  assert.equal(adapter.inputFrames, 23);
  assert.equal(adapter.ended, true);
});

test('checkpoint restore and seek by restored checkpoint plus preroll reproduce continuous output', () => {
  const source = provider(wave);
  const adapter = new Gf1SampleRateAdapter(source, 48000);
  adapter.renderFrames(137);
  const saved = JSON.parse(JSON.stringify(adapter.getState()));
  const providerState = source.save();
  assert.equal(providerState.index, saved.pairIndex + 2); // Includes look-ahead.
  const expected = adapter.renderFrames(2000);
  source.restore(providerState);
  adapter.restoreState(saved);
  assert.deepEqual(adapter.renderFrames(2000), expected);
  source.restore(providerState);
  adapter.restoreState(saved);
  adapter.renderFrames(751); // Seek forward from the checkpoint, without fitting.
  assert.deepEqual(adapter.renderFrames(1249), expected.subarray(751 * 2));
  const initialSource = provider(wave);
  const initial = new Gf1SampleRateAdapter(initialSource, 48000);
  const origin = initial.getState();
  initial.renderFrames(17);
  initialSource.restore({ index: 0, calls: 0 });
  initial.restoreState(origin);
  near(initial.renderFrames(200), oracle(wave, 48000, 200));
});

test('end checkpoints restore final interpolation and silence without new source calls', () => {
  const source = provider(wave, 3);
  const adapter = new Gf1SampleRateAdapter(source, 48000);
  adapter.renderFrames(4);
  const checkpoint = adapter.getState(), native = source.save();
  assert.equal(checkpoint.inputEnded, true);
  const expected = adapter.renderFrames(100);
  source.restore(native);
  adapter.restoreState(checkpoint);
  assert.deepEqual(adapter.renderFrames(100), expected);
  assert.equal(source.calls, native.calls);
});

test('Float32 conversion is explicit and render offsets leave surrounding samples alone', () => {
  const reference = new Gf1SampleRateAdapter(provider(wave), 48000).renderFrames(31);
  const adapter = new Gf1SampleRateAdapter(provider(wave), 48000);
  const buffer = new Float32Array(70).fill(123);
  assert.equal(adapter.renderFrames(31, buffer, 2), buffer);
  assert.deepEqual(buffer.subarray(4, 66), Float32Array.from(reference));
  assert.ok(buffer.subarray(0, 4).every(value => value === 123));
  assert.ok(buffer.subarray(66).every(value => value === 123));
});

test('GF1 callback integration exposes look-ahead and rejects actual voice-count changes', () => {
  const gus = new GravisUltrasound();
  gus.loadRAM(0, new Int8Array([64, 64]));
  gus.writeRegister(9, 0xfff0);
  gus.writeRegister8(12, 0);
  gus.writeRegister8(0x4c, 3);
  const source = {
    get sampleRateNumerator() { return gus.sampleRateNumerator; },
    get sampleRateDenominator() { return gus.sampleRateDenominator; },
    readFrame() {
      const frame = gus.renderFrameFixed();
      return { left: frame.left / GF1_MIX_ONE, right: frame.right / GF1_MIX_ONE };
    },
  };
  const adapter = new Gf1SampleRateAdapter(source, 44100);
  assert.equal(adapter.renderFrames(1)[0], 0.4990234375);
  assert.equal(gus.renderedFrames, 2);
  assert.equal(gus.clockTicks, 32);
  gus.writeRegister8(0x0e, 16); // 17 active voices.
  assert.throws(() => adapter.renderFrames(1), /unchanged 617400\/16/);
});

test('invalid rates, nonfinite samples and inconsistent checkpoints are rejected', () => {
  for (const rate of [0, 7999, 48000.5, 384001, NaN, Infinity]) {
    assert.throws(() => new Gf1SampleRateAdapter(provider(wave), rate), /Output sample rate/);
  }
  const source = provider(wave);
  source.sampleRateDenominator = 14;
  assert.throws(() => new Gf1SampleRateAdapter(source, 44100), /unchanged/);
  const changing = provider(wave);
  changing.readFrame = function () { this.sampleRateDenominator = 32; return wave(0); };
  assert.throws(() => new Gf1SampleRateAdapter(changing, 44100).renderFrames(1), /unchanged/);
  assert.throws(() => new Gf1SampleRateAdapter(provider(() => ({ left: NaN, right: 0 })), 44100)
    .renderFrames(1), /finite/);
  const adapter = new Gf1SampleRateAdapter(provider(wave), 48000);
  adapter.renderFrames(17);
  const valid = adapter.getState();
  for (const patch of [{ version: 2 }, { outputSampleRate: 44100 }, { phase: valid.phase + 1 },
    { sourceFrame: valid.sourceFrame + 1 }, { inputFrames: valid.inputFrames + 1 },
    { pairIndex: valid.pairIndex - 1 }, { left: { left: Infinity, right: 0 } }]) {
    assert.throws(() => adapter.restoreState({ ...valid, ...patch }));
    assert.deepEqual(adapter.getState(), valid); // Validation is atomic.
  }
  assert.throws(() => adapter.renderFrames(1, new Float64Array(1)), /too short/);
  assert.throws(() => adapter.renderFrames(1, new Int16Array(2)), /Float64Array/);
  assert.throws(() => adapter.renderFrames(-1), /frame count/);
  assert.deepEqual(adapter.getState(), valid);
});

test('large restored coordinates retain exact phase without multiplying Number positions', () => {
  const adapter = new Gf1SampleRateAdapter(provider(wave, 0), 48000);
  const outputFrames = 2 ** 43 + 17;
  const coordinate = BigInt(outputFrames) * 1029n;
  adapter.restoreState({
    version: 1, outputSampleRate: 48000, sourceRateNumerator: 617400, sourceRateDenominator: 16,
    outputFrames, sourceFrame: Number(coordinate / 1280n), phase: Number(coordinate % 1280n),
    inputFrames: 0, inputEnded: true,
    pairIndex: Number((BigInt(outputFrames - 1) * 1029n) / 1280n),
    left: { left: 0, right: 0 }, right: { left: 0, right: 0 },
  });
  assert.ok(adapter.renderFrames(19).every(value => value === 0));
  const expected = BigInt(outputFrames + 19) * 1029n;
  assert.equal(adapter.sourceFrame, Number(expected / 1280n));
  assert.equal(adapter.phase, Number(expected % 1280n));
});
