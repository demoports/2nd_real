import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { decodeGusAsset } from '../../js/audio/SecondRealityGusAsset.js';

const data = new TextEncoder().encode('Second Reality audio setup');
const gzip = gzipSync(data);
const manifest = { decodedBytes: data.length, sha256: createHash('sha256').update(data).digest('hex') };

test('both static gzip and HTTP-decoded payloads reproduce the same pinned bytes', async () => {
  for (const bytes of [gzip, data]) assert.deepEqual(await decodeGusAsset(bytes, manifest), data);
});

test('expanded size and content must both match before any asset can be used', async () => {
  await assert.rejects(decodeGusAsset(gzip, { ...manifest, decodedBytes: data.length - 1 }), /size/);
  await assert.rejects(decodeGusAsset(gzip, { ...manifest, decodedBytes: data.length + 1 }), /Incomplete/);
  await assert.rejects(decodeGusAsset(gzipSync(data.slice().reverse()), manifest), /fingerprint/);
  await assert.rejects(decodeGusAsset(gzip, { ...manifest, signal: AbortSignal.abort() }), { name: 'AbortError' });
});
