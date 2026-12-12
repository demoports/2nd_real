// Canonical replay facade. Preparation and seek catch-up belong to the worker;
// this class only installs complete prepared frontiers and renders forward.
import { SecondRealityGusProvider } from './SecondRealityGusProvider.js';
import { isGusSourcePlan, GUS_CANONICAL_DURATION_FRAMES, GUS_CANONICAL_ORIGIN_CPU_CYCLE } from './SecondRealityGusPlan.js';
import { copySecondRealityGusReplayMetadata, secondRealityGusReplayCue } from './SecondRealityGusReplayMetadata.js';
import { secondRealityFrameAt } from './SecondRealityReplay.js';

const RATE = 44100;
function frameNumber(frame, maximum) {
  if (!Number.isSafeInteger(frame) || frame < 0 || frame > maximum) throw new RangeError('Invalid canonical GUS replay frame');
  return frame;
}
function assertNormalPlan(plan) {
  const m = plan?.metadata, k = m?.groupKinds;
  if (!isGusSourcePlan(plan) || m.sourceFingerprint !== 'released-normal486-source-timed-v1'
    || m.originCpuCycle !== GUS_CANONICAL_ORIGIN_CPU_CYCLE || plan.durationFrames !== GUS_CANONICAL_DURATION_FRAMES
    || m.writes !== 925149 || plan.eventCount !== 925152 || plan.ramVersionCount !== 4
    || k.active !== 48799 || k.shutdown !== 3 || k.initialization !== 21 || k['ram-upload'] !== 3 || k.lifecycle !== 11) {
    throw new Error('GUS replay supports the complete normal 486 nonloop source plan only');
  }
}

export class SecondRealityGusReplay {
  #plan; #provider; #metadata; #initial = null;
  #scratch = new Float32Array(8192);
  constructor(plan, options = {}) {
    assertNormalPlan(plan);
    if (!options || typeof options !== 'object' || Array.isArray(options)
      || Object.keys(options).some(key => !['metadata', 'preparedState', 'initialState'].includes(key))) {
      throw new TypeError('Unsupported GUS replay options');
    }
    this.#plan = plan;
    this.#metadata = copySecondRealityGusReplayMetadata(options.metadata);
    this.sampleRate = RATE; this.program = 'normal'; this.pacing = '486dx33'; this.looping = 0;
    this.nativeClock = true; this.metadata = this.#metadata.metadata; this.segments = this.#metadata.segments;
    this.durationFrames = plan.durationFrames; this.duration = this.durationFrames / RATE;
    this.openEnded = false; this.loopStartSegmentIndex = null; this.loopStartFrame = null; this.loopEndFrame = null;
    this.hiddenExitFrame = null; this.loopCount = 0; this.muted = false;
    if (options.initialState !== undefined) {
      const initial = this.#restorePrepared(options.initialState);
      if (initial.positionFrames !== 0) throw new Error('Initial GUS checkpoint must be at frame zero');
      this.#initial = initial.saveState();
    }
    this.installPreparedState(options.preparedState);
  }
  #restorePrepared(prepared) {
    if (!prepared || prepared.planId !== this.#plan.id) throw new Error('Prepared GUS replay plan mismatch');
    const frame = frameNumber(prepared.frame, this.#plan.durationFrames);
    if (prepared.state?.positionFrames !== frame || !prepared.state.left || !prepared.state.right) {
      throw new Error('GUS replay requires a prepared matching worker position');
    }
    const candidate = new SecondRealityGusProvider(this.#plan);
    candidate.restoreState(prepared.state);
    if (candidate.positionFrames !== frame) throw new Error('Prepared GUS position mismatch');
    return candidate;
  }
  /** Accept the worker seek/prepare envelope. Validation and copying finish
   * before replacing the live provider; no samples are synthesized here.
   */
  installPreparedState(prepared) {
    const candidate = this.#restorePrepared(prepared);
    const initial = candidate.positionFrames === 0 && this.#initial === null ? candidate.saveState() : null;
    this.#provider = candidate;
    if (initial) this.#initial = initial;
    return this.positionFrames;
  }
  get positionFrames() { return this.#provider.positionFrames; }
  get ended() { return this.#provider.ended; }
  get segmentIndex() { return secondRealityGusReplayCue(this.#metadata, this.positionFrames).segmentIndex; }
  get segmentPositionFrames() { return secondRealityGusReplayCue(this.#metadata, this.positionFrames).segmentPositionFrames; }
  get statistics() { return this.#provider.statistics; }
  savePreparedState() { return { planId: this.#plan.id, frame: this.positionFrames, state: this.#provider.saveState() }; }
  setMuted(muted) { this.muted = Boolean(muted); return this.muted; }
  render(left, right, count = left?.length ?? 0) {
    if (!(left instanceof Float32Array) || !(right instanceof Float32Array)) throw new TypeError('Stereo Float32Array outputs are required');
    if (!Number.isFinite(count)) throw new RangeError('Invalid GUS render count');
    const requested = Math.max(0, Math.min(Math.trunc(count), left.length, right.length));
    let offset = 0;
    while (offset < requested) {
      const amount = Math.min(requested - offset, this.#scratch.length / 2);
      this.#provider.renderFrames(amount, this.#scratch);
      for (let i = 0; i < amount; i++) {
        left[offset + i] = this.muted ? 0 : this.#scratch[i * 2];
        right[offset + i] = this.muted ? 0 : this.#scratch[i * 2 + 1];
      }
      offset += amount;
    }
    return requested;
  }
  /** Acknowledge an already installed exact worker position. This deliberately
   * cannot replay, discard, round, or restore a different position implicitly.
   */
  seekFrames(frame) {
    frameNumber(frame, this.durationFrames);
    if (frame !== this.positionFrames) throw new Error('Install the matching worker-prepared GUS position before seeking');
    return frame;
  }
  seek(time) { return this.seekFrames(secondRealityFrameAt(time, this.durationFrames)) / RATE; }
  selectSegment(id, localTime = 0) {
    const segment = this.segments.find(s => s.id === id);
    if (!segment) throw new Error(`Unknown Second Reality music segment: ${id}`);
    return this.seekFrames(segment.startFrame + secondRealityFrameAt(localTime, segment.durationFrames)) / RATE;
  }
  reset() {
    if (!this.#initial) throw new Error('Reset requires a retained prepared initial GUS checkpoint');
    this.installPreparedState({ planId: this.#plan.id, frame: 0, state: this.#initial });
  }
  exitHidden() { throw new Error('GUS replay supports normal nonloop playback only'); }
  get state() {
    const cue = secondRealityGusReplayCue(this.#metadata, this.positionFrames), segment = this.segments[cue.segmentIndex];
    return { position: this.positionFrames / RATE, positionFrames: this.positionFrames,
      segment: segment.id, segmentIndex: cue.segmentIndex, segmentPosition: cue.segmentPositionFrames / RATE,
      track: segment.track, moduleIndex: segment.moduleIndex, order: cue.order, row: cue.row,
      muted: this.muted, pacing: this.pacing, looping: this.looping, loopCount: 0, trackerLoopCount: 0,
      hiddenExitFrame: null, openEnded: false, ended: this.ended };
  }
}
