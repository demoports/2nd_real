// Source-generated branch identities; trace observations are never inputs.
import fs from 'node:fs';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createNormal486StmikGusProgram } from '../../js/audio/SecondRealityGusProgram.js';
import { StmikGusTiming, stmikGusBranchKey } from '../../js/audio/StmikGusTiming.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const [output] = process.argv.slice(2);
assert.ok(output, 'Expected output.jsonl');
const stream = fs.createWriteStream(output);
const model = new StmikGusTiming({ recordPaths: true });
const program = createNormal486StmikGusProgram(fs.readFileSync(path.join(root, 'data/MAIN/DATA/REALITY.FC')));
let count = 0;
for (const group of program) {
  if (!['active', 'shutdown'].includes(group.kind)) continue;
  const result = model.run(group.logical, group.driverStateBefore, { shutdown: group.kind === 'shutdown' });
  const tuple = command => [command.voice, command.register, command.value, command.sourceIp];
  assert.deepEqual(result.commands.map(tuple), group.commands.map(tuple));
  const { statistics, ...after } = group.driverStateAfter;
  assert.deepEqual(result.state, after);
  const record = { kind: group.kind, song: group.song, tick: group.tick,
    instructions: result.instructions, ioCycles: result.ioCycles, branchKey: stmikGusBranchKey(result.paths) };
  if (!stream.write(`${JSON.stringify(record)}\n`)) await once(stream, 'drain');
  count++;
}
stream.end(); await once(stream, 'finish');
assert.equal(count, 48802);
console.log(JSON.stringify({ sourcePaths: count }));
