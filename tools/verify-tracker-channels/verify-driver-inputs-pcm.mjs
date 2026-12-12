// Compare new shadow driver state against a pre-change IBXM module, not a WAV.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { IBXMModule, IBXMReplay } from '../../js/audio/IBXM.js';
import { prepareStmikGusSamples } from '../../js/audio/StmikGusSamples.js';
import { extractSecondRealityPack, prepareSecondRealityModule } from '../../js/audio/SecondRealitySoundtrack.js';
import { NATIVE_486_SONGS, native486SongSchedule } from '../../js/audio/SecondRealityNativeClock.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const [baselinePath, output = path.join(root, 'verification/stmik-driver-inputs-pcm.json')] = process.argv.slice(2);
assert.ok(baselinePath, 'Usage: node verify-driver-inputs-pcm.mjs BASELINE_IBXM.mjs [REPORT.json]');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
assert.equal(sha(fs.readFileSync(baselinePath)), '6d0374c01d3864ad91f3f92b7e968ced00a17c12917fb35ef6478f4cfd23d86e', 'Expected IBXM from revision 3beec4f');
const baseline = await import(pathToFileURL(path.resolve(baselinePath)));
const sources = extractSecondRealityPack(fs.readFileSync(path.join(root, 'data/MAIN/DATA/REALITY.FC'))).map(prepareSecondRealityModule);
let currentInitial = null, baselineInitial = null;
const songs = [];
for (const [index, song] of NATIVE_486_SONGS.entries()) {
  const bytes = sources[song.moduleIndex], schedule = native486SongSchedule(index);
  const current = new IBXMReplay(new IBXMModule(new Int8Array(bytes)), 44100, {
    stmikCompatibility: true, ...schedule, stmikGusSamples: prepareStmikGusSamples(bytes), stmikInitialChannels: currentInitial,
  });
  const control = new baseline.IBXMReplay(new baseline.IBXMModule(new Int8Array(bytes)), 44100, {
    stmikCompatibility: true, ...schedule, stmikInitialChannels: baselineInitial,
  });
  current.setSequencePos(song.startOrder); control.setSequencePos(song.startOrder);
  const max = Math.max(...schedule.tickFrames);
  const left = new Float32Array(max), right = new Float32Array(max);
  const oldLeft = new Float32Array(max), oldRight = new Float32Array(max);
  const pcm = createHash('sha256');
  let samples = 0;
  for (let tick = 0; tick < song.tickCount; tick++) {
    if (tick === song.tickCount - 1) {
      currentInitial = current.getStmikRetainedState(); baselineInitial = control.getStmikRetainedState();
    }
    const count = schedule.tickFrames[tick];
    current.getAudio(left, right, count); control.getAudio(oldLeft, oldRight, count);
    assert.equal(Buffer.compare(Buffer.from(left.buffer, 0, count * 4), Buffer.from(oldLeft.buffer, 0, count * 4)), 0, `${index}:${tick} left`);
    assert.equal(Buffer.compare(Buffer.from(right.buffer, 0, count * 4), Buffer.from(oldRight.buffer, 0, count * 4)), 0, `${index}:${tick} right`);
    pcm.update(Buffer.from(left.buffer, 0, count * 4)); pcm.update(Buffer.from(right.buffer, 0, count * 4));
    samples += count;
  }
  songs.push({ song: index, ticks: song.tickCount, stereoFrames: samples, pcmPerTickLeftThenRightSha256: pcm.digest('hex') });
  console.log(JSON.stringify(songs.at(-1)));
}
const report = { schemaVersion: 1, scope: 'All native normal-route active PCM, new metadata-enabled replay versus baseline replay. Float32 bytes compared exactly; no captured audio is an input.',
  baselineRevision: '3beec4f', baselineIBXMSha256: sha(fs.readFileSync(baselinePath)),
  currentIBXMSha256: sha(fs.readFileSync(path.join(root, 'js/audio/IBXM.js'))),
  toolSha256: sha(fs.readFileSync(fileURLToPath(import.meta.url))), moduleSha256: sources.map(sha),
  songs, stereoFrames: songs.reduce((sum, s) => sum + s.stereoFrames, 0), exact: true };
fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
