import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { createGzip } from 'node:zlib';
import { once } from 'node:events';
import { pipeline } from 'node:stream/promises';
import { createCompleteNormal486StmikGusProgram } from '../../js/audio/SecondRealityTimedGusProgram.js';
import { STMIK_GUS_486_PROFILE as activeProfile } from '../../js/audio/StmikGusTiming486Profile.js';
import { STMIK_GUS_INIT_486_PROFILE as initializationProfile } from '../../js/audio/StmikGusInitializationTiming486Profile.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const directory = path.resolve(process.argv[2] ?? path.join(root, '.verification/stmik-complete-timing'));
fs.mkdirSync(directory, { recursive: true });
const sha = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
for (const [file, expected] of Object.entries(activeProfile.codeSha256)) {
  assert.equal(sha(path.join(root, file)), expected, `Frozen active profile: ${file}`);
}
const output = path.join(directory, 'predictions.jsonl.gz');
const gzip = createGzip(), finished = pipeline(gzip, fs.createWriteStream(output));
const counts = { groups: 0, timedGroups: 0, untimedGroups: 0, writes: 0,
  active: 0, shutdown: 0, initialization: 0, ramUpload: 0, lifecycle: 0,
  activeWrites: 0, shutdownWrites: 0, initializationWrites: 0, zeroWriteActive: 0 };
const program = await createCompleteNormal486StmikGusProgram(fs.readFileSync(path.join(root, 'data/MAIN/DATA/REALITY.FC')));
let previousCycle = -1;
for (const group of program) {
  counts.groups++;
  if (!group.timing.supported) {
    counts.untimedGroups++;
    assert.equal(group.commands.length, 0);
    if (group.kind === 'ram-upload') { counts.ramUpload++; assert.equal(group.uploadTiming, 'aggregate-per-module'); }
    else { assert.equal(group.kind, 'lifecycle'); counts.lifecycle++; }
    continue;
  }
  counts.timedGroups++; counts[group.kind]++; counts[`${group.kind}Writes`] += group.commands.length;
  counts.writes += group.commands.length;
  counts.zeroWriteActive += Number(group.kind === 'active' && group.commands.length === 0);
  for (const command of group.commands) {
    assert.ok(Number.isSafeInteger(command.cpuCycle) && command.cpuCycle > previousCycle);
    previousCycle = command.cpuCycle;
  }
  const record = { kind: group.kind, song: group.song, tick: group.tick,
    initializationIndex: group.initializationIndex, routine: group.routine,
    timing: group.timing, commands: group.commands };
  if (!gzip.write(`${JSON.stringify(record)}\n`)) await once(gzip, 'drain');
}
gzip.end(); await finished;
assert.deepEqual(counts, { groups: 48837, timedGroups: 48823, untimedGroups: 14, writes: 925149,
  active: 48799, shutdown: 3, initialization: 21, ramUpload: 3, lifecycle: 11,
  activeWrites: 924193, shutdownWrites: 97, initializationWrites: 859, zeroWriteActive: 5376 });
const files = [...Object.keys(activeProfile.codeSha256), 'js/audio/SecondRealityTimedGusProgram.js',
  'js/audio/StmikGusTiming486Profile.js', 'js/audio/StmikGusInitializationTiming.js',
  'js/audio/StmikGusInitializationTiming486.js', 'js/audio/StmikGusInitializationTimingMicrocode.js',
  'js/audio/StmikGusInitializationTiming486Profile.js'];
const report = { schemaVersion: 1, complete: true, counts, activeProfile, initializationProfile,
  codeSha256: Object.fromEntries(files.map(file => [file, sha(path.join(root, file))])),
  predictionsSha256: sha(output), exporterSha256: sha(fileURLToPath(import.meta.url)),
  scope: 'All source-generated register values and timing, composed from the frozen active/shutdown profile and source-counted initialization helper. No original command or per-write delay input.',
  limitations: ['RAM uploads remain aggregate and lifecycle events remain untimed.',
    'Initialization uses21 measured first-write anchors; unobserved routine preludes/returns are not synthesized.'] };
fs.writeFileSync(path.join(directory, 'export.json'), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify({ complete: true, counts, predictionsSha256: report.predictionsSha256 }));
