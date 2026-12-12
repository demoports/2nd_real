import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import test from 'node:test';
import {
  GravisUltrasound, gf1VolumeGainQ24, GF1_PAN_OFFSETS, GF1_MIX_ONE, GF1_RAM_BYTES,
} from '../../js/audio/GravisUltrasound.js';

const fixture = JSON.parse(fs.readFileSync(new URL('../../verification/fixtures/gf1-registers.json', import.meta.url)));

test('vendor fixtures bind the independently pinned source audit', () => {
  const audit = fs.readFileSync(new URL('../../verification/gus-hardware-crosscheck.json', import.meta.url));
  assert.equal(createHash('sha256').update(audit).digest('hex'), fixture.provenance.sourceAuditSha256);
});

function engine(activeVoices = 16) {
  const gus = new GravisUltrasound({ activeVoices });
  gus.writeRegister8(0x4c, 7);
  return gus;
}

function address(gus, register, phase, voice = 0) {
  gus.writeRegister(register, phase >>> 16, voice);
  gus.writeRegister(register + 1, phase & 65535, voice);
}

function signal(gus, { voice = 0, volume = 4095, pan = 0, sample = 64 } = {}) {
  gus.loadRAM(voice * 4, new Int8Array([sample, sample, sample, sample]));
  address(gus, 0x0a, voice * 4 * 512, voice);
  gus.writeRegister(0x09, volume << 4, voice);
  gus.writeRegister8(0x0c, pan, voice);
}

test('vendor exponent/mantissa coefficients and all pan positions are exact equation products', () => {
  assert.deepEqual(GF1_PAN_OFFSETS, fixture.panOffsets);
  for (const row of fixture.volume) assert.equal(gf1VolumeGainQ24(row.value), row.gainQ24);
  for (const row of fixture.pan) {
    const gus = engine();
    signal(gus, { sample: row.sample, volume: row.volume, pan: row.position });
    assert.deepEqual(gus.renderFrameFixed(), {
      left: row.leftQ40, right: row.rightQ40, denominator: GF1_MIX_ONE,
    }, `volume ${row.volume}, pan ${row.position}`);
  }
});

test('signed sample bytes interpolate using all nine phase bits without a DAC rounding guess', () => {
  for (const row of fixture.interpolation) {
    const gus = engine();
    signal(gus);
    gus.loadRAM(0, new Int8Array(row.bytes));
    address(gus, 0x0a, row.fraction);
    assert.equal(gus.renderFrameFixed().left, row.leftQ40);
    assert.equal(gus.readRegister(0x8b), row.fraction);
  }
});

test('frequency bit zero is ignored, with the native fractional clock retained', () => {
  for (const row of fixture.frequency) {
    const gus = engine();
    address(gus, 0x04, 512 * 1000);
    gus.writeRegister(0x01, row.register);
    gus.writeRegister8(0x00, 0);
    gus.renderFrames(1);
    assert.equal(gus.getVoiceState().position, row.increment);
    assert.equal(row.increment * gus.sampleRate / 512, row.numeratorHz / row.denominatorHz);
  }
  const gus = engine();
  assert.equal(gus.sampleRate, 38587.5);
  assert.equal(gus.sampleRateNumerator, 617400);
  assert.equal(gus.sampleRateDenominator, 16);
  gus.renderFrames(77175);
  assert.equal(gus.elapsedSeconds, 2);
});

test('start/end register fractional precision differs from the current accumulator', () => {
  const gus = engine();
  address(gus, 0x02, 0x1234567);
  address(gus, 0x04, 0x12345ff);
  address(gus, 0x0a, 0x1234567);
  const v = gus.getVoiceState();
  assert.equal(v.start, 0x1234560);
  assert.equal(v.end, 0x12345e0);
  assert.equal(v.position, 0x1234567);
  gus.writeRegister(0x0a, 0xffff);
  assert.equal(gus.readRegister(0x8a), 0x1fff);
});

test('loop and one-shot boundaries follow the vendor crossing equations', () => {
  for (const row of fixture.address) {
    const gus = engine();
    address(gus, 0x02, row.start);
    address(gus, 0x04, row.end);
    address(gus, 0x0a, row.position);
    gus.writeRegister(0x01, row.frequency);
    gus.writeRegister8(0x00, row.control);
    for (const position of row.positions) {
      gus.renderFrames(1);
      assert.equal(gus.getVoiceState().position, position, row.name);
    }
    assert.equal(gus.getVoiceState().control, row.finalControl, row.name);
  }
});

test('a stopped oscillator and stopped ramp retain sample output, while zero volume mutes', () => {
  const gus = engine();
  signal(gus);
  gus.loadRAM(1, new Int8Array([-64, -64]));
  const positive = gus.renderFrameFixed().left;
  assert.ok(positive > 0);
  gus.writeRegister8(0x00, 2);
  address(gus, 0x0a, 512);
  assert.equal(gus.renderFrameFixed().left, -positive);
  assert.equal(gus.getVoiceState().position, 512);
  assert.equal(gus.readRegister(0x80) & 0x0300, 0x0300);
  gus.writeRegister(0x09, 0);
  assert.equal(gus.renderFrameFixed().left, 0);
});

test('interpolation reads adjacent RAM at loop ends and wraps the 20-bit RAM bus', () => {
  const gus = engine();
  signal(gus);
  gus.loadRAM(0, new Int8Array([64, 0, 64, -64]));
  address(gus, 0x02, 0);
  address(gus, 0x04, 2 * 512 + 256);
  address(gus, 0x0a, 2 * 512 + 256);
  assert.equal(gus.renderFrameFixed().left, 0);
  gus.loadRAM(0, new Int8Array([-64]));
  gus.loadRAM(GF1_RAM_BYTES - 1, new Int8Array([64]));
  address(gus, 0x0a, (GF1_RAM_BYTES - 1) * 512 + 256);
  assert.equal(gus.renderFrameFixed().left, 0);
});

test('rate-nine ramps preserve fixed volume steps and vendor one-shot boundaries', () => {
  for (const row of fixture.ramps) {
    const gus = engine();
    signal(gus, { volume: row.initial });
    gus.writeRegister8(0x07, row.start >>> 4);
    gus.writeRegister8(0x08, row.end >>> 4);
    gus.writeRegister8(0x06, row.rate);
    gus.writeRegister8(0x0d, row.control);
    gus.renderFrames(row.frames);
    assert.equal(gus.getVoiceState().volume, row.finalVolume, row.name);
    assert.equal(gus.getVoiceState().rampControl, row.finalControl, row.name);
  }
});

test('slower SDK ramp banks use integer update intervals, not fractional increments each frame', () => {
  for (let bank = 1; bank <= 3; bank++) {
    const gus = engine();
    signal(gus, { volume: 2048 });
    gus.writeRegister8(0x08, 255);
    gus.writeRegister8(0x06, (bank << 6) | 9);
    gus.writeRegister8(0x0d, 0);
    const interval = 2 ** (3 * bank);
    gus.renderFrames(interval - 1);
    assert.equal(gus.getVoiceState().volume, 2048);
    gus.renderFrames(1);
    assert.equal(gus.getVoiceState().volume, 2057);
  }
});

test('IRQ flags acknowledge the serviced voice without stopping a loop', () => {
  const gus = engine();
  address(gus, 0x04, 512);
  address(gus, 0x0a, 512);
  gus.writeRegister(0x01, 512);
  gus.writeRegister8(0x00, 0x28);
  gus.renderFrames(1);
  assert.equal(gus.irqPending, true);
  assert.equal(gus.readRegister(0x80), 0xa800);
  assert.equal(gus.readRegister(0x8f), 0x6000);
  assert.equal(gus.irqPending, false);
  assert.equal(gus.getVoiceState().position, 256);
});

test('software can force and clear wave and ramp IRQs while the enable bit remains set', () => {
  for (const register of [0x00, 0x0d]) {
    const gus = engine();
    gus.writeRegister8(register, 0xa0);
    assert.equal(gus.irqPending, true);
    assert.equal(gus.readRegister(register | 0x80), 0xa000);
    gus.writeRegister8(register, 0x20);
    assert.equal(gus.irqPending, false);
    assert.equal(gus.readRegister(register | 0x80), 0x2000);
    gus.writeRegister8(register, 0x80);
    assert.equal(gus.irqPending, false);
    assert.equal(gus.readRegister(register | 0x80), 0);
  }
});

test('voice sums remain unclipped and exact; render block boundaries do not affect output', () => {
  const make = () => {
    const gus = engine(32);
    for (let voice = 0; voice < 32; voice++) signal(gus, { voice, sample: 127 });
    return gus;
  };
  const gus = make();
  const fixed = gus.renderFrameFixed();
  assert.equal(Number.isSafeInteger(fixed.left), true);
  assert.equal(fixed.left, 32 * 127 * 512 * fixture.volume.at(-1).gainQ24);
  assert.ok(fixed.left / fixed.denominator > 31);
  const full = make().renderFrames(101);
  const chunks = make();
  const split = new Float64Array(202);
  chunks.renderFrames(37, split);
  chunks.renderFrames(64, split, 74);
  assert.deepEqual(split, full);
  assert.equal(chunks.renderedFrames, 101);
  assert.equal(chunks.clockTicks, 101 * 32);
});

test('DAC gating, reset, and active-voice rate changes stay separate from host resampling', () => {
  const gus = engine(14);
  signal(gus);
  address(gus, 0x04, 512 * 1000);
  gus.writeRegister(0x01, 228);
  gus.writeRegister8(0x00, 0);
  gus.writeRegister8(0x4c, 1);
  assert.deepEqual(gus.renderFrames(100), new Float64Array(200));
  assert.equal(gus.getVoiceState().position, 11400);
  gus.writeRegister8(0x0e, 15);
  gus.renderFrames(100);
  assert.equal(gus.clockTicks, 3000);
  assert.equal(gus.sampleRate, 38587.5);
  gus.writeRegister8(0x4c, 0);
  assert.equal(gus.getVoiceState().volume, 0);
  assert.equal(gus.ram[0], 64);
  assert.equal(gus.clockTicks, 3000);
});

test('unsupported device features fail explicitly rather than accepting an inaccurate model', () => {
  const gus = engine();
  assert.throws(() => gus.writeRegister8(0x00, 4), /16-bit/);
  assert.throws(() => gus.writeRegister8(0x0d, 4), /rollover/);
  assert.throws(() => gus.writeRegister8(0x41, 0), /Unsupported/);
  assert.throws(() => gus.writeRegister8(0x0e, 0), /Active voice/);
  assert.throws(() => gus.loadRAM(GF1_RAM_BYTES - 1, new Uint8Array(2)), /exceeds/);
  assert.throws(() => gus.renderFrames(2, new Float64Array(3)), /too short/);
});
