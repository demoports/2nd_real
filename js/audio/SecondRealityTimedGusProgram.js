// Complete source timing; preserves both historical component contracts.
import { createNormal486StmikGusProgram } from './SecondRealityGusProgram.js';
import { createNormal486StmikGusTiming } from './StmikGusTiming486.js';
import { createNormal486StmikInitializationTiming } from './StmikGusInitializationTiming486.js';

function copyPack(pack) {
  if (!(pack instanceof Uint8Array) && !(pack instanceof ArrayBuffer)) throw new TypeError('Expected REALITY.FC bytes');
  return new Uint8Array(pack).slice();
}

function route() {
  const result = [];
  const init = initializationIndex => result.push({ kind: 'initialization', initializationIndex });
  const lifecycle = (label, song) => result.push({ kind: 'lifecycle', label, song });
  for (let index = 0; index < 4; index++) init(index);
  lifecycle('stop-sequencing', 0); init(4);
  for (const [song, count] of [5243, 19294, 24262].entries()) {
    lifecycle('sample-allocator-reset', song);
    const moduleGroup = song === 0 ? 5 : (song === 1 ? 13 : 16);
    init(moduleGroup);
    result.push({ kind: 'ram-upload', song, moduleIndex: song === 1 ? 1 : 0 });
    if (song === 0) for (let index = 6; index <= 10; index++) init(index);
    const play = song === 0 ? 11 : moduleGroup + 1;
    init(play); init(play + 1); lifecycle('start-sequencing', song);
    result.push({ kind: 'active', song, count });
    if (song < 2) lifecycle('stop-sequencing', song);
    result.push({ kind: 'shutdown', song, tick: count - 1 });
    if (song === 2) lifecycle('stop-sequencing', song);
  }
  init(19); init(20); lifecycle('complete', 2);
  return result;
}

function compose(active, initialization) {
  const expectedRoute = route();
  let stage = 0, tick = 0, groups = 0, writes = 0, timedGroups = 0, lastWrite = -1;
  return Object.freeze({
    apply(group) {
      const expected = expectedRoute[stage];
      if (!expected || !group || !Array.isArray(group.commands)) throw new Error('Complete GUS group count/shape mismatch');
      for (const [field, value] of Object.entries(expected)) {
        if (field !== 'count' && group[field] !== value) throw new Error(`Complete GUS group order mismatch: ${field}`);
      }
      if (expected.count && group.tick !== tick) throw new Error('Complete GUS active tick order mismatch');
      if (['lifecycle', 'ram-upload'].includes(group.kind) && group.commands.length !== 0) {
        throw new Error('Untimed lifecycle/upload group cannot contain register commands');
      }
      if (group.kind === 'ram-upload' && (group.clearsOtherRam !== false || group.timing !== 'aggregate-per-module')) {
        throw new Error('Unsupported GUS RAM upload semantics');
      }
      if (group.label === 'sample-allocator-reset' && (group.clearsRam !== false || group.nextSampleBlock !== 1)) {
        throw new Error('Unsupported GUS sample allocator reset');
      }
      const output = group.kind === 'initialization' ? initialization.apply(group) : active.apply(group);
      if (output.commands.length && !output.timing.supported) throw new Error('Missing GUS register timing');
      let nextLast = lastWrite;
      for (const command of output.commands) {
        if (!Number.isSafeInteger(command.cpuCycle) || command.cpuCycle <= nextLast) {
          throw new Error('Complete GUS write cycles are not strictly ordered');
        }
        nextLast = command.cpuCycle;
      }
      lastWrite = nextLast; groups++; writes += output.commands.length;
      timedGroups += Number(output.timing.supported);
      if (expected.count && tick + 1 < expected.count) tick++;
      else { stage++; tick = 0; }
      // The source upload group's timing field describes its aggregate policy;
      // retain that policy separately when timing becomes a coverage object.
      return group.kind === 'ram-upload' ? { ...output, uploadTiming: group.timing } : output;
    },
    getProgress() {
      return { groups, writes, timedGroups, complete: stage === expectedRoute.length
        && groups === 48837 && writes === 925149 && timedGroups === 48823 };
    },
    finish() {
      if (stage !== expectedRoute.length || groups !== 48837 || writes !== 925149 || timedGroups !== 48823) {
        throw new Error('Incomplete complete GUS program');
      }
      active.finish(); initialization.finish();
      return { groups, writes, timedGroups, complete: true };
    },
  });
}

/** Authenticate both profiles, then validate/time source groups synchronously.
 * finish() requires every group, including untimed RAM/lifecycle transitions.
 */
export async function createCompleteNormal486StmikGusTiming(pack, options = {}) {
  const bytes = copyPack(pack);
  const [active, initialization] = await Promise.all([
    createNormal486StmikGusTiming(bytes, options),
    createNormal486StmikInitializationTiming(bytes, options),
  ]);
  return compose(active, initialization);
}

/** All925149 register commands receive source-derived cpuCycle fields.
 * RAM/lifecycle groups remain explicitly untimed; no upload endpoint is made up.
 * The old active-only factory and historical proofs remain unchanged.
 */
export async function createCompleteNormal486StmikGusProgram(pack, options = {}) {
  const bytes = copyPack(pack);
  const timing = await createCompleteNormal486StmikGusTiming(bytes, options);
  const program = createNormal486StmikGusProgram(bytes, options);
  return (function* () {
    for (const group of program) yield timing.apply(group);
    timing.finish();
  })();
}
