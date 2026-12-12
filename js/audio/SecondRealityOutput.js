// Rational-rate adapter from canonical 44.1 kHz replay to AudioContext output.

import { clamp } from '../runtime/MATH.js';
import { getPacingProfile } from '../runtime/PACING.js';
import {
  MAX_TRANSPORT_FRAMES,
  SECOND_REALITY_PROGRAMS,
  SECOND_REALITY_SAMPLE_RATE,
  SecondRealityReplay,
  secondRealityFrameAt,
} from './SecondRealityReplay.js';

// Output sample-rate bounds accepted by this resampler.
const MIN_OUTPUT_SAMPLE_RATE = 8_000;
const MAX_OUTPUT_SAMPLE_RATE = 384_000;

export function assertSecondRealityOutputSampleRate(outputSampleRate) {
  if (!Number.isFinite(outputSampleRate)
      || !Number.isInteger(outputSampleRate)
      || outputSampleRate < MIN_OUTPUT_SAMPLE_RATE
      || outputSampleRate > MAX_OUTPUT_SAMPLE_RATE) {
    throw new RangeError(`Unsupported AudioContext sample rate: ${outputSampleRate}`);
  }
  return outputSampleRate;
}

// Shared by asynchronous preparation and the output adapter. Keeping this
// conversion in one place preserves fractional device positions across pause
// and seek, while exact canonical frame ratios retain zero phase.
export function secondRealityOutputCoordinateAt(time, phaseDenominator, maximumFrame = MAX_TRANSPORT_FRAMES) {
  if (!Number.isSafeInteger(phaseDenominator) || phaseDenominator <= 0
    || !Number.isSafeInteger(maximumFrame) || maximumFrame < 0 || maximumFrame > MAX_TRANSPORT_FRAMES) {
    throw new RangeError('Invalid output coordinate bounds');
  }
  const numericTarget = Number(time);
  const seconds = numericTarget === Infinity
    ? MAX_TRANSPORT_FRAMES / SECOND_REALITY_SAMPLE_RATE
    : (Number.isFinite(numericTarget)
      ? clamp(numericTarget, 0, MAX_TRANSPORT_FRAMES / SECOND_REALITY_SAMPLE_RATE)
      : 0);
  const exactSourcePosition = seconds * SECOND_REALITY_SAMPLE_RATE;
  const candidateFrame = secondRealityFrameAt(seconds, maximumFrame);
  const exactFrameRatio = candidateFrame / SECOND_REALITY_SAMPLE_RATE === seconds;
  let sourceFrame = exactFrameRatio ? candidateFrame : Math.floor(exactSourcePosition);
  let phase = exactFrameRatio ? 0 : Math.round((exactSourcePosition - sourceFrame) * phaseDenominator);
  // Normalize a rounded fraction once, before a worker chooses its checkpoint.
  if (phase >= phaseDenominator) { sourceFrame++; phase -= phaseDenominator; }
  if (sourceFrame >= maximumFrame) { sourceFrame = maximumFrame; phase = 0; }
  return { sourceFrame, phase };
}

// AudioContext may ignore a requested rate. IBXM remains at 44.1 kHz and only
// finished PCM is converted. Integer phase makes output block-size independent
// and returns to zero every 160 frames at 48 kHz.
export class SecondRealityOutput {
  constructor(moduleSources, outputSampleRate, program = SECOND_REALITY_PROGRAMS.normal, preparedReplay = null) {
    this.sampleRate = assertSecondRealityOutputSampleRate(outputSampleRate);
    this.sourceSampleRate = SECOND_REALITY_SAMPLE_RATE;
    if (preparedReplay !== null && (typeof preparedReplay !== 'object'
      || preparedReplay.sampleRate !== SECOND_REALITY_SAMPLE_RATE
      || preparedReplay.positionFrames !== 0
      || !['render', 'seekFrames', 'reset', 'exitHidden'].every(key => typeof preparedReplay[key] === 'function')
      || !Array.isArray(preparedReplay.segments) || !preparedReplay.segments.length)) {
      throw new TypeError('A prepared canonical replay is required');
    }
    this.replay = preparedReplay ?? new SecondRealityReplay(
      moduleSources,
      SECOND_REALITY_SAMPLE_RATE,
      program,
    );
    this.program = this.replay.program;
    this.pacing = this.replay.pacing;
    const profile = getPacingProfile(this.pacing);
    this.timeScaleNumerator = this.replay.nativeClock ? 1 : profile.soundtrackTimeNumerator;
    this.timeScaleDenominator = this.replay.nativeClock ? 1 : profile.soundtrackTimeDenominator;
    this.sourceStepNumerator = this.sourceSampleRate * this.timeScaleDenominator;
    this.sourceStepDenominator = this.sampleRate * this.timeScaleNumerator;
    this.looping = this.replay.looping;
    this.metadata = this.replay.metadata;
    this.syncRoute();
    this.ended = false;
    this.muted = false;

    // The next source coordinate is sourceFrame + phase / sourceStepDenominator.
    this.sourceFrame = 0;
    // Cache coordinates are local to the latest compaction or seek. At the
    // public clock ceiling, decoder and cache freeze while output stays silent.
    this.streamFrame = 0;
    this.phase = 0;
    this.cacheStartFrame = 0;
    this.cacheLength = 0;
    this.cacheLeft = new Float32Array(256);
    this.cacheRight = new Float32Array(256);
  }

  // The provider is already authenticated and prepared at frame zero outside
  // the worklet. Later positions use explicit prepared-state installation.
  // Its seekFrames() must reject positions that need unprepared catch-up.
  static fromReplay(replay, outputSampleRate) {
    if (replay === null || replay === undefined) throw new TypeError('A prepared canonical replay is required');
    return new SecondRealityOutput(null, outputSampleRate, undefined, replay);
  }

  clearCache() {
    this.streamFrame = 0;
    this.cacheStartFrame = 0;
    this.cacheLength = 0;
  }

  syncRoute() {
    this.segments = this.replay.segments;
    this.durationFrames = this.replay.durationFrames;
    this.duration = this.replay.duration;
    this.openEnded = this.replay.openEnded;
    this.loopStartFrame = this.replay.loopStartFrame;
    this.loopEndFrame = this.replay.loopEndFrame;
    this.hiddenExitFrame = this.replay.hiddenExitFrame;
  }

  ensureCacheCapacity(required) {
    if (required <= this.cacheLeft.length) return;
    let capacity = this.cacheLeft.length;
    while (capacity < required) capacity *= 2;
    const left = new Float32Array(capacity);
    const right = new Float32Array(capacity);
    left.set(this.cacheLeft.subarray(0, this.cacheLength));
    right.set(this.cacheRight.subarray(0, this.cacheLength));
    this.cacheLeft = left;
    this.cacheRight = right;
  }

  compactCache() {
    const drop = this.streamFrame - this.cacheStartFrame;
    if (drop <= 0) return;
    if (drop >= this.cacheLength) {
      // Below 44.1 kHz one device frame can skip several canonical frames;
      // consume those frames to keep replay state aligned.
      const missing = drop - this.cacheLength;
      if (missing > 0) {
        const discardLeft = new Float32Array(missing);
        const discardRight = new Float32Array(missing);
        this.replay.render(discardLeft, discardRight, missing);
      }
      this.streamFrame = 0;
      this.cacheStartFrame = 0;
      this.cacheLength = 0;
      return;
    }
    this.cacheLeft.copyWithin(0, drop, this.cacheLength);
    this.cacheRight.copyWithin(0, drop, this.cacheLength);
    this.cacheLength -= drop;
    this.streamFrame = 0;
    this.cacheStartFrame = 0;
  }

  ensureSourceFrame(lastFrame) {
    const required = lastFrame - this.cacheStartFrame + 1;
    this.ensureCacheCapacity(required);
    const missing = required - this.cacheLength;
    if (missing <= 0) return;
    const start = this.cacheLength;
    this.replay.render(
      this.cacheLeft.subarray(start, start + missing),
      this.cacheRight.subarray(start, start + missing),
      missing,
    );
    this.cacheLength += missing;
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    return this.muted;
  }

  render(left, right, count = left?.length ?? 0) {
    if (!(left instanceof Float32Array) || !(right instanceof Float32Array)) {
      throw new TypeError('Stereo Float32Array outputs are required');
    }
    const requested = Math.max(0, Math.min(Math.trunc(count), left.length, right.length));
    if (requested === 0) return 0;
    if (this.ended) {
      left.fill(0, 0, requested);
      right.fill(0, 0, requested);
      return requested;
    }

    let activeFrames = requested;
    if (this.openEnded) {
      const remainingNumerator = (MAX_TRANSPORT_FRAMES - this.sourceFrame)
        * this.sourceStepDenominator
        - this.phase;
      activeFrames = Math.min(
        requested,
        Math.max(0, Math.ceil(remainingNumerator / this.sourceStepNumerator)),
      );
      if (activeFrames === 0) {
        left.fill(0, 0, requested);
        right.fill(0, 0, requested);
        return requested;
      }
    }

    this.compactCache();
    const lastNumerator = this.phase + (activeFrames - 1) * this.sourceStepNumerator;
    const lastSourceFrame = this.streamFrame
      + Math.floor(lastNumerator / this.sourceStepDenominator);
    // Keep one canonical look-ahead sample for branch-free linear interpolation.
    this.ensureSourceFrame(lastSourceFrame + 1);

    let numerator = this.phase;
    for (let outputFrame = 0; outputFrame < activeFrames; outputFrame += 1) {
      const sourceOffset = Math.floor(numerator / this.sourceStepDenominator);
      const fraction = (numerator - sourceOffset * this.sourceStepDenominator)
        / this.sourceStepDenominator;
      const left0 = this.cacheLeft[sourceOffset];
      const right0 = this.cacheRight[sourceOffset];
      left[outputFrame] = left0
        + (this.cacheLeft[sourceOffset + 1] - left0) * fraction;
      right[outputFrame] = right0
        + (this.cacheRight[sourceOffset + 1] - right0) * fraction;
      numerator += this.sourceStepNumerator;
    }

    const advancedSourceFrames = Math.floor(numerator / this.sourceStepDenominator);
    this.streamFrame += advancedSourceFrames;
    const nextSourceFrame = Math.min(
      MAX_TRANSPORT_FRAMES, this.sourceFrame + advancedSourceFrames,
    );
    if (!this.openEnded && nextSourceFrame >= this.durationFrames) {
      // A device block may straddle EOF; clamp public time to the exact canonical
      // endpoint despite look-ahead beyond it.
      this.sourceFrame = this.durationFrames;
      this.phase = 0;
      this.ended = true;
    } else if (nextSourceFrame >= MAX_TRANSPORT_FRAMES) {
      this.sourceFrame = MAX_TRANSPORT_FRAMES;
      this.phase = 0;
    } else {
      this.sourceFrame = nextSourceFrame;
      this.phase = numerator - advancedSourceFrames * this.sourceStepDenominator;
    }
    if (activeFrames < requested) {
      left.fill(0, activeFrames, requested);
      right.fill(0, activeFrames, requested);
    }
    if (this.muted) {
      left.fill(0, 0, requested);
      right.fill(0, 0, requested);
    }
    return requested;
  }

  setSourcePosition(sourceFrame, phase = 0) {
    const numericFrame = Number(sourceFrame);
    const maximumFrame = this.openEnded ? MAX_TRANSPORT_FRAMES : this.durationFrames;
    let frame = numericFrame === Infinity
      ? maximumFrame
      : clamp(Number.isFinite(numericFrame) ? Math.trunc(numericFrame) : 0, 0, maximumFrame);
    const numericPhase = Number(phase);
    let normalizedPhase = Number.isFinite(numericPhase) ? Math.round(numericPhase) : 0;
    if (normalizedPhase >= this.sourceStepDenominator) {
      frame += Math.floor(normalizedPhase / this.sourceStepDenominator);
      normalizedPhase %= this.sourceStepDenominator;
    }
    if (normalizedPhase < 0) {
      const borrow = Math.ceil(-normalizedPhase / this.sourceStepDenominator);
      frame = Math.max(0, frame - borrow);
      normalizedPhase += borrow * this.sourceStepDenominator;
    }
    if (frame >= maximumFrame) {
      frame = maximumFrame;
      normalizedPhase = 0;
    }
    // A prepared provider may reject an unprepared seek. Preserve the existing
    // output/cache frontier until the provider has accepted the coordinate.
    this.replay.seekFrames(frame);
    this.sourceFrame = frame;
    this.phase = normalizedPhase;
    this.ended = !this.openEnded && frame >= this.durationFrames;
    this.clearCache();
    return this.state.position;
  }

  seekFrames(targetFrames) {
    const numericTarget = Number(targetFrames);
    const finiteTarget = numericTarget === Infinity
      ? MAX_TRANSPORT_FRAMES
      : (Number.isFinite(numericTarget) ? Math.trunc(numericTarget) : 0);
    const target = clamp(
      finiteTarget,
      0,
      this.openEnded ? MAX_TRANSPORT_FRAMES : this.durationFrames,
    );
    return this.setSourcePosition(target, 0);
  }

  seek(time) {
    const { sourceFrame, phase } = secondRealityOutputCoordinateAt(
      time, this.sourceStepDenominator,
      this.openEnded ? MAX_TRANSPORT_FRAMES : this.durationFrames,
    );
    return this.setSourcePosition(sourceFrame, phase);
  }

  selectSegment(segmentId, localTime = 0) {
    const segment = this.segments.find((candidate) => candidate.id === segmentId);
    if (!segment) throw new Error(`Unknown Second Reality music segment: ${segmentId}`);
    const numericLocalTime = Number(localTime);
    const maximumLocalFrames = segment.openEnded
      ? MAX_TRANSPORT_FRAMES - segment.startFrame
      : segment.durationFrames;
    const requestedLocalFrames = numericLocalTime === Infinity
      ? maximumLocalFrames
      : (Number.isFinite(numericLocalTime)
        ? secondRealityFrameAt(numericLocalTime, maximumLocalFrames)
        : 0);
    const localFrames = clamp(requestedLocalFrames, 0, maximumLocalFrames);
    return this.setSourcePosition(segment.startFrame + localFrames, 0);
  }

  exitHidden() {
    // Discard resampler look-ahead before fixing the loader-fade boundary so
    // direct and uninterrupted paths share the same replay coordinate.
    this.replay.seekFrames(this.sourceFrame);
    this.replay.exitHidden(this.sourceFrame);
    this.clearCache();
    this.ended = false;
    this.syncRoute();
    return this.state.position;
  }

  reset() {
    this.replay.reset();
    this.syncRoute();
    this.sourceFrame = 0;
    this.streamFrame = 0;
    this.phase = 0;
    this.ended = false;
    this.clearCache();
  }

  get state() {
    const exactPositionFrames = Math.min(
      MAX_TRANSPORT_FRAMES, this.sourceFrame + this.phase / this.sourceStepDenominator,
    );
    let layoutPositionFrames = exactPositionFrames;
    let loopCount = 0;
    if (this.replay.loopEndFrame !== null
        && exactPositionFrames >= this.replay.loopEndFrame) {
      const loopLength = this.replay.loopEndFrame - this.replay.loopStartFrame;
      loopCount = Math.floor(
        (exactPositionFrames - this.replay.loopStartFrame) / loopLength,
      );
      layoutPositionFrames = this.replay.loopStartFrame
        + ((exactPositionFrames - this.replay.loopStartFrame) % loopLength);
    }
    let segmentIndex = this.segments.findIndex(
      (segment) => layoutPositionFrames < segment.endFrame,
    );
    if (segmentIndex < 0) segmentIndex = this.segments.length - 1;
    const segment = this.segments[segmentIndex];
    const decoderState = this.replay.state;
    return {
      ...decoderState,
      position: exactPositionFrames / this.sourceSampleRate,
      positionFrames: this.sourceFrame,
      positionSubframe: exactPositionFrames - this.sourceFrame,
      segment: segment.id,
      segmentIndex,
      segmentPosition: (layoutPositionFrames - segment.startFrame) / this.sourceSampleRate,
      track: segment.track,
      moduleIndex: segment.moduleIndex,
      muted: this.muted,
      pacing: this.pacing,
      soundtrackTimeScale: this.timeScaleNumerator / this.timeScaleDenominator,
      looping: this.looping,
      openEnded: this.openEnded,
      ended: this.ended,
      loopCount,
    };
  }
}
