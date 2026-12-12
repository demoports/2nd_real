// Production sequencer generates every input; original snapshots/writes are targets.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { createGunzip } from 'node:zlib';
import { createInterface } from 'node:readline';
import { StmikGusDriver } from '../../js/audio/StmikGusDriver.js';
import { IBXMModule, IBXMReplay } from '../../js/audio/IBXM.js';
import { prepareStmikGusSamples } from '../../js/audio/StmikGusSamples.js';
import { extractSecondRealityPack, prepareSecondRealityModule } from '../../js/audio/SecondRealitySoundtrack.js';
import { SECOND_REALITY_TRACKER_OPTIONS, native486StmikInitialChannels } from '../../js/audio/SecondRealityReplay.js';
import { NATIVE_486_SONGS, native486SongSchedule } from '../../js/audio/SecondRealityNativeClock.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const args = process.argv.slice(2);
assert.ok(args.length <= 2 && args.every(arg => !arg.startsWith('--')), 'Expected [cache.jsonl.gz] [output.json]');
const [cache = path.join(root, '.verification/stmik-driver-prototype/ticks.jsonl.gz'),
  output = path.join(root, 'verification/native-stmik-gus-sequencer.json')] = args;
const sha = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const metadata = JSON.parse(fs.readFileSync(cache.replace(/\.gz$/, '.meta.json')));
assert.equal(metadata.schema, 3);
assert.equal(metadata.traceSha256, '91b65f2ba29a676e0d026a459d28f8904752491464ba3480520dab9941e1f529');
assert.equal(metadata.logicalSha256, 'ce48f7e5f9b0b97d4286b859e534170bdfdc80f2e92f46eff0174909f6964a87');
assert.equal(metadata.cacheSha256, sha(cache));
assert.equal(metadata.cacheSha256, '84035a49b39b298a651df4244693407c962c70ff410f9d4d7439645554536281');
assert.equal(metadata.ticks, 48799);
const sources = extractSecondRealityPack(fs.readFileSync(path.join(root, 'data/MAIN/DATA/REALITY.FC')))
  .map(prepareSecondRealityModule);
const samples = sources.map(prepareStmikGusSamples);
const modules = sources.map((source, index) => {
  const module = new IBXMModule(new Int8Array(source));
  module.stmikGusSamples = samples[index];
  return module;
});
const retainedCache = new Map();
const driver = new StmikGusDriver();
const counts = { ticks: 0, predictedWrites: 0, observedWrites: 0, mismatchingTicks: 0,
  stateFieldsCompared: 0, stateFieldMismatches: 0, shutdownCommits: 0,
  shutdownPredictedWrites: 0, shutdownObservedWrites: 0, shutdownMismatches: 0,
  channelStates: 0, inputFields: 0, inputMismatches: 0, dirtyStates: 0, resetIntents: 0 };
const inputDifferences = {};
const examples = [], songTicks = [], shutdownStates = [];
let currentSong = -1, failure = null, replay, schedule;
function compareWrites(commands, actual, song, tick, shutdown = false) {
  const generated = commands.map(c => [c.voice, c.register, c.value, c.sourceIp]);
  const prefix = shutdown ? 'shutdown' : '';
  counts[shutdown ? 'shutdownPredictedWrites' : 'predictedWrites'] += generated.length;
  counts[shutdown ? 'shutdownObservedWrites' : 'observedWrites'] += actual.length;
  if (JSON.stringify(generated) !== JSON.stringify(actual)) {
    counts[shutdown ? 'shutdownMismatches' : 'mismatchingTicks']++;
    if (examples.length < 12) {
      let index = 0;
      while (index < Math.min(generated.length, actual.length)
        && JSON.stringify(generated[index]) === JSON.stringify(actual[index])) index++;
      examples.push({ song, tick, kind: prefix || 'commit', index,
        predictedCount: generated.length, observedCount: actual.length,
        predicted: generated.slice(index, index + 4), actual: actual.slice(index, index + 4) });
    }
  }
}

const input = fs.createReadStream(cache);
const gunzip = createGunzip();
input.on('error', error => gunzip.destroy(error));
const lines = createInterface({ input: input.pipe(gunzip), crlfDelay: Infinity });
try {
  for await (const line of lines) {
    const tick = JSON.parse(line);
    if (tick.song !== currentSong) {
      assert.equal(tick.song, currentSong + 1);
      currentSong = tick.song;
      songTicks.push(0);
      driver.reset();
      const song = NATIVE_486_SONGS[currentSong];
      schedule = native486SongSchedule(currentSong);
      replay = new IBXMReplay(modules[song.moduleIndex], 44100, {
        ...SECOND_REALITY_TRACKER_OPTIONS, ...schedule, stmikGusSamples: samples[song.moduleIndex],
        stmikInitialChannels: native486StmikInitialChannels(modules, currentSong, retainedCache),
      });
      replay.setSequencePos(song.startOrder);
    }
    assert.equal(tick.tick, songTicks[currentSong]++);
    if (tick.tick > 0) assert.equal(replay.advanceStmikTick(), schedule.tickFrames[tick.tick - 1]);
    assert.equal(tick.post.length, 16);
    const resets = new Set(tick.cacheResets);
    assert.equal(resets.size, tick.cacheResets.length);
    for (const slot of resets) assert.ok(Number.isInteger(slot) && slot >= 0 && slot < 16);
    const logical = replay.getStmikDriverInputs();
    assert.equal(logical.length, 16);
    assert.deepEqual(replay.getStmikDriverInputs(), logical, 'Repeated reads must not consume intent');
    const expected = tick.post.map(r => ({
      dirty: Boolean(r.channelUsed & 128), resetPositionCache: resets.has(r.slot),
      physicalChannel: r.physicalChannel, mixedVolume: r.mixedVolume,
      commandPosition: r.commandPosition, sampleEnd: r.sampleEnd,
      sampleLoop: r.sampleLoop, speed: r.speed, sampleBase: r.sampleBase & 0xffff,
    }));
    for (const [slot, record] of tick.post.entries()) assert.equal(record.slot, slot);
    for (let slot = 0; slot < 16; slot++) {
      counts.channelStates++;
      counts.dirtyStates += Number(logical[slot].dirty);
      counts.resetIntents += Number(logical[slot].resetPositionCache);
      for (const [field, value] of Object.entries(expected[slot])) {
        counts.inputFields++;
        if (logical[slot][field] !== value) {
          counts.inputMismatches++;
          inputDifferences[field] = (inputDifferences[field] ?? 0) + 1;
          if (examples.length < 20) examples.push({ kind: 'logicalInput', song: tick.song, tick: tick.tick,
            slot, field, predicted: logical[slot][field], actual: value });
        }
      }
    }
    // Only source-derived production records are passed to the driver.
    const predicted = driver.commit(logical);
    counts.ticks++;
    compareWrites(predicted.commands, tick.actual, tick.song, tick.tick);
    if (tick.nextPre) {
      assert.equal(tick.nextPre.length, 16);
      for (let slot = 0; slot < 16; slot++) {
        for (const field of ['hardwareVoice', 'rampMode', 'cachedPosition']) {
          counts.stateFieldsCompared++;
          if (predicted.channels[slot][field] !== tick.nextPre[slot][field]) {
            counts.stateFieldMismatches++;
            if (examples.length < 12) examples.push({ song: tick.song, tick: tick.tick,
              slot, field, predicted: predicted.channels[slot][field], actual: tick.nextPre[slot][field] });
          }
        }
      }
    }
    if (Object.hasOwn(tick, 'shutdownStartMs')) {
      assert.equal(tick.tick, NATIVE_486_SONGS[currentSong].tickCount - 1,
        'Shutdown must follow the final source tick');
      assert.equal(shutdownStates.length, currentSong, 'Exactly one shutdown per song');
      counts.shutdownCommits++;
      compareWrites(driver.shutdown().commands, tick.shutdownActual, tick.song, tick.tick, true);
      shutdownStates.push({ song: tick.song, ...driver.getState() });
    } else assert.equal(tick.shutdownActual.length, 0);
  }
} catch (error) {
  failure = { name: error.name, message: error.message, song: currentSong, ticks: counts.ticks };
} finally {
  lines.close();
  input.destroy();
  gunzip.destroy();
}
const complete = failure === null && counts.ticks === 48799 && currentSong === 2
  && JSON.stringify(songTicks) === '[5243,19294,24262]'
  && counts.predictedWrites === 924193 && counts.observedWrites === 924193
  && counts.shutdownCommits === 3 && counts.shutdownPredictedWrites === 97
  && counts.shutdownObservedWrites === 97 && counts.stateFieldsCompared === 2342208
  && counts.channelStates === 780784 && counts.inputFields === 7027056;
const exact = complete && counts.mismatchingTicks === 0 && counts.stateFieldMismatches === 0
  && counts.shutdownMismatches === 0 && counts.inputMismatches === 0
  && counts.dirtyStates === 139428 && counts.resetIntents === 15175;
const codeFiles = ['js/audio/IBXM.js', 'js/audio/SecondRealityReplay.js', 'js/audio/SecondRealityNativeClock.js',
  'js/audio/StmikGusDriver.js', 'js/audio/StmikGusSamples.js', 'js/audio/SecondRealitySoundtrack.js'];
const report = {
  schema: 1, complete, exact, counts, inputDifferences, songTicks, statistics: driver.getStatistics(), failure, examples,
  provenance: { trace: metadata,
    packSha256: sha(path.join(root, 'data/MAIN/DATA/REALITY.FC')),
    codeSha256: Object.fromEntries(codeFiles.map(file => [file, sha(path.join(root, file))])),
    driverSha256: sha(path.join(root, 'js/audio/StmikGusDriver.js')),
    comparatorSha256: sha(fileURLToPath(import.meta.url)),
    prototypeSha256: sha(path.join(root, 'tools/verify-gus/stmik-driver-prototype.py')),
    fixtureSha256: sha(path.join(root, 'verification/fixtures/music-gus-driver.json')),
    sourceSegmentSha256: '294f0bcdd96b9ddc9605178e1d954504f4227a7d27e3efee82e30eb56865d92e' },
  shutdownStates,
  scope: 'Production sequencer and sample metadata generate all16 physical-slot inputs. Production driver carries hardware state. Original logical snapshots, writes and next-tick state are assertion targets only.',
  limitations: [
    'Coverage includes 924193 active-tick writes and 97 shutdown writes. The 859 additional initialization/reset writes are checked separately.',
    'sampleBase compares the source lowword GUS block; its highword is an unrelated relocated DOS sample pointer and is not reconstructed.',
    'The existing native clock supplies tracker tick lengths and master volumes. Per-register instruction times are not synthesized.',
    'Write values/order and driver state are verified, not GF1 service phase, browser playback, output PCM or physical-card equality.',
  ],
};
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify({ complete, exact, counts, inputDifferences, statistics: report.statistics, failure }));
if (!exact) process.exitCode = 1;
