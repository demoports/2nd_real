import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { SecondRealityGusWorkerClient } from '../../js/audio/SecondRealityGusWorkerClient.js';
import { createSecondRealityGusWorkerController, secondRealityGusPreparationBackend } from '../../js/audio/SecondRealityGusWorker.js';
import { secondRealityGusTransferables } from '../../js/audio/SecondRealityGusWorkerProtocol.js';

const turn = () => new Promise(resolve => setTimeout(resolve, 0));
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }
function backend() {
  const state = { builds: 0, disposed: 0, gate: null, seeks: [], seekGates: new Map(), ram: new Uint8Array([7, 8, 9]) };
  const implementation = {
    async prepare(pack, context) {
      state.builds++; assert.deepEqual([...pack], [1, 2, 3]);
      context.onProgress({ phase: 'plan', fraction: 0, generation: 999 });
      if (state.gate) await state.gate.promise;
      context.onProgress({ phase: 'checkpoints', fraction: 1 });
      return { id: 'fixture-plan' };
    },
    metadata: () => ({ planId: 'fixture-plan', durationFrames: 100000,
      checkpointIntervalFrames: 44100, checkpointCount: 4 }),
    assets: () => ({ ram: state.ram, alias: new Uint8Array(state.ram.buffer) }),
    async seek(session, frame, context) {
      state.seeks.push(frame);
      if (state.seekGates.has(frame)) await state.seekGates.get(frame).promise;
      context.onProgress({ phase: 'seek', frame });
      const checkpointFrame = Math.floor(frame / 44100) * 44100;
      return { planId: session.id, frame, checkpointFrame, catchUpFrames: frame - checkpointFrame,
        state: { positionFrames: frame, providerFrontier: frame + 2,
          pair: new Float64Array([frame + 0.25, frame + 1.25]), core: { ram: null } } };
    },
    dispose() { state.disposed++; },
  };
  return { state, implementation };
}

class FakeWorker extends EventTarget {
  constructor(implementation) {
    super(); this.closed = false; this.sent = []; this.replies = []; this.terminations = 0;
    this.holdPrepared = false; this.held = [];
    this.controller = createSecondRealityGusWorkerController({ backend: implementation, yieldControl: turn,
      postMessage: (message, transfer) => {
        const copy = structuredClone(message, { transfer }); this.replies.push(copy);
        if (this.holdPrepared && copy.type === 'prepared') { this.held.push(copy); return; }
        queueMicrotask(() => { if (!this.closed) this.dispatchEvent(new MessageEvent('message', { data: copy })); });
      } });
  }
  postMessage(message, transfer = []) {
    if (this.closed) throw new Error('Worker closed');
    const copy = structuredClone(message, { transfer }); this.sent.push(copy);
    queueMicrotask(() => { if (!this.closed) void this.controller.handle(copy); });
  }
  terminate() { this.terminations++; this.closed = true; this.controller.dispose(); }
}

function setup() {
  const fake = backend(), worker = new FakeWorker(fake.implementation), progress = [], errors = [];
  const client = new SecondRealityGusWorkerClient({ workerFactory: () => worker,
    onProgress: event => progress.push(event), onError: error => errors.push(error) });
  return { ...fake, worker, client, progress, errors };
}

test('prepare transfers detached assets and opaque frontier, then reuses one retained index for seeks', async () => {
  const { client, state, progress } = setup();
  const pack = new Uint8Array([1, 2, 3]), prepared = await client.prepare(pack, { generation: 4 });
  assert.deepEqual([...pack], [1, 2, 3], 'caller score was not detached');
  assert.equal(prepared.generation, 4); assert.ok(client.prepared);
  assert.equal(prepared.state.providerFrontier, 2);
  assert.equal(progress[0].generation, 4, 'progress payload cannot replace its request identity');
  assert.equal(secondRealityGusTransferables(prepared.assets).length, 1, 'aliased views transfer once');
  const transferred = structuredClone(prepared.assets, { transfer: secondRealityGusTransferables(prepared.assets) });
  assert.equal(prepared.assets.ram.byteLength, 0);
  transferred.ram[0] = 99;
  assert.deepEqual([...state.ram], [7, 8, 9], 'worker retains independent immutable asset bytes');
  for (const frame of [44099, 0, 44100, 99999, 100000]) {
    const result = await client.seekFrames(frame);
    assert.equal(result.frame, frame); assert.equal(result.state.providerFrontier, frame + 2);
    assert.deepEqual([...result.state.pair], [frame + 0.25, frame + 1.25]);
  }
  assert.equal(state.builds, 1);
  client.dispose(); assert.equal(state.disposed, 1);
});

test('superseded equal-generation seek and stale replies cannot publish state', async () => {
  const { client, state, worker } = setup(); await client.prepare(new Uint8Array([1, 2, 3]));
  const gate = deferred(); state.seekGates.set(100, gate);
  const old = client.seekFrames(100, { generation: 5 });
  const rejected = assert.rejects(old, { name: 'AbortError' });
  await turn();
  const latest = await client.seekFrames(200, { generation: 5 }); await rejected;
  gate.resolve(); await turn();
  assert.equal(latest.frame, 200);
  assert.ok(!worker.replies.some(reply => reply.type === 'sought' && reply.result.frame === 100));
  assert.equal((await client.seekFrames(300)).frame, 300);
  client.dispose();
});

test('cancelled preparation releases late results and cannot replace a newer session', async () => {
  const { client, state, worker } = setup();
  state.gate = deferred();
  const old = client.prepare(new Uint8Array([1, 2, 3]));
  const rejected = assert.rejects(old, { name: 'AbortError' });
  await turn(); client.cancel(); await rejected;
  const gate = state.gate; state.gate = null;
  const ready = await client.prepare(new Uint8Array([1, 2, 3]));
  gate.resolve(); await turn();
  assert.equal(client.planId, ready.planId);
  assert.equal(state.builds, 2); assert.equal(state.disposed, 1);
  assert.equal(worker.replies.filter(reply => reply.type === 'prepared').length, 1);
  client.dispose(); assert.equal(state.disposed, 2);
});

test('AbortSignal cancels seek without losing the prepared index', async () => {
  const { client, state } = setup(); await client.prepare(new Uint8Array([1, 2, 3]));
  const gate = deferred(); state.seekGates.set(100, gate);
  const controller = new AbortController();
  const pending = client.seekFrames(100, { signal: controller.signal });
  const rejected = assert.rejects(pending, { name: 'AbortError' });
  await turn(); controller.abort(); await rejected;
  gate.resolve(); await turn();
  assert.equal((await client.seekFrames(200)).frame, 200);
  assert.equal(state.builds, 1); assert.ok(client.prepared);
  client.dispose();
});

test('cancelled prepare releases an index even when its ready response is already in flight', async () => {
  const { client, state, worker } = setup(); worker.holdPrepared = true;
  const pending = client.prepare(new Uint8Array([1, 2, 3]));
  const rejected = assert.rejects(pending, { name: 'AbortError' });
  await turn(); assert.equal(worker.held.length, 1);
  client.cancel(); await rejected; await turn();
  assert.equal(state.disposed, 1);
  worker.dispatchEvent(new MessageEvent('message', { data: worker.held[0] }));
  assert.equal(client.prepared, false);
  worker.holdPrepared = false;
  await client.prepare(new Uint8Array([1, 2, 3]));
  assert.equal(state.builds, 2);
  client.dispose(); assert.equal(state.disposed, 2);
});

test('invalid or already-aborted requests do not cancel a valid pending seek', async () => {
  const { client, state } = setup();
  await assert.rejects(client.seekFrames(0), /not completed/);
  await client.prepare(new Uint8Array([1, 2, 3]));
  const gate = deferred(); state.seekGates.set(100, gate);
  const pending = client.seekFrames(100, { generation: 7 }); await turn();
  await assert.rejects(client.seekFrames(20, { generation: 6 }), RangeError);
  await assert.rejects(client.seekFrames(-1), RangeError);
  await assert.rejects(client.seekFrames(100001), RangeError);
  await assert.rejects(client.seekFrames(20, { unknown: true }), TypeError);
  const aborted = new AbortController(); aborted.abort();
  await assert.rejects(client.seekFrames(20, { signal: aborted.signal }), { name: 'AbortError' });
  gate.resolve(); assert.equal((await pending).frame, 100);
  client.dispose();
});

test('dispose rejects pending work, terminates once and suppresses late progress/results', async () => {
  const { client, state, worker, progress } = setup(); state.gate = deferred();
  const pending = client.prepare(new Uint8Array([1, 2, 3]));
  const rejected = assert.rejects(pending, { name: 'AbortError' });
  await turn(); const before = progress.length;
  client.dispose(); client.dispose(); await rejected;
  state.gate.resolve(); await turn();
  assert.equal(worker.terminations, 1); assert.equal(state.disposed, 1);
  assert.equal(progress.length, before);
  await assert.rejects(client.prepare(new Uint8Array([1, 2, 3])), /disposed/);
});

test('worker errors reject requests and release the endpoint', async () => {
  const { client, state, worker, errors } = setup(); state.gate = deferred();
  const pending = client.prepare(new Uint8Array([1, 2, 3]));
  const rejected = assert.rejects(pending, /engine failed/);
  await turn();
  worker.dispatchEvent(Object.assign(new Event('error'), { message: 'engine failed' }));
  await rejected; assert.equal(worker.terminations, 1);
  assert.equal(errors.length, 1); assert.equal(errors[0].message, 'engine failed');
  state.gate.resolve(); await turn();
});

test('idle worker failure notifies the owner once after closing the endpoint', async () => {
  const { client, worker, errors } = setup(), events = [];
  await client.prepare(new Uint8Array([1, 2, 3]));
  client.addEventListener('error', event => {
    assert.equal(client.prepared, false);
    assert.equal(worker.terminations, 1);
    events.push(event.detail);
  });
  const generation = client.generation;
  worker.dispatchEvent(Object.assign(new Event('error'), { message: 'idle engine failed' }));
  worker.dispatchEvent(new Event('messageerror'));
  client.dispose(); client.cancel();
  assert.equal(errors.length, 1); assert.equal(errors[0].message, 'idle engine failed');
  assert.equal(events.length, 1); assert.equal(events[0].error, errors[0]);
  assert.equal(events[0].generation, generation);
  await assert.rejects(client.prepare(new Uint8Array([1, 2, 3])), /disposed/);
});

test('intentional cancellation and disposal do not report fatal worker failures', async () => {
  const { client, state, worker, errors } = setup();
  await client.prepare(new Uint8Array([1, 2, 3]));
  const gate = deferred(); state.seekGates.set(100, gate);
  const pending = client.seekFrames(100), rejected = assert.rejects(pending, { name: 'AbortError' });
  await turn(); client.cancel(); await rejected;
  gate.resolve(); await turn();
  client.dispose(); worker.dispatchEvent(new Event('error'));
  assert.deepEqual(errors, []);
  assert.throws(() => new SecondRealityGusWorkerClient({ workerFactory: () => worker, onError: true }), TypeError);
});

test('worker validates plan identity, protocol and catch-up bounds before publishing checkpoints', async () => {
  const fake = backend(), replies = [];
  const controller = createSecondRealityGusWorkerController({ backend: fake.implementation,
    postMessage: message => replies.push(message), yieldControl: turn });
  const request = (type, requestId, extra = {}) => controller.handle({ protocol: 1, generation: requestId, requestId, type, ...extra });
  await request('prepare', 1, { pack: new Uint8Array([1, 2, 3]) });
  await request('seek', 2, { frame: 1, planId: 'wrong' });
  assert.match(replies.at(-1).message, /identity/);
  await request('seek', 3, { frame: 1, planId: 'fixture-plan', protocol: 2 });
  assert.match(replies.at(-1).message, /protocol/);
  const realSeek = fake.implementation.seek;
  fake.implementation.seek = async (...args) => ({ ...await realSeek(...args), catchUpFrames: 44100 });
  await request('seek', 4, { frame: 1, planId: 'fixture-plan' });
  assert.match(replies.at(-1).message, /bound/);
  fake.implementation.seek = realSeek;
  await request('seek', 5, { frame: 1, planId: 'fixture-plan' });
  assert.equal(replies.at(-1).type, 'sought');
  await request('seek', 4, { frame: 1, planId: 'fixture-plan' });
  assert.equal(replies.at(-1).type, 'cancelled');
  controller.dispose();
});

test('transfer collection handles aliases and cycles without transferring shared memory', () => {
  const buffer = new ArrayBuffer(16), record = { buffer, view: new Float64Array(buffer) };
  record.self = record;
  if (typeof SharedArrayBuffer === 'function') record.shared = new Uint8Array(new SharedArrayBuffer(4));
  assert.deepEqual(secondRealityGusTransferables(record), [buffer]);
});

test('cached backend rejects asset failures without silently synthesizing a replacement', async t => {
  const pack = fs.readFileSync(new URL('../../data/MAIN/DATA/REALITY.FC', import.meta.url));
  const failure = new Error('asset network failure'); let requests = 0;
  t.mock.method(globalThis, 'fetch', async () => { requests++; throw failure; });
  const context = { signal: new AbortController().signal, yieldControl: async () => {}, onProgress() {} };
  await assert.rejects(secondRealityGusPreparationBackend.prepare(pack, context), error => error === failure);
  assert.equal(requests, 1);
  t.mock.restoreAll();
  t.mock.method(globalThis, 'fetch', async () => new Response(new Uint8Array([1, 2, 3])));
  await assert.rejects(secondRealityGusPreparationBackend.prepare(pack, context), /fingerprint|size|asset/);
});

test('missing decompression capability selects eager source authentication before any fetch', async t => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'DecompressionStream');
  Object.defineProperty(globalThis, 'DecompressionStream', { configurable: true, value: undefined });
  t.after(() => Object.defineProperty(globalThis, 'DecompressionStream', descriptor));
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async () => { requests++; throw new Error('must not fetch'); });
  await assert.rejects(secondRealityGusPreparationBackend.prepare(new Uint8Array([1, 2, 3]), {
    signal: new AbortController().signal, yieldControl: async () => {}, onProgress() {},
  }), /SHA-256 mismatch/);
  assert.equal(requests, 0);
});
