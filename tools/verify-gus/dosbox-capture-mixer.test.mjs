import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { DosboxXCaptureMixer } from './DosboxXCaptureMixer.mjs';

const fixture = JSON.parse(readFileSync(new URL('./dosbox-capture-mixer-fixtures.json', import.meta.url)));

test('compiled mixer fixture is bound to unchanged upstream methods and its generator', () => {
  assert.equal(fixture.schemaVersion, 1);
  assert.equal(fixture.provenance.revision, '9a9f97e98453ffc8fa5f270ad6a30b57c6f0a4fc');
  assert.equal(fixture.provenance.sourceSha256, 'a89c6ad3db41b5d69ef2ae744c5095a42d14a7e541c949c069660999f4e1de81');
  const generator = readFileSync(new URL('./build-dosbox-mixer-fixture.py', import.meta.url));
  assert.equal(createHash('sha256').update(generator).digest('hex'), fixture.provenance.builderSha256);
  assert.deepEqual(Object.keys(fixture.provenance.unchangedFragmentSha256), [
    'clip', 'updateSlew', 'SetFreq', 'EndFrame', 'Mix', 'loadCurrentSample',
    'padFillSampleInterpolation', 'finishSampleInterpolation', 'runSampleInterpolation',
    'AddSamples', 'MIXER_MixData',
  ]);
  assert.equal(fixture.cases.length, 9);
  assert.equal(fixture.cases.reduce((sum, item) => sum + item.expected.length, 0), 127);
});

for (const vector of fixture.cases) {
  test(`compiled mixer: ${vector.name}`, () => {
    assert.equal(vector.operations.length, vector.expected.length);
    const mixer = new DosboxXCaptureMixer();
    for (const [index, [operation, input]] of vector.operations.entries()) {
      const label = `${vector.name}, operation ${index}: ${operation}`;
      let pcm = [];
      switch (operation) {
        case 'rate': mixer.setRate(input); break;
        case 'add': mixer.addNativeFrames(Int32Array.from(input)); break;
        case 'consume': pcm = [...mixer.consumeOutput(input)]; break;
        case 'silence': pcm = [...mixer.consumeSilence(input)]; break;
        case 'end': mixer.endFrame(input); break;
        default: assert.fail(`Unsupported fixture operation: ${operation}`);
      }
      assert.deepEqual(pcm, vector.expected[index].pcm, `${label}: captured signed-16 PCM`);
      assert.deepEqual(mixer.getState(), vector.expected[index].state, `${label}: complete DSP state`);
      assert.equal(mixer.availableFrames,
        vector.expected[index].state.bufferQ13.length / 2 - vector.expected[index].state.bufferRead,
        `${label}: unread buffer frames`);
    }
  });
}

test('compiled startup discards 33 unconsumed frames at the first mixer boundary', () => {
  const checkpoints = fixture.cases[0].expected;
  assert.equal(checkpoints[1].state.outputFrames, 33);
  assert.equal(checkpoints[1].state.bufferRead, 0);
  assert.equal(checkpoints[2].state.nativeFrames, 45);
  assert.equal(checkpoints[2].state.bufferQ13.length / 2, 44);
  assert.equal(checkpoints[3].state.bufferRead, 11);
  assert.equal(checkpoints[3].sourceControl.renderedFrames, 44);
  assert.equal(checkpoints[4].state.bufferQ13.length, 0);
  assert.equal(checkpoints[4].state.bufferRead, 0);
});

test('compiled fixture exercises signed clipping, retained DC and phase-changing rates', () => {
  const dcCase = fixture.cases.find(item => item.name.startsWith('DC acceleration'));
  const pcm = dcCase.expected.flatMap(item => item.pcm);
  assert.ok(pcm.includes(-32768));
  assert.ok(pcm.includes(32767));
  assert.ok(dcCase.expected.at(-2).pcm.some(value => value !== 0), 'silent input retains the source DC tail');
  const rates = fixture.cases.find(item => item.name.startsWith('integer rate switches'));
  for (const index of [4, 8]) {
    const before = rates.expected[index - 1].state;
    const after = rates.expected[index].state;
    assert.notEqual(before.phase, 0);
    assert.equal(after.phase, before.phase);
    assert.equal(after.slewPhase, before.slewPhase);
  }
});
