import { GF1_VOICE_CLOCK } from './GravisUltrasound.js';

const VOICES = 16;
const MAX_POSITION = Number.MAX_SAFE_INTEGER - 2;

function integer(value, min, max, name) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new RangeError(`${name} must be a safe integer from ${min} to ${max}`);
  }
  return value;
}

function gcd(a, b) {
  while (b) [a, b] = [b, a % b];
  return a;
}

function stereo(value, name) {
  if (!value || !Number.isFinite(value.left) || !Number.isFinite(value.right)) {
    throw new TypeError(`${name} must contain finite left and right samples`);
  }
  return { left: value.left, right: value.right };
}

function interpolate(a, b, fraction) {
  // Preserve DC and integer coordinates exactly; avoid overflowing b-a.
  return fraction === 0 || a === b ? a : a * (1 - fraction) + b * fraction;
}

/**
 * Linear stereo conversion from the fixed 16-voice GF1 clock, 617400/16 Hz.
 * Output zero can start at an exact fractional native coordinate. The provider
 * supplies the two frames bracketing that origin, including any prehistory;
 * its scheduler owns their absolute epoch. Samples are normalized floating
 * values, not integer PCM. No gain, clipping, DC filter or fitted delay.
 *
 * Provider: live sampleRateNumerator/sampleRateDenominator and either
 * readFrame() -> {left,right}|null or next() -> an iterator result.
 * Producing a native frame must also advance its command scheduler.
 *
 * Interpolation pulls one frame ahead even at integer coordinates. End of input
 * is permanent zero extension, including a last-real-frame-to-zero interval.
 * Checkpoints include cached samples; separately restore provider/scheduler
 * state from the SAME checkpoint. Adapter state alone cannot rewind a source.
 */
export class Gf1SampleRateAdapter {
  #source;
  #read;
  #outputRate;
  #numerator;
  #denominator;
  #initialPhase;
  #outputFrames = 0;
  #sourceFrame = 0;
  #phase = 0;
  #inputFrames = 0;
  #inputEnded = false;
  #pairIndex = -1;
  #left = { left: 0, right: 0 };
  #right = { left: 0, right: 0 };

  constructor(source, outputSampleRate, { initialPhaseNumerator = 0, initialPhaseDenominator = 1 } = {}) {
    this.#outputRate = integer(outputSampleRate, 8000, 384000, 'Output sample rate');
    if (!source || typeof source !== 'object') throw new TypeError('A frame provider is required');
    this.#source = source;
    this.#assertRate();
    if (typeof source.readFrame === 'function') this.#read = () => source.readFrame();
    else if (typeof source.next === 'function') {
      this.#read = () => {
        const result = source.next();
        if (!result || typeof result !== 'object') throw new TypeError('Invalid frame iterator result');
        return result.done ? null : result.value;
      };
    } else throw new TypeError('Provider requires readFrame() or iterator next()');
    const divisor = gcd(GF1_VOICE_CLOCK, VOICES * this.#outputRate);
    this.#numerator = GF1_VOICE_CLOCK / divisor;
    this.#denominator = VOICES * this.#outputRate / divisor;
    integer(initialPhaseDenominator, 1, Number.MAX_SAFE_INTEGER, 'Initial phase denominator');
    integer(initialPhaseNumerator, 0, initialPhaseDenominator - 1, 'Initial phase numerator');
    const phaseDivisor = gcd(initialPhaseNumerator, initialPhaseDenominator);
    const phaseNumerator = initialPhaseNumerator / phaseDivisor;
    const phaseDenominator = initialPhaseDenominator / phaseDivisor;
    const scale = BigInt(phaseDenominator / gcd(this.#denominator, phaseDenominator));
    const denominator = BigInt(this.#denominator) * scale;
    const numerator = BigInt(this.#numerator) * scale;
    // Every per-frame addition must remain exact, including rates below native.
    if (denominator + numerator > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new RangeError('Initial phase requires an inexact native clock denominator');
    }
    this.#denominator = Number(denominator);
    this.#numerator = Number(numerator);
    this.#initialPhase = Number(BigInt(phaseNumerator) * (denominator / BigInt(phaseDenominator)));
    this.#phase = this.#initialPhase;
  }

  get outputSampleRate() { return this.#outputRate; }
  get stepNumerator() { return this.#numerator; }
  get stepDenominator() { return this.#denominator; }
  get outputFrames() { return this.#outputFrames; }
  get sourceFrame() { return this.#sourceFrame; }
  get phase() { return this.#phase; }
  get inputFrames() { return this.#inputFrames; }
  get inputEnded() { return this.#inputEnded; }
  // Further renders still return the requested zero frames after this point.
  get ended() { return this.#inputEnded && this.#sourceFrame >= this.#inputFrames; }

  #assertRate() {
    if (this.#source.sampleRateNumerator !== GF1_VOICE_CLOCK
      || this.#source.sampleRateDenominator !== VOICES) {
      throw new RangeError('Only an unchanged 617400/16 Hz GF1 provider is supported');
    }
  }

  #pull() {
    this.#assertRate();
    if (this.#inputEnded) return { left: 0, right: 0 };
    const frame = this.#read();
    // Catch scheduler-induced rate changes too. Recovery requires restoring
    // both checkpoints; provider errors can leave a block partially rendered.
    this.#assertRate();
    if (frame === null) {
      this.#inputEnded = true;
      return { left: 0, right: 0 };
    }
    const result = stereo(frame, 'Native frame');
    this.#inputFrames += 1;
    return result;
  }

  #ensurePair() {
    if (this.#pairIndex < 0) {
      this.#left = this.#pull();
      this.#right = this.#pull();
      this.#pairIndex = 0;
    }
    while (this.#pairIndex < this.#sourceFrame) {
      this.#left = this.#right;
      this.#right = this.#pull();
      this.#pairIndex += 1;
    }
  }

  renderFrames(count, output = null, offset = 0) {
    integer(count, 0, MAX_POSITION, 'Output frame count');
    integer(offset, 0, MAX_POSITION, 'Output frame offset');
    this.#assertRate();
    const end = this.#outputFrames + count;
    integer(end, 0, MAX_POSITION, 'Output position');
    if ((BigInt(this.#initialPhase) + BigInt(end) * BigInt(this.#numerator))
      / BigInt(this.#denominator) > BigInt(MAX_POSITION)) {
      throw new RangeError('Native source position exceeds exact integer range');
    }
    integer((offset + count) * 2, 0, Number.MAX_SAFE_INTEGER, 'Stereo buffer length');
    if (output === null) output = new Float64Array((offset + count) * 2);
    if (!(output instanceof Float64Array) && !(output instanceof Float32Array)) {
      throw new TypeError('Output must be a Float64Array or Float32Array');
    }
    if (output.length < (offset + count) * 2) throw new RangeError('Output buffer is too short');
    for (let i = 0; i < count; i++) {
      this.#ensurePair();
      const fraction = this.#phase / this.#denominator;
      const index = (offset + i) * 2;
      output[index] = interpolate(this.#left.left, this.#right.left, fraction);
      output[index + 1] = interpolate(this.#left.right, this.#right.right, fraction);
      const next = this.#phase + this.#numerator;
      this.#sourceFrame += Math.floor(next / this.#denominator);
      this.#phase = next % this.#denominator;
      this.#outputFrames += 1;
    }
    return output;
  }

  getState() {
    return {
      version: 2, outputSampleRate: this.#outputRate,
      sourceRateNumerator: GF1_VOICE_CLOCK, sourceRateDenominator: VOICES,
      initialPhase: this.#initialPhase, phaseDenominator: this.#denominator,
      outputFrames: this.#outputFrames, sourceFrame: this.#sourceFrame, phase: this.#phase,
      inputFrames: this.#inputFrames, inputEnded: this.#inputEnded, pairIndex: this.#pairIndex,
      left: { ...this.#left }, right: { ...this.#right },
    };
  }

  // Restore provider/scheduler state from the SAME checkpoint before calling.
  restoreState(state) {
    this.#assertRate();
    const compatibleOrigin = state && (state.version === 1 ? this.#initialPhase === 0
      : state.version === 2 && state.initialPhase === this.#initialPhase
        && state.phaseDenominator === this.#denominator);
    if (!compatibleOrigin || state.outputSampleRate !== this.#outputRate
      || state.sourceRateNumerator !== GF1_VOICE_CLOCK || state.sourceRateDenominator !== VOICES) {
      throw new RangeError('Incompatible GF1 adapter checkpoint');
    }
    const outputFrames = integer(state.outputFrames, 0, MAX_POSITION, 'Checkpoint output position');
    const sourceFrame = integer(state.sourceFrame, 0, MAX_POSITION, 'Checkpoint source position');
    const phase = integer(state.phase, 0, this.#denominator - 1, 'Checkpoint phase');
    const inputFrames = integer(state.inputFrames, 0, Number.MAX_SAFE_INTEGER, 'Checkpoint input position');
    const pairIndex = integer(state.pairIndex, -1, sourceFrame, 'Checkpoint cached position');
    if (typeof state.inputEnded !== 'boolean') throw new TypeError('Invalid checkpoint end flag');
    const left = stereo(state.left, 'Checkpoint left frame');
    const right = stereo(state.right, 'Checkpoint right frame');
    const coordinate = BigInt(this.#initialPhase) + BigInt(outputFrames) * BigInt(this.#numerator);
    const denominator = BigInt(this.#denominator);
    if (coordinate / denominator !== BigInt(sourceFrame) || coordinate % denominator !== BigInt(phase)) {
      throw new RangeError('Checkpoint phase does not match its output position');
    }
    const zero = frame => frame.left === 0 && frame.right === 0;
    if (outputFrames === 0) {
      if (pairIndex !== -1 || inputFrames !== 0 || state.inputEnded || !zero(left) || !zero(right)) {
        throw new RangeError('Invalid initial checkpoint cache');
      }
    } else {
      const previousIndex = Number((BigInt(this.#initialPhase)
        + BigInt(outputFrames - 1) * BigInt(this.#numerator)) / denominator);
      if (pairIndex !== previousIndex
        || (!state.inputEnded && inputFrames !== pairIndex + 2)
        || (state.inputEnded && (inputFrames > pairIndex + 1
          || (pairIndex >= inputFrames && !zero(left))
          || (pairIndex + 1 >= inputFrames && !zero(right))))) {
        throw new RangeError('Checkpoint cache does not match its input position');
      }
    }
    this.#outputFrames = outputFrames;
    this.#sourceFrame = sourceFrame;
    this.#phase = phase;
    this.#inputFrames = inputFrames;
    this.#inputEnded = state.inputEnded;
    this.#pairIndex = pairIndex;
    this.#left = left;
    this.#right = right;
  }
}
