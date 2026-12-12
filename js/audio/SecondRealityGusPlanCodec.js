// Source commands only. GUSPLAN1 / LE headerBytes,eventCount,deltaBytes /
// JSON / canonical ULEB128 CPU-cycle deltas / LE Uint16 target,value,sourceIP.
const MAGIC = new TextEncoder().encode('GUSPLAN1');
function integer(value, minimum, maximum, label) {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(`Invalid compiled GUS ${label}`);
  }
  return value;
}
/** Parse an authenticated command container. The caller reconstructs RAM and
 * authenticates the complete plan. Reject malformed lengths/deltas/trailers.
 */
export function decodeGusPlanCommands(bytes) {
  if (!(bytes instanceof Uint8Array)) throw new TypeError('Compiled GUS plan requires bytes');
  if (bytes.length < 20 || MAGIC.some((value, index) => bytes[index] !== value)) {
    throw new Error('Invalid compiled GUS magic/header');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerLength = integer(view.getUint32(8, true), 1, 16384, 'header length');
  const eventCount = integer(view.getUint32(12, true), 1, 2000000, 'event count');
  const deltaLength = integer(view.getUint32(16, true), eventCount, eventCount * 8, 'delta length');
  if (bytes.length !== 20 + headerLength + deltaLength + eventCount * 6) {
    throw new Error('Truncated or trailing compiled GUS payload');
  }
  const headerText = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(20, 20 + headerLength));
  const record = JSON.parse(headerText);
  if (!record || record.version !== 1 || typeof record.id !== 'string' || !record.metadata) {
    throw new Error('Invalid compiled GUS identity');
  }
  const times = new Float64Array(eventCount);
  let offset = 20 + headerLength;
  let cycle = 0;
  const deltaEnd = offset + deltaLength;
  for (let index = 0; index < eventCount; index++) {
    let value = 0;
    let multiplier = 1;
    let byteCount = 0;
    let last;
    do {
      if (offset >= deltaEnd || byteCount++ === 8) throw new Error('Truncated or oversized GUS delta');
      last = bytes[offset++];
      value += (last & 127) * multiplier;
      multiplier *= 128;
    } while (last & 128);
    if (byteCount > 1 && last === 0) throw new Error('Noncanonical GUS delta');
    integer(value, 0, Math.floor(Number.MAX_SAFE_INTEGER / 441), 'cycle delta');
    cycle = integer(cycle + value, 0, Math.floor(Number.MAX_SAFE_INTEGER / 441), 'CPU cycle');
    times[index] = cycle * 441;
  }
  if (offset !== deltaEnd) throw new Error('Extra compiled GUS deltas');
  const columns = Array.from({ length: 3 }, () => new Uint16Array(eventCount));
  for (const column of columns) {
    for (let index = 0; index < eventCount; index++) {
      column[index] = view.getUint16(offset, true);
      offset += 2;
    }
  }
  return { ...record, times, targets: columns[0], values: columns[1], sourceIps: columns[2] };
}
