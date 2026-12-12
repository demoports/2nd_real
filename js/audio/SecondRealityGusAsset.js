import { stmikGusSha256 } from './StmikGusTimingProfileCodec.js';

// Some static servers deliver the .gz file as bytes; others use HTTP
// Content-Encoding and fetch returns the already expanded payload.
export async function decodeGusAsset(bytes, { decodedBytes, sha256, signal }) {
  signal?.throwIfAborted();
  let data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (data[0] === 0x1f && data[1] === 0x8b) {
    const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'), { signal });
    const reader = stream.getReader();
    data = new Uint8Array(decodedBytes);
    let offset = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value.length > data.length - offset) {
          await reader.cancel();
          throw new Error('GUS asset exceeds the expected size');
        }
        data.set(value, offset);
        offset += value.length;
      }
    } finally {
      reader.releaseLock();
    }
    if (offset !== data.length) throw new Error('Incomplete GUS asset');
  }
  if (data.length !== decodedBytes || await stmikGusSha256(data) !== sha256) {
    throw new Error('GUS asset does not match the release fingerprint');
  }
  signal?.throwIfAborted();
  return data;
}

export async function readGusAsset(url, options) {
  const response = await fetch(url, { signal: options.signal });
  if (!response.ok) throw new Error(`Could not load ${url}: HTTP ${response.status}`);
  return decodeGusAsset(await response.arrayBuffer(), options);
}
