// Original register commands are comparison targets only, never driver input.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { createGunzip } from 'node:zlib';
import { createInterface } from 'node:readline';
import { StmikGusDriver } from '../../js/audio/StmikGusDriver.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const args = process.argv.slice(2);
assert.ok(args.length <= 2 && args.every(arg => !arg.startsWith('--')), 'Expected [cache.jsonl.gz] [output.json]');
const [cache = path.join(root, '.verification/stmik-driver-prototype/ticks.jsonl.gz'),
  output = path.join(root, 'verification/native-stmik-gus-js-driver.json')] = args;
const sha = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const metadata = JSON.parse(fs.readFileSync(cache.replace(/\.gz$/, '.meta.json')));
assert.equal(metadata.schema, 3);
assert.equal(metadata.traceSha256, '91b65f2ba29a676e0d026a459d28f8904752491464ba3480520dab9941e1f529');
assert.equal(metadata.logicalSha256, 'ce48f7e5f9b0b97d4286b859e534170bdfdc80f2e92f46eff0174909f6964a87');
assert.equal(metadata.cacheSha256, sha(cache));
assert.equal(metadata.ticks, 48799);
const driver = new StmikGusDriver();
const counts = { ticks: 0, predictedWrites: 0, observedWrites: 0, mismatchingTicks: 0,
  stateFieldsCompared: 0, stateFieldMismatches: 0, shutdownCommits: 0,
  shutdownPredictedWrites: 0, shutdownObservedWrites: 0, shutdownMismatches: 0 };
const examples = [], songTicks = [], shutdownStates = [];
let currentSong = -1, failure = null;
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
    }
    assert.equal(tick.tick, songTicks[currentSong]++);
    assert.equal(tick.post.length, 16);
    const resets = new Set(tick.cacheResets);
    assert.equal(resets.size, tick.cacheResets.length);
    for (const slot of resets) assert.ok(Number.isInteger(slot) && slot >= 0 && slot < 16);
    // Whitelist logical post-sequencer values. In particular no observed
    // hardwareVoice/rampMode/cachedPosition or register commands enter commit.
    const logical = tick.post.map(r => ({
      dirty: Boolean(r.channelUsed & 128), resetPositionCache: resets.has(r.slot),
      physicalChannel: r.physicalChannel, mixedVolume: r.mixedVolume,
      commandPosition: r.commandPosition, sampleEnd: r.sampleEnd,
      sampleLoop: r.sampleLoop, speed: r.speed, sampleBase: r.sampleBase,
    }));
    for (const [slot, record] of tick.post.entries()) assert.equal(record.slot, slot);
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
  && counts.predictedWrites === 924193 && counts.observedWrites === 924193
  && counts.shutdownCommits === 3 && counts.shutdownPredictedWrites === 97
  && counts.shutdownObservedWrites === 97 && counts.stateFieldsCompared === 2342208;
const exact = complete && counts.mismatchingTicks === 0 && counts.stateFieldMismatches === 0
  && counts.shutdownMismatches === 0;
const report = {
  schema: 1, complete, exact, counts, songTicks, statistics: driver.getStatistics(), failure, examples,
  provenance: { trace: metadata,
    driverSha256: sha(path.join(root, 'js/audio/StmikGusDriver.js')),
    comparatorSha256: sha(fileURLToPath(import.meta.url)),
    prototypeSha256: sha(path.join(root, 'tools/verify-gus/stmik-driver-prototype.py')),
    fixtureSha256: sha(path.join(root, 'verification/fixtures/music-gus-driver.json')),
    sourceSegmentSha256: '294f0bcdd96b9ddc9605178e1d954504f4227a7d27e3efee82e30eb56865d92e' },
  shutdownStates,
  scope: 'All normal-route commits and three shutdowns. Logical original post-sequencer values plus explicit note/Q cache-reset intent are the only inputs. Hardware driver state is carried internally; observed writes and next-tick state are targets only. No command timing, sample upload, tracker-to-driver integration or physical PCM claim.',
};
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify({ complete, exact, counts, statistics: report.statistics, failure }));
if (!exact) process.exitCode = 1;
