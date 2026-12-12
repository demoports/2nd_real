// Main-thread soundtrack transport. It owns the AudioContext, authenticates
// REALITY.FC, and delegates decoding to SecondRealityWorklet.js.

import {
  SECOND_REALITY_PACK_URL,
  authenticateSecondRealitySoundtrack,
} from './SecondRealitySoundtrack.js';
import {
  MAX_TRANSPORT_FRAMES, SECOND_REALITY_PROGRAMS, SECOND_REALITY_SAMPLE_RATE,
  secondRealityFrameAt,
} from './SecondRealityReplay.js';
import {
  assertSecondRealityLooping, SECOND_REALITY_LOOPING,
} from '../runtime/LOADER_TIMING.js';
import { getPacingProfile } from '../runtime/PACING.js';
import { usesNative486Clock } from './SecondRealityNativeClock.js';
import { secondRealityOutputCoordinateAt } from './SecondRealityOutput.js';
import { SecondRealityGusWorkerClient } from './SecondRealityGusWorkerClient.js';
import { secondRealityGusTransferables } from './SecondRealityGusWorkerProtocol.js';

// Maximum time for soundtrack authentication and worklet compilation.
const LOAD_TIMEOUT = 20000;
// Native synthesis builds its seek index once in a cancellable worker.
const GUS_PREPARATION_TIMEOUT = 120000;
// An unanswered transport command indicates a failed processor.
const COMMAND_TIMEOUT = 5000;
// Lead for the arm/play round trip before scheduled rendering begins.
const PLAY_ARM_LEAD_SECONDS = 0.075;
const WORKLET_URL = new URL('./SecondRealityWorklet.js', import.meta.url);

export const SECOND_REALITY_GUS_OUTPUT_GAIN = 0.2751819353;
export const SECOND_REALITY_MASTER_GAIN = 2;
export const SECOND_REALITY_OUTPUT_GAIN =
  SECOND_REALITY_GUS_OUTPUT_GAIN * SECOND_REALITY_MASTER_GAIN;

export const DEFAULT_SECOND_REALITY_MODULE_URLS = Object.freeze([
  SECOND_REALITY_PACK_URL,
]);

function clampFinite(value, minimum, maximum) {
  const numeric = Number(value);
  if (numeric === Infinity) return maximum;
  if (!Number.isFinite(numeric)) return minimum;
  return Math.max(minimum, Math.min(maximum, numeric));
}

function abortError() {
  return new DOMException('A newer music command superseded this one', 'AbortError');
}

async function fetchModule(url, signal) {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`Could not load ${url}: HTTP ${response.status}`);
  return response.arrayBuffer();
}

export class SecondRealityMusic extends EventTarget {
  constructor({
    moduleUrls = DEFAULT_SECOND_REALITY_MODULE_URLS,
    program = 'normal',
    pacing = 'ideal',
    looping = 0,
  } = {}) {
    super();
    if (!Array.isArray(moduleUrls) || (moduleUrls.length !== 1 && moduleUrls.length !== 2)) {
      throw new Error('moduleUrls must contain REALITY.FC or its two exact embedded S3Ms');
    }
    this.context = null;
    this.program = program;
    // Send the profile id because object identity does not survive postMessage.
    const pacingProfile = getPacingProfile(pacing);
    this.pacing = pacingProfile.id;
    this.looping = assertSecondRealityLooping(looping);
    this.nativeGus = usesNative486Clock(program, this.pacing, this.looping);
    this.gusWorker = null;
    this.soundtrackTimeScale = this.nativeGus
      ? 1 : pacingProfile.soundtrackTimeNumerator / pacingProfile.soundtrackTimeDenominator;
    this.node = null;
    this.muteGain = null;
    this.duration = 0;
    this.openEnded = true;
    this.loopStartTime = null;
    this.hiddenExitFrame = null;
    this.completed = false;
    this.completionTimer = null;
    this.pendingCompletionGeneration = null;
    this.segments = [];
    this.metadata = [];
    this.anchorPosition = 0;
    this.anchorRenderContextTime = 0;
    this.anchorContextTime = 0;
    this.anchorScheduled = false;
    this.clockAnchors = [];
    this.heldPosition = 0;
    this.pendingPausePosition = null;
    this.isPaused = true;
    this.isMuted = false;
    this.visibilityBlocked = false;
    this.lastState = null;
    this.generation = 0;
    this.nextRequestId = 1;
    this.requests = new Map();
    this.loaded = null;
    this.initialization = null;
    this.failed = null;
    this.disposed = false;
    this.controlVersion = 0;
    this.controls = Promise.resolve();
    this.contextChange = Promise.resolve();
    this.contextWaiters = new Set();
    this.contextClosing = null;
    this.ready = this.initialize(moduleUrls).catch(async (error) => {
      this.gusWorker?.dispose();
      this.gusWorker = null;
      this.loaded = null;
      if (this.node) {
        const generation = ++this.generation;
        try {
          this.node.port.postMessage({ type: 'dispose', generation });
          this.node.disconnect();
        } catch {
          // Processor failure may already have detached the port.
        }
        this.node = null;
      }
      this.muteGain = null;
      await this.closeContext().catch(() => {});
      throw error;
    });
  }

  async initialize(moduleUrls) {
    const AudioContextClass = globalThis.AudioContext ?? globalThis.webkitAudioContext;
    if (!AudioContextClass) throw new Error('This browser does not support Web Audio');

    // Decode at 44.1 kHz and convert finished PCM to the device-native rate.
    this.context = new AudioContextClass({ latencyHint: 'interactive' });
    if (!this.context.audioWorklet) {
      await this.context.close();
      throw new Error('This browser does not support AudioWorklet');
    }

    const controller = new AbortController();
    let rejectInitialization;
    const cancelled = new Promise((_resolve, reject) => {
      rejectInitialization = reject;
    });
    const initialization = {
      controller,
      reject: rejectInitialization,
      timeout: null,
    };
    this.initialization = initialization;
    initialization.timeout = setTimeout(() => {
      this.cancelInitialization(
        new Error('Timed out loading the Second Reality soundtrack and audio worklet'),
      );
    }, this.nativeGus ? GUS_PREPARATION_TIMEOUT : LOAD_TIMEOUT);

    let initialized = false;
    try {
      const result = await Promise.race([
        this.finishInitialization(moduleUrls, controller.signal),
        cancelled,
      ]);
      initialized = true;
      return result;
    } finally {
      clearTimeout(initialization.timeout);
      if (!initialized && !controller.signal.aborted) controller.abort();
      if (this.initialization === initialization) this.initialization = null;
    }
  }

  async finishInitialization(moduleUrls, signal) {
    const sourcesPromise = Promise.all(moduleUrls.map((url) => fetchModule(url, signal)));
    const modulesPromise = sourcesPromise.then(authenticateSecondRealitySoundtrack);
    const preparationPromise = this.nativeGus ? (async () => {
      // Embedded-module callers retain their authentication contract. Native
      // preparation also authenticates the exact release container/profile.
      const pack = moduleUrls.length === 1
        ? (await sourcesPromise)[0] : await fetchModule(SECOND_REALITY_PACK_URL, signal);
      await modulesPromise;
      if (signal.aborted || this.disposed) throw abortError();
      this.gusWorker = new SecondRealityGusWorkerClient({ onError: error => this.reportError(error), onProgress: progress => {
        if (signal.aborted || this.disposed || !this.initialization) return;
        const fraction = progress.phase === 'checkpoints'
          ? 0.05 + 0.95 * progress.fraction : 0.05 * progress.fraction;
        this.dispatchEvent(new CustomEvent('progress', { detail: { fraction } }));
      } });
      return this.gusWorker.prepare(pack, { signal });
    })() : Promise.resolve(null);
    const [modules, gusPrepared] = await Promise.all([
      modulesPromise,
      preparationPromise,
      this.context.audioWorklet.addModule(WORKLET_URL),
    ]);
    if (signal.aborted || this.disposed) throw abortError();
    this.node = new AudioWorkletNode(this.context, 'second-reality-s3m-processor', {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [2],
    });
    this.muteGain = this.context.createGain();
    // Keep the destination closed until a gesture commits playback, independent
    // of processor state or message latency.
    this.muteGain.gain.value = 0;
    this.node.connect(this.muteGain).connect(this.context.destination);
    this.node.port.onmessage = ({ data }) => this.receive(data);
    this.node.onprocessorerror = () => {
      this.reportError(new Error('The Second Reality S3M processor stopped unexpectedly'));
    };

    const loaded = new Promise((resolve, reject) => {
      this.loaded = {
        resolve,
        reject,
      };
    });
    try {
      const message = {
        type: 'load',
        ...(gusPrepared ? { gusPrepared } : { music0: modules[0], music1: modules[1] }),
        program: this.program,
        pacing: this.pacing,
        looping: this.looping,
        generation: this.generation,
      };
      this.node.port.postMessage(message, gusPrepared ? secondRealityGusTransferables(gusPrepared) : modules);
    } catch (error) {
      this.loaded.reject(error);
    }
    const state = await loaded;
    if (signal.aborted || this.disposed) throw abortError();
    this.loaded = null;
    this.metadata = Object.freeze(state.metadata.map(Object.freeze));
    this.applyState(state);
    this.heldPosition = 0;
    this.isPaused = true;
    this.updateOutputGate();
    await this.setContextRunning(false);
    if (signal.aborted || this.disposed) throw abortError();
    return this;
  }

  cancelInitialization(error = abortError()) {
    const initialization = this.initialization;
    if (!initialization) return;
    clearTimeout(initialization.timeout);
    initialization.timeout = null;
    if (!initialization.controller.signal.aborted) {
      initialization.controller.abort(error);
    }
    if (this.loaded) {
      const loaded = this.loaded;
      this.loaded = null;
      loaded.reject(error);
    }
    this.cancelContextTransitions(error);
    initialization.reject(error);
  }

  receive(message) {
    if (message.type === 'error') {
      const error = new Error(message.message || 'S3M decoder error');
      if (this.loaded) {
        if (message.generation !== this.generation) return;
        this.loaded.reject(error);
      } else {
        if (message.requestId) {
          const request = this.requests.get(message.requestId);
          if (!request || request.generation !== message.generation) return;
        } else if (message.generation !== this.generation) {
          return;
        }
        this.reportError(error);
      }
      return;
    }

    if (message.type === 'loaded') {
      if (message.generation === this.generation) this.loaded?.resolve(message);
      return;
    }

    if (message.type === 'state') {
      const request = message.requestId ? this.requests.get(message.requestId) : null;
      if (message.requestId && (!request || request.generation !== message.generation)) return;
      const current = this.applyState(message);
      if (message.requestId) {
        this.settleRequest(message.requestId, current ? message : null, current ? null : abortError());
      }
    }
  }

  // Audible latency combines graph-to-host and host-to-device buffering;
  // browsers may expose only baseLatency.
  get outputLatency() {
    const context = this.context;
    if (!context) return 0;
    const baseLatency = Number.isFinite(context.baseLatency) && context.baseLatency > 0
      ? context.baseLatency : 0;
    const deviceLatency = Number.isFinite(context.outputLatency) && context.outputLatency > 0
      ? context.outputLatency : 0;
    return baseLatency + deviceLatency;
  }

  applyState(state) {
    if (state.generation !== this.generation) return false;
    this.applyRouteState(state);
    this.lastState = state;
    this.anchorPosition = Math.max(0, Number.isFinite(state.position) ? state.position : 0);
    const scheduledFrame = Number.isSafeInteger(state.scheduledStartFrame)
      ? state.scheduledStartFrame
      : (Number.isSafeInteger(state.armedStartFrame) ? state.armedStartFrame : null);
    this.anchorRenderContextTime = scheduledFrame === null
      ? (Number.isFinite(state.contextTime) ? state.contextTime : this.context.currentTime)
      : scheduledFrame / this.context.sampleRate;
    this.anchorContextTime = this.anchorRenderContextTime + this.outputLatency;
    this.anchorScheduled = scheduledFrame !== null;
    // Retain render-head branches until their queued audio reaches the device.
    const clockAnchor = Object.freeze({
      position: this.anchorPosition,
      contextTime: this.anchorRenderContextTime,
      scheduled: this.anchorScheduled,
    });
    if (this.isPaused || this.anchorScheduled) {
      this.clockAnchors = [clockAnchor];
    } else {
      this.clockAnchors ??= [];
      const previous = this.clockAnchors.at(-1);
      if (previous?.contextTime === clockAnchor.contextTime) {
        this.clockAnchors[this.clockAnchors.length - 1] = clockAnchor;
      } else if (!previous || previous.contextTime < clockAnchor.contextTime) {
        this.clockAnchors.push(clockAnchor);
      } else {
        this.clockAnchors = [clockAnchor];
      }
    }
    if (this.isPaused) this.heldPosition = this.anchorPosition;
    if (state.ended) {
      this.scheduleAudibleCompletion(state.generation);
    } else {
      this.cancelAudibleCompletion();
      this.completed = false;
    }
    this.dispatchEvent(new Event('tracker'));
    return true;
  }

  applyRouteState(state) {
    if (!Array.isArray(state.segments)) return false;
    this.duration = state.duration;
    this.openEnded = state.openEnded !== false;
    this.segments = Object.freeze(state.segments.map(Object.freeze));
    // Prefer the explicit restart frame. The segment fallback also handles a
    // one-shot partial prefix before the normal loop.
    const explicitLoopStart = Number.isSafeInteger(state.loopStartFrame)
      ? state.loopStartFrame / SECOND_REALITY_SAMPLE_RATE : null;
    const loaderLoopStart = explicitLoopStart === null
      && this.openEnded && this.looping === SECOND_REALITY_LOOPING.enabled
      ? this.segments.find((segment) => segment.id === 'intro')
      : null;
    if (this.openEnded && this.looping === SECOND_REALITY_LOOPING.enabled
        && explicitLoopStart === null && !loaderLoopStart
        && !(this.program === SECOND_REALITY_PROGRAMS.hidden
          && state.hiddenExitFrame == null)) {
      throw new Error('The looping Second Reality soundtrack has no intro restart segment');
    }
    this.loopStartTime = explicitLoopStart ?? loaderLoopStart?.startTime ?? null;
    if (Object.hasOwn(state, 'hiddenExitFrame')) {
      this.hiddenExitFrame = Number.isSafeInteger(state.hiddenExitFrame)
        ? state.hiddenExitFrame : null;
    }
    return true;
  }

  cancelAudibleCompletion() {
    if (this.completionTimer !== null) clearTimeout(this.completionTimer);
    this.completionTimer = null;
    this.pendingCompletionGeneration = null;
  }

  remainingAudibleSeconds() {
    const timestamp = this.readOutputTimestamp();
    const now = globalThis.performance?.now?.();
    const running = !this.context.state || this.context.state === 'running';
    const outputTime = timestamp === null
      ? this.context.currentTime - this.outputLatency
      : Math.min(this.context.currentTime, running && Number.isFinite(now)
        ? this.projectOutputContextTime(timestamp, now) : timestamp.contextTime);
    return this.anchorRenderContextTime - outputTime;
  }

  finishAudibleCompletion(generation) {
    if (generation !== this.generation
        || generation !== this.pendingCompletionGeneration
        || this.disposed || this.failed || !this.lastState?.ended) return false;
    const remainingSeconds = this.remainingAudibleSeconds();
    if (!this.isPaused && remainingSeconds > 0) {
      // Use the same device clock as visual playback. Reported buffering can
      // underestimate the actual tail, and a suspended device cannot advance.
      if (this.completionTimer !== null) clearTimeout(this.completionTimer);
      this.completionTimer = setTimeout(() => {
        this.completionTimer = null;
        this.finishAudibleCompletion(generation);
      }, Math.max(1, remainingSeconds * 1000));
      return false;
    }
    this.cancelAudibleCompletion();
    if (this.completed) return false;
    this.completed = true;
    this.heldPosition = this.duration || this.anchorPosition;
    this.anchorPosition = this.heldPosition;
    this.isPaused = true;
    this.updateOutputGate();
    // Keep the worklet running through the completion listener's reset;
    // reset()/pause() owns context suspension.
    this.dispatchEvent(new Event('complete'));
    return true;
  }

  scheduleAudibleCompletion(generation) {
    if (this.completed || this.pendingCompletionGeneration === generation) return;
    this.cancelAudibleCompletion();
    this.pendingCompletionGeneration = generation;
    // EOF is reported at the render head. Keep the gate open until the final
    // fade has crossed Web Audio and device buffers.
    const delayMilliseconds = this.isPaused ? 0 : Math.max(
      0,
      this.remainingAudibleSeconds() * 1000,
    );
    if (delayMilliseconds === 0) {
      this.finishAudibleCompletion(generation);
      return;
    }
    this.completionTimer = setTimeout(() => {
      this.completionTimer = null;
      this.finishAudibleCompletion(generation);
    }, delayMilliseconds);
  }

  settleRequest(requestId, value, error) {
    const request = this.requests.get(requestId);
    if (!request) return;
    clearTimeout(request.timeout);
    this.requests.delete(requestId);
    if (error) request.reject(error);
    else request.resolve(value);
  }

  cancelRequests(error = abortError()) {
    for (const [requestId] of this.requests) this.settleRequest(requestId, null, error);
    // Keep an in-progress initial index build alive for a title reset. Once
    // ready, cancellation only supersedes seeks and retains the reusable index.
    if (this.gusWorker?.prepared) this.gusWorker.cancel();
  }

  updateOutputGate() {
    if (this.muteGain) {
      this.muteGain.gain.value = !this.disposed && !this.failed
        && !this.isPaused && !this.isMuted && !this.visibilityBlocked
        ? SECOND_REALITY_OUTPUT_GAIN : 0;
    }
  }

  reportError(error) {
    if (this.failed) return;
    this.failed = error;
    this.cancelAudibleCompletion();
    this.controlVersion += 1;
    if (this.loaded) {
      const loaded = this.loaded;
      this.loaded = null;
      loaded.reject(error);
    }
    this.heldPosition = this.currentTime;
    this.isPaused = true;
    this.updateOutputGate();
    this.generation += 1;
    this.cancelRequests(error);
    this.cancelContextTransitions(error);
    this.gusWorker?.dispose();
    this.gusWorker = null;
    try {
      this.node?.port.postMessage({ type: 'dispose', generation: this.generation });
      this.node?.disconnect();
    } catch {
      // Processor failure may already have detached the port.
    }
    this.closeContext().catch((closeError) => console.error(closeError));
    this.dispatchEvent(new CustomEvent('error', { detail: error }));
  }

  closeContext() {
    if (this.contextClosing) return this.contextClosing;
    const context = this.context;
    const attempt = Promise.resolve().then(() => {
      // close() is terminal and must not queue behind a resume()/suspend()
      // promise that may never settle. Older callbacks recheck closed state.
      if (context && context.state !== 'closed') return context.close();
      return undefined;
    });
    const tracked = attempt.then(
      (value) => value,
      (error) => {
        // Surface failure and allow later retries.
        if (this.contextClosing === tracked) this.contextClosing = null;
        throw error;
      },
    );
    this.contextClosing = tracked;
    // Contain close failures while preserving transition order.
    this.contextChange = tracked.catch(() => {});
    return tracked;
  }

  waitForContextTransition(operation) {
    this.contextWaiters ??= new Set();
    return new Promise((resolve, reject) => {
      let active = true;
      const settle = (callback, value) => {
        if (!active) return;
        active = false;
        this.contextWaiters.delete(cancel);
        callback(value);
      };
      const cancel = (error) => settle(reject, error);
      this.contextWaiters.add(cancel);
      operation.then(
        (value) => settle(resolve, value),
        (error) => settle(reject, error),
      );
    });
  }

  cancelContextTransitions(error = abortError()) {
    for (const cancel of [...(this.contextWaiters ?? [])]) cancel(error);
  }

  interruptForTitleReset(error = abortError()) {
    // Title reset reuses the context but supersedes pending commands and waiters.
    // An active resume()/suspend() may still settle while the gate remains closed.
    const contextTransitionPending = (this.contextWaiters?.size ?? 0) > 0;
    this.cancelAudibleCompletion();
    this.controlVersion += 1;
    this.pendingPausePosition = null;
    this.isPaused = true;
    this.updateOutputGate();
    this.cancelRequests(error);
    this.cancelContextTransitions(error);
    this.contextChange = Promise.resolve();
    return contextTransitionPending;
  }

  setContextRunning(running) {
    const operation = this.contextChange
      .catch(() => {})
      .then(() => {
        if (!this.context || this.context.state === 'closed') return undefined;
        if (this.disposed || this.failed) return undefined;
        if (running && this.context.state !== 'running') return this.context.resume();
        if (!running && this.context.state === 'running') return this.context.suspend();
        return undefined;
      });
    this.contextChange = operation;
    return this.waitForContextTransition(operation);
  }

  control(action) {
    const version = this.controlVersion;
    const result = this.controls.then(async () => {
      if (this.failed) throw this.failed;
      if (this.disposed) throw new Error('Second Reality music has been disposed');
      if (version !== this.controlVersion) throw abortError();
      // Preparation may take seconds. Stop/pause can supersede a control that
      // has already entered this queue but has not reached the processor yet.
      await this.ready;
      if (this.failed) throw this.failed;
      if (this.disposed || version !== this.controlVersion) throw abortError();
      return action();
    });
    this.controls = result.catch(() => {});
    return result;
  }

  request(type, fields = {}) {
    if (!this.node?.port) throw new Error('Second Reality music transport is unavailable');
    const generation = ++this.generation;
    const requestId = this.nextRequestId++;
    const promise = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        if (!this.requests.has(requestId)) return;
        if (generation === this.generation) {
          this.reportError(new Error(`S3M ${type} command timed out`));
        } else {
          this.settleRequest(requestId, null, abortError());
        }
      }, COMMAND_TIMEOUT);
      this.requests.set(requestId, { generation, resolve, reject, timeout });
    });
    try {
      if (this.nativeGus
        && (type === 'seek' || type === 'select' || (type === 'pause' && Number.isFinite(fields.position)))) {
        if (!this.gusWorker?.prepared) throw new Error('The GUS seek worker is unavailable');
        const coordinate = this.gusCoordinate(type, fields);
        const playing = !this.isPaused;
        if (type === 'pause') this.node.port.postMessage({ type: 'hold', generation });
        this.gusWorker.seekFrames(coordinate.sourceFrame).then(prepared => {
          if (!this.requests.has(requestId) || generation !== this.generation || this.disposed || this.failed) return;
          this.node.port.postMessage({ type: 'installPrepared', operation: type, prepared, coordinate,
            playing, generation, requestId }, secondRealityGusTransferables(prepared));
        }).catch(error => {
          if (!this.requests.has(requestId)) return;
          if (error?.name === 'AbortError') this.settleRequest(requestId, null, error);
          else this.reportError(error);
        });
      } else {
        this.node.port.postMessage({ type, ...fields, generation, requestId });
      }
    } catch (error) {
      this.reportError(error);
    }
    return promise;
  }

  gusCoordinate(type, fields) {
    if (type === 'select') {
      const segment = this.segments.find(candidate => candidate.id === fields.segment);
      if (!segment) throw new Error(`Unknown Second Reality music segment: ${fields.segment}`);
      return { sourceFrame: segment.startFrame + secondRealityFrameAt(fields.localTime ?? 0, segment.durationFrames), phase: 0 };
    }
    return secondRealityOutputCoordinateAt(fields.position, this.context.sampleRate, this.segments.at(-1).endFrame);
  }

  positionAtRenderContextTime(contextTime) {
    if (!this.context || this.isPaused) return this.heldPosition;
    const fallbackAnchor = this.anchorContextTime - this.outputLatency;
    const fallback = {
      position: this.anchorPosition,
      contextTime: Number.isFinite(this.anchorRenderContextTime)
        ? this.anchorRenderContextTime : fallbackAnchor,
      scheduled: this.anchorScheduled,
    };
    const anchors = this.clockAnchors?.length ? this.clockAnchors : [fallback];
    let anchor = anchors[0];
    for (let index = 1; index < anchors.length; index += 1) {
      if (anchors[index].contextTime > contextTime) break;
      anchor = anchors[index];
    }
    const offset = contextTime - anchor.contextTime;
    const elapsed = anchor.scheduled ? Math.max(0, offset) : offset;
    const scale = Number.isFinite(this.soundtrackTimeScale) && this.soundtrackTimeScale > 0
      ? this.soundtrackTimeScale : 1;
    const position = Math.max(0, anchor.position + elapsed / scale);
    return this.openEnded
      ? Math.min(position, MAX_TRANSPORT_FRAMES / SECOND_REALITY_SAMPLE_RATE)
      : Math.min(position, this.duration);
  }

  positionAtOutputOffset(outputOffset) {
    if (!this.context || this.isPaused) return this.heldPosition;
    const contextTime = this.context.currentTime - this.outputLatency + outputOffset;
    if (outputOffset === 0) this.pruneClockAnchors(contextTime);
    return this.positionAtRenderContextTime(contextTime);
  }

  pruneClockAnchors(contextTime) {
    const anchors = this.clockAnchors;
    if (!Array.isArray(anchors) || anchors.length < 2) return;
    let latest = 0;
    while (latest + 1 < anchors.length
        && anchors[latest + 1].contextTime <= contextTime) latest += 1;
    if (latest > 0) this.clockAnchors = anchors.slice(latest);
  }

  readOutputTimestamp() {
    if (!this.context || typeof this.context.getOutputTimestamp !== 'function') return null;
    let timestamp;
    try {
      timestamp = this.context.getOutputTimestamp();
    } catch {
      return null;
    }
    const contextTime = Number(timestamp?.contextTime);
    const outputPerformanceTime = Number(timestamp?.performanceTime);
    if (!Number.isFinite(contextTime) || !Number.isFinite(outputPerformanceTime)
        || (contextTime === 0 && outputPerformanceTime === 0)) return null;
    return { contextTime, performanceTime: outputPerformanceTime };
  }

  projectOutputContextTime(timestamp, performanceTime) {
    const targetPerformanceTime = Number(performanceTime);
    if (!timestamp || !Number.isFinite(targetPerformanceTime)) return null;
    // Project the device clock to another performance-clock coordinate.
    const projected = timestamp.contextTime
      + (targetPerformanceTime - timestamp.performanceTime) / 1000;
    return Math.max(0, projected);
  }

  estimateOutputContextTimeAt(performanceTime) {
    return this.projectOutputContextTime(this.readOutputTimestamp(), performanceTime);
  }

  outputContextTimeAt(performanceTime) {
    const projected = this.estimateOutputContextTimeAt(performanceTime);
    return projected === null ? null : Math.min(this.context.currentTime, projected);
  }

  positionAtPerformanceTime(performanceTime) {
    if (!this.context || this.isPaused) return this.heldPosition;
    const outputContextTime = this.outputContextTimeAt(performanceTime);
    if (outputContextTime === null) return this.positionAtOutputOffset(0);
    this.pruneClockAnchors(outputContextTime);
    return this.positionAtRenderContextTime(outputContextTime);
  }

  positionAtPresentationTime(performanceTime) {
    if (!this.context || this.isPaused) return this.heldPosition;
    const timestamp = this.readOutputTimestamp();
    let outputContextTime = this.projectOutputContextTime(timestamp, performanceTime);
    if (outputContextTime !== null) {
      const now = globalThis.performance?.now?.();
      const running = !this.context.state || this.context.state === 'running';
      const audibleContextTime = running && Number.isFinite(now)
        ? this.projectOutputContextTime(timestamp, now) : timestamp.contextTime;
      this.pruneClockAnchors(Math.min(this.context.currentTime, audibleContextTime));

      // A stale device timestamp must not advance beyond audio the graph could
      // have rendered by the requested presentation time.
      const futureOffset = Number.isFinite(now)
        ? Math.max(0, (Number(performanceTime) - now) / 1000) : 0;
      outputContextTime = Math.min(
        outputContextTime,
        running ? this.context.currentTime + futureOffset : timestamp.contextTime,
      );
      return this.positionAtRenderContextTime(outputContextTime);
    }
    const now = globalThis.performance?.now?.();
    const running = !this.context.state || this.context.state === 'running';
    const outputOffset = Number.isFinite(now) && running
      ? Math.max(0, (Number(performanceTime) - now) / 1000) : 0;
    return this.positionAtOutputOffset(outputOffset);
  }

  get currentTime() {
    const now = globalThis.performance?.now?.();
    return Number.isFinite(now)
      ? this.positionAtPerformanceTime(now)
      : this.positionAtOutputOffset(0);
  }

  get renderTime() {
    return this.positionAtRenderContextTime(this.context?.currentTime ?? 0);
  }

  get paused() {
    return this.isPaused;
  }

  get muted() {
    return this.isMuted;
  }

  get error() {
    return this.failed;
  }

  get tracker() {
    const state = this.lastState ?? {};
    return {
      segment: state.segment ?? this.segmentAt(this.currentTime)?.id ?? 'intro',
      track: state.track ?? 'skaven',
      moduleIndex: state.moduleIndex ?? 0,
      order: state.order ?? 0,
      row: state.row ?? 0,
      segmentPosition: state.segmentPosition ?? 0,
      position: this.currentTime,
      ended: this.completed,
      loopCount: state.loopCount ?? 0,
      trackerLoopCount: state.trackerLoopCount ?? 0,
    };
  }

  segmentAt(time) {
    if (!this.segments.length) return null;
    const routeEndFrame = this.segments.at(-1).endFrame;
    const maximumFrame = this.openEnded ? MAX_TRANSPORT_FRAMES : routeEndFrame;
    const positionFrame = secondRealityFrameAt(time, maximumFrame);
    let layoutFrame = positionFrame;
    if (this.loopStartTime !== null && positionFrame >= routeEndFrame) {
      const loopStartFrame = secondRealityFrameAt(this.loopStartTime, routeEndFrame);
      const loopLengthFrames = routeEndFrame - loopStartFrame;
      layoutFrame = loopStartFrame + ((positionFrame - loopStartFrame) % loopLengthFrames);
    }
    return this.segments.find(
      (segment) => layoutFrame < segment.endFrame,
    ) ?? this.segments.at(-1);
  }

  async performPlay() {
    await this.ready;
    if (this.completed) return this.heldPosition;
    if (!this.isPaused) {
      await this.setContextRunning(true);
      this.updateOutputGate();
      return this.currentTime;
    }
    // Resume under the gesture, arm without advancing, open the gate, then
    // schedule PCM. This preserves the first render quanta across ack latency.
    const resumePromise = this.setContextRunning(true);
    try {
      const requestedStartFrame = Math.ceil(
        (this.context.currentTime + PLAY_ARM_LEAD_SECONDS) * this.context.sampleRate,
      );
      const [armed] = await Promise.all([
        this.request('arm', { startFrame: requestedStartFrame }),
        resumePromise,
      ]);
      if (this.context.state !== 'running') throw new Error('The audio context did not start');

      const armedStartFrame = Number.isSafeInteger(armed.armedStartFrame)
        ? armed.armedStartFrame
        : requestedStartFrame;
      this.heldPosition = armed.position;
      this.anchorPosition = armed.position;
      this.anchorRenderContextTime = armedStartFrame / this.context.sampleRate;
      this.anchorContextTime = this.anchorRenderContextTime + this.outputLatency;
      this.anchorScheduled = true;
      this.isPaused = false;
      this.updateOutputGate();

      const state = await this.request('play', { startFrame: armedStartFrame });
      return state.position;
    } catch (error) {
      this.isPaused = true;
      this.updateOutputGate();
      // Abort means reset/disposal already detached this transition; do not
      // queue suspend behind the superseded resume promise.
      if (error?.name !== 'AbortError') {
        await this.setContextRunning(false).catch(() => {});
      }
      throw error;
    }
  }

  play() {
    return this.control(() => this.performPlay());
  }

  interruptForPause() {
    const position = !this.isPaused || this.requests.size > 0
      ? this.renderTime : this.pendingPausePosition;
    this.pendingPausePosition = position;
    if (position !== null) this.heldPosition = position;
    this.cancelAudibleCompletion();
    this.controlVersion += 1;
    this.isPaused = true;
    this.updateOutputGate();
    this.cancelRequests();
    this.cancelContextTransitions();
    // Do not invalidate the initial load acknowledgement. Once loaded, stop
    // rendering immediately while the worker restores the exact pause frame.
    if (this.node && !this.loaded) {
      this.node.port.postMessage({ type: 'hold', generation: ++this.generation });
    }
    return position;
  }

  async performPause(position = null) {
    await this.ready;
    if (this.isPaused && position === null) {
      this.updateOutputGate();
      await this.setContextRunning(false);
      return this.heldPosition;
    }
    // Close the gate synchronously and rewind the worklet to that render-head
    // coordinate. This excludes command latency without replaying audio already
    // queued in base/device buffers; a lost ack leaves the gate fail-closed.
    this.heldPosition = position ?? this.renderTime;
    this.isPaused = true;
    this.updateOutputGate();
    try {
      const state = await this.request('pause', { position: this.heldPosition });
      this.heldPosition = state.position;
      this.pendingPausePosition = null;
      await this.setContextRunning(false);
      return state.position;
    } catch (error) {
      this.updateOutputGate();
      if (error?.name !== 'AbortError') {
        await this.setContextRunning(false).catch(() => {});
        throw error;
      }
      return this.heldPosition;
    }
  }

  pause() {
    const position = this.interruptForPause();
    return this.control(() => this.performPause(position));
  }

  async performVisibilityPause(position = null) {
    await this.ready;
    if (this.isPaused && position === null) {
      this.updateOutputGate();
      return this.heldPosition;
    }
    // Visibility has its own synchronous gate. Rewind to its render-head
    // coordinate but leave AudioContext running because suspend() may remain
    // pending and block a later gesture-driven resume or reset.
    this.heldPosition = position ?? this.renderTime;
    this.isPaused = true;
    this.updateOutputGate();
    try {
      const state = await this.request('pause', { position: this.heldPosition });
      this.heldPosition = state.position;
      this.pendingPausePosition = null;
      return state.position;
    } catch (error) {
      this.updateOutputGate();
      if (error?.name !== 'AbortError') throw error;
      return this.heldPosition;
    }
  }

  pauseForVisibility() {
    const position = this.interruptForPause();
    return this.control(() => this.performVisibilityPause(position));
  }

  toggle() {
    if (!this.isPaused) return this.pause();
    return this.control(() => (this.isPaused ? this.performPlay() : this.performPause()));
  }

  async performSeek(time) {
    await this.ready;
    this.cancelAudibleCompletion();
    const target = this.openEnded
      ? clampFinite(time, 0, MAX_TRANSPORT_FRAMES / SECOND_REALITY_SAMPLE_RATE)
      : clampFinite(time, 0, this.duration);
    try {
      const state = await this.request('seek', { position: target });
      return state?.position ?? null;
    } catch (error) {
      if (error?.name === 'AbortError') return null;
      throw error;
    }
  }

  seek(time) {
    this.cancelAudibleCompletion();
    return this.control(() => this.performSeek(time));
  }

  seekBy(offset) {
    this.cancelAudibleCompletion();
    return this.control(() => this.performSeek(this.currentTime + offset));
  }

  async performSelectSegment(segment, localTime = 0) {
    await this.ready;
    this.cancelAudibleCompletion();
    try {
      const state = await this.request('select', { segment, localTime });
      return state?.position ?? null;
    } catch (error) {
      if (error?.name === 'AbortError') return null;
      throw error;
    }
  }

  selectSegment(segment, localTime = 0) {
    this.cancelAudibleCompletion();
    return this.control(() => this.performSelectSegment(segment, localTime));
  }

  async performExitHidden() {
    await this.ready;
    this.cancelAudibleCompletion();
    if (this.program !== SECOND_REALITY_PROGRAMS.hidden) {
      throw new Error('Only START U can return from the hidden DDSTARS route');
    }
    try {
      const state = await this.request('exitHidden');
      return state ?? null;
    } catch (error) {
      if (error?.name === 'AbortError') return null;
      throw error;
    }
  }

  exitHidden() {
    this.cancelAudibleCompletion();
    return this.control(() => this.performExitHidden());
  }

  setMuted(muted) {
    this.isMuted = Boolean(muted);
    this.updateOutputGate();
    return this.isMuted;
  }

  toggleMute() {
    return this.setMuted(!this.isMuted);
  }

  // Visibility is a fail-closed gate independent of the user's mute preference;
  // it stays closed while an in-flight play command settles.
  setVisibilityBlocked(blocked) {
    this.visibilityBlocked = Boolean(blocked);
    this.updateOutputGate();
    return this.visibilityBlocked;
  }

  async performReset({ suspendContext = true } = {}) {
    await this.ready;
    this.cancelAudibleCompletion();
    this.isPaused = true;
    this.updateOutputGate();
    try {
      // Reset the worklet before suspension; the closed gate hides interim PCM.
      const state = await this.request('reset');
      this.heldPosition = 0;
      this.pendingPausePosition = null;
      this.completed = false;
      this.anchorPosition = 0;
      this.anchorRenderContextTime = this.context.currentTime;
      this.anchorContextTime = this.anchorRenderContextTime + this.outputLatency;
      this.anchorScheduled = false;
      if (suspendContext) await this.setContextRunning(false);
      return state.position;
    } catch (error) {
      if (suspendContext && error?.name !== 'AbortError') {
        await this.setContextRunning(false).catch(() => {});
      }
      throw error;
    }
  }

  reset() {
    this.cancelAudibleCompletion();
    return this.control(() => this.performReset());
  }

  resetForTitle() {
    // Reuse decoded modules and AudioContext. Detach obsolete context promises;
    // skip suspension only when an older transition was already pending.
    const contextTransitionPending = this.interruptForTitleReset();
    return this.control(() => this.performReset({
      suspendContext: !contextTransitionPending,
    }));
  }

  async dispose() {
    if (this.disposed) {
      await this.closeContext();
      return;
    }
    this.disposed = true;
    this.gusWorker?.dispose();
    this.gusWorker = null;
    this.cancelAudibleCompletion();
    this.controlVersion += 1;
    this.isPaused = true;
    this.updateOutputGate();
    const disposal = abortError();
    this.cancelInitialization(disposal);
    this.cancelRequests(disposal);
    this.cancelContextTransitions(disposal);
    // Observe initialization rejection without hiding it from existing callers.
    this.ready?.catch(() => {});
    if (this.node) {
      const generation = ++this.generation;
      try {
        this.node.port.postMessage({ type: 'dispose', generation });
        this.node.disconnect();
      } catch {
        // Processor failure may already have detached the port.
      }
      this.node = null;
    }
    await this.closeContext();
  }
}
