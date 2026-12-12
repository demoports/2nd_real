import { stmikGusSha256 } from './StmikGusTimingProfileCodec.js';
import { GF1_RAM_BYTES } from './GravisUltrasound.js';

// Exact common timebase: 1/441 of a 12,019,000 Hz CPU cycle.
export const GUS_TIME_UNITS_PER_CPU_CYCLE = 441;
export const GUS_VOICE_SLOT_TIME_UNITS = 8585;
export const GUS_CANONICAL_FRAME_TIME_UNITS = 120190;
export const GUS_CANONICAL_ORIGIN_CPU_CYCLE = 47746780;
export const GUS_CANONICAL_DURATION_FRAMES = 43488678;
export const GUS_VENDOR_SERVICE_POLICY = 'cycle-zero-whole-frame-before-service-v1';

const DATA = new WeakMap(), RAM_EVENT = 0xffff;
const integer = (v, min, max, label) => {
  if (!Number.isSafeInteger(v) || v < min || v > max) throw new RangeError(`Invalid ${label}`);
  return v;
};
const clone = value => JSON.parse(JSON.stringify(value));
function freeze(value) {
  if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
}
const bytes = view => new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
async function digest(record) {
  const arrays = [record.times, record.targets, record.values, record.sourceIps,
    ...record.ramVersions.flatMap(v => [v.bytes, v.known])];
  const hashes = await Promise.all(arrays.map(v => stmikGusSha256(bytes(v))));
  return stmikGusSha256(new TextEncoder().encode(JSON.stringify([record.metadata, hashes])));
}

class SourcePlan {
  constructor(record) {
    DATA.set(this, record);
    this.id = record.id;
    this.metadata = freeze(clone(record.metadata));
    this.eventCount = record.times.length;
    this.ramVersionCount = record.ramVersions.length;
    this.originTime = record.metadata.originCpuCycle * GUS_TIME_UNITS_PER_CPU_CYCLE;
    this.durationFrames = record.metadata.durationFrames;
    this.endTime = this.originTime + this.durationFrames * GUS_CANONICAL_FRAME_TIME_UNITS;
    Object.freeze(this);
  }
  eventTime(index) {
    integer(index, 0, this.eventCount - 1, 'event index');
    return DATA.get(this).times[index];
  }
  event(index) {
    integer(index, 0, this.eventCount - 1, 'event index');
    const d = DATA.get(this), target = d.targets[index];
    return target === RAM_EVENT
      ? { kind: 'ram-upload', time: d.times[index], ramVersion: d.values[index] }
      : { kind: 'register', time: d.times[index], voice: target >>> 8,
        register: target & 255, value: d.values[index], sourceIp: d.sourceIps[index] };
  }
  cursorAt(time) {
    integer(time, 0, Number.MAX_SAFE_INTEGER, 'event time');
    const a = DATA.get(this).times;
    let low = 0, high = a.length;
    while (low < high) { const mid = (low + high) >>> 1; if (a[mid] <= time) low = mid + 1; else high = mid; }
    return low;
  }
  ramVersionAt(cursor) {
    integer(cursor, 0, this.eventCount, 'event cursor');
    let version = 0;
    for (const index of this.metadata.uploadEventIndices) { if (index >= cursor) break; version++; }
    return version;
  }
  knownByte(version, address) {
    return DATA.get(this).ramVersions[integer(version, 0, this.ramVersionCount - 1, 'RAM version')]
      .known[integer(address, 0, GF1_RAM_BYTES - 1, 'RAM address')] === 1;
  }
  copyRAM(version) {
    return DATA.get(this).ramVersions[integer(version, 0, this.ramVersionCount - 1, 'RAM version')].bytes.slice();
  }
}

export const isGusSourcePlan = plan => DATA.has(plan);

/** Pack source-generated commands, never observed command values or PCM.
 * RAM uploads are explicitly placed after the preceding final data OUT. Their
 * safety is checked against all 32 live voices by the provider, not assumed.
 */
export async function packGusSourcePlan(groups, options = {}) {
  const originCpuCycle = integer(options.originCpuCycle ?? GUS_CANONICAL_ORIGIN_CPU_CYCLE,
    0, Math.floor(Number.MAX_SAFE_INTEGER / 441), 'origin cycle');
  const durationFrames = integer(options.durationFrames ?? GUS_CANONICAL_DURATION_FRAMES,
    1, 0x7fffffff, 'duration');
  integer(originCpuCycle * 441 + durationFrames * 120190, 0, Number.MAX_SAFE_INTEGER, 'endpoint');
  let capacity = integer(options.capacity ?? 1024, 1, 2000000, 'capacity');
  let times = new Float64Array(capacity), targets = new Uint16Array(capacity),
    values = new Uint16Array(capacity), sourceIps = new Uint16Array(capacity);
  let length = 0, previousWriteCycle = null, writes = 0;
  const groupKinds = {}, uploads = [], uploadEventIndices = [];
  const ramVersions = [{ bytes: new Uint8Array(GF1_RAM_BYTES), known: new Uint8Array(GF1_RAM_BYTES) }];
  function add(time, target, value, sourceIp = 0) {
    integer(time, 0, Number.MAX_SAFE_INTEGER, 'event time');
    if (length && time < times[length - 1]) throw new Error('GUS events are not ordered');
    if (length === capacity) {
      if (capacity === 2000000) throw new RangeError('Too many GUS events');
      capacity = Math.min(2000000, capacity * 2);
      const grow = a => { const b = new a.constructor(capacity); b.set(a); return b; };
      times = grow(times); targets = grow(targets); values = grow(values); sourceIps = grow(sourceIps);
    }
    times[length] = time; targets[length] = target; values[length] = value; sourceIps[length++] = sourceIp;
  }
  for (const group of groups) {
    if (!group || !Array.isArray(group.commands)) throw new TypeError('Invalid source group');
    groupKinds[group.kind] = (groupKinds[group.kind] ?? 0) + 1;
    if (group.commands.length && group.timing?.supported !== true) throw new Error('Untimed register commands');
    for (const command of group.commands) {
      const { register, value, voice, sourceIp, cpuCycle } = command;
      integer(register, 0, 255, 'register'); integer(value, 0, 65535, 'register word');
      integer(voice, 0, 31, 'voice'); integer(sourceIp, 0, 65535, 'source IP');
      integer(cpuCycle, 0, Math.floor(Number.MAX_SAFE_INTEGER / 441), 'write cycle');
      if (register > 14 && register !== 76) throw new Error('Unsupported source register');
      if ((register === 0 || register === 13) && (value & 0x400)) throw new Error('Unsupported GF1 mode');
      if (register === 14 && ![14, 16].includes(((value >>> 8) & 31) + 1)) throw new Error('Unsupported voice count');
      add(cpuCycle * 441, voice * 256 + register, value, sourceIp);
      previousWriteCycle = cpuCycle; writes++;
    }
    if (group.kind === 'ram-upload') {
      if (previousWriteCycle === null || group.commands.length || !Array.isArray(group.uploads)) throw new Error('Invalid RAM upload group');
      const previous = ramVersions.at(-1), version = { bytes: previous.bytes.slice(), known: previous.known.slice() };
      let knownBytes = 0, unknownBytes = 0;
      for (const upload of group.uploads) {
        const address = integer(upload.address, 0, GF1_RAM_BYTES, 'upload address');
        if (!(upload.bytes instanceof Uint8Array) || !(upload.knownMask instanceof Uint8Array)
          || upload.bytes.length !== upload.knownMask.length || upload.bytes.length > GF1_RAM_BYTES - address) throw new Error('Invalid RAM upload bytes');
        for (const bit of upload.knownMask) { if (bit !== 0 && bit !== 1) throw new Error('Invalid known-byte mask'); knownBytes += bit; unknownBytes += 1 - bit; }
        version.bytes.set(upload.bytes, address); version.known.set(upload.knownMask, address);
      }
      const ramVersion = ramVersions.length;
      if (ramVersion > 65535) throw new Error('Too many RAM versions');
      ramVersions.push(version); uploadEventIndices.push(length);
      add(previousWriteCycle * 441, RAM_EVENT, ramVersion);
      uploads.push({ song: group.song, ramVersion, cpuCycle: previousWriteCycle, knownBytes, unknownBytes,
        timing: 'aggregate-after-preceding-last-data-out' });
    }
  }
  if (!length) throw new Error('Empty GUS source plan');
  const record = { metadata: { version: 1, policy: GUS_VENDOR_SERVICE_POLICY, originCpuCycle, durationFrames,
    sourceFingerprint: options.sourceFingerprint ?? 'synthetic-source-program', writes, groupKinds, uploads, uploadEventIndices },
    times: times.slice(0, length), targets: targets.slice(0, length), values: values.slice(0, length),
    sourceIps: sourceIps.slice(0, length), ramVersions };
  record.id = await digest(record);
  return new SourcePlan(record);
}

export async function prepareNormal486GusPlan(pack) {
  const { createCompleteNormal486StmikGusProgram } = await import('./SecondRealityTimedGusProgram.js');
  const program = await createCompleteNormal486StmikGusProgram(pack, { program: 'normal', pacing: '486dx33', looping: false });
  const plan = await packGusSourcePlan(program, { capacity: 925152, sourceFingerprint: 'released-normal486-source-timed-v1' });
  const k = plan.metadata.groupKinds;
  if (plan.metadata.writes !== 925149 || plan.eventCount !== 925152 || plan.ramVersionCount !== 4
    || k.active !== 48799 || k.shutdown !== 3 || k.initialization !== 21 || k['ram-upload'] !== 3 || k.lifecycle !== 11) {
    throw new Error('Incomplete normal 486 GUS plan');
  }
  return plan;
}

/** Detached transfer record. Typed arrays are copied; freezing is not used as
 * a substitute for ownership. Import requires the separately trusted plan ID.
 */
export function exportGusSourcePlan(plan) {
  if (!DATA.has(plan)) throw new TypeError('Expected private-owned GUS source plan');
  const d = DATA.get(plan);
  return { version: 1, id: d.id, metadata: clone(d.metadata), times: d.times.slice(), targets: d.targets.slice(),
    values: d.values.slice(), sourceIps: d.sourceIps.slice(),
    ramVersions: d.ramVersions.map(v => ({ bytes: v.bytes.slice(), known: v.known.slice() })) };
}

function copyTransferRecord(record, expectedId) {
  if (!record || record.version !== 1 || !/^[0-9a-f]{64}$/.test(expectedId) || record.id !== expectedId
    || record.metadata?.version !== 1 || record.metadata.policy !== GUS_VENDOR_SERVICE_POLICY) throw new Error('Invalid GUS plan identity');
  if (!(record.times instanceof Float64Array) || !(record.targets instanceof Uint16Array)
    || !(record.values instanceof Uint16Array) || !(record.sourceIps instanceof Uint16Array)
    || record.times.length < 1 || record.times.length > 2000000
    || [record.targets, record.values, record.sourceIps].some(a => a.length !== record.times.length)
    || !Array.isArray(record.ramVersions) || !record.ramVersions.length) throw new Error('Invalid GUS plan arrays');
  const ramVersions = Array.from(record.ramVersions, v => {
    if (!(v?.bytes instanceof Uint8Array) || !(v.known instanceof Uint8Array)
      || v.bytes.length !== GF1_RAM_BYTES || v.known.length !== GF1_RAM_BYTES) throw new Error('Invalid GUS RAM version');
    return { bytes: v.bytes.slice(), known: v.known.slice() };
  });
  // Copy before any asynchronous boundary or caller mutation.
  const copy = { id: record.id, metadata: clone(record.metadata), times: record.times.slice(),
    targets: record.targets.slice(), values: record.values.slice(), sourceIps: record.sourceIps.slice(), ramVersions };
  const m = copy.metadata;
  integer(m.originCpuCycle, 0, Math.floor(Number.MAX_SAFE_INTEGER / 441), 'imported origin');
  integer(m.durationFrames, 1, 0x7fffffff, 'imported duration');
  integer(m.originCpuCycle * 441 + m.durationFrames * 120190, 0, Number.MAX_SAFE_INTEGER, 'imported endpoint');
  if (!Array.isArray(m.uploadEventIndices) || !Array.isArray(m.uploads)
    || m.uploads.length !== ramVersions.length - 1 || m.uploadEventIndices.length !== m.uploads.length
    || !m.groupKinds || typeof m.groupKinds !== 'object' || typeof m.sourceFingerprint !== 'string') throw new Error('Invalid plan metadata');
  let version = 0, writes = 0;
  for (let i = 0; i < copy.times.length; i++) {
    integer(copy.times[i], 0, Number.MAX_SAFE_INTEGER, 'imported event time');
    if (copy.times[i] % 441 || (i && copy.times[i] < copy.times[i - 1])) throw new Error('Invalid event time order/units');
    const target = copy.targets[i], value = copy.values[i];
    if (target === RAM_EVENT) {
      if (!i || copy.targets[i - 1] === RAM_EVENT || copy.times[i] !== copy.times[i - 1]
        || m.uploadEventIndices[version] !== i || value !== ++version || copy.sourceIps[i] !== 0
        || m.uploads[version - 1]?.ramVersion !== version
        || m.uploads[version - 1]?.cpuCycle * 441 !== copy.times[i]) throw new Error('Invalid upload frontier');
    } else {
      const register = target & 255;
      if ((target >>> 8) > 31 || (register > 14 && register !== 76)
        || ((register === 0 || register === 13) && (value & 0x400))
        || (register === 14 && ![14,16].includes(((value >>> 8) & 31) + 1))) throw new Error('Unsupported imported register');
      writes++;
    }
  }
  if (version !== ramVersions.length - 1 || writes !== m.writes) throw new Error('Incomplete imported plan');
  for (const v of ramVersions) for (const bit of v.known) if (bit > 1) throw new Error('Invalid imported known-byte mask');
  return copy;
}

export async function importGusSourcePlan(record, expectedId) {
  const copy = copyTransferRecord(record, expectedId);
  if (await digest(copy) !== expectedId) throw new Error('GUS source plan authentication failed');
  return new SourcePlan(copy);
}

/** AudioWorklet has no WebCrypto. Use ONLY for a private message from the
 * authenticated preparation worker, with the independently retained worker ID.
 * This copies and validates structure, but intentionally makes no cryptographic
 * authentication claim. Untrusted inputs must use importGusSourcePlan instead.
 */
export function importTrustedGusSourcePlan(record, expectedId) {
  return new SourcePlan(copyTransferRecord(record, expectedId));
}
