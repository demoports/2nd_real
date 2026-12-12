import { readGusAsset, decodeGusAsset } from './SecondRealityGusAsset.js';
import { COMPILED_NORMAL_486_GUS_PLAN as manifest } from './SecondRealityGusCompiledPlanManifest.js';
import { decodeGusPlanCommands } from './SecondRealityGusPlanCodec.js';
import { importGusSourcePlan } from './SecondRealityGusPlan.js';
import { stmikGusSha256 } from './StmikGusTimingProfileCodec.js';
import { GF1_RAM_BYTES } from './GravisUltrasound.js';
import { SECOND_REALITY_PACK_BYTES, SECOND_REALITY_PACK_SHA256, extractSecondRealityPack,
  prepareSecondRealityModule } from './SecondRealitySoundtrack.js';
import { prepareStmikGusSamples } from './StmikGusSamples.js';

// Independent canonical-source pin. An edited artifact/manifest cannot silently
// substitute a self-consistent but different source program.
export const COMPILED_GUS_CANONICAL_PLAN_ID = '7507758dae1603520b8fd527910b3d22744c854f1da2c5c4620841aa9d651209';
export const COMPILED_GUS_PLAN_URL = new URL('../../data/audio/normal486-gus-plan.bin.gz', import.meta.url);

function validateOptions(options) {
  if (!options || typeof options !== 'object' || Array.isArray(options)
    || Object.keys(options).some(key => !['signal', 'url'].includes(key))) {
    throw new TypeError('Invalid compiled GUS load options');
  }
  options.signal?.throwIfAborted();
  if (manifest.version !== 1 || manifest.format !== 'GUSPLAN1'
    || manifest.planId !== COMPILED_GUS_CANONICAL_PLAN_ID
    || manifest.packSha256 !== SECOND_REALITY_PACK_SHA256
    || manifest.commands !== 925149 || manifest.events !== 925152) {
    throw new Error('Unsupported compiled GUS manifest');
  }
  return options;
}

async function authenticateScore(pack, signal) {
  if (!(pack instanceof Uint8Array) && !(pack instanceof ArrayBuffer)) throw new TypeError('Expected REALITY.FC bytes');
  const bytes = new Uint8Array(pack).slice();
  signal?.throwIfAborted();
  if (bytes.length !== SECOND_REALITY_PACK_BYTES || await stmikGusSha256(bytes) !== SECOND_REALITY_PACK_SHA256) {
    throw new Error('Compiled GUS requires the authenticated release score');
  }
  signal?.throwIfAborted();
  return bytes;
}

function reconstructRAM(score, signal) {
  const samples = extractSecondRealityPack(score).map(prepareSecondRealityModule).map(prepareStmikGusSamples);
  const versions = [{ bytes: new Uint8Array(GF1_RAM_BYTES), known: new Uint8Array(GF1_RAM_BYTES) }];
  for (const moduleIndex of [0, 1, 0]) {
    signal?.throwIfAborted();
    const previous = versions.at(-1);
    const version = { bytes: previous.bytes.slice(), known: previous.known.slice() };
    for (const upload of samples[moduleIndex].uploads) {
      version.bytes.set(upload.bytes, upload.address);
      version.known.set(upload.knownMask, upload.address);
    }
    versions.push(version);
  }
  return versions;
}

async function assemble(bytes, score, signal) {
  signal?.throwIfAborted();
  const record = decodeGusPlanCommands(bytes);
  if (record.id !== COMPILED_GUS_CANONICAL_PLAN_ID || record.times.length !== manifest.events) {
    throw new Error('Compiled GUS source identity mismatch');
  }
  record.ramVersions = reconstructRAM(score, signal);
  const plan = await importGusSourcePlan(record, COMPILED_GUS_CANONICAL_PLAN_ID);
  signal?.throwIfAborted();
  return plan;
}

/** Reproducible source-plan startup cache, with no stored RAM or PCM. Missing
 * or corrupt assets fail; the slow source generator remains a verification
 * path, never a silent fallback during playback.
 */
export async function loadCompiledNormal486GusPlan(pack, options = {}) {
  const { signal, url = COMPILED_GUS_PLAN_URL } = validateOptions(options);
  const score = await authenticateScore(pack, signal);
  const bytes = await readGusAsset(url, { signal, decodedBytes: manifest.decodedBytes, sha256: manifest.sha256 });
  return assemble(bytes, score, signal);
}

/** Explicit byte input for offline loaders/tests. Accept gzip or an exact raw
 * payload; authenticate both score and artifact before reconstructing the plan.
 */
export async function decodeCompiledNormal486GusPlan(input, pack, options = {}) {
  const { signal } = validateOptions(options);
  if (!(input instanceof Uint8Array) && !(input instanceof ArrayBuffer)) throw new TypeError('Expected compiled GUS bytes');
  const owned = new Uint8Array(input).slice();
  const score = await authenticateScore(pack, signal);
  const bytes = await decodeGusAsset(owned, { signal, decodedBytes: manifest.decodedBytes, sha256: manifest.sha256 });
  return assemble(bytes, score, signal);
}
