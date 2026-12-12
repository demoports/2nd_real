// Generated browser port of the independently validated initialization paths.
// Source-relative costs only; first-write anchors and CPU slices are separate.
import { STMIK_GUS_TIMING_MICROCODE, STMIK_GUS_TIMING_PROVENANCE } from './StmikGusTimingMicrocode.js';
import { STMIK_GUS_INIT_TIMING_MICROCODE, STMIK_GUS_INIT_TIMING_PROVENANCE } from './StmikGusInitializationTimingMicrocode.js';
const assert = {
  ok(value, message = 'Invalid initialization source state') { if (!value) throw new Error(message); },
  equal(a, b, message = 'Initialization source invariant failed') { if (a !== b) throw new Error(message); },
};
const sourceSha = STMIK_GUS_INIT_TIMING_PROVENANCE.sourceSegmentSha256;
assert.equal(STMIK_GUS_TIMING_PROVENANCE.sourceSegmentSha256, sourceSha);
assert.equal(STMIK_GUS_TIMING_PROVENANCE.historicalTableSha256, STMIK_GUS_INIT_TIMING_PROVENANCE.driverTableSha256);
const cold = STMIK_GUS_INIT_TIMING_MICROCODE.coldInitialRecords;
assert.ok(cold.count === 48 && cold.hardwareVoice === 0 && cold.rampMode === 0 && cold.cachedPosition === 0);
const instructions = new Map([...STMIK_GUS_TIMING_MICROCODE.instructions,
  ...STMIK_GUS_INIT_TIMING_MICROCODE.instructions].map(row => [row[0], row]));

export function stmikGusInitializationTiming(routine) {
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
