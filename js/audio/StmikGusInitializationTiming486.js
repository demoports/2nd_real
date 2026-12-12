// Source-counted initialization with explicit first-write/slice calibration.
// This does not establish physical-card timing or infer unobserved entry times.
import { stmikGusInitializationTiming } from './StmikGusInitializationTiming.js';
import { STMIK_GUS_INIT_TIMING_PROVENANCE } from './StmikGusInitializationTimingMicrocode.js';
import { STMIK_GUS_INIT_486_PROFILE, STMIK_GUS_INIT_486_PACKED } from './StmikGusInitializationTiming486Profile.js';
import { stmikGusSha256, stmikGusSliceCount } from './StmikGusTimingProfileCodec.js';
import {
  stmikGusProbeWrites, stmikGusHardwareInitializeWrites, stmikGusClearVoiceWrites,
  stmikGusPanWrites, stmikGusColdLogicalClearWrites, stmikGusResetWrites,
} from './StmikGusInitialization.js';

// Normal loader source call order, independently checked against the command
// program. This contains routine identities, not observed command values.
const ROUTINES = Object.freeze(['probe', 'probe', 'initialize', 'clearVoices',
  'coldLogicalClear', 'clearVoices', 'pan', 'pan', 'initialize', 'clearVoices',
  'pan', 'pan', 'clearVoices', 'clearVoices', 'pan', 'clearVoices',
  'clearVoices', 'pan', 'clearVoices', 'clearVoices', 'reset']);

export async function decodeStmikGusInitializationTimingProfile(encoded, metadata) {
  if (metadata?.schemaVersion !== 1 || metadata.profileId !== 'normal486-stmik-initialization-v1'
    || metadata.program !== 'normal' || metadata.pacing !== '486dx33' || metadata.looping !== false
    || metadata.cpuCyclesPerMs !== 12019 || metadata.records !== 21 || metadata.writes !== 859
    || metadata.slices !== 71 || metadata.anchorKind !== 'first-data-write') {
    throw new RangeError('Unsupported GUS initialization timing profile');
  }
  for (const key of ['sourceSegmentSha256', 'historicalTraversalSha256', 'historicalTableSha256', 'driverTableSha256']) {
    if (metadata[key] !== STMIK_GUS_INIT_TIMING_PROVENANCE[key]) throw new Error('Initialization source/profile fingerprint mismatch');
  }
  if (typeof encoded !== 'string') throw new TypeError('Expected encoded initialization profile');
  const bytes = new TextEncoder().encode(encoded);
  if (bytes.length !== metadata.packedBytes || await stmikGusSha256(bytes) !== metadata.packedSha256) {
    throw new Error('GUS initialization profile SHA-256 mismatch');
  }
  const records = JSON.parse(encoded);
  if (!Array.isArray(records) || records.length !== 21) throw new RangeError('Invalid initialization record count');
  let previousLastWrite = 0, totalSlices = 0, totalWrites = 0;
  for (const [index, record] of records.entries()) {
    if (!record || Object.keys(record).sort().join(',') !== 'firstWriteCpuCycle,routine,sliceInstructionOffsets'
      || record.routine !== ROUTINES[index] || !Number.isSafeInteger(record.firstWriteCpuCycle)
      || record.firstWriteCpuCycle <= previousLastWrite || !Array.isArray(record.sliceInstructionOffsets)) {
      throw new RangeError('Invalid initialization timing record');
    }
    const source = stmikGusInitializationTiming(record.routine), last = source.commands.at(-1);
    let previous = -1;
    for (const offset of record.sliceInstructionOffsets) {
      if (!Number.isSafeInteger(offset) || offset < 0 || offset < previous || offset >= last.instructionOffset) {
        throw new RangeError('Invalid initialization CPU slice offset');
      }
      previous = offset;
    }
    const lastWrite = record.firstWriteCpuCycle + last.firstWriteRelativeCycles + record.sliceInstructionOffsets.length;
    if (!Number.isSafeInteger(lastWrite)) throw new RangeError('Unsafe initialization write cycle');
    previousLastWrite = lastWrite;
    totalSlices += record.sliceInstructionOffsets.length;
    totalWrites += source.commands.length;
    Object.freeze(record.sliceInstructionOffsets); Object.freeze(record);
  }
  if (totalSlices !== 71 || totalWrites !== 859) throw new RangeError('Incomplete initialization timing coverage');
  return Object.freeze(records);
}

let authenticatedProfile;
function loadProfile() {
  if (!authenticatedProfile) {
    authenticatedProfile = decodeStmikGusInitializationTimingProfile(STMIK_GUS_INIT_486_PACKED, STMIK_GUS_INIT_486_PROFILE)
      .catch(error => { authenticatedProfile = undefined; throw error; });
  }
  return authenticatedProfile;
}

function generatedValues(routine, selectedVoice) {
  switch (routine) {
    case 'probe': return stmikGusProbeWrites();
    case 'initialize': return stmikGusHardwareInitializeWrites(selectedVoice);
    case 'clearVoices': return stmikGusClearVoiceWrites();
    case 'pan': return stmikGusPanWrites(true);
    case 'coldLogicalClear': return stmikGusColdLogicalClearWrites();
    case 'reset': return stmikGusResetWrites(selectedVoice);
    default: throw new RangeError('Unsupported initialization routine');
  }
}

/** Authenticate once, then attach timing synchronously to initialization groups.
 * Other recognized program groups are returned unchanged. Rejected calls do
 * not advance the cursor; finish() requires all21 groups and859 writes.
 */
export async function createNormal486StmikInitializationTiming(pack, options = {}) {
  if (!(pack instanceof Uint8Array) && !(pack instanceof ArrayBuffer)) throw new TypeError('Expected REALITY.FC bytes');
  if (!options || typeof options !== 'object' || Array.isArray(options)
    || Object.keys(options).some(key => !['program', 'pacing', 'looping'].includes(key))) throw new TypeError('Invalid initialization timing options');
  if ((options.program ?? 'normal') !== 'normal' || (options.pacing ?? '486dx33') !== '486dx33'
    || (options.looping ?? false) !== false) throw new RangeError('Initialization timing requires normal486 nonloop scope');
  const bytes = new Uint8Array(pack).slice();
  if (await stmikGusSha256(bytes) !== STMIK_GUS_INIT_486_PROFILE.scorePackSha256) throw new Error('REALITY.FC initialization-profile SHA-256 mismatch');
  const records = await loadProfile();
  let position = 0, writes = 0, selectedVoice = 0;
  return Object.freeze({
    apply(group) {
      if (!group || !Array.isArray(group.commands)) throw new TypeError('Expected a generated GUS program group');
      if (group.kind !== 'initialization') {
        if (!['active', 'shutdown', 'ram-upload', 'lifecycle'].includes(group.kind)) throw new RangeError('Unknown GUS program group');
        return group;
      }
      const entry = records[position];
      if (!entry || group.initializationIndex !== position || group.routine !== entry.routine) {
        throw new Error('Initialization timing group order/count mismatch');
      }
      const source = stmikGusInitializationTiming(group.routine);
      const values = generatedValues(group.routine, selectedVoice);
      if (source.commands.length !== group.commands.length || values.length !== group.commands.length) {
        throw new Error('Initialization source command count drift');
      }
      for (const [index, command] of values.entries()) {
        for (const key of ['voice', 'register', 'value', 'sourceIp']) {
          if (command[key] !== group.commands[index]?.[key]) throw new Error('Initialization source command drift');
        }
        if (source.commands[index].sourceIp !== command.sourceIp) throw new Error('Initialization source path drift');
      }
      const commands = source.commands.map((command, index) => {
        const slices = stmikGusSliceCount(entry.sliceInstructionOffsets, command.instructionOffset);
        const cpuCycle = entry.firstWriteCpuCycle + command.firstWriteRelativeCycles + slices;
        if (!Number.isSafeInteger(cpuCycle)) throw new RangeError('Unsafe initialization write cycle');
        return { ...values[index], ...command, cpuCycle, precedingCpuSlices: slices };
      });
      const last = commands.at(-1);
      position++; writes += commands.length; selectedVoice = last.voice;
      return { ...group, commands, timing: Object.freeze({ supported: true,
        profileId: STMIK_GUS_INIT_486_PROFILE.profileId, anchorKind: 'first-data-write',
        firstWriteCpuCycle: entry.firstWriteCpuCycle, lastWriteCpuCycle: last.cpuCycle,
        instructionsThroughLastWrite: last.instructionOffset, ioCyclesThroughLastWrite: last.ioCycleOffset,
        sourceCyclesThroughLastWrite: last.firstWriteRelativeCycles, cpuSlices: entry.sliceInstructionOffsets.length }) };
    },
    getProgress() { return { records: position, writes, complete: position === 21 && writes === 859 }; },
    finish() {
      if (position !== 21 || writes !== 859) throw new Error('Incomplete GUS initialization timing program');
      return { records: position, writes, complete: true };
    },
  });
}
