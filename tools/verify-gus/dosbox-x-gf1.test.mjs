import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { DosboxXGf1, DOSBOX_X_GF1_SOURCE_SHA256 } from './DosboxXGf1.mjs';
import { dosboxXGf1Vectors } from './dosbox-x-gf1-vectors.mjs';

const fixture = JSON.parse(readFileSync(new URL('./dosbox-x-gf1-fixtures.json', import.meta.url)));
const vectors = dosboxXGf1Vectors();

test('compiled oracle pins upstream arithmetic and the independently generated probe inputs', () => {
  assert.equal(fixture.provenance.sourceSha256, DOSBOX_X_GF1_SOURCE_SHA256);
  assert.equal(createHash('sha256').update(JSON.stringify(vectors)).digest('hex'), fixture.provenance.vectorsSha256);
  assert.equal(fixture.provenance.defaultOptimizedBuildAlsoExact, true);
  assert.deepEqual(fixture.cases.map(c => c.name), vectors.map(c => c.name));
});

for (const [index, { name, operations }] of vectors.entries()) {
  test(`compiled DOSBox-X: ${name}`, () => {
    const model = new DosboxXGf1(), result = [], output = new Int32Array(2);
    for (const op of operations) {
      switch (op[0]) {
        case 'w': model.writeRegister(op[2], op[3], op[1]); break;
        case 'v': model.selectVoice(op[1]); break;
        case 'u': model.upload(Uint8Array.from(op[2]), op[1]); break;
        case 'f':
          for (let frame = 0; frame < op[1]; frame++) {
            assert.equal(model.readFrame(output), true);
            result.push(Array.from(output));
          }
          break;
        case 's': {
          const { renderedFrames, mixLeft, mixRight, ...state } = model.getState();
          result.push(state);
          break;
        }
        default: assert.fail(`Unknown vector operation ${op[0]}`);
      }
    }
    const expected = fixture.cases[index].expected.map(item => {
      if (Array.isArray(item)) return item;
      const { voiceIds, ...state } = item;
      return { ...state, voices: voiceIds.map(id => fixture.voiceStates[id]) };
    });
    assert.deepEqual(result, expected);
  });
}

test('all 65,536 pan/volume products match compiled source tables', () => {
  const model = new DosboxXGf1();
  for (let pan = 0; pan < 16; pan++) {
    model.writeRegister8(12, pan);
    for (let volume = 0; volume < 4096; volume++) {
      model.writeRegister(9, volume << 4);
      const v = model.getVoiceState();
      assert.equal(v.PanLeft, fixture.tables.pan[pan]);
      assert.equal(v.PanRight, fixture.tables.pan[15 - pan]);
      assert.equal(v.VolLeft, fixture.tables.volume[Math.max(0, volume * 1024 - fixture.tables.pan[pan]) >>> 10]);
      assert.equal(v.VolRight, fixture.tables.volume[Math.max(0, volume * 1024 - fixture.tables.pan[15 - pan]) >>> 10]);
    }
  }
});

test('source differences remain explicit: odd frequency, fractional ramps, held output and signed32 wrap', () => {
  const model = new DosboxXGf1(), out = new Int32Array(2);
  model.writeRegister8(0x4c, 1);
  model.writeRegister8(0x4c, 7);
  model.writeRegister8(14, 15);
  assert.equal(model.sampleRate, 38588);
  model.writeRegister(1, 229);
  model.writeRegister8(6, 65);
  assert.equal(model.getVoiceState().WaveAdd, 114);
  assert.equal(model.getVoiceState().RampAdd, 128); // 1/8 volume unit, no divider counter.
  model.upload(new Uint8Array([127, 127]));
  for (let voice = 0; voice < 16; voice++) {
    model.writeRegister8(0, 3, voice);
    model.writeRegister8(12, 0, voice);
    model.writeRegister(9, 0xfff0, voice);
  }
  model.readFrame(out);
  assert.equal(model.mixLeft, -33554432);
  assert.equal(out[0], -2048); // Unbounded JS sum would clip to +32767.
  model.writeRegister8(0x4c, 0);
  assert.equal(model.sampleRate, 44100);
  assert.equal(model.ram[0], 127);
  assert.equal(model.getVoiceState().WaveFreq, 229); // Source reset retains it.
  model.readFrame(out);
  assert.deepEqual(Array.from(out), [0, 0]);
});

test('reject unsupported modes and malformed inputs before advancing synthesis', () => {
  const model = new DosboxXGf1();
  const before = model.getState();
  assert.throws(() => model.writeRegister8(0, 4), /eight-bit/);
  assert.throws(() => model.writeRegister(0x41, 0), /Unsupported/);
  assert.throws(() => model.writeRegister(1, -1), /range/);
  assert.throws(() => model.writeRegister(1, 4, 32), /range/);
  assert.throws(() => model.upload(new Uint8Array(2), 0xfffff), /exceeds/);
  assert.throws(() => model.upload([1, 2]), /byte array/);
  assert.throws(() => model.readFrame(new Int16Array(1)), /stereo/);
  assert.deepEqual(model.getState(), before);
  const copy = model.getState();
  copy.voices[0].WaveFreq = 123;
  assert.equal(model.getVoiceState().WaveFreq, 0);
});
