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
  return indexFromCheckpoints(plan, checkpoints, { Provider, yieldControl });
}

/** Restore a separately authenticated, complete source-generated index. The
 * digest is checked by the asset loader before this structural validation.
 * Validate the envelope/shape without constructing 988 synths or copying RAM.
 * Full provider validation remains mandatory on each actual seek.
 */
export async function restoreSecondRealityGusCheckpointIndex(plan, record, {
  Provider, signal, onProgress = () => {}, yieldControl = yieldSecondRealityGusPreparation,
} = {}) {
  if (typeof Provider !== 'function' || typeof yieldControl !== 'function' || typeof onProgress !== 'function') {
    throw new TypeError('A GUS provider and preparation callbacks are required');
  }
  cancelled(signal);
  const duration = plan.durationFrames, expected = Math.ceil(duration / SECOND_REALITY_GUS_CHECKPOINT_FRAMES) + 1;
  if (!record || record.schema !== 1 || record.planId !== plan.id || record.durationFrames !== duration
    || record.checkpointIntervalFrames !== SECOND_REALITY_GUS_CHECKPOINT_FRAMES
    || !Array.isArray(record.checkpoints) || record.checkpoints.length !== expected) {
    throw new Error('GUS checkpoint asset identity or coverage mismatch');
  }
  const checkpoints = structuredClone(record.checkpoints);
  for (let i = 0; i < checkpoints.length; i++) {
    cancelled(signal);
    const checkpoint = checkpoints[i], frame = Math.min(duration, i * SECOND_REALITY_GUS_CHECKPOINT_FRAMES);
    if (checkpoint?.frame !== frame || checkpoint.state?.positionFrames !== frame
      || checkpoint.state.planId !== plan.id || !checkpoint.state.left || !checkpoint.state.right
      || checkpoint.state.version !== 1 || checkpoint.state.core?.ram !== null
      || !Array.isArray(checkpoint.state.core.voices) || checkpoint.state.core.voices.length !== 32
      || !checkpoint.state.core.voices.every(voice => voice && typeof voice === 'object')
      || !['eventCursor', 'ramVersion', 'nextServiceTime', 'audibleVoiceFrames', 'aggregateUploadsApplied']
        .every(key => Number.isSafeInteger(checkpoint.state[key]) && checkpoint.state[key] >= 0)
      || ![checkpoint.state.left, checkpoint.state.right].every(pair => pair &&
        ['time', 'left', 'right', 'ordinal', 'activeVoices'].every(key => Number.isSafeInteger(pair[key])))) {
      throw new Error('Invalid GUS checkpoint asset frontier');
    }
    if (i % 32 === 0 || i === checkpoints.length - 1) {
      onProgress({ phase: 'checkpoints', frame, totalFrames: duration, checkpoints: i + 1,
        fraction: (i + 1) / checkpoints.length });
      await yieldControl();
    }
  }
  cancelled(signal);
  return indexFromCheckpoints(plan, checkpoints, { Provider, yieldControl });
}

function indexFromCheckpoints(plan, checkpoints, { Provider, yieldControl }) {
  const durationFrames = plan.durationFrames;
  let retainedPlan = plan, disposed = false;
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
