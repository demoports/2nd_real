import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { normalStmikGusInitializationRoute } from './stmik-initialization-route.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const args = process.argv.slice(2);
assert.ok(args.length <= 2 && args.every(arg => !arg.startsWith('--')),
  'Expected [fixture.json] [output.json]');
const [fixturePath = path.join(root, 'verification/fixtures/music-gus-initialization.json'),
  output = path.join(root, 'verification/native-stmik-gus-initialization.json')] = args;
const sha = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const fixture = JSON.parse(fs.readFileSync(fixturePath));
const predicted = normalStmikGusInitializationRoute();
const counts = { routines: 0, predictedWrites: 0, observedWrites: 0, mismatchingRoutines: 0 };
const examples = [];
let failure = null;
try {
  assert.equal(fixture.schema, 1);
  assert.equal(fixture.traceSha256, '91b65f2ba29a676e0d026a459d28f8904752491464ba3480520dab9941e1f529');
  assert.equal(fixture.sourceSegmentSha256, '294f0bcdd96b9ddc9605178e1d954504f4227a7d27e3efee82e30eb56865d92e');
  assert.equal(fixture.initializationWrites, 859);
  assert.equal(fixture.observedRegisterWrites, 925149);
  assert.equal(fixture.groups.length, predicted.length);
  for (let index = 0; index < predicted.length; index++) {
    const actual = fixture.groups[index], group = predicted[index];
    assert.equal(actual.routine, group.routine);
    const commands = group.commands.map(c => [c.voice, c.register, c.value, c.sourceIp]);
    counts.routines++;
    counts.predictedWrites += commands.length;
    counts.observedWrites += actual.expectedWrites.length;
    if (JSON.stringify(commands) !== JSON.stringify(actual.expectedWrites)) {
      counts.mismatchingRoutines++;
      if (examples.length < 8) examples.push({ index, routine: group.routine,
        caller: group.caller, predicted: commands, actual: actual.expectedWrites });
    }
  }
} catch (error) {
  failure = { name: error.name, message: error.message };
}
const complete = failure === null && counts.routines === 21
  && counts.predictedWrites === 859 && counts.observedWrites === 859;
const exact = complete && counts.mismatchingRoutines === 0;
const files = ['js/audio/StmikGusInitialization.js', 'tools/verify-gus/stmik-initialization-route.mjs',
  'tools/verify-gus/capture-stmik-initialization-fixtures.py', 'tools/verify-gus/compare-stmik-initialization.mjs'];
const report = {
  schema: 1, complete, exact, counts, failure, examples,
  provenance: { traceSha256: fixture.traceSha256, sourceSegmentSha256: fixture.sourceSegmentSha256,
    fixtureSha256: sha(fixturePath), codeSha256: Object.fromEntries(files.map(file => [file, sha(path.join(root, file))])),
    sourceRanges: fixture.sourceRanges },
  routineCounts: fixture.routineCounts,
  groups: predicted.map((group, index) => ({ routine: group.routine, caller: group.caller,
    writes: group.commands.length, observedStartPicMs: fixture.groups[index]?.startPicMs,
    observedEndPicMs: fixture.groups[index]?.endPicMs })),
  scope: 'All 859 initialization/reset writes previously excluded from the 924193 active-tick and 97 logical-shutdown writes. Production source routines and the normal loader call route generate values/order; captured registers/times are targets only.',
  limitations: [
    'This module is standalone; the audible replay has not yet integrated its lifecycle calls.',
    'The successful cold GUS path is modeled; failed-card discovery, IO readbacks, index ports, sample RAM probes/uploads and analog mixer ports are not synthesized.',
    'Invocation/register timestamps are preserved as observations, never used by the generator. ISA delays, interrupt scheduling and GF1 service phase remain separate.',
    'Matching this register stream does not establish PCM equality or physical-card output equality.',
  ],
};
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify({ complete, exact, counts, failure }));
if (!exact) process.exitCode = 1;
