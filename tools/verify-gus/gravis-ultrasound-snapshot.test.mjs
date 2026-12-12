// Internal restore/continuation checks, not an original or physical PCM oracle.
import assert from 'node:assert/strict';
import test from 'node:test';
import { GravisUltrasound, GF1_RAM_BYTES } from '../../js/audio/GravisUltrasound.js';

function address(gus, register, value, voice = 0) {
  gus.writeRegister(register, value >>> 16, voice);
  gus.writeRegister(register + 1, value & 65535, voice);
}

function configured() {
  const gus = new GravisUltrasound();
  for (let index = 0; index < gus.ram.length; index++) gus.ram[index] = (index * 37 + 61) & 255;
  gus.writeRegister8(0x4c, 7);
  for (let voice = 0; voice < 32; voice++) {
    address(gus, 2, voice * 2048 * 512, voice);
    address(gus, 4, (voice * 2048 + 1024) * 512, voice);
    address(gus, 10, voice * 2048 * 512 + voice, voice);
    gus.writeRegister(1, 229 + voice * 42, voice);
    gus.writeRegister(9, 0x5000, voice);
    gus.writeRegister8(7, 0x50, voice);
    gus.writeRegister8(8, 0xa0, voice);
    gus.writeRegister8(6, ((voice % 4) << 6) | 9, voice);
    gus.writeRegister8(13, 0x28, voice);
    gus.writeRegister8(12, voice % 16, voice);
    gus.writeRegister8(0, 0x28, voice);
  }
  return gus;
}

function continuation() {
  return [
    g => g.renderFrames(7),
    g => g.writeRegister8(0, 0xa8, 0),
    g => g.writeRegister8(13, 0xa8, 30),
    g => g.selectVoice(31),
    g => g.writeRegister(1, 0x1357),
    g => g.writeRegister(10, 3, 4), // Half of a current-address update.
    g => g.renderFrames(3),
    g => g.writeRegister(11, 0xabcd, 4),
    g => g.writeRegister8(13, 3, 7), // Freeze a nonzero slower-ramp phase.
    g => g.renderFrames(64),
    g => g.writeRegister8(14, 31), // Make the retained inactive voices audible.
    g => g.renderFrames(17),
    g => g.readRegister(0x8f), // Destructively acknowledge pending IRQs.
    g => g.writeRegister8(0x4c, 1),
    g => g.renderFrames(11), // DAC mute still advances engine state.
    g => g.loadRAM(0x180, new Int8Array([127, -128, 64, -64])),
    g => g.writeRegister8(0x4c, 0),
    g => g.renderFrames(5), // Reset changes the rate; clocks and RAM survive.
    g => g.writeRegister8(0x4c, 7),
    g => g.writeRegister8(14, 15),
    g => g.selectVoice(0),
    g => g.loadRAM(0, new Int8Array([64, -64, 64, -64])),
    g => g.writeRegister(9, 0xfff0),
    g => g.writeRegister(11, 257), // Stopped oscillator holds an interpolated sample.
    g => g.renderFrames(9),
    g => g.writeRegister8(13, 0xa3, 0),
    g => g.readRegister(0x8f),
  ];
}

test('restore at every command/frame boundary matches uninterrupted future output and full state', () => {
  const source = configured(), actions = continuation();
  for (let boundary = 0; boundary <= actions.length; boundary++) {
    const snapshot = source.getState();
    const control = configured(), restored = new GravisUltrasound();
    for (const action of actions.slice(0, boundary)) action(control);
    restored.restoreState(structuredClone(snapshot));
    // Control runs the entire prefix and continuation without ever restoring.
    assert.deepEqual(restored.getState(), source.getState());
    for (const action of actions.slice(boundary)) assert.deepEqual(action(restored), action(control));
    assert.deepEqual(restored.getState(), control.getState());
    if (boundary < actions.length) actions[boundary](source);
  }
});

test('different active rates, reset and inactive voices retain their complete history', () => {
  const source = configured();
  source.selectVoice(31);
  source.renderFrames(13);
  source.writeRegister8(14, 13);
  source.renderFrames(5);
  source.writeRegister8(0, 0xa8, 31);
  const state = source.getState();
  assert.equal(state.voices.length, 32);
  assert.equal(state.voices[31].waveIRQ, true);
  assert.equal(state.selectedVoice, 31);
  assert.equal(state.renderedFrames, 18);
  assert.equal(state.clockTicks, 13 * 16 + 5 * 14);
  assert.notEqual(state.clockTicks, state.renderedFrames * state.activeVoices);
  const restored = new GravisUltrasound(); restored.restoreState(state);
  for (const gus of [source, restored]) gus.writeRegister8(14, 31);
  assert.deepEqual(restored.renderFrames(37), source.renderFrames(37));
  assert.deepEqual(restored.getState(), source.getState());
  source.writeRegister8(0x4c, 0);
  restored.restoreState(source.getState());
  assert.equal(restored.activeVoices, 14);
  assert.equal(restored.clockTicks, source.clockTicks);
  assert.deepEqual(restored.ram, source.ram);
});

test('every slower-ramp divider resumes on its next exact service', () => {
  for (let bank = 1; bank <= 3; bank++) {
    const source = new GravisUltrasound();
    source.writeRegister8(0x4c, 7);
    source.writeRegister(9, 2048 << 4);
    source.writeRegister8(8, 255);
    source.writeRegister8(6, (bank << 6) | 9);
    source.writeRegister8(13, 0);
    const interval = 2 ** (3 * bank);
    source.renderFrames(interval - 1);
    assert.equal(source.getVoiceState().rampCounter, interval - 1);
    const restored = new GravisUltrasound(); restored.restoreState(source.getState());
    assert.deepEqual(restored.renderFrames(1), source.renderFrames(1));
    assert.equal(restored.getVoiceState().volume, 2057);
    assert.equal(restored.getVoiceState().rampCounter, 0);
    assert.deepEqual(restored.getState(), source.getState());
  }
});

test('partial addresses and stopped held samples are restored without normalization', () => {
  const source = new GravisUltrasound();
  source.writeRegister8(0x4c, 7);
  source.loadRAM(0xfffff, new Uint8Array([64]));
  source.loadRAM(0, new Int8Array([-64]));
  source.writeRegister(9, 0xfff0);
  address(source, 2, 0x1fffffe0);
  address(source, 4, 0);
  address(source, 10, 0x1fffff80);
  assert.ok(source.getVoiceState().start > source.getVoiceState().end);
  const snapshot = source.getState(), restored = new GravisUltrasound();
  restored.restoreState(snapshot);
  assert.equal(restored.getVoiceState().position, 0x1fffff80);
  assert.deepEqual(restored.renderFrames(5), source.renderFrames(5));
  assert.notEqual(restored.mixLeftQ40, 0);
  assert.equal(restored.getVoiceState().position, snapshot.voices[0].position);
  restored.writeRegister(10, 0); source.writeRegister(10, 0);
  assert.deepEqual(restored.renderFrames(1), source.renderFrames(1));
});

test('snapshots and restore inputs are detached in both directions, including byte-array views', () => {
  const source = configured(), snapshot = source.getState();
  const ramByte = source.ram[123], position = source.voices[0].position;
  snapshot.ram[123] ^= 255; snapshot.voices[0].position = 123;
  assert.equal(source.ram[123], ramByte); assert.equal(source.voices[0].position, position);
  const clean = source.getState(), restored = new GravisUltrasound();
  restored.restoreState(clean);
  clean.ram[124] ^= 255; clean.voices[1].pan = 15;
  assert.equal(restored.ram[124], source.ram[124]);
  assert.equal(restored.voices[1].pan, source.voices[1].pan);
  restored.ram[125] ^= 255; restored.voices[2].pan = 15;
  assert.notEqual(restored.ram[125], clean.ram[125]);
  assert.notEqual(restored.voices[2].pan, clean.voices[2].pan);
  const backing = new Uint8Array(GF1_RAM_BYTES + 17);
  backing.set(source.ram, 9);
  restored.restoreState(source.getState({ includeRAM: false }), { ram: backing.subarray(9, 9 + GF1_RAM_BYTES) });
  backing[9] ^= 255;
  assert.equal(restored.ram[0], source.ram[0]);
});

test('RAM omission is explicit and cannot silently reuse the destination RAM', () => {
  const source = configured(), snapshot = source.getState({ includeRAM: false });
  const restored = new GravisUltrasound();
  assert.equal(snapshot.ram, null);
  for (const ram of [undefined, null, new Uint8Array(GF1_RAM_BYTES - 1), new Uint8Array(GF1_RAM_BYTES + 1),
    new Float32Array(GF1_RAM_BYTES), new ArrayBuffer(GF1_RAM_BYTES)]) {
    assert.throws(() => restored.restoreState(snapshot, { ram }));
  }
  assert.throws(() => restored.restoreState(snapshot));
  assert.throws(() => restored.restoreState(source.getState(), { ram: source.ram }), /already contains RAM/);
  const signed = new Int8Array(source.ram.buffer.slice(0));
  restored.restoreState(snapshot, { ram: signed });
  assert.deepEqual(restored.getState(), source.getState());
  signed[0] ^= 127;
  assert.equal(restored.ram[0], source.ram[0]);
});

test('every invalid state fails atomically, including late voice and RAM errors', () => {
  const live = configured(); live.renderFrames(11);
  const before = live.getState(), ramIdentity = live.ram, voicesIdentity = live.voices;
  const changes = [
    s => { s.version = 2; }, s => { delete s.version; },
    s => { s.activeVoices = 13; }, s => { s.activeVoices = 33; },
    s => { s.selectedVoice = 32; }, s => { s.resetControl = 8; },
    s => { s.renderedFrames = NaN; }, s => { s.renderedFrames = 1.5; },
    s => { s.clockTicks = Infinity; }, s => { s.clockTicks = 0; },
    s => { s.clockTicks = Number.MAX_SAFE_INTEGER + 1; },
    s => { s.mixLeftQ40 = 2 ** 45; }, s => { s.mixRightQ40 = 0.5; },
    s => { s.voices.pop(); }, s => { delete s.voices[15]; }, s => { s.voices[31] = null; },
    s => { delete s.voices[31].frequency; }, s => { s.voices[31].frequency = 65536; },
    s => { s.voices[31].control = 4; }, s => { s.voices[31].rampControl = 4; },
    s => { s.voices[31].control = 2; }, s => { s.voices[31].control = 128; },
    s => { s.voices[31].position = 2 ** 29; }, s => { s.voices[31].start = 1; },
    s => { s.voices[31].end = -32; }, s => { s.voices[31].volume = 4096; },
    s => { s.voices[31].rampStart = 17; }, s => { s.voices[31].rampEnd = 4096; },
    s => { s.voices[31].rampRate = 256; }, s => { s.voices[31].rampCounter = 512; },
    s => { s.voices[31].pan = 16; }, s => { s.voices[31].waveIRQ = 1; },
    s => { s.voices[31].rampIRQ = true; s.voices[31].rampControl = 3; },
    s => { s.ram = new Uint8Array(1); }, s => { delete s.ram; },
  ];
  for (const change of changes) {
    const invalid = structuredClone(before); change(invalid);
    assert.throws(() => live.restoreState(invalid));
    assert.equal(live.ram, ramIdentity); assert.equal(live.voices, voicesIdentity);
    assert.deepEqual(live.getState(), before);
  }
  for (const value of [null, [], 0]) assert.throws(() => live.restoreState(value));
  for (const includeRAM of [null, 0, 'false']) assert.throws(() => live.getState({ includeRAM }));
});
