import {
  SECOND_REALITY_GUS_WORKER_PROTOCOL as protocol,
  gusWorkerAbortError, gusWorkerMessageId,
} from './SecondRealityGusWorkerProtocol.js';

const WORKER_URL = new URL('./SecondRealityGusWorker.js', import.meta.url);

/** Main-thread preparation client. It never renders PCM or seeks an engine.
 * Returned assets/checkpoints are transferable DTOs for later worklet install.
 */
export class SecondRealityGusWorkerClient extends EventTarget {
  #worker;
  #generation = 0;
  #nextRequestId = 1;
  #pending = null;
  #disposed = false;
  #ready = null;
  #receive;
  #failure;

  constructor({ workerFactory = () => new Worker(WORKER_URL, { type: 'module', name: 'second-reality-gus-prepare' }), onProgress, onError } = {}) {
    super();
    if (typeof workerFactory !== 'function') throw new TypeError('A worker factory is required');
    if (onProgress !== undefined && typeof onProgress !== 'function') throw new TypeError('Progress listener must be a function');
    if (onError !== undefined && typeof onError !== 'function') throw new TypeError('Error listener must be a function');
    this.#worker = workerFactory();
    if (!this.#worker?.postMessage || !this.#worker?.addEventListener || !this.#worker?.terminate) {
      throw new TypeError('A dedicated Worker-compatible endpoint is required');
    }
    this.#receive = event => this.#handle(event.data);
    this.#failure = event => this.#fail(new Error(event.message || 'The GUS preparation worker failed'));
    this.#worker.addEventListener('message', this.#receive);
    this.#worker.addEventListener('error', this.#failure);
    this.#worker.addEventListener('messageerror', this.#failure);
    if (onProgress) this.addEventListener('progress', event => onProgress(event.detail));
    if (onError) this.addEventListener('error', event => onError(event.detail.error));
  }

  get generation() { return this.#generation; }
  get prepared() { return this.#ready !== null; }
  get planId() { return this.#ready?.planId ?? null; }

  prepare(pack, options = {}) {
    if (!(pack instanceof Uint8Array) && !(pack instanceof ArrayBuffer)) return Promise.reject(new TypeError('Expected REALITY.FC bytes'));
    const bytes = new Uint8Array(pack).slice();
    return this.#request('prepare', { pack: bytes }, options, [bytes.buffer]);
  }

  seekFrames(frame, options = {}) {
    if (!this.#ready) return Promise.reject(new Error('GUS preparation has not completed'));
    if (!Number.isSafeInteger(frame) || frame < 0 || frame > this.#ready.durationFrames) {
      return Promise.reject(new RangeError('Invalid canonical GUS seek frame'));
    }
    return this.#request('seek', { frame, planId: this.#ready.planId }, options);
  }

  #rejectPending(error) {
    const request = this.#pending;
    if (!request) return;
    this.#pending = null;
    request.signal?.removeEventListener('abort', request.abort);
    request.reject(error);
  }

  #request(type, fields, options, transfer = []) {
    if (this.#disposed) return Promise.reject(new Error('GUS preparation client is disposed'));
    if (!options || typeof options !== 'object' || Array.isArray(options)
      || Object.keys(options).some(key => !['generation', 'signal'].includes(key))) {
      return Promise.reject(new TypeError('Invalid GUS preparation request options'));
    }
    const { signal } = options;
    if (signal && (typeof signal.addEventListener !== 'function' || typeof signal.aborted !== 'boolean')) {
      return Promise.reject(new TypeError('Expected an AbortSignal'));
    }
    if (signal?.aborted) return Promise.reject(gusWorkerAbortError('GUS preparation request was cancelled'));
    let generation;
    try {
      generation = gusWorkerMessageId(options.generation ?? this.#generation + 1, 'generation');
      if (generation < this.#generation) throw new RangeError('GUS request generation is stale');
      gusWorkerMessageId(this.#nextRequestId, 'request ID');
    } catch (error) { return Promise.reject(error); }
    this.#generation = generation;
    this.#rejectPending(gusWorkerAbortError());
    if (type === 'prepare') this.#ready = null;
    const requestId = this.#nextRequestId++;
    return new Promise((resolve, reject) => {
      const request = { type, fields, requestId, generation, resolve, reject, signal, abort: null };
      request.abort = () => { if (this.#pending === request) this.cancel(); };
      this.#pending = request;
      signal?.addEventListener('abort', request.abort, { once: true });
      try { this.#worker.postMessage({ protocol, type, generation, requestId, ...fields }, transfer); }
      catch (error) { this.#rejectPending(error); }
    });
  }

  #handle(message) {
    const request = this.#pending;
    if (this.#disposed || !request || message?.generation !== this.#generation
      || message.requestId !== request.requestId) return;
    if (message.protocol !== protocol) { this.#fail(new Error('GUS worker protocol mismatch')); return; }
    if (message.type === 'progress') {
      this.dispatchEvent(new CustomEvent('progress', { detail: {
        ...message.progress, generation: message.generation, requestId: message.requestId,
      } }));
      return;
    }
    if (message.type === 'error' || message.type === 'cancelled') {
      const error = message.type === 'cancelled' ? gusWorkerAbortError(message.message)
        : Object.assign(new Error(message.message || 'GUS preparation failed'), { name: message.name || 'Error' });
      this.#rejectPending(error);
      return;
    }
    const expected = request.type === 'prepare' ? 'prepared' : 'sought';
    if (message.type !== expected || !message.result || typeof message.result !== 'object') {
      this.#fail(new Error('Unexpected GUS worker response')); return;
    }
    const result = message.result;
    if (request.type === 'prepare') {
      if (typeof result.planId !== 'string' || !Number.isSafeInteger(result.durationFrames) || result.durationFrames < 0) {
        this.#fail(new Error('Invalid prepared GUS plan metadata')); return;
      }
      this.#ready = { planId: result.planId, durationFrames: result.durationFrames };
    } else if (result.frame !== request.fields.frame || result.planId !== this.#ready?.planId) {
      this.#fail(new Error('GUS seek response identity mismatch')); return;
    }
    this.#pending = null;
    request.signal?.removeEventListener('abort', request.abort);
    request.resolve({ ...result, generation: message.generation, requestId: message.requestId });
  }

  cancel() {
    if (this.#disposed) return;
    const discardPreparation = this.#pending?.type === 'prepare';
    this.#generation = gusWorkerMessageId(this.#generation + 1, 'generation');
    this.#rejectPending(gusWorkerAbortError('GUS preparation request was cancelled'));
    try {
      this.#worker.postMessage({ protocol, type: 'cancel', generation: this.#generation,
        requestId: this.#nextRequestId++, discardPreparation });
    } catch (error) { this.#fail(error); }
  }

  #fail(error) {
    if (this.#disposed) return;
    this.#rejectPending(error);
    this.dispose();
    // Fatal endpoint failures must be visible even when no request is pending.
    // Disposal happens first, so reentrant callbacks and repeated errors cannot
    // notify twice. Intentional cancel/dispose never enter this path.
    this.dispatchEvent(new CustomEvent('error', { detail: Object.freeze({ error, generation: this.#generation }) }));
  }

  dispose() {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#ready = null;
    this.#rejectPending(gusWorkerAbortError('GUS preparation client was disposed'));
    try { this.#worker.postMessage({ protocol, type: 'dispose', generation: this.#generation + 1, requestId: this.#nextRequestId++ }); }
    catch { /* Termination below still releases a broken endpoint. */ }
    this.#worker.removeEventListener('message', this.#receive);
    this.#worker.removeEventListener('error', this.#failure);
    this.#worker.removeEventListener('messageerror', this.#failure);
    this.#worker.terminate();
  }
}
