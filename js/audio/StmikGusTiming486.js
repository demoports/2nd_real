// Source-counted active/shutdown timings, calibrated only by dispatcher entry
// cycles and CPU slice boundaries. Initialization timing is not approximated.
import { createNormal486StmikGusProgram } from './SecondRealityGusProgram.js';
import { StmikGusTiming, stmikGusBranchKey } from './StmikGusTiming.js';
import { STMIK_GUS_TIMING_PROVENANCE } from './StmikGusTimingMicrocode.js';
import { STMIK_GUS_486_PROFILE, STMIK_GUS_486_PACKED } from './StmikGusTiming486Profile.js';
import { stmikGusSha256, decodeStmikGusTimingProfile, stmikGusSliceCount } from './StmikGusTimingProfileCodec.js';

let authenticatedProfile;
function loadProfile() {
  if (STMIK_GUS_486_PROFILE.historicalTableSha256 !== STMIK_GUS_TIMING_PROVENANCE.historicalTableSha256
    || STMIK_GUS_486_PROFILE.sourceSegmentSha256 !== STMIK_GUS_TIMING_PROVENANCE.sourceSegmentSha256) {
    throw new Error('Source microcode/profile fingerprint mismatch');
  }
  if (!authenticatedProfile) {
    authenticatedProfile = decodeStmikGusTimingProfile(STMIK_GUS_486_PACKED, STMIK_GUS_486_PROFILE)
      .catch(error => { authenticatedProfile = undefined; throw error; });
  }
  return authenticatedProfile;
}

async function authenticate(pack, options) {
  if (!(pack instanceof Uint8Array) && !(pack instanceof ArrayBuffer)) throw new TypeError('Expected REALITY.FC bytes');
  if (!options || typeof options !== 'object' || Array.isArray(options)
    || Object.keys(options).some(key => !['program', 'pacing', 'looping'].includes(key))) throw new TypeError('Invalid GUS timing options');
  if ((options.program ?? 'normal') !== 'normal' || (options.pacing ?? '486dx33') !== '486dx33'
    || (options.looping ?? false) !== false) throw new RangeError('GUS timing requires normal486 nonloop scope');
  const bytes = new Uint8Array(pack).slice();
  if (await stmikGusSha256(bytes) !== STMIK_GUS_486_PROFILE.scorePackSha256) throw new Error('REALITY.FC timing-profile SHA-256 mismatch');
  return { bytes, records: await loadProfile() };
}

function identity(index) {
  for (const [song, ticks] of [5243, 19294, 24262].entries()) {
    if (index < ticks) return { kind: 'active', song, tick: index };
    if (index === ticks) return { kind: 'shutdown', song, tick: ticks - 1 };
    index -= ticks + 1;
  }
  throw new RangeError('GUS timing profile exhausted');
}

function attacher(records) {
  const model = new StmikGusTiming({ recordPaths: true });
  let position = 0, writes = 0;
  return Object.freeze({
    apply(group) {
      if (!group || !Array.isArray(group.commands)) throw new TypeError('Expected a generated GUS program group');
      if (!['active', 'shutdown'].includes(group.kind)) {
        if (!['initialization', 'ram-upload', 'lifecycle'].includes(group.kind)) throw new RangeError('Unknown GUS program group');
        return { ...group, timing: Object.freeze({ supported: false,
          reason: group.kind === 'initialization' ? 'initialization-timing-not-modeled' : `${group.kind}-timing-external` }) };
      }
      const expected = identity(position), entry = records[position];
      if (group.kind !== expected.kind || group.song !== expected.song || group.tick !== expected.tick) {
        throw new Error('GUS timing group order/count mismatch');
      }
      const result = model.run(group.logical, group.driverStateBefore, { shutdown: group.kind === 'shutdown' });
      if (result.instructions !== entry.instructions || result.ioCycles !== entry.ioCycles
        || stmikGusBranchKey(result.paths) !== entry.branchKey) throw new Error('GUS source branch/cost drift');
      if (result.commands.length !== group.commands.length) throw new Error('GUS source command count drift');
      for (let index = 0; index < result.commands.length; index++) {
        for (const field of ['voice', 'register', 'value', 'sourceIp']) {
          if (result.commands[index][field] !== group.commands[index][field]) throw new Error('GUS source command drift');
        }
      }
      if (!group.driverStateAfter) throw new Error('Missing generated driver state');
      const { statistics, ...after } = group.driverStateAfter;
      if (JSON.stringify(result.state) !== JSON.stringify(after)) throw new Error('GUS source driver-state drift');
      const commands = result.commands.map(command => {
        const sliceCount = stmikGusSliceCount(entry.sliceOffsets, command.instructionOffset);
        const cpuCycle = entry.entryCpuCycle + command.entryWatchCycleOffset + sliceCount;
        if (!Number.isSafeInteger(cpuCycle) || cpuCycle >= entry.endpointCpuCycle) throw new RangeError('Invalid GUS write cycle');
        return { ...command, cpuCycle, precedingCpuSlices: sliceCount };
      });
      const endpointSlices = stmikGusSliceCount(entry.sliceOffsets, result.instructions, true);
      const endpointCpuCycle = entry.entryCpuCycle + result.totalCycles + endpointSlices;
      if (endpointCpuCycle !== entry.endpointCpuCycle) throw new Error('GUS source endpoint drift');
      // Commit the cursor only after all validations: rejected calls are atomic.
      position++; writes += commands.length;
      return { ...group, commands, timing: Object.freeze({ supported: true, profileId: STMIK_GUS_486_PROFILE.profileId,
        entryCpuCycle: entry.entryCpuCycle, endpointCpuCycle, instructions: result.instructions,
        ioCycles: result.ioCycles, sourceCycles: result.totalCycles, cpuSlices: endpointSlices }) };
    },
    getProgress() { return { records: position, writes, complete: position === records.length && writes === 924290 }; },
    finish() {
      if (position !== records.length || writes !== 924290) throw new Error('Incomplete GUS timing program');
      return { records: position, writes, complete: true };
    },
  });
}

/** Authenticate the score/profile once, then attach timing synchronously.
 * apply() accepts generated program groups; unsupported groups remain untimed.
 * finish() requires all48802 active/shutdown groups, including zero-write ticks.
 */
export async function createNormal486StmikGusTiming(pack, options = {}) {
  const { records } = await authenticate(pack, options);
  return attacher(records);
}

/** Complete source program with explicit timing coverage on each group.
 * Initialization859 writes, RAM uploads and lifecycle transitions have
 * timing.supported=false and receive no invented timestamp.
 */
export async function createTimedNormal486StmikGusProgram(pack, options = {}) {
  const { bytes, records } = await authenticate(pack, options);
  const program = createNormal486StmikGusProgram(bytes, options), timing = attacher(records);
  return (function* () {
    for (const group of program) yield timing.apply(group);
    timing.finish();
  })();
}
