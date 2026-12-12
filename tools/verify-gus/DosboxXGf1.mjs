// SPDX-License-Identifier: GPL-2.0-or-later
// Derived from DOSBox-X gus.cpp, Copyright (C) 2002-2021 The DOSBox Team,
// upstream 9a9f97e98453ffc8fa5f270ad6a30b57c6f0a4fc.
// Distributed without warranty; see https://www.gnu.org/licenses/old-licenses/gpl-2.0.html.
// This deliberately models emulator arithmetic, NOT physical GF1 behavior.
// No captured voice states, commands, sample bytes or PCM are imported here.
// Scheduling, FillUp, global mixing/resampling and DC correction are external.

export const DOSBOX_X_GF1_RAM_BYTES = 1 << 20;
export const DOSBOX_X_GF1_SOURCE_SHA256 = 'afa8d63a8f2a7f6da04dd0937b902086bf944871d701baf9c8982b804199420e';
const ADDRESS_MASK = 0x1fffffff;
const RAMP_MAX = (4096 << 10) - 1;
// The source's default/accurate table really uses 72 here, and doubles all
// offsets in Q10. Neither detail should be copied into the vendor core.
const PAN = [0, 13, 26, 41, 57, 72, 94, 116, 141, 169, 203, 244, 297, 372, 500, 4095];
const VOLUME = new Uint16Array(4096);
for (let index = 4095, gain = 8192; index >= 0; index--, gain /= 1.002709201) {
  VOLUME[index] = Math.trunc(gain);
}

function integer(value, min, max, name) {
  if (!Number.isInteger(value) || value < min || value > max) throw new RangeError(`${name} out of range`);
  return value;
}

function voiceState() {
  // Constructor values precede the source's startup GUSReset. In particular,
  // PanPot=7 does not initialize PanLeft/Right until an actual pan/reset write.
  return { WaveStart: 0, WaveEnd: 0, WaveAddr: 0, WaveAdd: 0, WaveCtrl: 3, WaveFreq: 0,
    RampStart: 0, RampEnd: 0, RampVol: 0, RampAdd: 0, RampRate: 0, RampCtrl: 3,
    PanPot: 7, PanLeft: 0, PanRight: 0, VolLeft: 0, VolRight: 0,
    waveIRQ: false, rampIRQ: false };
}

/** Pinned classic/1 MiB/native-rate/default-pan/0 dB/autoamp-off configuration.
 * Callers own source command timing, startup reset and sample uploads. The
 * selected-voice latch is independent of the optional per-write voice argument.
 * readFrame produces one native signed-16 stereo frame before the global mixer.
 * No restore-from-observation API is provided.
 */
export class DosboxXGf1 {
  constructor() {
    this.ram = new Uint8Array(DOSBOX_X_GF1_RAM_BYTES);
    this.voices = Array.from({ length: 32 }, voiceState);
    this.selectedVoice = 0;
    this.activeVoices = 14;
    this.resetControl = 0;
    // Startup GUSReset truncates; register 0E rounds instead.
    this.baseFrequency = Math.trunc(1000000 / (1.619695497 * 14));
    this.renderedFrames = 0;
    this.mixLeft = 0;
    this.mixRight = 0;
  }

  get sampleRate() { return this.baseFrequency; }
  get sampleRateNumerator() { return this.baseFrequency; }
  get sampleRateDenominator() { return 1; }
  get irqPending() {
    return !!(this.resetControl & 4)
      && this.voices.slice(0, this.activeVoices).some(v => v.waveIRQ || v.rampIRQ);
  }
  selectVoice(index) { this.selectedVoice = integer(index, 0, 31, 'Voice'); }
  getVoiceState(index = this.selectedVoice) { return { ...this.voices[integer(index, 0, 31, 'Voice')] }; }
  getState() {
    return { activeVoices: this.activeVoices, selectedVoice: this.selectedVoice,
      resetControl: this.resetControl, baseFrequency: this.baseFrequency,
      renderedFrames: this.renderedFrames, mixLeft: this.mixLeft, mixRight: this.mixRight,
      voices: this.voices.map(v => ({ ...v })) };
  }

  upload(bytes, address = 0) {
    integer(address, 0, this.ram.length, 'RAM address');
    if (!(bytes instanceof Uint8Array) && !(bytes instanceof Int8Array)) throw new TypeError('Expected byte array');
    if (bytes.length > this.ram.length - address) throw new RangeError('RAM upload exceeds 1 MiB');
    this.ram.set(bytes, address);
  }

  writeRegister8(register, value, voice = this.selectedVoice) {
    this.writeRegister(register, integer(value, 0, 255, 'Register byte') << 8, voice);
  }

  writeRegister(register, value, voice = this.selectedVoice) {
    integer(register, 0, 255, 'Register');
    integer(value, 0, 65535, 'Register word');
    integer(voice, 0, 31, 'Voice');
    const byte = value >>> 8;
    if (register === 0x4c) {
      const previous = this.resetControl;
      this.resetControl = byte & 7;
      if (!(byte & 1)) {
        for (const v of this.voices) {
          // GUSReset preserves oscillator addresses/frequency and ramp limits,
          // unlike re-constructing the voices. It also preserves sample RAM.
          v.RampVol = 0;
          v.WaveCtrl = v.RampCtrl = 1;
          v.waveIRQ = v.rampIRQ = false;
          this._pan(v, 7);
        }
        this.activeVoices = 14;
        this.baseFrequency = Math.trunc(1000000 / (1.619695497 * 14));
        this.selectedVoice = 0;
      }
      if (!(this.resetControl & 1) || !(previous & 1)) this.resetControl &= 1;
      return;
    }
    if (register === 0x0e) {
      this.activeVoices = 1 + (byte & 31);
      if (this.activeVoices < 3) this.activeVoices += 2;
      this.baseFrequency = Math.trunc(0.5 + 1000000 / (1.619695497 * this.activeVoices));
      // Native mode's WaveAdd/RampAdd are independent of service rate.
      for (let i = 0; i < this.activeVoices; i++) {
        const v = this.voices[i];
        v.WaveAdd = v.WaveFreq >>> 1;
        v.RampAdd = (v.RampRate & 63) << (10 - 3 * (v.RampRate >>> 6));
      }
      return;
    }
    const v = this.voices[voice];
    switch (register) {
      case 0:
        if (byte & 4) throw new RangeError('Diagnostic core supports eight-bit sample mode only');
        v.WaveCtrl = byte & 0x7f;
        v.waveIRQ = (byte & 0xa0) === 0xa0;
        break;
      case 1: v.WaveFreq = value; v.WaveAdd = value >>> 1; break;
      case 2: v.WaveStart = (v.WaveStart & 0xffff) | ((value & 0x1fff) << 16); break;
      case 3: v.WaveStart = (v.WaveStart & 0xffff0000) | (value & 0xffe0); break;
      case 4: v.WaveEnd = (v.WaveEnd & 0xffff) | ((value & 0x1fff) << 16); break;
      case 5: v.WaveEnd = (v.WaveEnd & 0xffff0000) | (value & 0xffe0); break;
      case 6: v.RampRate = byte; v.RampAdd = (byte & 63) << (10 - 3 * (byte >>> 6)); break;
      case 7: v.RampStart = byte << 14; break;
      case 8: v.RampEnd = byte << 14; break;
      case 9: v.RampVol = (value >>> 4) << 10; this._volumes(v); break;
      case 10: v.WaveAddr = (v.WaveAddr & 0xffff) | ((value & 0x1fff) << 16); break;
      case 11: v.WaveAddr = ((v.WaveAddr & 0xffff0000) | value) >>> 0; break;
      case 12: this._pan(v, byte); break;
      case 13: v.RampCtrl = byte & 0x7f; v.rampIRQ = (byte & 0xa0) === 0xa0; break;
      default: throw new RangeError(`Unsupported diagnostic GF1 register 0x${register.toString(16)}`);
    }
  }

  _pan(v, byte) {
    v.PanPot = byte;
    v.PanLeft = PAN[byte & 15] * 2048;
    v.PanRight = PAN[15 - (byte & 15)] * 2048;
    this._volumes(v);
  }

  _volumes(v) {
    v.VolLeft = VOLUME[Math.max(0, (v.RampVol | 0) - v.PanLeft) >>> 10];
    v.VolRight = VOLUME[Math.max(0, (v.RampVol | 0) - v.PanRight) >>> 10];
  }

  _sample(position) {
    const address = position >>> 9;
    const first = (this.ram[address & 0xfffff] << 24) >> 16;
    const second = (this.ram[(address + 1) & 0xfffff] << 24) >> 16;
    return first + (((second - first) * (position & 511)) >> 9);
  }

  _wave(v) {
    let crossed;
    if (!(v.WaveCtrl & 3)) {
      let extra = 0;
      if (v.WaveCtrl & 0x40) {
        // The source masks BEFORE the reverse comparison, preserving its
        // unsigned underflow behavior; forward comparison happens first.
        v.WaveAddr = (v.WaveAddr - v.WaveAdd) & ADDRESS_MASK;
        crossed = v.WaveAddr < v.WaveStart;
        if (crossed) extra = v.WaveStart - v.WaveAddr;
      } else {
        v.WaveAddr = (v.WaveAddr + v.WaveAdd) >>> 0;
        crossed = v.WaveAddr > v.WaveEnd;
        v.WaveAddr &= ADDRESS_MASK;
        if (crossed) extra = (v.WaveAddr - v.WaveEnd) >>> 0;
      }
      if (crossed) {
        if (v.WaveCtrl & 0x20) v.waveIRQ = true;
        if ((v.RampCtrl & 4) && !(v.WaveCtrl & 8)) return;
        if (v.WaveCtrl & 8) {
          if (v.WaveCtrl & 0x10) v.WaveCtrl ^= 0x40;
          v.WaveAddr = ((v.WaveCtrl & 0x40) ? v.WaveEnd - extra : v.WaveStart + extra) >>> 0;
        } else {
          v.WaveCtrl |= 1;
          v.WaveAddr = (v.WaveCtrl & 0x40) ? v.WaveStart : v.WaveEnd;
        }
      }
    } else if (v.WaveCtrl & 0x20) {
      crossed = (v.WaveCtrl & 0x40) ? v.WaveAddr <= v.WaveStart : v.WaveAddr >= v.WaveEnd;
      if (crossed) v.waveIRQ = true;
    }
  }

  _ramp(v) {
    if (v.RampCtrl & 3) return;
    let left;
    if (v.RampCtrl & 0x40) {
      v.RampVol = (v.RampVol - v.RampAdd) >>> 0;
      if ((v.RampVol | 0) < 0) v.RampVol = 0;
      left = v.RampStart - v.RampVol;
    } else {
      v.RampVol = Math.min(RAMP_MAX, (v.RampVol + v.RampAdd) >>> 0);
      left = v.RampVol - v.RampEnd;
    }
    if (left >= 0) {
      if (v.RampCtrl & 0x20) v.rampIRQ = true;
      if (v.RampCtrl & 8) {
        if (v.RampCtrl & 0x10) v.RampCtrl ^= 0x40;
        v.RampVol = ((v.RampCtrl & 0x40) ? v.RampEnd - left : v.RampStart + left) >>> 0;
      } else {
        v.RampCtrl |= 1;
        v.RampVol = (v.RampCtrl & 0x40) ? v.RampStart : v.RampEnd;
      }
      if ((v.RampVol | 0) < 0) v.RampVol = 0;
      v.RampVol = Math.min(RAMP_MAX, v.RampVol);
    }
    this._volumes(v);
  }

  readFrame(output, offset = 0) {
    if (!output || !Number.isInteger(offset) || offset < 0 || offset + 2 > output.length) {
      throw new RangeError('Expected space for one stereo output frame');
    }
    let left = 0, right = 0;
    if ((this.resetControl & 3) === 3) {
      for (let i = 0; i < this.activeVoices; i++) {
        const v = this.voices[i], sample = this._sample(v.WaveAddr);
        // Explicit signed32 wrapping matches the pinned binary's accumulator.
        left = (left + sample * v.VolLeft) | 0;
        right = (right + sample * v.VolRight) | 0;
        this._wave(v);
        this._ramp(v);
      }
    }
    this.mixLeft = left;
    this.mixRight = right;
    output[offset] = Math.max(-32768, Math.min(32767, left >> 14));
    output[offset + 1] = Math.max(-32768, Math.min(32767, right >> 14));
    this.renderedFrames++;
    return true;
  }
}
