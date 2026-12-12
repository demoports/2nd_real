import assert from 'node:assert/strict';
import test from 'node:test';
import { Gf1SampleRateAdapter } from '../../js/audio/Gf1SampleRateAdapter.js';

const signal = i => ({ left: ((i * 13) % 101 - 50) / 16, right: ((i * 7) % 23 - 11) / 8 });
function provider(length = Infinity) {
  return { sampleRateNumerator: 617400, sampleRateDenominator: 16, index: 0,
    readFrame() { return this.index < length ? signal(this.index++) : null; } };
}

// Direct absolute-coordinate equation, independent of incremental adapter state.
function coordinate(frame, rate, numerator, denominator) {
  const den = 16n * BigInt(rate) * BigInt(denominator);
  const num = BigInt(numerator) * 16n * BigInt(rate) + BigInt(frame) * 617400n * BigInt(denominator);
  return { index: Number(num / den), fraction: Number(num % den) / Number(den) };
}

test('fractional origins interpolate the declared prehistory without rounding output zero', () => {
  for (const rate of [8000, 44100, 48000, 96000, 384000]) {
    for (const [numerator, denominator] of [[1, 3], [7, 8], [192303999, 192304000]]) {
      const input = provider();
      const adapter = new Gf1SampleRateAdapter(input, rate, {
        initialPhaseNumerator: numerator, initialPhaseDenominator: denominator,
      });
      const initial = adapter.getState();
      adapter.renderFrames(0);
      assert.equal(input.index, 0);
      assert.deepEqual(adapter.getState(), initial);
      const actual = adapter.renderFrames(301);
      for (let n = 0; n < 301; n++) {
        const { index, fraction } = coordinate(n, rate, numerator, denominator);
        const a = signal(index), b = signal(index + 1);
        for (const [c, side] of ['left', 'right'].entries()) {
          const expected = a[side] * (1 - fraction) + b[side] * fraction;
          assert.ok(Math.abs(actual[n * 2 + c] - expected) <= 8 * Number.EPSILON);
        }
      }
      const next = coordinate(301, rate, numerator, denominator);
      assert.equal(adapter.sourceFrame, next.index);
      assert.ok(Math.abs(adapter.phase / adapter.stepDenominator - next.fraction) <= Number.EPSILON);
    }
  }
});

test('origin checkpoints retain provider look-ahead across partitions and terminal interpolation', () => {
  for (const rate of [8000, 44100, 48000]) {
    const origin = { initialPhaseNumerator: 2, initialPhaseDenominator: 3 };
    const source = provider(237), wholeSource = provider(237);
    const adapter = new Gf1SampleRateAdapter(source, rate, origin);
    const whole = new Gf1SampleRateAdapter(wholeSource, rate, origin);
    const expected = whole.renderFrames(400);
    const initial = adapter.getState();
    const output = new Float64Array(800);
    adapter.renderFrames(17, output);
    const checkpoint = structuredClone(adapter.getState()), frontier = source.index;
    for (let i = 17; i < 400; i++) adapter.renderFrames(1, output, i);
    assert.deepEqual(output, expected);
    source.index = frontier;
    adapter.restoreState(checkpoint);
    assert.deepEqual(adapter.renderFrames(383), expected.subarray(34));
    source.index = 0;
    adapter.restoreState(initial);
    assert.deepEqual(adapter.renderFrames(400), expected);
  }
});

test('equivalent rational origins share checkpoints and different origins are rejected atomically', () => {
  const make = (n, d) => new Gf1SampleRateAdapter(provider(), 48000,
    { initialPhaseNumerator: n, initialPhaseDenominator: d });
  const a = make(1, 3), b = make(2, 6), other = make(1, 4);
  assert.deepEqual(a.getState(), b.getState());
  const before = other.getState();
  assert.throws(() => other.restoreState(a.getState()), /Incompatible/);
  assert.deepEqual(other.getState(), before);
  const zero = make(0, 27), old = zero.getState();
  old.version = 1; delete old.initialPhase; delete old.phaseDenominator;
  zero.restoreState(old);
  assert.throws(() => a.restoreState(old), /Incompatible/);
});

test('large coordinates include the exact initial phase and preserve it after restoration', () => {
  const adapter = new Gf1SampleRateAdapter(provider(0), 48000,
    { initialPhaseNumerator: 1, initialPhaseDenominator: 3 });
  const state = adapter.getState();
  const count = 2 ** 43 + 17;
  const den = BigInt(adapter.stepDenominator), num = BigInt(adapter.stepNumerator);
  const origin = BigInt(state.initialPhase), absolute = origin + BigInt(count) * num;
  Object.assign(state, { outputFrames: count, sourceFrame: Number(absolute / den),
    phase: Number(absolute % den), inputEnded: true,
    pairIndex: Number((origin + BigInt(count - 1) * num) / den) });
  adapter.restoreState(state);
  assert.ok(adapter.renderFrames(19).every(value => value === 0));
  const expected = origin + BigInt(count + 19) * num;
  assert.equal(adapter.sourceFrame, Number(expected / den));
  assert.equal(adapter.phase, Number(expected % den));
});

test('invalid or inexact origin clocks are rejected before pulling any samples', () => {
  for (const [n, d] of [[-1, 3], [3, 3], [0, 0], [0.5, 2], [1, Infinity], [NaN, 3],
    [1, Number.MAX_SAFE_INTEGER]]) {
    const source = provider();
    assert.throws(() => new Gf1SampleRateAdapter(source, 44100,
      { initialPhaseNumerator: n, initialPhaseDenominator: d }));
    assert.equal(source.index, 0);
  }
});
