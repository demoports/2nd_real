// Exercise the production main-thread transport/client. Only browser endpoints
// are controlled; synthesis/worklet semantics have separate real-engine tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { SecondRealityMusic, SECOND_REALITY_OUTPUT_GAIN } from '../../js/audio/SecondRealityMusic.js';
import { normal486GusReplaySegments } from '../../js/audio/SecondRealityGusReplayMetadata.js';
import { secondRealityOutputCoordinateAt } from '../../js/audio/SecondRealityOutput.js';
import { extractSecondRealityPack } from '../../js/audio/SecondRealitySoundtrack.js';
import { getPacingProfile } from '../../js/runtime/PACING.js';

const pack = fs.readFileSync(new URL('../../data/MAIN/DATA/REALITY.FC', import.meta.url));
const embeddedModules = extractSecondRealityPack(pack);
const segments = normal486GusReplaySegments(), durationFrames = segments.at(-1).endFrame;
const planId = 'a'.repeat(64);
const turn = () => new Promise(resolve => setImmediate(resolve));
async function until(predicate, label) {
  for (let i = 0; i < 1000; i++) { if (predicate()) return; await turn(); }
  throw new Error(`Did not reach ${label}`);
}
const outcome = promise => promise.then(value => ({ value }), error => ({ error }));

function environment(t, { corruptPack = false, holdFetch = false, controlledTimers = false, workerUnavailable = false } = {}) {
  const workers = [], nodes = [], contexts = [], musicObjects = [], globals = new Map();
  const timers = new Map(); let timerId = 1;
  let releaseFetch;
  const fetchGate = holdFetch ? new Promise(resolve => { releaseFetch = resolve; }) : Promise.resolve();
  function install(key, value) { globals.set(key, Object.getOwnPropertyDescriptor(globalThis, key)); Object.defineProperty(globalThis, key, { value, configurable: true, writable: true }); }
  class ControlledWorker extends EventTarget {
    constructor() { super(); this.messages = []; this.terminated = false; workers.push(this); }
    postMessage(message, transfer = []) { this.messages.push(structuredClone(message, { transfer })); }
    terminate() { this.terminated = true; }
    reply(request, type, result) {
      this.dispatchEvent(new MessageEvent('message', { data: { protocol: 1, generation: request.generation,
        requestId: request.requestId, type, result } }));
    }
    prepared(request = this.messages.find(m => m.type === 'prepare')) {
      this.reply(request, 'prepared', { planId, durationFrames, frame: 0, state: { positionFrames: 0 },
        assets: { values: new Uint16Array([1, 2]) }, replayMetadata: { metadata: [] } });
    }
    sought(request = this.messages.findLast(m => m.type === 'seek')) {
      this.reply(request, 'sought', { planId, frame: request.frame, state: { positionFrames: request.frame },
        checkpointFrame: Math.floor(request.frame / 44100) * 44100, catchUpFrames: request.frame % 44100 });
    }
    fail(message = 'worker exploded') {
      const event = new Event('error'); Object.defineProperty(event, 'message', { value: message }); this.dispatchEvent(event);
    }
  }
  class ControlledContext {
    constructor() {
      this.state = 'suspended'; this.currentTime = 10; this.sampleRate = 48000; this.baseLatency = 0;
      this.outputLatency = 0; this.destination = {}; this.audioWorklet = { addModule: async () => {} };
      this.gateWrites = []; contexts.push(this);
    }
    createGain() {
      let value = 1; const context = this;
      return { gain: { get value() { return value; }, set value(v) { value = v; context.gateWrites.push(v); } }, connect() { return this; } };
    }
    async resume() { this.state = 'running'; }
    async suspend() { this.state = 'suspended'; }
    async close() { this.state = 'closed'; }
  }
  class ControlledWorkletNode {
    constructor(context) {
      this.context = context; this.messages = []; this.position = 0; this.playing = false; this.autoReply = true;
      this.port = { onmessage: null, postMessage: (message, transfer = []) => {
        const copied = structuredClone(message, { transfer }); this.messages.push(copied);
        if (copied.type === 'hold') { this.playing = false; return; }
        if (copied.type === 'dispose') { this.playing = false; return; }
        if (this.autoReply) queueMicrotask(() => this.reply(copied));
      } };
      nodes.push(this);
    }
    connect(destination) { return destination; }
    disconnect() { this.disconnected = true; }
    reply(message) {
      if (message.type === 'reset') { this.position = 0; this.playing = false; }
      if (message.type === 'play') this.playing = true;
      if (message.type === 'pause') this.playing = false;
      if ((message.type === 'pause' || message.type === 'seek') && Number.isFinite(message.position)) this.position = message.position;
      if (message.type === 'select') {
        const segment = segments.find(candidate => candidate.id === message.segment);
        this.position = segment.startTime + Math.max(0, Math.min(message.localTime ?? 0, segment.duration));
      }
      if (message.type === 'installPrepared') {
        this.position = (message.coordinate.sourceFrame + message.coordinate.phase / this.context.sampleRate) / 44100;
        this.playing = message.playing;
      }
      const state = { type: message.type === 'load' ? 'loaded' : 'state', generation: message.generation,
        requestId: message.requestId, position: this.position, positionFrames: Math.floor(this.position * 44100),
        duration: durationFrames / 44100, metadata: [{ id: 'skaven' }, { id: 'purple-motion' }],
        segments, openEnded: false, loopStartFrame: null, hiddenExitFrame: null, ended: false,
        contextTime: this.context.currentTime, playing: this.playing };
      if (message.type === 'arm') state.armedStartFrame = message.startFrame;
      if (message.type === 'play') state.scheduledStartFrame = message.startFrame;
      this.port.onmessage?.({ data: state });
    }
  }
  install('AudioContext', ControlledContext); install('AudioWorkletNode', ControlledWorkletNode);
  install('Worker', workerUnavailable ? undefined : ControlledWorker);
  if (controlledTimers) {
    install('setTimeout', (callback, milliseconds) => { const id = timerId++; timers.set(id, { callback, milliseconds }); return id; });
    install('clearTimeout', id => timers.delete(id));
  }
  install('fetch', async (url, { signal } = {}) => {
    await fetchGate;
    if (signal?.aborted) throw signal.reason;
    const source = url === 'fixture:music0' ? embeddedModules[0] : url === 'fixture:music1' ? embeddedModules[1] : pack;
    const copy = new Uint8Array(source); if (corruptPack) copy[0] ^= 1;
    return { ok: true, arrayBuffer: async () => copy.buffer };
  });
  t.after(async () => {
    releaseFetch?.();
    await Promise.allSettled(musicObjects.map(m => m.dispose()));
    await turn();
    for (const [key, descriptor] of globals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
    }
  });
  function create(options = {}) {
    const music = new SecondRealityMusic({ program: 'normal', pacing: '486dx33', looping: 0, ...options });
    music.readyResult = outcome(music.ready); musicObjects.push(music); return music;
  }
  async function ready(music = create()) {
    if (!music.nativeGus) { await music.ready; return music; }
    await until(() => workers[0]?.messages.some(m => m.type === 'prepare'), 'worker prepare');
    workers[0].prepared(); await music.ready; return music;
  }
  return { create, ready, workers, nodes, contexts, releaseFetch: () => releaseFetch?.(),
    fireTimer(milliseconds) {
      const entry = [...timers].find(([, timer]) => timer.milliseconds === milliseconds);
      assert.ok(entry, `Missing ${milliseconds}ms timer`); timers.delete(entry[0]); entry[1].callback();
    } };
}

test('authenticated load waits for the complete worker index, reports progress and transfers assets', async t => {
  const env = environment(t), music = env.create(), progress = [];
  music.addEventListener('progress', event => progress.push(event.detail.fraction));
  await until(() => env.workers[0]?.messages.length, 'worker creation');
  const worker = env.workers[0], request = worker.messages[0];
  assert.equal(env.nodes.length, 0); assert.equal(music.gusWorker.prepared, false);
  worker.dispatchEvent(new MessageEvent('message', { data: { protocol: 1, generation: request.generation,
    requestId: request.requestId, type: 'progress', progress: { phase: 'checkpoints', fraction: 0.5 } } }));
  assert.deepEqual(progress, [0.525]);
  worker.prepared(); await music.ready;
  const load = env.nodes[0].messages.find(m => m.type === 'load');
  assert.ok(load.gusPrepared); assert.equal(load.music0, undefined); assert.equal(load.music1, undefined);
  assert.equal(load.gusPrepared.planId, planId); assert.equal(music.paused, true);
  assert.equal(env.contexts[0].state, 'suspended'); assert.equal(music.muteGain.gain.value, 0);
});

test('seek/select preserve playing intent, canonical frames and fractional device phase', async t => {
  const env = environment(t), music = await env.ready();
  await music.play(); assert.equal(music.muteGain.gain.value, SECOND_REALITY_OUTPUT_GAIN);
  const target = (3217 + 0.25) / 44100, seek = music.seek(target);
  await until(() => env.workers[0].messages.some(m => m.type === 'seek'), 'seek request');
  const worker = env.workers[0], request = worker.messages.findLast(m => m.type === 'seek');
  assert.equal(request.frame, 3217); assert.equal(env.nodes[0].messages.some(m => m.type === 'installPrepared'), false);
  worker.sought(request); assert.equal(await seek, target);
  const install = env.nodes[0].messages.findLast(m => m.type === 'installPrepared');
  assert.equal(install.playing, true);
  assert.deepEqual(install.coordinate, secondRealityOutputCoordinateAt(target, 48000, durationFrames));
  const select = music.selectSegment('purple-motion', 1 / 44100);
  await until(() => worker.messages.filter(m => m.type === 'seek').length === 2, 'select request');
  const selected = worker.messages.findLast(m => m.type === 'seek');
  assert.equal(selected.frame, segments[1].startFrame + 1);
  worker.sought(selected); await select;
  assert.deepEqual(env.nodes[0].messages.findLast(m => m.type === 'installPrepared').coordinate,
    { sourceFrame: segments[1].startFrame + 1, phase: 0 });
});

test('positioned pause closes the gate and sends hold before waiting for worker restoration', async t => {
  const env = environment(t), music = await env.ready(); await music.play();
  env.contexts[0].currentTime += 0.25;
  const paused = music.pause();
  await until(() => env.workers[0].messages.some(m => m.type === 'seek'), 'pause restoration');
  assert.equal(music.paused, true); assert.equal(music.muteGain.gain.value, 0);
  const hold = env.nodes[0].messages.findLast(m => m.type === 'hold'); assert.ok(hold);
  assert.equal(env.nodes[0].playing, false);
  env.workers[0].sought(); await paused;
  const install = env.nodes[0].messages.findLast(m => m.type === 'installPrepared');
  assert.equal(install.generation, hold.generation); assert.equal(install.playing, false);
  assert.equal(env.contexts[0].state, 'suspended');
});

test('title reset preserves initial preparation but supersedes an already waiting play', async t => {
  const env = environment(t), music = env.create();
  await until(() => env.workers[0]?.messages.length, 'initial preparation');
  const playing = outcome(music.play()); await turn();
  const reset = music.resetForTitle();
  assert.equal(env.workers[0].terminated, false);
  assert.equal(env.workers[0].messages.some(m => m.type === 'cancel'), false);
  env.workers[0].prepared(); await music.ready; await reset; await playing;
  assert.equal(env.nodes[0].messages.some(m => m.type === 'arm' || m.type === 'play'), false,
    'obsolete play must not reopen the audio gate after the initial worker build');
  assert.ok(env.contexts[0].gateWrites.every(value => value === 0));
  assert.equal(music.paused, true); assert.equal(music.currentTime, 0);
});

for (const method of ['pause', 'pauseForVisibility']) {
  test(`${method} preserves preparation but cancels play already awaiting readiness`, async t => {
    const env = environment(t), music = env.create();
    await until(() => env.workers[0]?.messages.length, 'initial preparation');
    const playing = outcome(music.play()); await turn();
    let settled = false;
    const paused = outcome(music[method]()).then(result => { settled = true; return result; });
    assert.equal(env.workers[0].terminated, false);
    assert.equal(env.workers[0].messages.some(m => m.type === 'cancel'), false);
    env.workers[0].prepared(); await music.ready;
    const replied = new Set();
    // Keep this a bounded failure even if a broken transport starts playback
    // then sends a needless restoration instead of cancelling the old play.
    for (let i = 0; i < 20 && !settled; i++) {
      for (const request of env.workers[0].messages.filter(m => m.type === 'seek')) {
        if (!replied.has(request.requestId)) { replied.add(request.requestId); env.workers[0].sought(request); }
      }
      await turn();
    }
    assert.equal(settled, true); assert.equal((await paused).error, undefined); await playing;
    assert.equal(env.nodes[0].messages.some(m => m.type === 'arm' || m.type === 'play'), false,
      'a paused initialization must never arm or start the obsolete play');
    assert.ok(env.contexts[0].gateWrites.every(value => value === 0));
    assert.equal(music.paused, true); assert.equal(music.currentTime, 0); assert.equal(music.gusWorker.prepared, true);
  });
}

test('title reset cancels a pending seek and ignores late worker/install replies', async t => {
  const env = environment(t), music = await env.ready(); await music.play();
  const seeking = music.seek(5);
  await until(() => env.workers[0].messages.some(m => m.type === 'seek'), 'pending seek');
  const request = env.workers[0].messages.findLast(m => m.type === 'seek');
  const reset = music.resetForTitle(); await reset; assert.equal(await seeking, null);
  env.workers[0].sought(request); await turn();
  assert.equal(env.nodes[0].messages.some(m => m.type === 'installPrepared'), false);
  assert.equal(music.currentTime, 0); assert.equal(music.paused, true);
  assert.equal(music.gusWorker.prepared, true); assert.equal(env.workers[0].terminated, false);
});

test('a stale install acknowledgement cannot replace the state after title reset', async t => {
  const env = environment(t), music = await env.ready(); await music.play();
  const seeking = music.seek(5), node = env.nodes[0];
  await until(() => env.workers[0].messages.some(m => m.type === 'seek'), 'pending seek');
  node.autoReply = false; env.workers[0].sought();
  await until(() => node.messages.some(m => m.type === 'installPrepared'), 'pending install ack');
  const staleInstall = node.messages.findLast(m => m.type === 'installPrepared');
  const reset = music.resetForTitle();
  await until(() => node.messages.some(m => m.type === 'reset'), 'reset acknowledgement');
  node.reply(node.messages.findLast(m => m.type === 'reset')); await reset;
  assert.equal(await seeking, null);
  const state = music.lastState; node.reply(staleInstall); await turn();
  assert.equal(music.lastState, state); assert.equal(music.currentTime, 0); assert.equal(music.paused, true);
});

for (const method of ['pause', 'toggle', 'pauseForVisibility']) {
test(`${method} interrupts an outstanding playing seek before worker catch-up completes`, async t => {
  const env = environment(t), music = await env.ready(); await music.play();
  const seeking = outcome(music.seek(5));
  await until(() => env.workers[0].messages.some(m => m.type === 'seek'), 'pending seek');
  const pause = outcome(music[method]()); await turn();
  assert.equal(music.muteGain.gain.value, 0, 'pause must close the destination while an earlier seek is pending');
  assert.ok(env.nodes[0].messages.some(m => m.type === 'hold'), 'pause must stop the processor while awaiting the worker');
  // Resolve whatever current restoration remains after cancellation/supersession.
  for (let i = 0; i < 4; i++) { env.workers[0].sought(); await turn(); }
  await pause; await seeking;
  assert.equal(music.paused, true); assert.equal(music.muteGain.gain.value, 0); assert.equal(env.nodes[0].playing, false);
  assert.equal(env.contexts[0].state, method === 'pauseForVisibility' ? 'running' : 'suspended');
});
}

test('visibility pause keeps the context available while closing the gate through worker restoration', async t => {
  const env = environment(t), music = await env.ready(); await music.play();
  env.contexts[0].currentTime += 0.25;
  music.setVisibilityBlocked(true);
  const paused = music.pauseForVisibility();
  await until(() => env.workers[0].messages.some(m => m.type === 'seek'), 'visibility restoration');
  assert.equal(music.muteGain.gain.value, 0); assert.equal(env.nodes[0].playing, false);
  assert.equal(env.contexts[0].state, 'running');
  env.workers[0].sought(); await paused;
  music.setVisibilityBlocked(false);
  assert.equal(music.paused, true); assert.equal(music.muteGain.gain.value, 0);
  assert.equal(env.contexts[0].state, 'running');
  await music.play(); assert.equal(music.paused, false); assert.equal(music.muteGain.gain.value, SECOND_REALITY_OUTPUT_GAIN);
});

for (const secondMethod of ['pause', 'pauseForVisibility']) {
test(`a second ${secondMethod} retains the first pause's required prepared restoration`, async t => {
  const env = environment(t), music = await env.ready(); await music.play();
  env.contexts[0].currentTime += 0.25;
  const expectedPosition = music.renderTime;
  const first = outcome(music.pause()), second = outcome(music[secondMethod]());
  await turn();
  const request = env.workers[0].messages.findLast(m => m.type === 'seek');
  assert.ok(request, 'superseding pause must retain the captured frame that still needs worker restoration');
  assert.equal(request.frame, Math.floor(expectedPosition * 44100));
  env.workers[0].sought(request); await first; assert.equal((await second).error, undefined);
  assert.equal(music.paused, true); assert.equal(music.muteGain.gain.value, 0);
  const install = env.nodes[0].messages.findLast(m => m.type === 'installPrepared');
  assert.ok(install); assert.equal(install.playing, false);
});
}

test('worker failure during a seek fails closed and disposes all playback resources', async t => {
  const env = environment(t), music = await env.ready(), errors = [];
  music.addEventListener('error', event => errors.push(event.detail)); await music.play();
  const seeking = outcome(music.seek(5));
  await until(() => env.workers[0].messages.some(m => m.type === 'seek'), 'seek before failure');
  env.workers[0].fail(); const result = await seeking; await turn();
  assert.match(result.error?.message, /worker exploded/); assert.equal(errors.length, 1);
  assert.equal(music.paused, true); assert.equal(music.muteGain.gain.value, 0);
  assert.equal(env.workers[0].terminated, true); assert.equal(env.contexts[0].state, 'closed');
});

test('idle worker failure is reported immediately instead of waiting for the next seek', async t => {
  const env = environment(t), music = await env.ready(), errors = [];
  music.addEventListener('error', event => errors.push(event.detail)); await music.play();
  env.workers[0].fail(); await turn();
  assert.equal(errors.length, 1); assert.match(music.error?.message, /worker exploded/);
  assert.equal(music.paused, true); assert.equal(music.muteGain.gain.value, 0);
  assert.equal(env.contexts[0].state, 'closed');
});

test('authentication and disposal fail before installing late worker assets', async t => {
  const env = environment(t, { corruptPack: true }), music = env.create();
  const result = await music.readyResult;
  assert.ok(result.error); assert.equal(env.workers.length, 0); assert.equal(env.nodes.length, 0);
  assert.equal(env.contexts[0].state, 'closed');
});

test('dispose cancels a live initial build and rejects late readiness without creating a node', async t => {
  const env = environment(t), music = env.create();
  await until(() => env.workers[0]?.messages.length, 'initial build');
  const request = env.workers[0].messages[0]; await music.dispose();
  env.workers[0].prepared(request); await turn();
  assert.equal((await music.readyResult).error?.name, 'AbortError');
  assert.equal(env.workers[0].terminated, true); assert.equal(env.nodes.length, 0);
  assert.equal(env.contexts[0].state, 'closed');
});

test('dispose during fetching prevents later worker creation', async t => {
  const env = environment(t, { holdFetch: true }), music = env.create();
  await music.dispose(); env.releaseFetch(); await turn();
  assert.equal((await music.readyResult).error?.name, 'AbortError');
  assert.equal(env.workers.length, 0); assert.equal(env.nodes.length, 0); assert.equal(env.contexts[0].state, 'closed');
});

test('native preparation timeout terminates the worker and closes the context', async t => {
  const env = environment(t, { controlledTimers: true }), music = env.create();
  await until(() => env.workers[0]?.messages.length, 'initial build');
  env.fireTimer(120000); const result = await music.readyResult;
  assert.match(result.error?.message, /Timed out loading/);
  assert.equal(env.workers[0].terminated, true); assert.equal(env.nodes.length, 0);
  assert.equal(env.contexts[0].state, 'closed');
});

test('a lost worker seek reply times out fail-closed and cannot install a late result', async t => {
  const env = environment(t, { controlledTimers: true }), music = await env.ready(); await music.play();
  const seeking = outcome(music.seek(5));
  await until(() => env.workers[0].messages.some(m => m.type === 'seek'), 'pending seek');
  const request = env.workers[0].messages.findLast(m => m.type === 'seek');
  env.fireTimer(5000); const result = await seeking; await turn();
  assert.match(result.error?.message, /seek command timed out/);
  env.workers[0].sought(request); await turn();
  assert.equal(env.nodes[0].messages.some(m => m.type === 'installPrepared'), false);
  assert.equal(music.paused, true); assert.equal(music.muteGain.gain.value, 0);
  assert.equal(env.workers[0].terminated, true); assert.equal(env.contexts[0].state, 'closed');
});

const legacyScopes = [
  ...['start2', 'start3', 'start4', 'start5', 'hidden'].map(program => ({ program, pacing: '486dx33', looping: 0 })),
  { program: 'normal', pacing: '486dx33', looping: 1 },
  { program: 'normal', pacing: '486dx33', looping: 2 },
  { program: 'normal', pacing: 'ideal', looping: 0 },
  { program: 'normal', pacing: '386dx33', looping: 0 },
];
for (const scope of legacyScopes) {
test(`legacy ${scope.program}/${scope.pacing}/loop${scope.looping} loads authenticated buffers and controls without Worker`, async t => {
  const env = environment(t, { workerUnavailable: true }), music = await env.ready(env.create(scope));
  assert.equal(globalThis.Worker, undefined); assert.equal(music.nativeGus, false);
  assert.equal(music.gusWorker, null); assert.equal(env.workers.length, 0);
  const node = env.nodes[0], load = node.messages.find(m => m.type === 'load');
  assert.equal(load.gusPrepared, undefined);
  assert.deepEqual([load.program, load.pacing, load.looping], [scope.program, scope.pacing, scope.looping]);
  assert.ok(load.music0 instanceof ArrayBuffer); assert.ok(load.music1 instanceof ArrayBuffer);
  assert.deepEqual(new Uint8Array(load.music0), new Uint8Array(embeddedModules[0]));
  assert.deepEqual(new Uint8Array(load.music1), new Uint8Array(embeddedModules[1]));
  const profile = getPacingProfile(scope.pacing);
  assert.equal(music.soundtrackTimeScale, profile.soundtrackTimeNumerator / profile.soundtrackTimeDenominator);
  await music.play(); assert.equal(music.paused, false); assert.equal(node.playing, true);
  assert.equal(music.muteGain.gain.value, SECOND_REALITY_OUTPUT_GAIN);
  env.contexts[0].currentTime += 0.25;
  const held = music.renderTime; await music.pause();
  assert.equal(music.paused, true); assert.equal(node.playing, false);
  assert.equal(node.messages.findLast(m => m.type === 'pause').position, held);
  assert.equal(music.currentTime, held); assert.equal(env.contexts[0].state, 'suspended');
  const position = (3217 + 0.25) / 44100;
  assert.equal(await music.seek(position), position);
  assert.equal(node.messages.findLast(m => m.type === 'seek').position, position);
  await music.selectSegment('purple-motion', 0.25);
  assert.equal(node.messages.findLast(m => m.type === 'select').localTime, 0.25);
  await music.toggle(); assert.equal(music.paused, false);
  music.setMuted(true); assert.equal(music.muteGain.gain.value, 0);
  music.setMuted(false); assert.equal(music.muteGain.gain.value, SECOND_REALITY_OUTPUT_GAIN);
  await music.toggle(); assert.equal(music.paused, true);
  await music.resetForTitle(); assert.equal(music.currentTime, 0); assert.equal(music.paused, true);
  assert.equal(music.error, null); assert.equal(node.messages.some(m => m.type === 'installPrepared'), false);
  assert.equal(env.workers.length, 0);
});
}

test('legacy embedded-module URLs keep their exact-byte authentication without Worker', async t => {
  const env = environment(t, { workerUnavailable: true });
  const music = await env.ready(env.create({ pacing: 'ideal', moduleUrls: ['fixture:music0', 'fixture:music1'] }));
  const load = env.nodes[0].messages.find(m => m.type === 'load');
  assert.deepEqual(new Uint8Array(load.music0), new Uint8Array(embeddedModules[0]));
  assert.deepEqual(new Uint8Array(load.music1), new Uint8Array(embeddedModules[1]));
  assert.equal(load.gusPrepared, undefined); assert.equal(music.gusWorker, null);
  await music.play(); await music.pause(); assert.equal(music.error, null);
});

test('legacy authentication failure creates neither worker nor processor', async t => {
  const env = environment(t, { workerUnavailable: true, corruptPack: true });
  const music = env.create({ pacing: 'ideal' });
  assert.ok((await music.readyResult).error);
  assert.equal(env.workers.length, 0); assert.equal(env.nodes.length, 0);
  assert.equal(env.contexts[0].state, 'closed');
});

test('normal486 fails explicitly when Worker is unavailable instead of silently selecting legacy audio', async t => {
  const env = environment(t, { workerUnavailable: true }), music = env.create();
  assert.ok((await music.readyResult).error);
  assert.equal(music.nativeGus, true); assert.equal(env.nodes.length, 0);
  assert.equal(env.contexts[0].state, 'closed');
});
