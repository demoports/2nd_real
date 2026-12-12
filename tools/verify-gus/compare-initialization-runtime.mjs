// Full generated-program check. Original observations are assertions only.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createNormal486StmikGusProgram } from '../../js/audio/SecondRealityGusProgram.js';
import { createNormal486StmikInitializationTiming } from '../../js/audio/StmikGusInitializationTiming486.js';
import { STMIK_GUS_INIT_486_PROFILE } from '../../js/audio/StmikGusInitializationTiming486Profile.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = name => fs.readFileSync(path.join(root, name));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const fixturePath = 'verification/fixtures/music-gus-initialization-timing.json';
const auditPath = 'verification/native-stmik-gus-initialization-timing.json';
const fixture = JSON.parse(read(fixturePath)), audit = JSON.parse(read(auditPath));
assert.equal(audit.exact, true);
assert.equal(fixture.traceSha256, STMIK_GUS_INIT_486_PROFILE.traceSha256);
assert.equal(audit.traceSha256, STMIK_GUS_INIT_486_PROFILE.traceSha256);
const pack = read('data/MAIN/DATA/REALITY.FC');
const program = createNormal486StmikGusProgram(pack);
const timing = await createNormal486StmikInitializationTiming(pack);
const kinds = {}, tupleDigest = createHash('sha256');
let writes = 0, initialized = 0, otherWrites = 0;
for (const original of program) {
  const group = timing.apply(original);
  kinds[group.kind] = (kinds[group.kind] || 0) + 1;
  if (group.kind !== 'initialization') {
    assert.equal(group, original);
    otherWrites += group.commands.length;
    continue;
  }
  assert.equal(group.initializationIndex, initialized);
  const reference = fixture.groups[initialized], anchor = audit.groups[initialized].firstWriteCpuCycle;
  assert.equal(group.routine, reference.routine);
  assert.equal(group.commands.length, reference.writes.length);
  for (const [index, command] of group.commands.entries()) {
    const expected = reference.writes[index];
    for (const key of ['voice', 'register', 'value', 'sourceIp']) assert.equal(command[key], expected[key]);
    assert.equal(command.cpuCycle, anchor + expected.cycles);
    assert.equal(command.instructionOffset, expected.instructions);
    assert.equal(command.ioCycleOffset, expected.ioCycles);
    assert.equal(command.precedingCpuSlices, expected.sliceIdDelta);
    tupleDigest.update(JSON.stringify([command.cpuCycle, command.voice, command.register, command.value, command.sourceIp]) + '\n');
    writes++;
  }
  initialized++;
}
assert.deepEqual(timing.finish(), { records: 21, writes: 859, complete: true });
assert.equal(initialized, 21); assert.equal(writes, 859); assert.equal(otherWrites, 924290);
assert.equal(kinds.active, 48799); assert.equal(kinds.shutdown, 3);
const files = [
  'js/audio/StmikGusInitializationTiming.js', 'js/audio/StmikGusInitializationTimingMicrocode.js',
  'js/audio/StmikGusInitializationTiming486.js', 'js/audio/StmikGusInitializationTiming486Profile.js',
  'js/audio/StmikGusInitialization.js', 'js/audio/StmikGusTimingMicrocode.js',
  'js/audio/StmikGusTimingProfileCodec.js', 'js/audio/SecondRealityGusProgram.js',
  'js/audio/IBXM.js', 'js/audio/StmikGusDriver.js', 'js/audio/StmikGusSamples.js',
  'js/audio/SecondRealityNativeClock.js', 'js/audio/SecondRealitySoundtrack.js',
  'tools/verify-gus/build-runtime-initialization-timing.py',
];
const result = {
  schemaVersion: 1, exact: true,
  scope: 'Browser-safe initialization attacher on the complete source-generated normal486 program. All initialization values/order/instruction counts/I/O counts/CPU cycles match independent observations.',
  counts: { groupsByKind: kinds, initializationWrites: writes, otherWritesUnchanged: otherWrites,
    calibratedFirstWriteAnchors: 21, sourceGeneratedSubsequentTimes: 838, cpuSliceBoundaries: 71 },
  traceSha256: fixture.traceSha256, independentFixtureSha256: sha(read(fixturePath)),
  sourceTimingAuditSha256: sha(read(auditPath)), scorePackSha256: sha(pack),
  timedCommandDigestSha256: tupleDigest.digest('hex'),
  codeSha256: Object.fromEntries(files.map(name => [name, sha(read(name))])),
  comparatorSha256: sha(fs.readFileSync(fileURLToPath(import.meta.url))),
  limits: ['First-write anchors and CPU slice placement are pinned emulator execution calibration.',
    'No physical-card service epoch, analog waveform, unobserved routine entry, return tail or RAM-upload timing is inferred.',
    'This attacher leaves active/shutdown/lifecycle/upload timing untouched; separate components cover those scopes.'],
};
const output = process.argv[2] || path.join(root, 'verification/native-stmik-gus-initialization-runtime.json');
fs.writeFileSync(output, JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify({ exact: true, counts: result.counts, timedCommandDigestSha256: result.timedCommandDigestSha256, output }));
