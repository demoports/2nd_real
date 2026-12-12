import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { prepareNormal486GusPlan, exportGusSourcePlan } from '../../js/audio/SecondRealityGusPlan.js';
import { encodeGusPlanCommands, decodeGusPlanCommands } from '../../js/audio/SecondRealityGusPlanCodec.js';
import { loadCompiledNormal486GusPlan, decodeCompiledNormal486GusPlan, COMPILED_GUS_CANONICAL_PLAN_ID,
  COMPILED_GUS_PLAN_URL } from '../../js/audio/SecondRealityGusCompiledPlan.js';
import { COMPILED_NORMAL_486_GUS_PLAN as manifest } from '../../js/audio/SecondRealityGusCompiledPlanManifest.js';
import { SecondRealityGusProvider } from '../../js/audio/SecondRealityGusProvider.js';

const pack = fs.readFileSync(new URL('../../data/MAIN/DATA/REALITY.FC', import.meta.url));
const compressed = fs.readFileSync(new URL('../../data/audio/normal486-gus-plan.bin.gz', import.meta.url));
const raw = new Uint8Array(gunzipSync(compressed));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
let sourcePlan, compiledPlan;
before(async () => {
  [sourcePlan, compiledPlan] = await Promise.all([
    prepareNormal486GusPlan(pack), decodeCompiledNormal486GusPlan(compressed, pack),
  ]);
});

test('compiled artifact is exactly current source commands, RAM, masks and canonical plan', () => {
  assert.equal(sourcePlan.id, COMPILED_GUS_CANONICAL_PLAN_ID);
  assert.equal(compiledPlan.id, sourcePlan.id);
  assert.deepEqual(exportGusSourcePlan(compiledPlan), exportGusSourcePlan(sourcePlan));
  assert.deepEqual(encodeGusPlanCommands(exportGusSourcePlan(sourcePlan)), raw);
  assert.equal(raw.length, manifest.decodedBytes);
  assert.equal(sha(raw), manifest.sha256);
  assert.equal(compressed.length, manifest.compressedBytes);
  assert.equal(sha(compressed), manifest.compressedSha256);
});

test('restored initial frontier and future output are unchanged by compilation', () => {
  const source = new SecondRealityGusProvider(sourcePlan);
  const compiled = new SecondRealityGusProvider(compiledPlan);
  source.prepare(); compiled.prepare();
  assert.deepEqual(compiled.saveState(), source.saveState());
  const expected = new Float64Array(88200), actual = new Float64Array(88200);
  source.renderFrames(44100, expected); compiled.renderFrames(44100, actual);
  assert.deepEqual(actual, expected);
  assert.deepEqual(compiled.saveState(), source.saveState());
});

test('raw HTTP-decoded and gzip assets produce the same private plan', async () => {
  const decoded = await decodeCompiledNormal486GusPlan(raw, pack);
  assert.deepEqual(exportGusSourcePlan(decoded), exportGusSourcePlan(compiledPlan));
});

test('score and byte inputs are copied before asynchronous authentication', async () => {
  const score = new Uint8Array(pack), asset = new Uint8Array(compressed);
  const pending = decodeCompiledNormal486GusPlan(asset, score);
  score.fill(0); asset.fill(0);
  assert.deepEqual(exportGusSourcePlan(await pending), exportGusSourcePlan(compiledPlan));
});

test('changed score, altered assets and truncated/extra payloads cannot load', async () => {
  const changedScore = new Uint8Array(pack); changedScore[10] ^= 1;
  await assert.rejects(decodeCompiledNormal486GusPlan(compressed, changedScore), /authenticated release score/);
  for (const input of [compressed.subarray(0, compressed.length - 1), raw.subarray(0, raw.length - 1),
    new Uint8Array(raw.length + 1), Uint8Array.from(raw, (value, index) => index === 200 ? value ^ 1 : value)]) {
    await assert.rejects(decodeCompiledNormal486GusPlan(input, pack));
  }
});

test('default fetch receives cancellation and accepts gzip or decoded server responses', async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  for (const bytes of [compressed, raw]) {
    const controller = new AbortController();
    let calls = 0;
    globalThis.fetch = async (url, options) => {
      calls++;
      assert.equal(String(url), String(COMPILED_GUS_PLAN_URL));
      assert.equal(options.signal, controller.signal);
      return new Response(bytes);
    };
    const plan = await loadCompiledNormal486GusPlan(pack, { signal: controller.signal });
    assert.equal(plan.id, sourcePlan.id); assert.equal(calls, 1);
  }
  globalThis.fetch = async () => new Response('missing', { status: 404 });
  await assert.rejects(loadCompiledNormal486GusPlan(pack), /404/);
});

test('pre-cancelled and in-flight fetch aborts reject without a slow fallback', async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const stopped = new AbortController(); stopped.abort();
  globalThis.fetch = () => { throw new Error('Unexpected fetch'); };
  await assert.rejects(loadCompiledNormal486GusPlan(pack, { signal: stopped.signal }), { name: 'AbortError' });
  await assert.rejects(decodeCompiledNormal486GusPlan(compressed, pack, { signal: stopped.signal }), { name: 'AbortError' });
  const active = new AbortController();
  globalThis.fetch = (_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    active.abort();
  });
  await assert.rejects(loadCompiledNormal486GusPlan(pack, { signal: active.signal }), { name: 'AbortError' });
});

function smallRecord() {
  return { id: 'codec-fixture', metadata: {}, times: new Float64Array([0, 128 * 441, 129 * 441]),
    targets: new Uint16Array([1, 0x204, 0xffff]), values: new Uint16Array([65535, 300, 2]),
    sourceIps: new Uint16Array([0x1234, 0x7000, 0]) };
}

test('codec uses exact canonical cycle deltas and explicit little-endian columns', () => {
  const record = smallRecord(), bytes = encodeGusPlanCommands(record);
  const view = new DataView(bytes.buffer), start = 20 + view.getUint32(8, true);
  assert.equal(view.getUint32(12, true), 3);
  assert.equal(view.getUint32(16, true), 4);
  assert.deepEqual(bytes.slice(start, start + 4), new Uint8Array([0, 0x80, 1, 1]));
  assert.deepEqual(bytes.slice(start + 4, start + 10), new Uint8Array([1, 0, 4, 2, 255, 255]));
  const decoded = decodeGusPlanCommands(bytes);
  for (const key of ['times', 'targets', 'values', 'sourceIps']) assert.deepEqual(decoded[key], record[key]);
  // A nonzero Uint8Array byteOffset must be respected by every section.
  const wrapper = new Uint8Array(bytes.length + 17); wrapper.set(bytes, 9);
  assert.deepEqual(decodeGusPlanCommands(wrapper.subarray(9, 9 + bytes.length)), decoded);
});

test('codec rejects invalid sizes, noncanonical/truncated varints and trailing bytes', () => {
  const valid = encodeGusPlanCommands(smallRecord());
  const deltaStart = 20 + new DataView(valid.buffer).getUint32(8, true);
  const mutations = [
    bytes => { bytes[0] ^= 1; },
    bytes => new DataView(bytes.buffer).setUint32(8, 0, true),
    bytes => new DataView(bytes.buffer).setUint32(8, 16385, true),
    bytes => new DataView(bytes.buffer).setUint32(12, 2000001, true),
    bytes => new DataView(bytes.buffer).setUint32(12, 0, true),
    bytes => new DataView(bytes.buffer).setUint32(16, 2, true),
    bytes => { bytes[20] = 255; }, // Invalid UTF-8, before parsing JSON.
    bytes => { bytes[deltaStart + 2] = 0; }, // Redundant zero high group.
    bytes => { bytes[deltaStart + 3] = 0x80; }, // Unterminated final value.
  ];
  for (const mutate of mutations) {
    const bytes = valid.slice(); mutate(bytes);
    assert.throws(() => decodeGusPlanCommands(bytes));
  }
  assert.throws(() => decodeGusPlanCommands(valid.subarray(0, valid.length - 1)));
  const extra = new Uint8Array(valid.length + 1); extra.set(valid);
  assert.throws(() => decodeGusPlanCommands(extra));
});

test('encoder rejects backward/nonintegral/overflowing cycles and inconsistent columns', () => {
  for (const times of [[441, 0, 0], [0, 1, 441], [0, 441, Infinity], [0, 441, Number.MAX_SAFE_INTEGER + 1]]) {
    assert.throws(() => encodeGusPlanCommands({ ...smallRecord(), times: Float64Array.from(times) }));
  }
  assert.throws(() => encodeGusPlanCommands({ ...smallRecord(), values: new Uint16Array(1) }));
});
