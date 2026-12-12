// Generated browser port of the independently validated released-driver traversal.
// No Node, captured values/times or device reads. Source costs exclude CPU slices.
import { STMIK_GUS_TIMING_MICROCODE as microcode } from './StmikGusTimingMicrocode.js';
const assert = {
  ok(value, message = 'Invalid source timing state') { if (!value) throw new Error(message); },
  equal(a, b, message = 'Source timing invariant failed') { if (a !== b) throw new Error(message); },
};
function validateInputs(logical, state, shutdown) {
  const integer = (v, max) => Number.isInteger(v) && v >= 0 && v <= max;
  assert.ok(typeof shutdown === 'boolean', 'Shutdown intent must be boolean');
  assert.ok(Array.isArray(logical) && logical.length === 16, 'Expected16 logical slots');
  for (const record of logical) {
    assert.ok(record && typeof record.dirty === 'boolean' && typeof record.resetPositionCache === 'boolean', 'Explicit dirty/cache intent required');
    assert.ok(integer(record.physicalChannel, 15) && integer(record.mixedVolume, 63), 'Invalid physical slot or mixed volume');
    for (const key of ['commandPosition', 'sampleEnd', 'sampleLoop', 'sampleBase', 'speed']) assert.ok(integer(record[key], 0xffffffff), `Invalid ${key}`);
  }
  assert.ok(state && integer(state.cursor, 15), 'Invalid driver cursor');
  assert.ok(Array.isArray(state.busy) && state.busy.length === 16 && state.busy.every(v => typeof v === 'boolean'), 'Invalid driver busy map');
  assert.ok(Array.isArray(state.channels) && state.channels.length === 16, 'Expected16 driver slots');
  for (const channel of state.channels) {
    assert.ok(channel && (integer(channel.hardwareVoice, 15) || channel.hardwareVoice === 255), 'Invalid hardware voice');
    assert.ok(integer(channel.rampMode, 64) || channel.rampMode === 255, 'Invalid source ramp target');
    assert.ok(integer(channel.cachedPosition, 0xffffffff), 'Invalid source position cache');
  }
}
const instructions = new Map(microcode.instructions.map(i => [i[0], i]));
const volumes = microcode.volumeWords;

export class StmikGusTiming {
  constructor({ recordPaths = false } = {}) { this.recordPaths = recordPaths; }
  block(start, last, writes = []) {
    const outputs = new Map(writes.map(w => [w.sourceIp, w]));
    if (this.recordPaths) this.paths.push([start, last]);
    for (let ip = start;;) {
      const instruction = instructions.get(ip);
      assert.ok(instruction, `No released instruction at ${ip.toString(16)}`);
      const [, code, opcode, operands, cost] = instruction;
      this.cycles += cost; this.instructionCount++; this.ioCycles += cost - 1;
      if (opcode === 'out') this.outputs++;
      if (opcode === 'in') this.inputs++;
      if (outputs.has(ip)) {
        assert.equal(opcode, 'out');
        this.commands.push({ ...outputs.get(ip), cycleOffset: this.cycles,
          entryWatchCycleOffset: this.cycles - 1, instructionOffset: this.instructionCount,
          ioCycleOffset: this.ioCycles });
        outputs.delete(ip);
      }
      if (ip === last) break;
      assert.ok(!['call','ret','retf','jmp','jz','jnz','jc','jnc','loop'].includes(opcode), `${ip.toString(16)} crosses ${opcode} ${operands}`);
      ip += code.length / 2; assert.ok(ip <= last, 'Invalid basic-block endpoint');
    }
    assert.equal(outputs.size, 0, 'Write is outside its source block');
  }
  write(voice, register, value, sourceIp, byte = false) {
    return { voice, register, value: byte ? (value & 255) << 8 : value & 65535, sourceIp };
  }
  volume(voice, state, old, target) {
    this.block(0x6660, 0x6662);
    if (old === target) { this.block(0x6664, 0x6664); return; }
    state.rampMode = target;
    assert.ok(old >= 0 && old <= 64 && target >= 0 && target <= 64);
    const from = volumes[old], to = volumes[target];
    this.block(0x6665, 0x667e);
    if (from !== to) this.block(0x6682, 0x6682);
    if (from > to) {
      this.block(0x6686, 0x6708, [
        this.write(voice,7,to>>>8,0x6697,true), this.write(voice,8,from>>>8,0x66a9,true),
        this.write(voice,6,9,0x66b9,true), this.write(voice,9,from,0x66c9),
        this.write(voice,9,from,0x66e0), this.write(voice,13,64,0x66f0,true),
        this.write(voice,13,64,0x6707,true),
      ]);
    } else {
      if (from < to) this.block(0x6709, 0x673c, [
        this.write(voice,7,from>>>8,0x671a,true), this.write(voice,8,to>>>8,0x672c,true),
        this.write(voice,6,9,0x673c,true),
      ]);
      this.block(0x673d, 0x678b, [
        this.write(voice,9,from,0x674c), this.write(voice,9,from,0x6763),
        this.write(voice,13,0,0x6773,true), this.write(voice,13,0,0x678a,true),
      ]);
    }
  }
  channel(record, state) {
    let voice = state.hardwareVoice;
    this.block(0x6fa7, 0x6fae);
    if (voice !== 255) {
      this.block(0x6fb0, 0x6fc3);
      if (state.cachedPosition === record.commandPosition) {
        this.block(0x71a9, 0x71c8, [this.write(voice,1,record.speed>>>6,0x71c0)]);
        this.volume(voice,state,state.rampMode,record.mixedVolume);
        this.block(0x71cb, 0x71cd); return;
      }
      state.cachedPosition = record.commandPosition;
      this.block(0x6fc7, 0x6fd0);
      this.volume(voice,state,state.rampMode,64);
      this.block(0x6fd3, 0x6fd8); this.busy[voice] = false;
    }
    this.block(0x6fde, 0x6fe1);
    let found = false;
    for (let attempt = 0; attempt < 16; attempt++) {
      this.block(0x6fe6, 0x6fea);
      this.cursor++;
      if (this.cursor >= 16) { this.block(0x6fec, 0x6fec); this.cursor = 0; }
      this.block(0x6fee, 0x6ff4);
      if (!this.busy[this.cursor]) { found = true; break; }
      this.block(0x6ff6, 0x6ff6);
    }
    if (!found) throw new Error('Unmodeled allocation-pressure hardware-status poll at 67D9');
    voice = this.cursor;
    this.block(0x6ffd, 0x7007);
    if (!(record.sampleEnd & 65535)) {
      this.busy[voice] = false; state.hardwareVoice = 255;
      this.block(0x7009, 0x7014); this.block(0x71cc, 0x71cd); return;
    }
    this.busy[voice] = true; state.hardwareVoice = voice;
    const base = (record.sampleBase & 65535) * 16384;
    const end = (record.sampleEnd * 512 + base) >>> 0;
    const oneShot = (record.sampleLoop & 65535) === 65535;
    const loop = ((oneShot ? 0 : record.sampleLoop) * 512 + base) >>> 0;
    const position = (record.commandPosition * 512 + base) >>> 0;
    this.block(0x7017, 0x70ca, [
      this.write(voice,0,2,0x7037,true), this.write(voice,9,0,0x7048), this.write(voice,9,0,0x7060),
      this.write(voice,12,record.physicalChannel < 8 ? 2 : 13,0x7078,true),
      this.write(voice,0,2,0x7088,true), this.write(voice,4,end>>>16,0x70b2), this.write(voice,5,end,0x70c2),
    ]);
    if (oneShot) this.block(0x70cc, 0x70cc);
    this.block(0x70cf, 0x7180, [
      this.write(voice,2,loop>>>16,0x70ea), this.write(voice,3,loop,0x70fa),
      this.write(voice,10,position>>>16,0x711a), this.write(voice,11,position,0x712a),
      this.write(voice,10,position>>>16,0x714e), this.write(voice,11,position,0x715e),
      this.write(voice,1,record.speed>>>6,0x7176),
    ]);
    this.block(0x7182, 0x7188);
    if (!oneShot) this.block(0x718a, 0x718a);
    this.pending[voice] = oneShot ? 0 : 8;
    this.block(0x718c, 0x719d);
    if (record.mixedVolume !== 1) this.block(0x719f, 0x719f);
    this.block(0x71a1, 0x71a4);
    this.volume(voice,state,record.mixedVolume === 1 ? 2 : 1,record.mixedVolume);
    this.block(0x71a7, 0x71a7); this.block(0x71cc, 0x71cd);
  }
  dispatch(record, state) {
    this.block(0x2be7, 0x2bed); this.block(0x2bef, 0x2bf2);
    this.block(0x6270, 0x6275); this.block(0x6277, 0x6277);
    this.block(0x6818, 0x681a); this.channel(record,state);
    this.block(0x627c, 0x627c); this.block(0x2bf7, 0x2bf7);
  }
  deferred() {
    this.block(0x2bf8, 0x2bfe); this.block(0x2c00, 0x2c05);
    this.block(0x6270, 0x6275); this.block(0x6277, 0x6277);
    this.block(0x6818, 0x681a); this.block(0x681e, 0x6825);
    for (let voice = 0; voice < 32; voice++) {
      const offset = voice * 60;
      this.block(0x6826 + offset, 0x6833 + offset);
      if (this.pending[voice] === null) continue;
      const value = this.pending[voice]; this.pending[voice] = null;
      this.block(0x6835 + offset, 0x6861 + offset, [
        this.write(voice,0,value,0x684a+offset,true), this.write(voice,0,value,0x6861+offset,true),
      ]);
    }
    this.block(0x6fa6, 0x6fa6); this.block(0x627c, 0x627c); this.block(0x2c0a, 0x2c0a);
  }
  run(logical, driverState, { shutdown = false } = {}) {
    validateInputs(logical, driverState, shutdown);
    this.cycles = this.ioCycles = this.instructionCount = this.inputs = this.outputs = 0;
    this.commands = []; this.paths = [];
    this.cursor = driverState.cursor; this.busy = [...driverState.busy];
    this.channels = structuredClone(driverState.channels); this.pending = Array(32).fill(null);
    this.block(0x5781, 0x5788);
    for (let slot = 0; slot < 48; slot++) {
      const record = slot < 16 ? { ...logical[slot] } : { physicalChannel: slot, dirty: false };
      const state = slot < 16 ? this.channels[slot] : { hardwareVoice: 255, rampMode: 255, cachedPosition: 0 };
      if (record.resetPositionCache) state.cachedPosition = 0xffffffff;
      if (shutdown) {
        Object.assign(record, { dirty: true, physicalChannel: slot, mixedVolume: 0,
          commandPosition: 0, sampleEnd: 0, sampleLoop: 0, sampleBase: 0, speed: 0 });
        state.cachedPosition = 0;
      }
      this.block(0x578b, 0x578f);
      if (record.dirty) {
        this.block(0x5791, 0x5797); this.dispatch(record,state); this.block(0x579a, 0x579b);
      }
      this.block(0x579c, 0x579f);
    }
    this.block(0x57a1, 0x57a1); this.deferred();
    return { commands: this.commands, totalCycles: this.cycles, instructions: this.instructionCount,
      ioCycles: this.ioCycles, inputs: this.inputs, outputs: this.outputs,
      state: { cursor: this.cursor, busy: this.busy, channels: this.channels },
      ...(this.recordPaths ? { paths: this.paths } : {}) };
  }
}

// Every direct target is pinned. Conditional outcomes therefore identify the
// complete source path without storing any generated/captured command tuple.
export function stmikGusBranchKey(paths) {
  if (!Array.isArray(paths) || paths.length === 0) throw new TypeError('Recorded source paths required');
  const bytes = [];
  let count = 0;
  for (let index = 0; index < paths.length; index++) {
    const last = instructions.get(paths[index][1]);
    assert.ok(last, 'Unknown source path endpoint');
    if (!['jz', 'jnz', 'jc', 'jnc', 'loop'].includes(last[2])) continue;
    assert.ok(index + 1 < paths.length, 'Conditional path has no successor');
    const next = paths[index + 1][0], target = Number(last[3]);
    const fallthrough = last[0] + last[1].length / 2;
    assert.ok(next === target || next === fallthrough, 'Invalid conditional source successor');
    const byte = count >>> 3;
    bytes[byte] = (bytes[byte] || 0) | ((next === target ? 1 : 0) << (count & 7));
    count++;
  }
  return `${count.toString(16)}:${bytes.map(v => v.toString(16).padStart(2, '0')).join('')}`;
}
