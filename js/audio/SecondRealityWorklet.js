// Soundtrack render thread, controlled by generation-stamped main-thread commands.

import { SecondRealityOutput } from './SecondRealityOutput.js';
import { importTrustedGusSourcePlan } from './SecondRealityGusPlan.js';
import { SecondRealityGusReplay } from './SecondRealityGusReplay.js';

const STATUS_HZ = 20;
// Give the open destination gain time to reach the graph. A late commit moves
// the target forward instead of rendering samples behind a closed gate.
const START_GUARD_SECONDS = 0.02;

function clearOutput(output) {
  for (const channel of output) channel.fill(0);
}

class SecondRealityS3MProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.program = null;
    this.engine = null;
    this.playing = false;
    this.armedStartFrame = null;
    this.scheduledStartFrame = null;
    this.generation = 0;
    this.framesUntilStatus = sampleRate / STATUS_HZ;
    this.completionReported = false;
    this.monoRight = new Float32Array(128);
    this.port.onmessage = ({ data }) => this.handle(data);
  }

  handle(message) {
    // Generations prevent stale commands from restoring superseded state.
    if (Number.isInteger(message.generation)) {
      if (message.generation < this.generation) return;
      this.generation = message.generation;
    }
    try {
      switch (message.type) {
        case 'load':
          this.load(message);
          break;
        case 'arm':
          this.arm(message);
          break;
        case 'play':
          this.start(message);
          break;
        case 'hold':
          // Pause preparation runs in the worker. Stop immediately without
          // publishing an intermediate position or acknowledging that request.
          this.playing = false;
          this.armedStartFrame = null;
          this.scheduledStartFrame = null;
          break;
        case 'installPrepared':
          this.installPrepared(message);
          break;
        case 'pause':
          this.playing = false;
          this.armedStartFrame = null;
          this.scheduledStartFrame = null;
          if (Number.isFinite(message.position)) {
            this.requireProgram().seek(message.position);
          }
          this.postState(message.requestId);
          break;
        case 'seek':
          this.requireProgram().seek(message.position);
          this.completionReported = false;
          this.postState(message.requestId, currentFrame / sampleRate,
            this.scheduledStartFrame === null
              ? {}
              : { scheduledStartFrame: this.scheduledStartFrame });
          break;
        case 'select':
          this.requireProgram().selectSegment(message.segment, message.localTime);
          this.completionReported = false;
          this.postState(message.requestId);
          break;
        case 'exitHidden':
          this.requireProgram().exitHidden();
          this.completionReported = false;
          this.postState(message.requestId, currentFrame / sampleRate, this.routeState());
          break;
        case 'mute':
          this.requireProgram().setMuted(message.muted);
          this.postState(message.requestId);
          break;
        case 'reset':
          this.requireProgram().reset();
          this.playing = false;
          this.armedStartFrame = null;
          this.scheduledStartFrame = null;
          this.completionReported = false;
          this.postState(message.requestId, currentFrame / sampleRate, this.routeState());
          break;
        case 'dispose':
          this.playing = false;
          this.armedStartFrame = null;
          this.scheduledStartFrame = null;
          this.program = null;
          this.engine = null;
          break;
        default:
          throw new Error(`Unknown audio command: ${message.type}`);
      }
    } catch (error) {
      this.fail(error, message.requestId);
    }
  }

  requireProgram() {
    if (!this.program) throw new Error('Second Reality music is not loaded');
    return this.program;
  }

  load(message) {
    if (message.gusPrepared) {
      if (message.program !== 'normal' || message.pacing !== '486dx33' || Number(message.looping ?? 0) !== 0) {
        throw new Error('Prepared GUS playback requires normal nonloop 486 scope');
      }
      // This private message comes from the authenticated preparation worker
      // through the transport. AudioWorklet has no Web Crypto; copying and
      // structural validation here are explicitly distinct from authentication.
      const prepared = message.gusPrepared;
      const plan = importTrustedGusSourcePlan(prepared.assets, prepared.planId);
      const replay = new SecondRealityGusReplay(plan, {
        metadata: prepared.replayMetadata, preparedState: prepared,
      });
      this.program = SecondRealityOutput.fromReplay(replay, sampleRate);
      this.engine = 'gf1-vendor';
    } else {
      this.program = new SecondRealityOutput(
        [message.music0, message.music1], sampleRate, {
          program: message.program ?? 'normal',
          pacing: message.pacing ?? 'ideal',
          looping: message.looping ?? 0,
        },
      );
      this.engine = 'ibxm';
    }
    this.playing = false;
    this.armedStartFrame = null;
    this.scheduledStartFrame = null;
    this.framesUntilStatus = sampleRate / STATUS_HZ;
    this.completionReported = false;
    this.port.postMessage({
      type: 'loaded',
      requestId: message.requestId,
      generation: this.generation,
      duration: this.program.duration,
      openEnded: this.program.openEnded,
      segments: this.program.segments,
      loopStartFrame: this.program.loopStartFrame,
      loopEndFrame: this.program.loopEndFrame,
      hiddenExitFrame: this.program.hiddenExitFrame,
      metadata: this.program.metadata,
      ...this.state(currentFrame / sampleRate),
    });
  }

  installPrepared(message) {
    const output = this.requireProgram(), coordinate = message.coordinate;
    if (this.engine !== 'gf1-vendor' || !['seek', 'select', 'pause'].includes(message.operation)
      || typeof message.playing !== 'boolean' || !coordinate
      || !Number.isSafeInteger(coordinate.sourceFrame) || coordinate.sourceFrame < 0
      || coordinate.sourceFrame > output.durationFrames
      || !Number.isSafeInteger(coordinate.phase) || coordinate.phase < 0
      || coordinate.phase >= output.sourceStepDenominator
      || (coordinate.sourceFrame === output.durationFrames && coordinate.phase !== 0)
      || message.prepared?.frame !== coordinate.sourceFrame) {
      throw new Error('Invalid prepared GUS transport position');
    }
    output.replay.installPreparedState(message.prepared);
    output.setSourcePosition(coordinate.sourceFrame, coordinate.phase);
    this.completionReported = false;
    this.playing = message.operation === 'pause' ? false : message.playing;
    if (message.operation === 'pause') {
      this.armedStartFrame = null;
      this.scheduledStartFrame = null;
    }
    this.postState(message.requestId, currentFrame / sampleRate,
      this.scheduledStartFrame === null ? {} : { scheduledStartFrame: this.scheduledStartFrame });
  }

  routeState() {
    const program = this.requireProgram();
    return {
      duration: program.duration,
      openEnded: program.openEnded,
      segments: program.segments,
      loopStartFrame: program.loopStartFrame,
      loopEndFrame: program.loopEndFrame,
      hiddenExitFrame: program.hiddenExitFrame,
    };
  }

  arm(message) {
    this.requireProgram();
    this.playing = false;
    this.scheduledStartFrame = null;
    const requested = Number.isSafeInteger(message.startFrame)
      ? message.startFrame
      : currentFrame;
    this.armedStartFrame = Math.max(currentFrame, requested);
    this.postState(message.requestId, currentFrame / sampleRate, {
      armedStartFrame: this.armedStartFrame,
    });
  }

  start(message) {
    this.requireProgram();
    if (this.armedStartFrame === null) {
      throw new Error('Second Reality playback must be armed before it starts');
    }
    const guardFrames = Math.max(128, Math.ceil(sampleRate * START_GUARD_SECONDS));
    this.scheduledStartFrame = Math.max(
      this.armedStartFrame,
      currentFrame + guardFrames,
    );
    this.armedStartFrame = null;
    this.playing = true;
    this.postState(
      message.requestId,
      this.scheduledStartFrame / sampleRate,
      { scheduledStartFrame: this.scheduledStartFrame },
    );
  }

  state(contextTime) {
    return {
      // Positionless pause can be acknowledged before a decoder exists.
      ...(this.program?.state ?? {
        position: 0,
        segment: 'intro',
        segmentIndex: 0,
        segmentPosition: 0,
        track: 'skaven',
        moduleIndex: 0,
        order: 0,
        row: 0,
        muted: false,
      }),
      playing: this.playing,
      contextTime,
    };
  }

  postState(requestId, contextTime = currentFrame / sampleRate, extra = {}) {
    this.port.postMessage({
      type: 'state',
      requestId,
      generation: this.generation,
      ...this.state(contextTime),
      ...extra,
    });
  }

  fail(error, requestId) {
    this.playing = false;
    this.armedStartFrame = null;
    this.scheduledStartFrame = null;
    this.port.postMessage({
      type: 'error',
      requestId,
      generation: this.generation,
      message: error instanceof Error ? error.message : String(error),
    });
  }

  process(_inputs, outputs) {
    const output = outputs[0];
    if (!output?.length) return true;
    clearOutput(output);
    if (!this.program || !this.playing) return true;

    const left = output[0];
    // Preserve right-channel advancement if a host supplies mono output.
    const right = output[1] ?? this.monoRight.subarray(0, left.length);
    let startOffset = 0;
    if (this.scheduledStartFrame !== null) {
      const blockEndFrame = currentFrame + left.length;
      if (blockEndFrame <= this.scheduledStartFrame) return true;
      startOffset = Math.max(0, this.scheduledStartFrame - currentFrame);
      this.scheduledStartFrame = null;
    }
    const rendered = this.program.render(
      left.subarray(startOffset),
      right.subarray(startOffset),
      left.length - startOffset,
    );
    // Stamp render-head time; the main thread converts it to audible time.
    const contextTime = (currentFrame + startOffset + rendered) / sampleRate;
    if (this.program.ended && !this.completionReported) {
      this.playing = false;
      this.completionReported = true;
      this.postState(undefined, contextTime);
      return true;
    }
    this.framesUntilStatus -= rendered;
    if (this.framesUntilStatus <= 0) {
      do this.framesUntilStatus += sampleRate / STATUS_HZ;
      while (this.framesUntilStatus <= 0);
      this.postState(undefined, contextTime);
    }
    return true;
  }
}

registerProcessor('second-reality-s3m-processor', SecondRealityS3MProcessor);
