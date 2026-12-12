import { gusWorkerAbortError } from './SecondRealityGusWorkerProtocol.js';

export const SECOND_REALITY_GUS_CHECKPOINT_FRAMES = 44100;
const SCRATCH_FRAMES = 8192;
export const yieldSecondRealityGusPreparation = () => new Promise(resolve => setTimeout(resolve, 0));

function cancelled(signal) {
  if (signal?.aborted) throw gusWorkerAbortError('GUS checkpoint preparation was cancelled');
}

function validateProvider(provider, frame) {
  if (provider.positionFrames !== frame) throw new Error('GUS provider/checkpoint position mismatch');
}

/** Build the complete canonical one-second index once. Provider snapshots are
 * opaque: their consumed look-ahead frontier is never reconstructed or rewound.
 * Provider is supplied by the worker adapter, keeping protocol tests independent.
 */
export async function buildSecondRealityGusCheckpointIndex(plan, {
  Provider, signal, onProgress = () => {}, yieldControl = yieldSecondRealityGusPreparation,
} = {}) {
  if (typeof Provider !== 'function' || typeof yieldControl !== 'function' || typeof onProgress !== 'function') {
    throw new TypeError('A GUS provider and preparation callbacks are required');
  }
  if (!plan || typeof plan.id !== 'string' || !Number.isSafeInteger(plan.durationFrames) || plan.durationFrames < 0) {
    throw new TypeError('A complete authenticated GUS plan is required');
  }
  cancelled(signal);
  const provider = new Provider(plan);
  await provider.prepare();
  cancelled(signal);
  validateProvider(provider, 0);
  let retainedPlan = plan, disposed = false;
  const checkpoints = [{ frame: 0, state: provider.saveState() }];
  const scratch = new Float64Array(SCRATCH_FRAMES * 2);
  const durationFrames = plan.durationFrames;
  const progress = () => onProgress({ phase: 'checkpoints', frame: provider.positionFrames,
    totalFrames: durationFrames, checkpoints: checkpoints.length,
    fraction: durationFrames ? provider.positionFrames / durationFrames : 1 });
  progress();
  await yieldControl();
  while (provider.positionFrames < durationFrames) {
    cancelled(signal);
    const next = Math.min(durationFrames, checkpoints.at(-1).frame + SECOND_REALITY_GUS_CHECKPOINT_FRAMES);
    while (provider.positionFrames < next) {
      cancelled(signal);
      const before = provider.positionFrames, count = Math.min(SCRATCH_FRAMES, next - before);
      if (provider.renderFrames(count, scratch) !== count) throw new Error('Incomplete GUS checkpoint rendering');
      validateProvider(provider, before + count);
    }
    checkpoints.push({ frame: next, state: provider.saveState() });
    progress();
    await yieldControl();
  }
  cancelled(signal);
  const metadata = Object.freeze({ planId: plan.id, durationFrames,
    checkpointIntervalFrames: SECOND_REALITY_GUS_CHECKPOINT_FRAMES, checkpointCount: checkpoints.length });
  return Object.freeze({
    metadata,
    async seek(frame, { signal: seekSignal, yieldControl: seekYield = yieldControl, onProgress: seekProgress = () => {} } = {}) {
      if (disposed) throw new Error('GUS checkpoint index is disposed');
      if (!Number.isSafeInteger(frame) || frame < 0 || frame > durationFrames) throw new RangeError('Invalid canonical GUS seek frame');
      cancelled(seekSignal);
      let low = 0, high = checkpoints.length;
      while (low + 1 < high) {
        const middle = (low + high) >>> 1;
        if (checkpoints[middle].frame <= frame) low = middle;
        else high = middle;
      }
      const checkpoint = checkpoints[low], catchUpFrames = frame - checkpoint.frame;
      if (catchUpFrames < 0 || catchUpFrames >= SECOND_REALITY_GUS_CHECKPOINT_FRAMES) throw new Error('GUS seek catch-up bound violated');
      // Every request owns its provider. Superseded async seeks cannot change a
      // newer provider while a cancellation message is waiting to be handled.
      const seeker = new Provider(retainedPlan);
      seeker.restoreState(checkpoint.state);
      validateProvider(seeker, checkpoint.frame);
      const discard = new Float64Array(SCRATCH_FRAMES * 2);
      while (seeker.positionFrames < frame) {
        if (disposed) throw gusWorkerAbortError('GUS checkpoint index was disposed');
        cancelled(seekSignal);
        const before = seeker.positionFrames, count = Math.min(SCRATCH_FRAMES, frame - before);
        if (seeker.renderFrames(count, discard) !== count) throw new Error('Incomplete GUS seek rendering');
        validateProvider(seeker, before + count);
        seekProgress({ phase: 'seek', frame: seeker.positionFrames, targetFrame: frame,
          checkpointFrame: checkpoint.frame, catchUpFrames });
        if (seeker.positionFrames < frame) await seekYield();
      }
      if (disposed) throw gusWorkerAbortError('GUS checkpoint index was disposed');
      cancelled(seekSignal);
      return { planId: metadata.planId, frame, checkpointFrame: checkpoint.frame,
        catchUpFrames, state: seeker.saveState() };
    },
    dispose() { disposed = true; retainedPlan = null; checkpoints.length = 0; },
  });
}
