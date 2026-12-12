// Released initialization instruction paths. No observed timing is imported.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { normalStmikGusInitializationRoute } from './stmik-initialization-route.mjs';

const sourceSha = '294f0bcdd96b9ddc9605178e1d954504f4227a7d27e3efee82e30eb56865d92e';
const instructionSets = ['stmik-driver-microcode.json', 'stmik-initialization-microcode.json']
  .map(name => JSON.parse(fs.readFileSync(new URL(name, import.meta.url))));
for (const set of instructionSets) assert.equal(set.sourceSegmentSha256, sourceSha);
assert.deepEqual(instructionSets[1].coldInitialRecords,
  { count: 48, hardwareVoice: 0, rampMode: 0, cachedPosition: 0 });
const instructions = new Map(instructionSets.flatMap(set => set.instructions).map(row => [row[0], row]));

export function stmikInitializationTiming(routine) {
  let cycles = 0, instructionCount = 0, ioCycles = 0;
  const commands = [], paths = [];
  function block(start, last, outputIps = []) {
    paths.push([start, last]);
    const remaining = new Set(outputIps);
    for (let ip = start;;) {
      const row = instructions.get(ip);
      assert.ok(row, `No released instruction at ${ip.toString(16)}`);
      const [, code, opcode, operands, cost] = row;
      cycles += cost; instructionCount++; ioCycles += cost - 1;
      if (remaining.has(ip)) {
        assert.equal(opcode, 'out');
        commands.push({ sourceIp: ip, instructionOffset: instructionCount,
          ioCycleOffset: ioCycles, cycleOffset: cycles });
        remaining.delete(ip);
      }
      if (ip === last) break;
      assert.ok(!['call', 'ret', 'retf', 'jmp', 'jz', 'jnz', 'jc', 'jnc', 'loop'].includes(opcode),
        `${ip.toString(16)} crosses control transfer ${opcode} ${operands}`);
      ip += code.length / 2;
      assert.ok(ip <= last, 'Invalid basic-block endpoint');
    }
    assert.equal(remaining.size, 0);
  }
  switch (routine) {
    case 'probe':
      // Starts at the first observed reset-data OUT, after successful probing.
      block(0x72e9, 0x7313, [0x72e9, 0x7313]);
      break;
    case 'initialize':
      block(0x6497, 0x64cf, [0x6497, 0x64c1, 0x64cf]);
      block(0x64d0, 0x64d0);
      for (let voice = 0; voice < 32; voice++) block(0x64d3, 0x64f9, [0x64e8, 0x64f4]);
      break;
    case 'clearVoices':
      block(0x64fc, 0x6501);
      for (let voice = 0; voice < 16; voice++) block(0x6503, 0x6559, [0x651c, 0x652d, 0x653d, 0x654d]);
      break;
    case 'pan':
      block(0x726e, 0x7274);
      for (let voice = 0; voice < 16; voice++) {
        block(0x7276, 0x729b, [0x7294]);
        if (voice === 7) block(0x729d, 0x729d);
        block(0x729f, 0x72a0);
      }
      break;
    case 'coldLogicalClear':
      // Released initial records all have voice/ramp/cache zero. Every one of
      // the 48 dirty records takes the same-position, unchanged-volume branch.
      block(0x5781, 0x5788);
      for (let slot = 0; slot < 48; slot++) {
        block(0x578b, 0x578f); block(0x5791, 0x5797);
        block(0x2be7, 0x2bed); block(0x2bef, 0x2bf2);
        block(0x6270, 0x6275); block(0x6277, 0x6277);
        block(0x6818, 0x681a);
        block(0x6fa7, 0x6fae); block(0x6fb0, 0x6fc3);
        block(0x71a9, 0x71c8, [0x71c0]);
        block(0x6660, 0x6662); block(0x6664, 0x6664);
        block(0x71cb, 0x71cd); block(0x627c, 0x627c); block(0x2bf7, 0x2bf7);
        block(0x579a, 0x579b); block(0x579c, 0x579f);
      }
      break;
    case 'reset':
      block(0x6484, 0x6484, [0x6484]);
      break;
    default: throw new RangeError(`Unsupported released initialization routine: ${routine}`);
  }
  const first = commands[0];
  return { routine, anchorKind: 'first-data-write', sourceSegmentSha256: sourceSha,
    commands: commands.map(command => ({ sourceIp: command.sourceIp,
      instructionOffset: command.instructionOffset - first.instructionOffset,
      ioCycleOffset: command.ioCycleOffset - first.ioCycleOffset,
      firstWriteRelativeCycles: command.cycleOffset - first.cycleOffset })), paths };
}

export function normalStmikGusInitializationTimings() {
  return normalStmikGusInitializationRoute().map(group => {
    const result = stmikInitializationTiming(group.routine);
    assert.deepEqual(result.commands.map(command => command.sourceIp), group.commands.map(command => command.sourceIp));
    return { routine: group.routine, caller: group.caller, anchorKind: result.anchorKind,
      commands: group.commands.map((command, i) => ({ ...command, ...result.commands[i] })) };
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify({ sourceSegmentSha256: sourceSha,
    groups: normalStmikGusInitializationTimings() }));
}
