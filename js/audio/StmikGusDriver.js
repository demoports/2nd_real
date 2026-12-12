// Released STMIK.300 driver, reconstructed segment SHA-256:
// 294f0bcdd96b9ddc9605178e1d954504f4227a7d27e3efee82e30eb56865d92e
// Source routines: volume 6660, commit/deferred starts 6818, channel 6fa7.
// Values/order only: no timestamps, ISA timing, uploads, sequencer effects,
// hardware-status allocation-pressure polling or PCM fitting.

export const STMIK_GUS_VOLUME_TABLE = Object.freeze([
  20480, 36848, 40944, 43008, 45040, 46080, 47104, 48128,
  49136, 49664, 50176, 50688, 51200, 51712, 52224, 52736,
  53232, 53504, 53760, 54016, 54272, 54528, 54784, 55040,
  55296, 55552, 55808, 56064, 56320, 56576, 56832, 57088,
  57328, 57472, 57600, 57728, 57856, 57984, 58112, 58240,
  58368, 58496, 58624, 58752, 58880, 59008, 59136, 59264,
  59392, 59520, 59648, 59776, 59904, 60032, 60160, 60288,
  60416, 60544, 60672, 60800, 60928, 61056, 61184, 61312, 256,
]);
// 65 little-endian words at segment 65de (130 bytes), SHA-256:
// 4fcb5c391b718b2ffd4ac659a9a81b4f72d28da1a05b1e04e10b9210a036c2e4.
// Entry 64 is a quiet sentinel, not audible logical volume 64.

const SLOTS = 16;
const NONE = 255;
const MAX_UINT32 = 0xffffffff;
const LOGICAL_WORDS = ['commandPosition', 'sampleEnd', 'sampleLoop', 'speed', 'sampleBase'];
const STATISTICS = ['allocations', 'emptyAllocations', 'deferredCacheRestarts'];

function integer(value, max, name) {
  if (!Number.isSafeInteger(value) || value < 0 || value > max) {
    throw new RangeError(`${name} must be an integer from 0 to ${max}`);
  }
  return value;
}

function initialChannel() { return { hardwareVoice: NONE, rampMode: NONE, cachedPosition: 0 }; }

function checkpointRecord(value, keys, name) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(`${name} must be an object`);
  }
  if (Object.keys(value).some(key => !keys.includes(key))) {
    throw new TypeError(`${name} contains unsupported fields`);
  }
  return value;
}

function logicalChannel(record, slot) {
  if (!record || typeof record.dirty !== 'boolean'
    || typeof record.resetPositionCache !== 'boolean') {
    throw new TypeError(`Slot ${slot} requires explicit dirty and resetPositionCache booleans`);
  }
  for (const key of ['hardwareVoice', 'rampMode', 'cachedPosition']) {
    if (Object.hasOwn(record, key)) throw new TypeError(`Slot ${slot}: ${key} is driver-owned`);
  }
  const result = {
    dirty: record.dirty, resetPositionCache: record.resetPositionCache,
    physicalChannel: integer(record.physicalChannel, 15, 'Physical channel'),
    mixedVolume: integer(record.mixedVolume, 63, 'Mixed volume'),
  };
  for (const key of LOGICAL_WORDS) result[key] = integer(record[key], MAX_UINT32, key);
  return result;
}

export class StmikGusDriver {
  #cursor = 0;
  #busy = Array(SLOTS).fill(false);
  #pending = Array(SLOTS).fill(null);
  #channels = Array.from({ length: SLOTS }, initialChannel);
  #commands = [];
  #statistics = { allocations: 0, emptyAllocations: 0, deferredCacheRestarts: 0 };
  #checkpointReady = true;

  // Source song initialization (5614/569a/7386). Audit counters accumulate.
  reset() {
    this.#cursor = 0;
    this.#busy.fill(false);
    this.#pending.fill(null);
    this.#channels = Array.from({ length: SLOTS }, initialChannel);
    this.#commands = [];
    this.#checkpointReady = true;
  }

  getChannels() { return this.#channels.map(channel => ({ ...channel })); }
  getStatistics() { return { ...this.#statistics }; }
  getState() {
    return { cursor: this.#cursor, busy: [...this.#busy], channels: this.getChannels(),
      statistics: this.getStatistics() };
  }

  // A driver checkpoint is only valid after a completed synchronous call.
  // Returned commands may still be pending in a caller's scheduler: that
  // queue/cursor, GF1 state and adapter frontier must be checkpointed separately.
  // Keep getState() unchanged for the existing independent source comparisons.
  saveState() {
    if (!this.#checkpointReady || this.#pending.some(value => value !== null)) {
      throw new Error('Cannot checkpoint an incomplete STMIK driver call');
    }
    return { version: 1, boundary: 'complete', pendingStarts: [...this.#pending], ...this.getState() };
  }

  restoreState(state) {
    checkpointRecord(state, ['version', 'boundary', 'pendingStarts', 'cursor', 'busy', 'channels', 'statistics'], 'Driver checkpoint');
    if (state.version !== 1 || state.boundary !== 'complete') {
      throw new RangeError('Unsupported STMIK driver checkpoint version or continuation');
    }
    if (!Array.isArray(state.pendingStarts) || state.pendingStarts.length !== SLOTS
      || Array.from(state.pendingStarts).some(value => value !== null)) {
      throw new RangeError('Driver checkpoint requires 16 empty pending starts');
    }
    const cursor = integer(state.cursor, SLOTS - 1, 'Checkpoint allocation cursor');
    if (!Array.isArray(state.busy) || state.busy.length !== SLOTS) {
      throw new RangeError('Driver checkpoint requires 16 busy flags');
    }
    const busy = Array.from(state.busy, value => {
      if (typeof value !== 'boolean') throw new TypeError('Checkpoint busy flags must be boolean');
      return value;
    });
    if (!Array.isArray(state.channels) || state.channels.length !== SLOTS) {
      throw new RangeError('Driver checkpoint requires 16 channel records');
    }
    const allocated = new Set();
    const channels = Array.from(state.channels, (record, slot) => {
      checkpointRecord(record, ['hardwareVoice', 'rampMode', 'cachedPosition'], `Checkpoint slot ${slot}`);
      const hardwareVoice = integer(record.hardwareVoice, NONE, 'Checkpoint hardware voice');
      const rampMode = integer(record.rampMode, NONE, 'Checkpoint ramp mode');
      const cachedPosition = integer(record.cachedPosition, MAX_UINT32, 'Checkpoint cached position');
      if (hardwareVoice !== NONE) {
        if (hardwareVoice >= SLOTS || rampMode > 63 || allocated.has(hardwareVoice)) {
          throw new RangeError('Checkpoint has invalid or duplicate allocated voice state');
        }
        allocated.add(hardwareVoice);
      } else if (rampMode !== 64 && rampMode !== NONE) {
        throw new RangeError('Unallocated checkpoint slot requires the initial or quiet ramp sentinel');
      }
      return { hardwareVoice, rampMode, cachedPosition };
    });
    if (busy.some((value, voice) => value !== allocated.has(voice))) {
      throw new RangeError('Checkpoint busy flags disagree with allocated channels');
    }
    checkpointRecord(state.statistics, STATISTICS, 'Checkpoint statistics');
    const statistics = Object.fromEntries(STATISTICS.map(key =>
      [key, integer(state.statistics[key], Number.MAX_SAFE_INTEGER, `Checkpoint ${key}`)]));
    if (statistics.allocations < allocated.size || statistics.deferredCacheRestarts > statistics.allocations) {
      throw new RangeError('Checkpoint statistics disagree with allocation history');
    }
    const pending = Array(SLOTS).fill(null), commands = [];
    // No live mutation before every check and detached allocation has passed.
    this.#cursor = cursor;
    this.#busy = busy;
    this.#channels = channels;
    this.#statistics = statistics;
    this.#pending = pending;
    this.#commands = commands;
    this.#checkpointReady = true;
  }

  #requireCounterRoom(increments) {
    if (!this.#checkpointReady) throw new Error('Reset or restore after an incomplete STMIK driver call');
    // Reserve the worst possible increments before mutation, rather than
    // allowing diagnostic counters to lose precision halfway through a call.
    for (const [key, count] of Object.entries(increments)) {
      if (this.#statistics[key] > Number.MAX_SAFE_INTEGER - count) {
        throw new RangeError(`STMIK ${key} counter has insufficient exact-integer capacity`);
      }
    }
  }

  #word(voice, register, value, sourceIp) {
    this.#commands.push({ voice, register, value: value & 0xffff, sourceIp });
  }

  #byte(voice, register, value, sourceIp) {
    this.#word(voice, register, (value & 255) << 8, sourceIp);
  }

  #volume(voice, state, oldVolume, newVolume) {
    if (oldVolume === newVolume) return;
    state.rampMode = newVolume;
    const current = STMIK_GUS_VOLUME_TABLE[oldVolume];
    const target = STMIK_GUS_VOLUME_TABLE[newVolume];
    if (current > target) {
      this.#byte(voice, 7, target >>> 8, 0x6697);
      this.#byte(voice, 8, current >>> 8, 0x66a9);
      this.#byte(voice, 6, 9, 0x66b9);
      this.#word(voice, 9, current, 0x66c9);
      this.#word(voice, 9, current, 0x66e0);
      this.#byte(voice, 13, 64, 0x66f0);
      this.#byte(voice, 13, 64, 0x6707);
    } else {
      if (current < target) {
        this.#byte(voice, 7, current >>> 8, 0x671a);
        this.#byte(voice, 8, target >>> 8, 0x672c);
        this.#byte(voice, 6, 9, 0x673c);
      }
      this.#word(voice, 9, current, 0x674c);
      this.#word(voice, 9, current, 0x6763);
      this.#byte(voice, 13, 0, 0x6773);
      this.#byte(voice, 13, 0, 0x678a);
    }
  }

  #allocate() {
    for (let i = 0; i < SLOTS; i++) {
      this.#cursor = (this.#cursor + 1) % SLOTS;
      if (!this.#busy[this.#cursor]) return this.#cursor;
    }
    throw new RangeError('STMIK allocation-pressure hardware-status polling is not implemented');
  }

  #channel(record, state) {
    let voice = state.hardwareVoice;
    if (voice !== NONE) {
      if (state.cachedPosition === record.commandPosition) {
        this.#word(voice, 1, record.speed >>> 6, 0x71c0);
        this.#volume(voice, state, state.rampMode, record.mixedVolume);
        return;
      }
      state.cachedPosition = record.commandPosition;
      this.#volume(voice, state, state.rampMode, 64);
      this.#busy[voice] = false;
    }
    // First allocation bypasses the cache store, allowing the released
    // driver's extra restart on a later dirty commit without a new note.
    voice = this.#allocate();
    if ((record.sampleEnd & 0xffff) === 0) {
      this.#busy[voice] = false;
      state.hardwareVoice = NONE;
      this.#statistics.emptyAllocations++;
      return;
    }
    this.#statistics.allocations++;
    this.#busy[voice] = true;
    state.hardwareVoice = voice;
    this.#byte(voice, 0, 2, 0x7037);
    this.#word(voice, 9, 0, 0x7048);
    this.#word(voice, 9, 0, 0x7060);
    this.#byte(voice, 12, record.physicalChannel < 8 ? 2 : 13, 0x7078);
    this.#byte(voice, 0, 2, 0x7088);
    const base = (record.sampleBase & 0xffff) * 16384;
    // Keep global-RAM addresses and oversized Oxx starts. No per-instrument
    // clamping/wrapping: the released program can start beyond nominal END.
    const end = (record.sampleEnd * 512 + base) >>> 0;
    const oneShot = (record.sampleLoop & 0xffff) === 0xffff;
    const loop = ((oneShot ? 0 : record.sampleLoop) * 512 + base) >>> 0;
    const position = (record.commandPosition * 512 + base) >>> 0;
    for (const [register, value, ip] of [
      [4, end >>> 16, 0x70b2], [5, end, 0x70c2],
      [2, loop >>> 16, 0x70ea], [3, loop, 0x70fa],
      [10, position >>> 16, 0x711a], [11, position, 0x712a],
      [10, position >>> 16, 0x714e], [11, position, 0x715e],
    ]) this.#word(voice, register, value, ip);
    this.#word(voice, 1, record.speed >>> 6, 0x7176);
    this.#pending[voice] = oneShot ? 0 : 8;
    this.#volume(voice, state, record.mixedVolume === 1 ? 2 : 1, record.mixedVolume);
  }

  #startPending() {
    for (let voice = 0; voice < SLOTS; voice++) {
      const value = this.#pending[voice];
      if (value !== null) {
        this.#byte(voice, 0, value, 0x684a + 60 * voice);
        this.#byte(voice, 0, value, 0x6861 + 60 * voice);
        this.#pending[voice] = null;
      }
    }
  }

  commit(logical) {
    if (!Array.isArray(logical) || logical.length !== SLOTS) {
      throw new RangeError('A commit requires exactly 16 physical channel slots');
    }
    const records = Array.from(logical, logicalChannel); // Validate before mutation, including holes.
    this.#requireCounterRoom({ allocations: SLOTS, emptyAllocations: SLOTS, deferredCacheRestarts: SLOTS });
    this.#checkpointReady = false;
    this.#commands = [];
    for (let slot = 0; slot < SLOTS; slot++) {
      const record = records[slot], state = this.#channels[slot];
      if (record.resetPositionCache) state.cachedPosition = MAX_UINT32;
      if (!record.dirty) continue;
      if (state.hardwareVoice !== NONE && (record.sampleEnd & 0xffff)
        && state.cachedPosition !== record.commandPosition && !record.resetPositionCache) {
        this.#statistics.deferredCacheRestarts++;
      }
      this.#channel(record, state);
    }
    this.#startPending();
    this.#checkpointReady = true;
    return { commands: this.#commands, channels: this.getChannels() };
  }

  shutdown() {
    // Source 5625..5660 marks all 48 records dirty and zeros these command
    // fields. The first 16 carry state; the other 32 still traverse allocation.
    this.#requireCounterRoom({ emptyAllocations: 48 });
    this.#checkpointReady = false;
    this.#commands = [];
    for (let slot = 0; slot < 48; slot++) {
      const state = slot < SLOTS ? this.#channels[slot] : initialChannel();
      state.cachedPosition = 0;
      this.#channel({ physicalChannel: slot, mixedVolume: 0, commandPosition: 0,
        sampleEnd: 0, sampleLoop: 0, sampleBase: 0, speed: 0 }, state);
    }
    this.#startPending();
    this.#checkpointReady = true;
    return { commands: this.#commands, channels: this.getChannels() };
  }
}
