import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { GravisUltrasound } from '../../js/audio/GravisUltrasound.js';
import { prepareStmikGusSamples, uploadStmikGusSamples, STMIK_GUS_UNKNOWN_BYTE_POLICY } from '../../js/audio/StmikGusSamples.js';

const hash = value => createHash('sha256').update(value).digest('hex');
const pack = readFileSync(new URL('../../data/MAIN/DATA/REALITY.FC', import.meta.url));
const fixture = JSON.parse(readFileSync(new URL('../../verification/fixtures/music-gus-samples.json', import.meta.url)));
const modules = [pack.subarray(16, 391328), pack.subarray(391328)];
const prepared = modules.map(prepareStmikGusSamples);
function synthetic(samples, { loop = false, start = 0, end = samples.length, oldContinuation = 0, volume = 64, c2 = 8363 } = {}) {
  const bytes = new Uint8Array(256 + samples.length), data = new DataView(bytes.buffer);
  bytes.set([83, 67, 82, 77], 44); data.setUint16(42, 2, true);
  data.setUint16(34, 1, true); data.setUint16(96, 7, true);
  bytes[112] = 1; data.setUint16(126, 16, true);
  data.setUint32(128, samples.length, true); data.setUint32(132, start, true); data.setUint32(136, end, true);
  bytes[140] = volume; bytes[143] = Number(loop); data.setUint32(144, c2, true);
  data.setUint16(154, oldContinuation, true); bytes.set(samples, 256);
  return bytes;
}

test('all63 known uploads and4914 non-DOS header bytes match original snapshots', () => {
  assert.equal(hash(pack), fixture.packSha256);
  let knownBytes = 0, headerBytes = 0;
  for (const expected of fixture.uploads) {
    const instrument = prepared[expected.module].instruments[expected.instrument], upload = instrument.upload;
    assert.equal(upload.address, expected.address); assert.equal(upload.byteLength, expected.byteLength);
    const unknown = [...upload.knownMask].flatMap((known, i) => known ? [] : [i]);
    assert.deepEqual(unknown, expected.unknownOffsets);
    const values = upload.bytes.filter((_, i) => upload.knownMask[i]);
    assert.equal(hash(values), expected.knownSignedBytesSha256); knownBytes += values.length;
    const header = Buffer.from(expected.observedHeaderHex, 'hex');
    for (let i = 0; i < 80; i++) if (!expected.runtimeHeaderOffsets.includes(i)) {
      assert.equal(instrument.header[i], header[i], `${expected.module}/${expected.instrument} header${i}`); headerBytes++;
    }
    for (const key of ['length', 'loopStart', 'loopEnd', 'loop', 'playbackEnd']) assert.equal(instrument[key], expected[key]);
  }
  assert.equal(knownBytes, 853602); assert.equal(headerBytes, 4914);
});

test('unknown heap bytes use declared signed-zero fill, never captured values', () => {
  const upload = prepared[1].instruments[33].upload;
  assert.deepEqual(upload.unknownRanges, [{ offset: 4832, length: 12, address: 299328 }]);
  assert.deepEqual([...upload.bytes.subarray(4832, 4844)], Array(12).fill(0));
  assert.deepEqual(upload.unknownNormalReadRanges, []);
  assert.equal(prepared[1].unknownBytePolicy, STMIK_GUS_UNKNOWN_BYTE_POLICY);
});

test('Buffer input and headers remain unchanged; raw rates and volumes survive', () => {
  const copy = Buffer.from(modules[0]), before = hash(copy), result = prepareStmikGusSamples(copy);
  assert.equal(hash(copy), before);
  const module = synthetic([128, 129], { volume: 65, c2: 70000 });
  const instrument = prepareStmikGusSamples(module).instruments[1];
  assert.equal(instrument.rawVolume, 65); assert.equal(instrument.volume, 64);
  assert.equal(instrument.rawC2Speed, 70000); assert.equal(instrument.c2Speed, 65535);
  result.instruments[1].header[0] = 0;
  assert.equal(hash(copy), before);
});

test('short-loop padding copies forward and tracks unknown overread bytes', () => {
  const result = prepareStmikGusSamples(synthetic([128, 129, 130, 131], { loop: true }));
  const instrument = result.instruments[1], upload = instrument.upload;
  assert.equal(instrument.playbackEnd, 496); assert.equal(instrument.sampleLoop, 0);
  for (let i = 0; i < 516; i++) { assert.equal(upload.bytes[i], i % 4); assert.equal(upload.knownMask[i], 1); }
  assert.deepEqual(upload.unknownRanges, [{ offset: 516, length: 60, address: 548 }]);
  assert.equal(result.nextBlock, 19);
});

test('released do/while leaves END500 at500', () => {
  const result = prepareStmikGusSamples(synthetic(new Uint8Array(600).fill(128), { loop: true, start: 300, end: 500 }));
  assert.equal(result.instruments[1].playbackEnd, 500);
});

test('nonloop playback ends32 bytes past length inside unsigned128 padding', () => {
  const instrument = prepareStmikGusSamples(synthetic([0, 128, 255])).instruments[1];
  assert.equal(instrument.playbackEnd, 35); assert.equal(instrument.sampleLoop, 65535);
  assert.deepEqual([...instrument.upload.bytes.subarray(0, 5)], [128, 0, 127, 0, 0]);
  assert.equal(instrument.upload.knownMask[514], 1); assert.equal(instrument.upload.knownMask[515], 0);
});

test('source length clamp keeps raw metadata and pads from64000', () => {
  const instrument = prepareStmikGusSamples(synthetic(new Uint8Array(65000).fill(150))).instruments[1];
  assert.equal(instrument.rawLength, 65000); assert.equal(instrument.length, 64000);
  assert.equal(instrument.playbackEnd, 64032); assert.equal(instrument.upload.byteLength, 64064);
  assert.equal(instrument.upload.bytes[63999], 22); assert.equal(instrument.upload.bytes[64000], 0);
});

test('module uploads preserve global RAM, gaps, and prior module tails', () => {
  const gf1 = new GravisUltrasound(); gf1.ram.fill(0xa7);
  uploadStmikGusSamples(gf1, prepared[1]); const before = gf1.ram.slice();
  uploadStmikGusSamples(gf1, prepared[0]);
  const changed = new Uint8Array(gf1.ram.length);
  for (const upload of prepared[0].uploads) {
    assert.deepEqual(gf1.ram.subarray(upload.address, upload.address + upload.byteLength), upload.bytes);
    changed.fill(1, upload.address, upload.address + upload.byteLength);
  }
  for (let i = 0; i < changed.length; i++) if (!changed[i]) assert.equal(gf1.ram[i], before[i]);
  assert.deepEqual([...gf1.ram.subarray(0, 32)], Array(32).fill(0xa7));
});

test('truncation and audible unknown input fail closed', () => {
  const module = synthetic([128, 129]);
  assert.throws(() => prepareStmikGusSamples(module.subarray(0, 257)), /Truncated/);
  assert.throws(() => prepareStmikGusSamples(synthetic([])), /Uninitialized/);
});

test('invalid destination is rejected before any RAM mutation', () => {
  const gf1 = new GravisUltrasound(); gf1.ram.fill(0x5a); const before = hash(gf1.ram);
  assert.throws(() => uploadStmikGusSamples(gf1, { uploads: [prepared[0].uploads[0], { address: 1 << 20, bytes: new Uint8Array(1) }] }), /range/);
  assert.equal(hash(gf1.ram), before);
});
