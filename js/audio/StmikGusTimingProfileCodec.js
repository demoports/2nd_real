// Browser/worker-safe decoder for the source-bound normal486 execution profile.
// Authentication uses Web Crypto once; playback iteration is synchronous.
export async function stmikGusSha256(bytes) {
  if (!(bytes instanceof Uint8Array)) throw new TypeError('Expected bytes for SHA-256');
  if (!globalThis.crypto?.subtle) throw new Error('Web Crypto SHA-256 is required for GUS timing');
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, value => value.toString(16).padStart(2, '0')).join('');
}

export function decodeStmikGusBase64(encoded, expectedLength) {
  if (typeof encoded !== 'string' || !Number.isSafeInteger(expectedLength) || expectedLength < 0
    || encoded.length !== 4 * Math.ceil(expectedLength / 3)) throw new RangeError('Invalid GUS profile encoding length');
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const result = new Uint8Array(expectedLength);
  let output = 0;
  for (let index = 0; index < encoded.length; index += 4) {
    const final = index + 4 === encoded.length;
    const a = alphabet.indexOf(encoded[index]), b = alphabet.indexOf(encoded[index + 1]);
    const c = encoded[index + 2] === '=' ? -2 : alphabet.indexOf(encoded[index + 2]);
    const d = encoded[index + 3] === '=' ? -2 : alphabet.indexOf(encoded[index + 3]);
    if (a < 0 || b < 0 || c === -1 || d === -1 || (!final && (c < 0 || d < 0))
      || (c === -2 && (d !== -2 || (b & 15))) || (d === -2 && c >= 0 && (c & 3))) {
      throw new RangeError('Invalid canonical GUS profile base64');
    }
    if (output >= result.length) throw new RangeError('Extra GUS profile bytes');
    result[output++] = (a << 2) | (b >>> 4);
    if (c >= 0) {
      if (output >= result.length) throw new RangeError('Extra GUS profile bytes');
      result[output++] = (b << 4) | (c >>> 2);
      if (d >= 0) {
        if (output >= result.length) throw new RangeError('Extra GUS profile bytes');
        result[output++] = (c << 6) | d;
      }
    }
  }
  if (output !== expectedLength) throw new RangeError('Truncated GUS profile bytes');
  return result;
}

export async function decodeStmikGusTimingProfile(encoded, metadata) {
  if (metadata?.schemaVersion !== 1 || metadata.profileId !== 'normal486-stmik-driver-v1'
    || metadata.program !== 'normal' || metadata.pacing !== '486dx33' || metadata.looping !== false
    || metadata.cpuCyclesPerMs !== 12019 || metadata.records !== 48802
    || metadata.activeTicks !== 48799 || metadata.shutdowns !== 3 || metadata.writes !== 924290) {
    throw new RangeError('Unsupported GUS timing profile');
  }
  const bytes = decodeStmikGusBase64(encoded, metadata.packedBytes);
  if (await stmikGusSha256(bytes) !== metadata.packedSha256) throw new Error('GUS timing profile SHA-256 mismatch');
  let offset = 0;
  const byte = () => {
    if (offset >= bytes.length) throw new RangeError('Truncated GUS timing profile');
    return bytes[offset++];
  };
  const integer = () => {
    let value = 0, scale = 1, count = 0, digit;
    do {
      digit = byte(); count++;
      value += (digit & 127) * scale;
      if (!Number.isSafeInteger(value) || count > 8) throw new RangeError('Unsafe GUS timing integer');
      scale *= 128;
    } while (digit & 128);
    if (count > 1 && digit === 0) throw new RangeError('Noncanonical GUS timing integer');
    return value;
  };
  for (const expected of [83, 82, 71, 84, 1]) if (byte() !== expected) throw new RangeError('Invalid GUS timing header');
  const dictionaryCount = integer();
  if (dictionaryCount !== metadata.branchPaths || dictionaryCount > 48802) throw new RangeError('Invalid source branch dictionary');
  const dictionary = [];
  for (let index = 0; index < dictionaryCount; index++) {
    const bits = integer();
    if (bits < 1 || bits > 8192) throw new RangeError('Invalid source branch length');
    const values = Array.from({ length: Math.ceil(bits / 8) }, byte);
    if ((bits & 7) && values.at(-1) >>> (bits & 7)) throw new RangeError('Nonzero source branch padding');
    dictionary.push(`${bits.toString(16)}:${values.map(v => v.toString(16).padStart(2, '0')).join('')}`);
  }
  if (new Set(dictionary).size !== dictionary.length) throw new RangeError('Duplicate source branch dictionary entry');
  const count = integer();
  if (count !== metadata.records) throw new RangeError('Invalid GUS timing record count');
  const records = [];
  let entryCpuCycle = 0, slices = 0;
  for (let index = 0; index < count; index++) {
    const delta = integer(), instructions = integer(), ioCycles = integer(), branch = integer(), sliceCount = integer();
    entryCpuCycle += delta;
    if (!delta || !Number.isSafeInteger(entryCpuCycle) || !instructions || instructions > 1000000
      || ioCycles > 10000000 || branch >= dictionary.length || sliceCount > 1000000) {
      throw new RangeError('Invalid GUS timing record');
    }
    const sliceOffsets = [];
    let sourceInstruction = 0;
    for (let item = 0; item < sliceCount; item++) {
      sourceInstruction += integer();
      if (sourceInstruction > instructions) throw new RangeError('CPU slice exceeds source path');
      sliceOffsets.push(sourceInstruction);
    }
    const endpointCpuCycle = entryCpuCycle + instructions + ioCycles + sliceCount;
    if (!Number.isSafeInteger(endpointCpuCycle)) throw new RangeError('Unsafe GUS timing endpoint');
    records.push(Object.freeze({ entryCpuCycle, instructions, ioCycles, branchKey: dictionary[branch],
      sliceOffsets: Object.freeze(sliceOffsets), endpointCpuCycle }));
    slices += sliceCount;
  }
  if (offset !== bytes.length || slices !== metadata.slices) throw new RangeError('Extra bytes or missing CPU slices');
  for (let index = 1; index < records.length; index++) {
    if (records[index].entryCpuCycle <= records[index - 1].endpointCpuCycle) throw new RangeError('Overlapping GUS dispatcher invocations');
  }
  return Object.freeze(records);
}

// Slice counter is sampled BEFORE the next instruction. OUT writes count
// strict predecessors; the endpoint watch includes a slice at its own counter.
export function stmikGusSliceCount(sliceOffsets, instructionOffset, endpoint = false) {
  let low = 0, high = sliceOffsets.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (sliceOffsets[middle] < instructionOffset || (endpoint && sliceOffsets[middle] === instructionOffset)) low = middle + 1;
    else high = middle;
  }
  return low;
}
