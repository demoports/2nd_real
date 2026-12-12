// Independent row/instrument reader: no replay state or PCM alignment input.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
export function parseS3m(input) {
  const bytes = Buffer.from(input), u16 = at => bytes.readUInt16LE(at), u32 = at => bytes.readUInt32LE(at);
  assert.equal(bytes.toString('ascii', 44, 48), 'SCRM');
  const orders = Array.from(bytes.subarray(96, 96 + u16(32)));
  const channels = Array.from(bytes.subarray(64, 96), (setting, physicalChannel) => ({ physicalChannel, setting }))
    .filter(channel => channel.setting < 16);
  const channelMap = new Map(channels.map((channel, index) => [channel.physicalChannel, index]));
  let table = 96 + orders.length;
  const instruments = Array.from({ length: u16(34) }, (_, index) => {
    const at = u16(table + index * 2) * 16;
    return { instrument: index + 1, type: bytes[at], length: u32(at + 16),
      loopStart: u32(at + 20), loopEnd: u32(at + 24), volume: bytes[at + 28],
      flags: bytes[at + 31], c2Rate: u32(at + 32), name: bytes.toString('ascii', at + 48, at + 76).replace(/\0.*$/, '').trimEnd() };
  });
  table += instruments.length * 2;
  const patterns = Array.from({ length: u16(36) }, (_, pattern) => {
    let at = u16(table + pattern * 2) * 16 + 2;
    const rows = Array.from({ length: 64 }, () => Array(channels.length).fill(null));
    let row = 0;
    while (row < 64) {
      const token = bytes[at++];
      if (token === 0) { row++; continue; }
      const value = { note: null, instrument: null, volume: null, effect: null, parameter: null };
      if (token & 32) { value.note = bytes[at++]; value.instrument = bytes[at++]; }
      if (token & 64) value.volume = bytes[at++];
      if (token & 128) { value.effect = bytes[at++]; value.parameter = bytes[at++]; }
      const channel = channelMap.get(token & 31);
      if (channel !== undefined) rows[row][channel] = value;
    }
    return rows;
  });
  return { sha256: createHash('sha256').update(bytes).digest('hex'), orders, channels, instruments, patterns };
}
