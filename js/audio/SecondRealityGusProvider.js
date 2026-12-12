import { GravisUltrasound, GF1_RAM_BYTES, GF1_MIX_ONE, GF1_PAN_OFFSETS } from './GravisUltrasound.js';
import { isGusSourcePlan, GUS_VOICE_SLOT_TIME_UNITS as SLOT, GUS_CANONICAL_FRAME_TIME_UNITS as STEP,
  GUS_VENDOR_SERVICE_POLICY as POLICY } from './SecondRealityGusPlan.js';

const MAX_MIX = 32 * 128 * 512 * (511 * 2 ** 15);
function integer(value, min, max, name) {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new RangeError(`Invalid ${name}`);
  return value;
}
function audible(v) {
  const left = GF1_PAN_OFFSETS[v.pan], right = GF1_PAN_OFFSETS[15 - v.pan];
  return (left !== 4095 && v.volume > left) || (right !== 4095 && v.volume > right);
}
function frameRecord(frame) {
  if (!frame || typeof frame !== 'object') throw new TypeError('Missing interpolation frame');
  return {
    time: integer(frame.time, 0, Number.MAX_SAFE_INTEGER, 'native frame time'),
    left: integer(frame.left, -MAX_MIX, MAX_MIX, 'left native mix'),
    right: integer(frame.right, -MAX_MIX, MAX_MIX, 'right native mix'),
    ordinal: integer(frame.ordinal, 0, Number.MAX_SAFE_INTEGER, 'native ordinal'),
    activeVoices: integer(frame.activeVoices, 14, 16, 'native voice count'),
  };
}

/** Canonical-44100 provider with a declared cycle-zero whole-frame write latch
 * convention, NOT a measured physical service phase. No DOSBox mixer, clipping,
 * DC filter or application gain. Interpolation consumes one future frame.
 */
export class SecondRealityGusProvider {
  #plan; #core; #eventCursor = 0; #ramVersion = 0; #nextTime = 0; #position = 0;
  #left = null; #right = null; #audibleVoiceFrames = 0; #uploads = 0; #failed = false;
  constructor(plan) {
    if (!isGusSourcePlan(plan)) throw new TypeError('Expected authenticated private-owned source plan');
    this.#plan = plan;
    this.#core = new GravisUltrasound({ activeVoices: 14 });
    this.#core.writeRegister(0x4c, 0);
  }
  get planId() { return this.#plan.id; }
  get positionFrames() { return this.#position; }
  get durationFrames() { return this.#plan.durationFrames; }
  get ended() { return this.#position === this.durationFrames; }
  get statistics() {
    return { nativeFrames: this.#core.renderedFrames, audibleVoiceFrames: this.#audibleVoiceFrames,
      unknownAudibleRAMReads: 0, aggregateUploadsApplied: this.#uploads,
      consumedEvents: this.#eventCursor, ramVersion: this.#ramVersion };
  }
  #assertReady() { if (this.#failed) throw new Error('Provider failed; restore a valid checkpoint before continuing'); }
  #nativeFrame() {
    const time = this.#nextTime, plan = this.#plan, core = this.#core;
    while (this.#eventCursor < plan.eventCount && plan.eventTime(this.#eventCursor) <= time) {
      const event = plan.event(this.#eventCursor);
      if (event.kind === 'ram-upload') {
        for (const v of core.voices) {
          if (!(v.control & 3) || !(v.rampControl & 3) || audible(v)) {
            throw new Error('Aggregate sample upload requires all 32 voices stopped and both gains zero');
          }
        }
        core.loadRAM(0, plan.copyRAM(event.ramVersion));
        this.#ramVersion = event.ramVersion; this.#uploads++;
      } else {
        core.selectVoice(event.voice); core.writeRegister(event.register, event.value, event.voice);
      }
      this.#eventCursor++;
    }
    if ((core.resetControl & 3) === 3) {
      for (let i = 0; i < core.activeVoices; i++) {
        const v = core.voices[i];
        if (!audible(v)) continue;
        const address = v.position >>> 9;
        // Conservatively require both bytes read by interpolation, including
        // the neighbor at integral positions and nonzero held stopped samples.
        if (!plan.knownByte(this.#ramVersion, address)
          || !plan.knownByte(this.#ramVersion, (address + 1) & (GF1_RAM_BYTES - 1))) {
          throw new Error(`Unknown audible sample RAM at ${address}`);
        }
        this.#audibleVoiceFrames++;
      }
    }
    const mix = core.renderFrameFixed(), activeVoices = core.activeVoices;
    this.#nextTime += activeVoices * SLOT;
    return { time, left: mix.left, right: mix.right, activeVoices, ordinal: core.renderedFrames - 1 };
  }
  #bracket(time) {
    if (this.#left === null) { this.#left = this.#nativeFrame(); this.#right = this.#nativeFrame(); }
    while (this.#right.time <= time) { this.#left = this.#right; this.#right = this.#nativeFrame(); }
  }
  /** Worker-side prehistory preparation. Repeated calls consume nothing. */
  prepare() {
    this.#assertReady();
    if (this.#left !== null) return;
    try { this.#bracket(this.#plan.originTime); } catch (error) { this.#failed = true; throw error; }
  }
  readFrame() {
    this.#assertReady();
    if (this.ended) return null;
    try {
      const time = this.#plan.originTime + this.#position * STEP;
      this.#bracket(time);
      const a = this.#left, b = this.#right, phase = (time - a.time) / (b.time - a.time);
      const left = (a.left + (b.left - a.left) * phase) / GF1_MIX_ONE;
      const right = (a.right + (b.right - a.right) * phase) / GF1_MIX_ONE;
      this.#position++;
      return { left, right };
    } catch (error) { this.#failed = true; throw error; }
  }
  /** Offset counts scalar entries; returns real frames, zero extending EOF
   * without consuming additional commands/native frames beyond look-ahead.
   */
  renderFrames(count, output, offset = 0) {
    integer(count, 0, 0x7fffffff, 'frame count');
    if (!(output instanceof Float32Array) && !(output instanceof Float64Array)) throw new TypeError('Expected floating point output');
    integer(offset, 0, output.length, 'output offset');
    if (count * 2 > output.length - offset) throw new RangeError('Output is too short');
    this.#assertReady();
    let produced = 0;
    for (let i = 0; i < count; i++) {
      const sample = this.readFrame();
      output[offset++] = sample?.left ?? 0; output[offset++] = sample?.right ?? 0;
      if (sample) produced++;
    }
    return produced;
  }
  /** Completed output frontier, including native look-ahead. RAM is shared by
   * immutable plan version rather than copied per checkpoint.
   */
  saveState() {
    this.#assertReady();
    return { version: 1, policy: POLICY, planId: this.#plan.id, positionFrames: this.#position,
      eventCursor: this.#eventCursor, ramVersion: this.#ramVersion, nextServiceTime: this.#nextTime,
      left: this.#left && { ...this.#left }, right: this.#right && { ...this.#right },
      audibleVoiceFrames: this.#audibleVoiceFrames, aggregateUploadsApplied: this.#uploads,
      core: this.#core.getState({ includeRAM: false }) };
  }
  /** Validate/copy the whole frontier before mutation. Arbitrary internal
   * continuations and embedded mutable RAM are not supported.
   */
  restoreState(state) {
    const plan = this.#plan;
    if (!state || state.version !== 1 || state.policy !== POLICY || state.planId !== plan.id) throw new Error('Checkpoint identity mismatch');
    const position = integer(state.positionFrames, 0, plan.durationFrames, 'output position');
    const cursor = integer(state.eventCursor, 0, plan.eventCount, 'event cursor');
    const ramVersion = integer(state.ramVersion, 0, plan.ramVersionCount - 1, 'RAM version');
    const nextTime = integer(state.nextServiceTime, 0, Number.MAX_SAFE_INTEGER, 'next service time');
    const uploads = integer(state.aggregateUploadsApplied, 0, plan.ramVersionCount - 1, 'upload count');
    if (state.core?.ram !== null) throw new Error('Provider checkpoint RAM must reference the immutable plan');
    const core = new GravisUltrasound();
    core.restoreState(state.core, { ram: plan.copyRAM(ramVersion) });
    if (![14, 16].includes(core.activeVoices)) throw new Error('Unsupported checkpoint voice count');
    const audibleFrames = integer(state.audibleVoiceFrames, 0, core.renderedFrames * 32, 'audible voice count');
    if (nextTime !== core.clockTicks * SLOT || ramVersion !== plan.ramVersionAt(cursor) || uploads !== ramVersion) throw new Error('Checkpoint clock/RAM frontier mismatch');
    let left = null, right = null;
    if (state.left === null && state.right === null) {
      const empty = new SecondRealityGusProvider(plan).saveState();
      if (position || cursor || ramVersion || nextTime || audibleFrames
        || JSON.stringify(state.core) !== JSON.stringify(empty.core)) throw new Error('Invalid unprepared checkpoint');
    } else {
      left = frameRecord(state.left); right = frameRecord(state.right);
      const outputTime = plan.originTime + Math.max(0, position - 1) * STEP;
      if (![14, 16].includes(left.activeVoices) || ![14, 16].includes(right.activeVoices)
        || right.ordinal !== core.renderedFrames - 1 || left.ordinal + 1 !== right.ordinal
        || right.time - left.time !== left.activeVoices * SLOT
        || nextTime - right.time !== right.activeVoices * SLOT || right.activeVoices !== core.activeVoices
        || right.left !== core.mixLeftQ40 || right.right !== core.mixRightQ40
        || cursor !== plan.cursorAt(right.time) || left.time > outputTime || right.time <= outputTime) {
        throw new Error('Checkpoint interpolation frontier mismatch');
      }
    }
    this.#core = core; this.#position = position; this.#eventCursor = cursor; this.#ramVersion = ramVersion;
    this.#nextTime = nextTime; this.#left = left; this.#right = right;
    this.#audibleVoiceFrames = audibleFrames; this.#uploads = uploads; this.#failed = false;
  }
}
