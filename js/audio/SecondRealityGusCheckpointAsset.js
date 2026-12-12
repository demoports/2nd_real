import { readGusAsset } from './SecondRealityGusAsset.js';
import { SECOND_REALITY_GUS_CHECKPOINT_ASSET as profile } from './SecondRealityGusCheckpointAssetProfile.js';
import { SecondRealityGusProvider } from './SecondRealityGusProvider.js';
import { restoreSecondRealityGusCheckpointIndex, yieldSecondRealityGusPreparation } from './SecondRealityGusCheckpoints.js';

const ASSET_URL = new URL('../../data/audio/normal-486-gus-checkpoints.json.gz', import.meta.url);

/** Load only the independently pinned source-generated complete index. There
 * is no integrity-error fallback and no synthesis or RAM-copy loop on load.
 * Each requested seek still performs full provider-state validation.
 */
export async function loadSecondRealityGusCheckpointIndex(plan, {
  Provider = SecondRealityGusProvider, signal, onProgress = () => {},
  yieldControl = yieldSecondRealityGusPreparation, url = ASSET_URL,
} = {}) {
  if (plan?.id !== profile.planId || plan.durationFrames !== profile.durationFrames) {
    throw new Error('GUS checkpoint asset requires the pinned source plan');
  }
  const data = await readGusAsset(url, { signal, decodedBytes: profile.decodedBytes, sha256: profile.sha256 });
  const record = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data));
  if (record.schema !== profile.schema || record.checkpoints?.length !== profile.checkpointCount) {
    throw new Error('GUS checkpoint asset schema or count mismatch');
  }
  return restoreSecondRealityGusCheckpointIndex(plan, record, { Provider, signal, onProgress, yieldControl });
}
