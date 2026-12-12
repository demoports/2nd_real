import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import test from 'node:test';
import { SecondRealityReplay } from '../../js/audio/SecondRealityReplay.js';
import { SecondRealityOutput } from '../../js/audio/SecondRealityOutput.js';
import { SecondRealityMusic } from '../../js/audio/SecondRealityMusic.js';
import { extractSecondRealityPack } from '../../js/audio/SecondRealitySoundtrack.js';
import { NATIVE_486_SONGS, NATIVE_486_CLOCK_PROVENANCE, native486SongSchedule } from '../../js/audio/SecondRealityNativeClock.js';
import { sceneAt, scenesForProgram, segmentsForProgram } from '../../js/TIMELINE.js';
import { createRenderer, expand } from '../verify/common.mjs';
import { DOTS_HEALTHY_486_PROVENANCE } from '../../js/runtime/DOTS_TIMING.js';
import { WATER_NORMAL_486_PROVENANCE } from '../../js/runtime/WATER_PACING.js';
import { NORMAL_486_DOTS_FIRST_VISIBLE_DELAY_MS, NORMAL_486_WATER_FIRST_VISIBLE_PIC_MS } from '../../js/runtime/LOADER_TIMING.js';
import { tunnelNormal486CompletedScans, TUNNEL_NORMAL_486_PROCESS_PROVENANCE } from '../../js/runtime/TUNNEL_PROCESS.js';
import { plzNormal486CompletedScans, PLZ_NORMAL_486_PROCESS_PROVENANCE } from '../../js/runtime/PLZ_PROCESS.js';
import { U2E_NORMAL_486_PROVENANCE } from '../../js/runtime/U2E_PACING.js';
import { PAM_NORMAL_486_PROVENANCE } from '../../js/runtime/PAM_PACING.js';
import { createSecondRealityEffects } from '../../js/SECONDREALITY.js';

const modules = extractSecondRealityPack(fs.readFileSync(new URL('../../data/MAIN/DATA/REALITY.FC', import.meta.url)));
const options = { program: 'normal', pacing: '486dx33' };

test('packed tick schedule decodes without Window or Node helpers in a worklet scope', async () => {
  const previousAtob = globalThis.atob;
  try {
    delete globalThis.atob;
    const fresh = await import('../../js/audio/SecondRealityNativeClock.js?worklet-scope-test');
    for (let song = 0; song < 3; song += 1) {
      assert.deepEqual(fresh.native486SongSchedule(song), native486SongSchedule(song));
    }
  } finally { globalThis.atob = previousAtob; }
});

test('native normal transport is 1:1 at device rates and shares exact segment boundaries with visuals', () => {
  const segments = segmentsForProgram('normal', '486dx33');
  for (const rate of [44100, 48000]) {
    const output = new SecondRealityOutput(modules, rate, options);
    assert.equal(output.timeScaleNumerator, 1); assert.equal(output.timeScaleDenominator, 1);
    assert.deepEqual(output.segments.map(s => [s.startFrame, s.endFrame]), segments.map(s => [s.startFrame, s.endFrame]));
    const left = new Float32Array(rate), right = new Float32Array(rate);
    output.render(left, right, rate);
    assert.equal(output.state.position, 1);
  }
  // Exercise transport construction without starting a browser audio device.
  class TestMusic extends SecondRealityMusic { async initialize() {} }
  const music = new TestMusic(options);
  assert.equal(music.soundtrackTimeScale, 1);
  for (const config of [{ program: 'start2', pacing: '486dx33' }, { ...options, looping: 1 }, { ...options, pacing: 'ideal' }]) {
    const replay = new SecondRealityReplay(modules, 44100, config);
    assert.equal(replay.nativeClock, false);
  }
});

test('all three first attacks belong to the same independently observed sequencer ticks as captured GUS PCM', () => {
  const manifest = JSON.parse(fs.readFileSync(new URL('./fixtures/native-audio-onsets.json', import.meta.url)));
  const replay = new SecondRealityReplay(modules, 44100, options);
  for (const fixture of manifest.frames) {
    const bytes = gunzipSync(fs.readFileSync(new URL(`./fixtures/${fixture.file}`, import.meta.url)));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), fixture.pcmSha256);
    let nativeSample = -1;
    // Search the entire snippet. Slowly changing DC residue moves by at most
    // one PCM16 unit per sample; the first note has a larger sample change.
    for (let frame = 1; frame < bytes.length / 4; frame += 1) {
      if ([0, 1].some(channel => Math.abs(bytes.readInt16LE(frame * 4 + channel * 2) - bytes.readInt16LE((frame - 1) * 4 + channel * 2)) > 1)) {
        nativeSample = fixture.wavStartSample + frame; break;
      }
    }
    assert.equal(nativeSample, fixture.nativeActivitySample);
    const song = NATIVE_486_SONGS[fixture.songIndex];
    replay.seekFrames(song.startFrame);
    const left = new Float32Array(15435), right = new Float32Array(15435);
    replay.render(left, right, left.length);
    const first = left.findIndex((value, index) => value !== 0 || right[index] !== 0);
    assert.ok(first >= 0);
    const portPicMs = NATIVE_486_CLOCK_PROVENANCE.referenceEpochPicMs + (song.startFrame + first) / 44.1;
    const [nativeStart, nativeEnd] = fixture.nativeActivityPicMsRange;
    const tick = fixture.sourceTick, sampleRoundingMs = 0.5 / 44.1;
    assert.ok(nativeEnd > nativeStart && nativeEnd - nativeStart <= 1 / 44 + 1e-7);
    assert.ok(nativeStart >= tick.startMs && nativeEnd < tick.nextStartMs);
    assert.ok(portPicMs >= tick.startMs - sampleRoundingMs && portPicMs <= tick.endMs + sampleRoundingMs,
      `Song ${fixture.songIndex} replay attack escaped the original sequencer call`);
    assert.equal(manifest.clock.accumulatorErrors, 0);
    // The original GUS threshold crossing occurs after the voice-write call.
    // Its sample interval is measured evidence, not a fitted playback offset
    // or a claim of sub-sample waveform identity.
  }
});

test('observed variable tick lengths preserve uninterrupted PCM through seeks and silent loader gaps', () => {
  const replay = new SecondRealityReplay(modules, 44100, options);
  for (const [index, song] of NATIVE_486_SONGS.entries()) {
    replay.seekFrames(song.startFrame);
    const referenceLeft = new Float32Array(33075), referenceRight = new Float32Array(33075);
    replay.render(referenceLeft, referenceRight, referenceLeft.length);
    const schedule = native486SongSchedule(index);
    const targets = [0, song.activeStartFrames - 1, song.activeStartFrames, song.activeStartFrames + 1,
      ...Array.from(schedule.starts.slice(1, 9), value => value - song.startFrame + 1)];
    for (const target of targets) {
      replay.seekFrames(song.startFrame + target);
      const left = new Float32Array(256), right = new Float32Array(256);
      replay.render(left, right, left.length);
      assert.deepEqual(left, referenceLeft.subarray(target, target + 256), `Song ${index}, seek ${target}`);
      assert.deepEqual(right, referenceRight.subarray(target, target + 256));
    }
    if (index < 2) {
      replay.seekFrames(song.startFrame + song.activeEndFrames);
      const left = new Float32Array(128), right = new Float32Array(128);
      replay.render(left, right, left.length);
      assert.ok(left.every(value => value === 0) && right.every(value => value === 0));
    }
  }
});

test('normal music projects the device output timestamp onto the same 1:1 visual clock', () => {
  class TestMusic extends SecondRealityMusic { async initialize() {} }
  const music = new TestMusic(options);
  music.context = { currentTime: 50, baseLatency: 0.003, outputLatency: 0.02,
    getOutputTimestamp: () => ({ contextTime: 49.95, performanceTime: 10000 }) };
  music.isPaused = false;
  music.clockAnchors = [{ position: 100, contextTime: 40, scheduled: false }];
  assert.ok(Math.abs(music.positionAtPerformanceTime(10020) - 109.97) < 1e-10);
  // The device timestamp already includes output buffering; subtracting
  // latency again here would place the visuals behind the audible score.
  assert.ok(Math.abs(music.positionAtPresentationTime(10000) - 109.95) < 1e-10);
  delete music.context.getOutputTimestamp;
  assert.ok(Math.abs(music.positionAtOutputOffset(0) - 109.977) < 1e-10);
});

test('completion waits for the audible device clock, including its final sub-millisecond tail', (t) => {
  t.mock.method(performance, 'now', () => 10000);
  class TestMusic extends SecondRealityMusic { async initialize() {} }
  const music = new TestMusic(options);
  let outputTime = 49.98;
  music.context = { currentTime: 50.03, state: 'running', baseLatency: 0.003, outputLatency: 0.020,
    getOutputTimestamp: () => ({ contextTime: outputTime, performanceTime: performance.now() }) };
  Object.assign(music, { duration: 100, openEnded: false, isPaused: false,
    anchorPosition: 100, anchorRenderContextTime: 50, anchorContextTime: 50.023,
    clockAnchors: [{ position: 100, contextTime: 50, scheduled: false }], lastState: { ended: true } });
  let completions = 0;
  music.addEventListener('complete', () => { completions += 1; });
  try {
    music.scheduleAudibleCompletion(music.generation);
    assert.equal(music.completed, false);
    assert.ok(music.currentTime < 100);
    assert.notEqual(music.completionTimer, null);
    assert.equal(music.finishAudibleCompletion(music.generation), false);
    outputTime = 49.9995;
    assert.equal(music.finishAudibleCompletion(music.generation), false);
    outputTime = 50;
    assert.equal(music.finishAudibleCompletion(music.generation), true);
    assert.equal(music.currentTime, 100);
    assert.equal(completions, 1);
    assert.equal(music.finishAudibleCompletion(music.generation), false);
  } finally { music.cancelAudibleCompletion(); }
});

test('completion uses reported latency only without a valid device timestamp and does not project suspended time', () => {
  class TestMusic extends SecondRealityMusic { async initialize() {} }
  const music = new TestMusic(options);
  music.anchorRenderContextTime = 50;
  music.context = { currentTime: 50.01, state: 'running', baseLatency: 0.003, outputLatency: 0.020 };
  for (const timestamp of [undefined, () => { throw new Error('unavailable'); },
    () => ({ contextTime: 0, performanceTime: 0 }), () => ({ contextTime: NaN, performanceTime: 1 })]) {
    music.context.getOutputTimestamp = timestamp;
    assert.ok(Math.abs(music.remainingAudibleSeconds() - 0.013) < 1e-10);
  }
  music.context.state = 'suspended';
  music.context.getOutputTimestamp = () => ({ contextTime: 49.98, performanceTime: performance.now() - 5000 });
  assert.ok(Math.abs(music.remainingAudibleSeconds() - 0.020) < 1e-10);
});

test('late-song seeks, captured fade ticks and the finite end match uninterrupted PCM', () => {
  const replay = new SecondRealityReplay(modules, 44100, options);
  const block = 8192, left = new Float32Array(block), right = new Float32Array(block);
  const targets = [];
  for (const [index, song] of NATIVE_486_SONGS.entries()) {
    const schedule = native486SongSchedule(index);
    targets.push(schedule.starts.at(-40) + 1, schedule.starts.at(-2) - 1,
      song.startFrame + song.activeEndFrames - 1, song.endFrame - 1);
    if (index === 2) {
      const fade = schedule.tickGlobalVolumes.findIndex(volume => volume < 64);
      assert.ok(fade >= 0);
      // The final volume-zero write occurs after the final sequencer call;
      // _zsoundoff then disables the voices before another call can run.
      assert.equal(schedule.tickGlobalVolumes.at(-1), 1);
      targets.push(schedule.starts[fade] - 1, schedule.starts[fade + 1] + 1);
    }
  }
  const expected = targets.map(target => ({ target, left: new Float32Array(256), right: new Float32Array(256) }));
  const duration = NATIVE_486_CLOCK_PROVENANCE.durationFrames;
  for (let position = 0; position < duration + 256; position += block) {
    replay.render(left, right, block);
    assert.ok(left.every(Number.isFinite) && right.every(Number.isFinite));
    for (const entry of expected) {
      const from = Math.max(position, entry.target), to = Math.min(position + block, entry.target + 256);
      if (to > from) {
        entry.left.set(left.subarray(from - position, to - position), from - entry.target);
        entry.right.set(right.subarray(from - position, to - position), from - entry.target);
      }
    }
  }
  for (const entry of expected.toReversed()) {
    replay.seekFrames(entry.target);
    const actualLeft = new Float32Array(256), actualRight = new Float32Array(256);
    replay.render(actualLeft, actualRight, 256);
    assert.deepEqual(actualLeft, entry.left, `late seek ${entry.target}`);
    assert.deepEqual(actualRight, entry.right);
  }
  replay.seekFrames(duration);
  replay.render(left, right, block);
  assert.ok(left.every(value => value === 0) && right.every(value => value === 0));
  assert.equal(replay.state.position, duration / 44100);
});

test('global normal clock drives GLENZ process fixtures at the captured music epoch', async () => {
  const { render } = await createRenderer();
  const manifest = JSON.parse(fs.readFileSync(new URL('./fixtures/glenz-process.json', import.meta.url)));
  for (const index of [0, 1, 4, 6, 7, 10]) {
    const fixture = manifest.frames[index];
    const picMs = manifest.provenance.dispatchPicMs + fixture.processLocalMs;
    const time = (picMs - NATIVE_486_CLOCK_PROVENANCE.referenceEpochPicMs) / 1000;
    const scene = sceneAt(time, 'normal', '486dx33');
    assert.equal(scene.id, 'glenz');
    assert.ok(Math.abs(scene.processLocalMs - fixture.processLocalMs) < 1e-7);
    const actual = render(time);
    const expected = gunzipSync(fs.readFileSync(new URL(`./fixtures/${fixture.file}`, import.meta.url)));
    assert.deepEqual(actual.rgb, expected, `${fixture.capture}:${fixture.captureFrame}`);
  }
  const scenes = scenesForProgram('normal', '486dx33');
  const dots = scenes.find(scene => scene.renderer === 'dots'), water = scenes.find(scene => scene.renderer === 'water');
  assert.equal(sceneAt((dots.nativeVisualStartPicMs - NATIVE_486_CLOCK_PROVENANCE.referenceEpochPicMs - 0.001) / 1000, 'normal', '486dx33').renderer, 'plz');
  assert.equal(sceneAt((water.nativeVisualStartPicMs - NATIVE_486_CLOCK_PROVENANCE.referenceEpochPicMs - 0.001) / 1000, 'normal', '486dx33').renderer, 'dots');
  assert.ok(water.nativeVisualStartPicMs > water.nativeProcessStartPicMs + 31000);
  assert.equal(NORMAL_486_DOTS_FIRST_VISIBLE_DELAY_MS, DOTS_HEALTHY_486_PROVENANCE.firstFrameCycle / DOTS_HEALTHY_486_PROVENANCE.cyclesPerMs);
  assert.equal(NORMAL_486_WATER_FIRST_VISIBLE_PIC_MS, WATER_NORMAL_486_PROVENANCE.firstVisiblePicMs);
});

test('native music epoch selects independent PAM, TUNNEL, TECHNO, PLZ and U2E pixels through the global renderer', async () => {
  const { render } = await createRenderer();
  const checks = [];
  const pam = JSON.parse(fs.readFileSync(new URL('../verify-pam/fixtures/frames.json', import.meta.url)));
  for (const entry of pam.frames) checks.push({ renderer: 'outta',
    picMs: PAM_NORMAL_486_PROVENANCE.dispatchPicMs + entry.processLocalMs,
    width: pam.width, height: pam.height, hash: entry.rgbSha256, label: `PAM ${entry.captureFrame}` });
  const tunnel = JSON.parse(fs.readFileSync(new URL('./fixtures/tunnel-scanout.json', import.meta.url)));
  const tunnelScans = tunnelNormal486CompletedScans();
  for (const entry of tunnel.frames) checks.push({ renderer: 'tunnel',
    picMs: TUNNEL_NORMAL_486_PROCESS_PROVENANCE.dispatchPicMs + tunnelScans[entry.captureFrame - 2554],
    width: entry.width, height: entry.height, hash: entry.rgbSha256, label: `TUNNEL ${entry.captureFrame}` });
  const techno = JSON.parse(fs.readFileSync(new URL('../verify-techno/fixtures/frames.json', import.meta.url)));
  for (const entry of techno.fixtures) checks.push({ renderer: 'techno',
    picMs: techno.dispatchPicMs + entry.processLocalMs, width: entry.width, height: entry.height,
    hash: entry.sha256Rgb, label: `TECHNO ${entry.capture}:${entry.frame}` });
  const plzScans = plzNormal486CompletedScans();
  for (const file of ['../verify-plasma/fixtures/native-frames.json', '../verify-plasma/fixtures/cube/native-frames.json']) {
    const metadata = JSON.parse(fs.readFileSync(new URL(file, import.meta.url)));
    for (const entry of metadata.fixtures) checks.push({ renderer: 'plz',
      picMs: PLZ_NORMAL_486_PROCESS_PROVENANCE.dispatchPicMs + plzScans[67 + entry.frame],
      width: 640, height: 400, hash: entry.sha256Rgb, label: `PLZ ${entry.frame}` });
  }
  const u2e = [JSON.parse(fs.readFileSync(new URL('./fixtures/u2e-palette.json', import.meta.url))),
    ...JSON.parse(fs.readFileSync(new URL('./fixtures/u2e-edge.json', import.meta.url))).frames];
  for (const entry of u2e) checks.push({ renderer: 'u2e',
    picMs: U2E_NORMAL_486_PROVENANCE.dispatchPicMs + entry.processCycle / 12019,
    width: 320, height: 200, hash: entry.rgbSha256, label: `U2E ${entry.captureFrame}` });
  for (const entry of [...checks, ...checks.toReversed()]) {
    const time = (entry.picMs - NATIVE_486_CLOCK_PROVENANCE.referenceEpochPicMs) / 1000;
    assert.equal(sceneAt(time, 'normal', '486dx33').renderer, entry.renderer, entry.label);
    const frame = expand(render(time), entry.width, entry.height);
    assert.equal(createHash('sha256').update(frame.rgb).digest('hex'), entry.hash, entry.label);
  }
});

test('process-clock renderers remain disabled on looping routes and a partial-route join', async () => {
  const { demo } = await createRenderer({ program: 'start3' });
  const joined = createSecondRealityEffects(demo.assets, { program: 'normal', pacing: '486dx33', looping: 1,
    reuse: demo.effects, reuseProgram: 'start3' });
  const looping = createSecondRealityEffects(demo.assets, { program: 'normal', pacing: '486dx33', looping: 1 });
  for (const effects of [demo.effects, joined, looping]) {
    assert.equal(effects.dots.healthy486Scanout, false);
    for (const name of ['outta', 'water', 'u2e']) assert.equal(effects[name].normal486Scanout, false, name);
  }
});
