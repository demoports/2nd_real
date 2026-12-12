// Register-driven GF1 voice engine. It does not include a tracker, ISA/DMA
// controller, host resampler, analog filter, or a claimed bit-exact DAC model.
// Vendor derivations and remaining hardware questions: tools/verify-gus/README.md.

export const GF1_VOICE_CLOCK = 617400;
export const GF1_RAM_BYTES = 1 << 20;
export const GF1_PHASE_BITS = 9;
export const GF1_PHASE_ONE = 1 << GF1_PHASE_BITS;
export const GF1_MIX_FRACTION_BITS = 40;
export const GF1_MIX_ONE = 2 ** GF1_MIX_FRACTION_BITS;
export const GF1_PAN_OFFSETS = Object.freeze([
  0, 13, 26, 41, 57, 75, 94, 116, 141, 169, 203, 244, 297, 372, 500, 4095,
]);

const ADDRESS_MASK = (GF1_RAM_BYTES * GF1_PHASE_ONE) - 1;
const STOP = 0x03;
const LOOP = 0x08;
const BIDIRECTIONAL = 0x10;
const IRQ_ENABLE = 0x20;
const DECREASING = 0x40;

function integer(value, min, max, name) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(`${name} must be an integer from ${min} to ${max}`);
  }
  return value;
}

function voiceState() {
  return {
    control: STOP, frequency: 0, start: 0, end: 0, position: 0,
    volume: 0, rampStart: 0, rampEnd: 0, rampRate: 0,
    rampControl: STOP, rampCounter: 0, pan: 7,
    waveIRQ: false, rampIRQ: false,
  };
}

// AMD equation 7-7, retaining all product precision. A zero volume is the
// explicit mute documented by the Gravis SDK; the equation applies above zero.
// Return a Q24 coefficient, not a rounded 16-bit PCM sample.
export function gf1VolumeGainQ24(volume) {
  integer(volume, 0, 4095, 'GF1 volume');
  if (volume === 0) return 0;
  return (256 + (volume & 255)) * (2 ** (volume >>> 8));
}

function attenuatedGain(volume, offset) {
  // Hard pan and nonpositive volume sums mute the corresponding path.
  return offset === 4095 || volume <= offset ? 0 : gf1VolumeGainQ24(volume - offset);
}

/**
 * Each rendered frame services every active voice once, at 617400/N Hz.
 * Register writes occur between frames; per-voice bus/write-latch timing is a
 * separate scheduler concern. The initial state is out of reset with DAC muted.
 *
 * Eight-bit registers use the HIGH byte of writeRegister's raw 16-bit word,
 * exactly as on the GF1 data port. writeRegister8 is an explicit convenience.
 */
export class GravisUltrasound {
  constructor({ activeVoices = 16 } = {}) {
    this.ram = new Uint8Array(GF1_RAM_BYTES);
    this.voices = Array.from({ length: 32 }, voiceState);
    this.activeVoices = integer(activeVoices, 14, 32, 'Active voice count');
    this.selectedVoice = 0;
    this.resetControl = 1;
    this.renderedFrames = 0;
    // Integer units of 1/617400 second, including changes in active voice count.
    this.clockTicks = 0;
    this.mixLeftQ40 = 0;
    this.mixRightQ40 = 0;
  }

  get sampleRate() { return GF1_VOICE_CLOCK / this.activeVoices; }
  get sampleRateNumerator() { return GF1_VOICE_CLOCK; }
  get sampleRateDenominator() { return this.activeVoices; }
  get elapsedSeconds() { return this.clockTicks / GF1_VOICE_CLOCK; }
  get irqPending() {
    return !!(this.resetControl & 4)
      && this.voices.slice(0, this.activeVoices).some(v => v.waveIRQ || v.rampIRQ);
  }

  selectVoice(index) {
    this.selectedVoice = integer(index, 0, 31, 'Voice index');
  }

  getVoiceState(index = this.selectedVoice) {
    return { ...this.voices[integer(index, 0, 31, 'Voice index')] };
  }

  loadRAM(address, bytes) {
    integer(address, 0, GF1_RAM_BYTES, 'RAM address');
    if (!(bytes instanceof Uint8Array) && !(bytes instanceof Int8Array)) {
      throw new TypeError('GF1 sample RAM requires Uint8Array or Int8Array bytes');
    }
    if (bytes.length > GF1_RAM_BYTES - address) throw new RangeError('Sample upload exceeds GF1 RAM');
    this.ram.set(bytes, address);
  }

  writeRegister8(register, value, voice = this.selectedVoice) {
    integer(value, 0, 255, '8-bit register value');
    this.writeRegister(register, value << 8, voice);
  }

  writeRegister(register, value, voice = this.selectedVoice) {
    integer(register, 0, 255, 'Register');
    integer(value, 0, 65535, 'Register word');
    integer(voice, 0, 31, 'Voice index');
    const byte = value >>> 8;
    if (register === 0x0e) {
      this.activeVoices = integer((byte & 31) + 1, 14, 32, 'Active voice count');
      return;
    }
    if (register === 0x4c) {
      this.resetControl = byte & 7;
      if (!(this.resetControl & 1)) {
        this.voices = Array.from({ length: 32 }, voiceState);
        this.activeVoices = 14;
        this.selectedVoice = 0;
      }
      return;
    }
    const v = this.voices[voice];
    switch (register) {
      case 0x00:
        if (byte & 4) throw new RangeError('16-bit GF1 samples are not implemented');
        v.control = (byte & 0x7f) | (byte & 2 ? 1 : 0);
        // Pending bit 7 is writable: software can force or clear an IRQ.
        // With enable bit 5 clear, pending cannot be set (SACI/SVCI).
        v.waveIRQ = (byte & 0xa0) === 0xa0;
        break;
      case 0x01: v.frequency = value; break;
      case 0x02: v.start = (v.start & 0xffff) | ((value & 0x1fff) << 16); break;
      case 0x03: v.start = (v.start & 0x1fff0000) | (value & 0xffe0); break;
      case 0x04: v.end = (v.end & 0xffff) | ((value & 0x1fff) << 16); break;
      case 0x05: v.end = (v.end & 0x1fff0000) | (value & 0xffe0); break;
      case 0x06:
        v.rampRate = byte;
        v.rampCounter = 0;
        break;
      case 0x07: v.rampStart = byte << 4; break;
      case 0x08: v.rampEnd = byte << 4; break;
      case 0x09: v.volume = value >>> 4; break;
      case 0x0a: v.position = (v.position & 0xffff) | ((value & 0x1fff) << 16); break;
      case 0x0b: v.position = (v.position & 0x1fff0000) | value; break;
      case 0x0c: v.pan = byte & 15; break;
      case 0x0d:
        // PCM rollover precedence differs between published descriptions.
        // STMIK never sets this bit: reject it instead of guessing silently.
        if (byte & 4) throw new RangeError('GF1 PCM rollover is not implemented');
        v.rampControl = (byte & 0x7f) | (byte & 2 ? 1 : 0);
        v.rampIRQ = (byte & 0xa0) === 0xa0;
        break;
      default: throw new RangeError(`Unsupported GF1 register 0x${register.toString(16)}`);
    }
  }

  readRegister(register, voice = this.selectedVoice) {
    integer(register, 0, 255, 'Register');
    const v = this.voices[integer(voice, 0, 31, 'Voice index')];
    if (register === 0x4c) return this.resetControl << 8;
    switch (register & 0x7f) {
      case 0x00: return (v.control | (v.waveIRQ ? 0x80 : 0)) << 8;
      case 0x01: return v.frequency;
      case 0x02: return v.start >>> 16;
      case 0x03: return v.start & 0xffff;
      case 0x04: return v.end >>> 16;
      case 0x05: return v.end & 0xffff;
      case 0x06: return v.rampRate << 8;
      case 0x07: return v.rampStart << 4;
      case 0x08: return v.rampEnd << 4;
      case 0x09: return v.volume << 4;
      case 0x0a: return v.position >>> 16;
      case 0x0b: return v.position & 0xffff;
      case 0x0c: return v.pan << 8;
      case 0x0d: return (v.rampControl | (v.rampIRQ ? 0x80 : 0)) << 8;
      case 0x0e: return (this.activeVoices - 1) << 8;
      case 0x0f: {
        const index = this.voices.findIndex((state, i) => i < this.activeVoices && (state.waveIRQ || state.rampIRQ));
        if (index < 0) return 0xe000;
        const pending = this.voices[index];
        const result = 0x20 | index | (pending.waveIRQ ? 0 : 0x80) | (pending.rampIRQ ? 0 : 0x40);
        pending.waveIRQ = pending.rampIRQ = false;
        return result << 8;
      }
      default: throw new RangeError(`Unsupported GF1 read register 0x${register.toString(16)}`);
    }
  }

  _sampleQ9(position) {
    const address = position >>> GF1_PHASE_BITS;
    const fraction = position & (GF1_PHASE_ONE - 1);
    const firstByte = this.ram[address];
    const secondByte = this.ram[(address + 1) & (GF1_RAM_BYTES - 1)];
    const first = firstByte < 128 ? firstByte : firstByte - 256;
    const second = secondByte < 128 ? secondByte : secondByte - 256;
    // The neighboring RAM byte is used even at a loop end. GF1 lacks the
    // InterWave enhanced-mode interpolation from END back to START.
    return first * GF1_PHASE_ONE + (second - first) * fraction;
  }

  _advanceAddress(v) {
    if (v.control & STOP) return;
    const reverse = !!(v.control & DECREASING);
    const next = v.position + (reverse ? -1 : 1) * (v.frequency >>> 1);
    const crossed = reverse ? next < v.start : next > v.end;
    if (!crossed) {
      v.position = next & ADDRESS_MASK;
      return;
    }
    if (v.control & IRQ_ENABLE) v.waveIRQ = true;
    if (!(v.control & LOOP)) {
      // AMD table 7-5: Next ADD = ADD on a non-looping boundary crossing.
      v.control |= 1;
      return;
    }
    if (v.control & BIDIRECTIONAL) {
      v.position = (reverse ? v.start + (v.start - next) : v.end - (next - v.end)) & ADDRESS_MASK;
      v.control ^= DECREASING;
    } else {
      v.position = (reverse ? v.end + (next - v.start) : v.start + (next - v.end)) & ADDRESS_MASK;
    }
    // One boundary operation per service, matching the register equations.
    // Do not repeatedly modulo very short loops or large frequency increments.
  }

  _advanceVolume(v) {
    if (v.rampControl & STOP) return;
    const interval = 2 ** (3 * (v.rampRate >>> 6));
    if (++v.rampCounter < interval) return;
    v.rampCounter = 0;
    const reverse = !!(v.rampControl & DECREASING);
    const next = v.volume + (reverse ? -1 : 1) * (v.rampRate & 63);
    const crossed = reverse ? next < v.rampStart : next > v.rampEnd;
    if (!crossed) {
      v.volume = next;
      return;
    }
    if (v.rampControl & IRQ_ENABLE) v.rampIRQ = true;
    if (!(v.rampControl & LOOP)) {
      // Table 7-6 holds VOL(L) on the crossing, just as address one-shots.
      v.rampControl |= 1;
      return;
    }
    const reflected = v.rampControl & BIDIRECTIONAL;
    const result = reverse
      ? (reflected ? v.rampStart + (v.rampStart - next) : v.rampEnd + (next - v.rampStart))
      : (reflected ? v.rampEnd - (next - v.rampEnd) : v.rampStart + (next - v.rampEnd));
    // The SDK warns of oscillation when oversized steps reach the rails. Its
    // exact hardware behavior is unverified; do not invent a saturating clamp.
    integer(result, 0, 4095, 'GF1 ramp result');
    v.volume = result;
    if (reflected) v.rampControl ^= DECREASING;
  }

  _clockFrame() {
    let left = 0, right = 0;
    if (this.resetControl & 1) {
      for (let i = 0; i < this.activeVoices; i++) {
        const v = this.voices[i];
        // A stopped oscillator still contributes the sample at its accumulator.
        // Stop controls freeze state movement, not the signal path.
        const sample = this._sampleQ9(v.position);
        left += sample * attenuatedGain(v.volume, GF1_PAN_OFFSETS[v.pan]);
        right += sample * attenuatedGain(v.volume, GF1_PAN_OFFSETS[15 - v.pan]);
        this._advanceAddress(v);
        this._advanceVolume(v);
      }
    }
    this.mixLeftQ40 = this.resetControl & 2 ? left : 0;
    this.mixRightQ40 = this.resetControl & 2 ? right : 0;
    this.renderedFrames++;
    this.clockTicks += this.activeVoices;
  }

  renderFrameFixed() {
    this._clockFrame();
    // Products and sums fit exactly in JavaScript's integer mantissa, including
    // all 32 full-volume voices. No DAC rounding or saturation is invented here.
    return { left: this.mixLeftQ40, right: this.mixRightQ40, denominator: GF1_MIX_ONE };
  }

  renderFrames(frameCount, output = null, offset = 0) {
    integer(frameCount, 0, 0x7fffffff, 'Frame count');
    if (output === null) output = new Float64Array(frameCount * 2);
    if (!(output instanceof Float32Array) && !(output instanceof Float64Array)) {
      throw new TypeError('GF1 output requires a floating point typed array');
    }
    integer(offset, 0, output.length, 'Output offset');
    if (frameCount * 2 > output.length - offset) throw new RangeError('GF1 output buffer is too short');
    for (let i = 0; i < frameCount; i++) {
      this._clockFrame();
      output[offset++] = this.mixLeftQ40 / GF1_MIX_ONE;
      output[offset++] = this.mixRightQ40 / GF1_MIX_ONE;
    }
    return output;
  }
}
