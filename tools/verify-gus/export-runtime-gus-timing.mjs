// Runtime source timing output, with no observed command/time inputs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { createGzip } from 'node:zlib';
import { once } from 'node:events';
import { pipeline } from 'node:stream/promises';
import { createTimedNormal486StmikGusProgram } from '../../js/audio/StmikGusTiming486.js';
import { STMIK_GUS_486_PROFILE } from '../../js/audio/StmikGusTiming486Profile.js';
const root = fileURLToPath(new URL('../../', import.meta.url));
const directory = path.resolve(process.argv[2] ?? path.join(root, '.verification/stmik-runtime-timing'));
fs.mkdirSync(directory, { recursive: true });
const sha = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
for (const [file, expected] of Object.entries(STMIK_GUS_486_PROFILE.codeSha256)) {
  assert.equal(sha(path.join(root, file)), expected, `Profile code fingerprint: ${file}`);
}
const output = path.join(directory, 'predictions.jsonl.gz');
const gzip = createGzip(), finished = pipeline(gzip, fs.createWriteStream(output));
const counts = { active: 0, shutdown: 0, writes: 0, endpoints: 0, untimedInitializationGroups: 0,
  untimedInitializationWrites: 0, zeroWriteActive: 0 };
const program = await createTimedNormal486StmikGusProgram(fs.readFileSync(path.join(root, 'data/MAIN/DATA/REALITY.FC')));
for (const group of program) {
  if (!group.timing.supported) {
    assert.ok(group.commands.every(command => !Object.hasOwn(command, 'cpuCycle')));
    if (group.kind === 'initialization') {
      counts.untimedInitializationGroups++; counts.untimedInitializationWrites += group.commands.length;
    }
    continue;
  }
  counts[group.kind]++; counts.endpoints++; counts.writes += group.commands.length;
  counts.zeroWriteActive += Number(group.kind === 'active' && group.commands.length === 0);
  const record = { kind: group.kind, song: group.song, tick: group.tick, timing: group.timing, commands: group.commands };
  if (!gzip.write(`${JSON.stringify(record)}\n`)) await once(gzip, 'drain');
}
gzip.end(); await finished;
assert.deepEqual(counts, { active: 48799, shutdown: 3, writes: 924290, endpoints: 48802,
  untimedInitializationGroups: 21, untimedInitializationWrites: 859, zeroWriteActive: 5376 });
const report = { schemaVersion: 1, complete: true, counts, profile: STMIK_GUS_486_PROFILE,
  predictionsSha256: sha(output), exporterSha256: sha(fileURLToPath(import.meta.url)),
  scope: 'Production source program plus source microprogram and authenticated dispatcher-entry/slice profile. No captured command, per-write time or fitted delay input.' };
fs.writeFileSync(path.join(directory, 'export.json'), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify({ complete: true, counts, predictionsSha256: report.predictionsSha256 }));
