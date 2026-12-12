import { prepareNormal486GusPlan, exportGusSourcePlan } from './SecondRealityGusPlan.js';
import { loadCompiledNormal486GusPlan } from './SecondRealityGusCompiledPlan.js';
import { loadSecondRealityGusCheckpointIndex } from './SecondRealityGusCheckpointAsset.js';
import { SecondRealityGusProvider } from './SecondRealityGusProvider.js';
import { createSecondRealityGusReplayMetadata } from './SecondRealityGusReplayMetadata.js';
import { buildSecondRealityGusCheckpointIndex, yieldSecondRealityGusPreparation } from './SecondRealityGusCheckpoints.js';
import {
  SECOND_REALITY_GUS_WORKER_PROTOCOL as protocol, gusWorkerAbortError,
  gusWorkerMessageId, secondRealityGusTransferables,
} from './SecondRealityGusWorkerProtocol.js';

const assertActive = signal => { if (signal.aborted) throw gusWorkerAbortError(); };

export const secondRealityGusEagerPreparationBackend = Object.freeze({
  async prepare(pack, context) {
    context.onProgress({ phase: 'plan', fraction: 0 });
    await context.yieldControl(); assertActive(context.signal);
    const plan = await prepareNormal486GusPlan(pack);
    await context.yieldControl(); assertActive(context.signal);
    const replayMetadata = await createSecondRealityGusReplayMetadata(pack);
    await context.yieldControl(); assertActive(context.signal);
    context.onProgress({ phase: 'plan', fraction: 1 });
    const index = await buildSecondRealityGusCheckpointIndex(plan, { ...context, Provider: SecondRealityGusProvider });
    return { plan, index, replayMetadata };
  },
  metadata: session => ({ ...session.index.metadata, replayMetadata: session.replayMetadata }),
  assets: session => exportGusSourcePlan(session.plan),
  seek: (session, frame, context) => session.index.seek(frame, context),
  dispose: session => session?.index.dispose(),
});

/** Select the compatibility path before attempting any cached asset. A
 * missing decompression capability may use eager source generation; failed
 * authentication, decoding or network requests must never fall back.
 */
export const secondRealityGusPreparationBackend = Object.freeze({
  ...secondRealityGusEagerPreparationBackend,
  async prepare(pack, context) {
    if (typeof DecompressionStream !== 'function') {
      return secondRealityGusEagerPreparationBackend.prepare(pack, context);
    }
    context.onProgress({ phase: 'plan', fraction: 0 });
    await context.yieldControl(); assertActive(context.signal);
    const plan = await loadCompiledNormal486GusPlan(pack, { signal: context.signal });
    await context.yieldControl(); assertActive(context.signal);
    const replayMetadata = await createSecondRealityGusReplayMetadata(pack);
    await context.yieldControl(); assertActive(context.signal);
    context.onProgress({ phase: 'plan', fraction: 1 });
    const index = await loadSecondRealityGusCheckpointIndex(plan, { ...context, Provider: SecondRealityGusProvider });
    return { plan, index, replayMetadata };
  },
});

/** Each request owns a cancellation token; only the latest may publish state.
 * Backend injection keeps protocol tests separate from audio/model accuracy.
 */
export function createSecondRealityGusWorkerController({
  postMessage, backend = secondRealityGusPreparationBackend,
  yieldControl = yieldSecondRealityGusPreparation,
} = {}) {
  if (typeof postMessage !== 'function') throw new TypeError('A worker message sink is required');
  let generation = 0, lastRequestId = -1, active = null, session = null, disposed = false;
  const post = message => {
    // Transfer a detached copy; retained plans/checkpoints cannot be detached.
    const detached = structuredClone({ protocol, ...message });
    postMessage(detached, secondRealityGusTransferables(detached));
  };
  const isCurrent = token => !disposed && active === token && !token.controller.signal.aborted;
  const context = token => ({ signal: token.controller.signal, yieldControl,
    onProgress(progress) { if (isCurrent(token)) post({ type: 'progress', ...token.ids, progress }); } });
  function cancelActive() { active?.controller.abort(); active = null; }
  function release() { if (session) backend.dispose?.(session); session = null; }
  function fail(error, ids) {
    post({ type: error?.name === 'AbortError' ? 'cancelled' : 'error', ...ids,
      name: error?.name || 'Error', message: error instanceof Error ? error.message : String(error) });
  }
  return Object.freeze({
    async handle(message) {
      if (disposed) return;
      let ids;
      try {
        ids = { generation: gusWorkerMessageId(message?.generation, 'generation'),
          requestId: gusWorkerMessageId(message?.requestId, 'request ID') };
        if (message.protocol !== protocol) throw new Error('GUS worker protocol mismatch');
        if (!['prepare', 'seek', 'cancel', 'dispose'].includes(message.type)) throw new Error('Unknown GUS worker command');
        if (ids.generation < generation || ids.requestId <= lastRequestId) {
          fail(gusWorkerAbortError('Stale GUS worker request'), ids); return;
        }
        generation = ids.generation; lastRequestId = ids.requestId;
        cancelActive();
        if (message.type === 'dispose') { release(); disposed = true; return; }
        if (message.type === 'cancel') { if (message.discardPreparation === true) release(); return; }
      } catch (error) { if (ids) fail(error, ids); return; }
      const token = { ids, controller: new AbortController() };
      active = token;
      let prepared = null;
      try {
        if (message.type === 'prepare') {
          if (!(message.pack instanceof Uint8Array) && !(message.pack instanceof ArrayBuffer)) throw new TypeError('Expected REALITY.FC bytes');
          release();
          prepared = await backend.prepare(message.pack, context(token));
          if (!isCurrent(token)) { backend.dispose?.(prepared); return; }
          const metadata = backend.metadata(prepared);
          const initial = await backend.seek(prepared, 0, context(token));
          if (!isCurrent(token)) { backend.dispose?.(prepared); return; }
          if (initial.planId !== metadata.planId || initial.frame !== 0) throw new Error('Initial GUS checkpoint identity mismatch');
          const assets = backend.assets(prepared);
          session = prepared; prepared = null;
          post({ type: 'prepared', ...ids, result: { ...metadata, assets, frame: 0, state: initial.state } });
        } else {
          if (!session) throw new Error('GUS preparation has not completed');
          const metadata = backend.metadata(session);
          if (message.planId !== metadata.planId) throw new Error('GUS seek plan identity mismatch');
          if (!Number.isSafeInteger(message.frame) || message.frame < 0 || message.frame > metadata.durationFrames) throw new RangeError('Invalid canonical GUS seek frame');
          const result = await backend.seek(session, message.frame, context(token));
          if (!isCurrent(token)) return;
          if (result.planId !== metadata.planId || result.frame !== message.frame
            || !Number.isSafeInteger(result.catchUpFrames) || result.catchUpFrames < 0 || result.catchUpFrames >= 44100) {
            throw new Error('GUS prepared seek identity or catch-up bound mismatch');
          }
          post({ type: 'sought', ...ids, result });
        }
      } catch (error) {
        if (prepared) backend.dispose?.(prepared);
        if (isCurrent(token)) fail(error, ids);
      } finally { if (active === token) active = null; }
    },
    dispose() { if (!disposed) { cancelActive(); release(); disposed = true; } },
  });
}

if (typeof WorkerGlobalScope !== 'undefined' && globalThis instanceof WorkerGlobalScope) {
  const controller = createSecondRealityGusWorkerController({ postMessage: (message, transfer) => globalThis.postMessage(message, transfer) });
  globalThis.addEventListener('message', event => { void controller.handle(event.data); });
}
