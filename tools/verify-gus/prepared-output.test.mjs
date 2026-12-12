import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { SecondRealityOutput, secondRealityOutputCoordinateAt } from '../../js/audio/SecondRealityOutput.js';
import { SecondRealityReplay, MAX_TRANSPORT_FRAMES } from '../../js/audio/SecondRealityReplay.js';
import { extractSecondRealityPack } from '../../js/audio/SecondRealitySoundtrack.js';

const modules = extractSecondRealityPack(fs.readFileSync(new URL('../../data/MAIN/DATA/REALITY.FC', import.meta.url)));
const options = { program: 'normal', pacing: '486dx33', looping: 0 };
const replay = () => new SecondRealityReplay(modules, 44100, options);
function render(output, count) {
  const left = new Float32Array(count), right = new Float32Array(count);
  assert.equal(output.render(left, right, count), count);
  return [left, right];
}

test('prepared canonical replay preserves output PCM and transport at multiple device rates', () => {
  for (const rate of [44100, 48000, 96000]) {
    const ordinary = new SecondRealityOutput(modules, rate, options);
    const prepared = SecondRealityOutput.fromReplay(replay(), rate);
    assert.deepEqual(prepared.segments, ordinary.segments);
    assert.deepEqual(prepared.metadata, ordinary.metadata);
    for (const count of [1, 127, 256, 8192]) {
      assert.deepEqual(render(prepared, count), render(ordinary, count));
      assert.deepEqual(prepared.state, ordinary.state);
    }
    const time = 2 + 17 / rate;
    assert.equal(prepared.seek(time), ordinary.seek(time));
    assert.deepEqual(render(prepared, 257), render(ordinary, 257));
    prepared.setMuted(true); ordinary.setMuted(true);
    assert.deepEqual(render(prepared, 71), render(ordinary, 71));
    prepared.setMuted(false); ordinary.setMuted(false);
    assert.deepEqual(render(prepared, 129), render(ordinary, 129));
  }
});

test('rejected preparation preserves output coordinate, cached samples and future PCM', () => {
  const source = replay(), output = SecondRealityOutput.fromReplay(source, 48000);
  const control = new SecondRealityOutput(modules, 48000, options);
  assert.deepEqual(render(output, 137), render(control, 137));
  const before = { state: output.state, stream: output.streamFrame, start: output.cacheStartFrame,
    length: output.cacheLength, left: output.cacheLeft.slice(), right: output.cacheRight.slice() };
  source.seekFrames = () => { throw new Error('Worker checkpoint is not installed'); };
  assert.throws(() => output.seek(5.123), /not installed/);
  assert.deepEqual({ state: output.state, stream: output.streamFrame, start: output.cacheStartFrame,
    length: output.cacheLength, left: output.cacheLeft, right: output.cacheRight }, before);
  assert.deepEqual(render(output, 511), render(control, 511));
});

test('worker coordinates retain exact device fractions and normalize rounded carry before seeking', () => {
  for (const rate of [8000, 44100, 48000, 96000, 192000, 384000]) {
    for (const deviceFrame of [0, 1, 17, 159, 160, 1000001, 30000001]) {
      const numerator = BigInt(deviceFrame) * 44100n, denominator = BigInt(rate);
      assert.deepEqual(secondRealityOutputCoordinateAt(deviceFrame / rate, rate), {
        sourceFrame: Number(numerator / denominator), phase: Number(numerator % denominator),
      });
    }
    assert.deepEqual(secondRealityOutputCoordinateAt((100 + (rate - 0.1) / rate) / 44100, rate),
      { sourceFrame: 101, phase: 0 });
  }
  for (const frame of [0, 1, 43488678, 2 ** 40 + 1, MAX_TRANSPORT_FRAMES]) {
    assert.deepEqual(secondRealityOutputCoordinateAt(frame / 44100, 48000), { sourceFrame: frame, phase: 0 });
  }
  assert.deepEqual(secondRealityOutputCoordinateAt(Infinity, 48000, 43488678), { sourceFrame: 43488678, phase: 0 });
  assert.deepEqual(secondRealityOutputCoordinateAt(NaN, 48000), { sourceFrame: 0, phase: 0 });
  assert.throws(() => secondRealityOutputCoordinateAt(1, 0), RangeError);
});

test('prepared provider and canonical rate are required before output construction', () => {
  assert.throws(() => SecondRealityOutput.fromReplay(null, 48000), TypeError);
  assert.throws(() => SecondRealityOutput.fromReplay({ sampleRate: 48000 }, 48000), TypeError);
  assert.throws(() => SecondRealityOutput.fromReplay(replay(), 0), RangeError);
  const advanced = replay(); advanced.seekFrames(1);
  assert.throws(() => SecondRealityOutput.fromReplay(advanced, 48000), TypeError);
});
