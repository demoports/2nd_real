// Offline diagnostic DSP for DOSBox-X 9a9f97e98453ffc8fa5f270ad6a30b57c6f0a4fc.
// mixer.cpp: signed-stereo AddSamples_s32, default interpolation/channel gain,
// DC adjustment and capture conversion at 44100 Hz. Not a GF1 hardware model.
// The separate control scheduler supplies callback batches, rate changes and
// output consumption. No observed PCM, mixer state or fitted delay is loaded.
const OUTPUT_RATE = 44100;
const CHANNEL_GAIN = 8192;
const DC_STEP = 380;
const DC_DENOMINATOR = 2 ** 24;
const DC_THRESHOLD = 30000 * CHANNEL_GAIN;

function integer(value, min, max, name) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new RangeError(`${name} is outside the supported integer range`);
  }
  return value;
}

export class DosboxXCaptureMixer {
  #rate = 48000;
  #phase = 0;
  #slewPhase = 0;
  #loaded = false;
  #last = [0, 0];
  #current = [0, 0];
  #delta = [0, 0];
  #pending = [];
  #read = 0;
  #dc = [0, 0];
  #nativeFrames = 0;
  #outputFrames = 0;

  // Denominator stays44100; source SetFreq retains phase for integer rates.
  setRate(rate) {
    if (![38588, 44100, 48000].includes(rate)) throw new RangeError('Unsupported diagnostic GUS rate');
    this.#rate = rate;
  }

  get availableFrames() { return this.#pending.length / 2 - this.#read; }

  addNativeFrames(samples) {
    if (!(samples instanceof Int16Array) && !(samples instanceof Int32Array)) {
      throw new TypeError('Diagnostic native input requires an interleaved integer array');
    }
    if (samples.length % 2) throw new RangeError('Incomplete stereo frame');
    for (const sample of samples) integer(sample, -32768, 32767, 'Clipped GUS native sample');
    let index = 0;
    const load = () => {
      for (let side = 0; side < 2; side++) {
        this.#last[side] = this.#current[side];
        this.#current[side] = samples[index++];
        this.#delta[side] = this.#current[side] - this.#last[side];
      }
      this.#loaded = true;
      this.#nativeFrames++;
    };
    const append = (left, right) => {
      if (this.#pending.length / 2 >= 2048) throw new RangeError('Unsupported mixer buffer overrun');
      this.#pending.push(left * CHANNEL_GAIN, right * CHANNEL_GAIN);
    };
    if (!this.#loaded) {
      if (!samples.length) return;
      load();
      if (index === samples.length) {
        this.#phase = this.#slewPhase = OUTPUT_RATE;
        return;
      }
      load();
      this.#phase = this.#slewPhase = 0;
    }
    for (;;) {
      if (this.#phase >= OUTPUT_RATE) {
        if (index === samples.length) break;
        load();
        this.#phase -= OUTPUT_RATE;
        this.#slewPhase = this.#phase;
      }
      while (this.#slewPhase < OUTPUT_RATE) {
        // C++ signed integer division truncates toward zero, unlike shifts.
        const interpolated = side => this.#last[side]
          + Math.trunc(this.#delta[side] * this.#slewPhase / OUTPUT_RATE);
        append(interpolated(0), interpolated(1));
        this.#phase += this.#rate;
        this.#slewPhase += this.#rate;
      }
      this.#current = this.#last.map((value, side) => value + this.#delta[side]);
      while (this.#phase < OUTPUT_RATE) {
        append(this.#current[0], this.#current[1]);
        this.#phase += this.#rate;
      }
    }
  }

  consumeOutput(count) {
    integer(count, 0, this.availableFrames, 'Output consumption');
    const output = this.#capture(this.#pending.slice(this.#read * 2, (this.#read + count) * 2));
    this.#read += count;
    return output;
  }

  consumeSilence(count) {
    integer(count, 0, 1024, 'Silent output count');
    return this.#capture(new Int32Array(count * 2));
  }

  endFrame(samples) {
    integer(samples, 0, 1024, 'Mixer frame size');
    if (this.#pending.length / 2 <= samples) {
      this.#pending = [];
      this.#read = 0;
    } else {
      this.#pending.splice(0, samples * 2);
      this.#read = Math.max(0, this.#read - samples);
    }
  }

  #capture(work) {
    const count = work.length / 2;
    const output = new Int16Array(count * 2);
    for (let i = 0; i < output.length; i++) {
      const side = i % 2;
      const sample = (work[i] + this.#dc[side]) | 0;
      const factor = sample > -DC_THRESHOLD && sample < DC_THRESHOLD ? 1 : 64;
      // All products fit the JS exact-integer mantissa. floor models signed >>24.
      this.#dc[side] = (this.#dc[side]
        - Math.floor(sample * DC_STEP * factor / DC_DENOMINATOR)) | 0;
      output[i] = Math.max(-32768, Math.min(32767, Math.floor(sample / CHANNEL_GAIN)));
    }
    this.#outputFrames += count;
    return output;
  }

  getState() {
    return { rate: this.#rate, phase: this.#phase, slewPhase: this.#slewPhase, loaded: this.#loaded,
      last: [...this.#last], current: [...this.#current], delta: [...this.#delta],
      bufferQ13: [...this.#pending], bufferRead: this.#read, dc: [...this.#dc],
      nativeFrames: this.#nativeFrames, outputFrames: this.#outputFrames };
  }
}
