// Compare the entire generated program to the independent register stream.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { createNormal486StmikGusProgram } from '../../js/audio/SecondRealityGusProgram.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const args = process.argv.slice(2);
assert.ok(args.length <= 2 && args.every(arg => !arg.startsWith('--')), 'Expected [trace.jsonl] [output.json]');
const [trace = path.join(root, '.verification/reference/gus-timing-full/enabled/events.jsonl'),
  output = path.join(root, 'verification/native-stmik-gus-program.json')] = args;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const fileSha = file => sha(fs.readFileSync(file));
const packPath = path.join(root, 'data/MAIN/DATA/REALITY.FC');
const sampleFixturePath = path.join(root, 'verification/fixtures/music-gus-samples.json');
const sampleFixture = JSON.parse(fs.readFileSync(sampleFixturePath));
assert.equal(sampleFixture.packSha256, fileSha(packPath));
const program = createNormal486StmikGusProgram(fs.readFileSync(packPath));
const counts = { groups: 0, active: 0, initialization: 0, shutdown: 0, ramUpload: 0, lifecycle: 0,
  generatedWrites: 0, observedWrites: 0, mismatches: 0, zeroWriteActive: 0,
  activeWrites: 0, initializationWrites: 0, shutdownWrites: 0,
  sampleUploads: 0, knownSampleBytes: 0, unknownSampleBytes: 0 };
const songTicks = [0, 0, 0], route = [], uploads = [], examples = [];
let group = null, commandIndex = 0, exhausted = false, failure = null;
function nextCommand() {
  while (!group || commandIndex === group.commands.length) {
    const next = program.next();
    if (next.done) { exhausted = true; return null; }
    group = next.value; commandIndex = 0; counts.groups++;
    assert.ok(Array.isArray(group.commands));
    counts.generatedWrites += group.commands.length;
    if (group.kind === 'active') {
      counts.active++; counts.activeWrites += group.commands.length;
      counts.zeroWriteActive += Number(group.commands.length === 0);
      assert.equal(group.tick, songTicks[group.song]++);
    } else {
      route.push({ kind: group.kind, label: group.label, song: group.song,
        initializationIndex: group.initializationIndex, routine: group.routine,
        caller: group.caller, writes: group.commands.length });
      if (group.kind === 'initialization') { counts.initialization++; counts.initializationWrites += group.commands.length; }
      else if (group.kind === 'shutdown') { counts.shutdown++; counts.shutdownWrites += group.commands.length; }
      else if (group.kind === 'lifecycle') counts.lifecycle++;
      else if (group.kind === 'ram-upload') {
        counts.ramUpload++; counts.sampleUploads += group.uploads.length;
        counts.knownSampleBytes += group.knownBytes; counts.unknownSampleBytes += group.unknownBytes;
        for (const upload of group.uploads) {
          const expected = sampleFixture.uploads.find(row => row.module === group.moduleIndex
            && row.instrument === upload.instrument);
          assert.ok(expected, 'Every generated upload requires an independent source target');
          assert.equal(upload.address, expected.address);
          assert.equal(upload.byteLength, expected.byteLength);
          assert.equal(sha(upload.bytes.filter((_, index) => upload.knownMask[index])), expected.knownSignedBytesSha256);
          assert.equal(upload.knownMask.reduce((total, value) => total + value, 0), expected.knownByteCount);
        }
        uploads.push({ song: group.song, moduleIndex: group.moduleIndex, timing: group.timing,
          knownBytes: group.knownBytes, unknownBytes: group.unknownBytes,
          ranges: group.uploads.map(upload => ({ instrument: upload.instrument,
            address: upload.address, length: upload.byteLength, bytesSha256: sha(upload.bytes),
            knownMaskSha256: sha(upload.knownMask), unknownRanges: upload.unknownRanges })) });
      } else throw new Error(`Unknown program group ${group.kind}`);
    }
  }
  return group.commands[commandIndex++];
}
const digest = createHash('sha256');
const input = fs.createReadStream(trace);
input.on('data', chunk => digest.update(chunk));
const lines = createInterface({ input, crlfDelay: Infinity });
try {
  for await (const line of lines) {
    if (!line.includes('"event":"gus_register"')) continue;
    const event = JSON.parse(line);
    assert.equal(event.cs, 0xb4f, 'Register event must belong to the released resident player');
    const command = nextCommand();
    counts.observedWrites++;
    const actual = [event.channel, event.register, event.value, event.ip];
    const predicted = command && [command.voice, command.register, command.value, command.sourceIp];
    if (JSON.stringify(predicted) !== JSON.stringify(actual)) {
      counts.mismatches++;
      if (examples.length < 12) examples.push({ write: counts.observedWrites - 1,
        kind: group?.kind, song: group?.song, tick: group?.tick,
        initializationIndex: group?.initializationIndex, actual, predicted });
    }
  }
  assert.equal(nextCommand(), null, 'Generated program has extra commands');
} catch (error) {
  failure = { name: error.name, message: error.message };
} finally {
  lines.close(); input.destroy();
}
const traceSha256 = digest.digest('hex');
const complete = failure === null && exhausted && counts.groups === 48837
  && counts.active === 48799 && counts.initialization === 21 && counts.shutdown === 3
  && counts.ramUpload === 3 && counts.lifecycle === 11 && counts.observedWrites === 925149
  && counts.generatedWrites === 925149 && counts.activeWrites === 924193
  && counts.initializationWrites === 859 && counts.shutdownWrites === 97
  && counts.sampleUploads === 85 && counts.knownSampleBytes === 1184196 && counts.unknownSampleBytes === 12
  && counts.zeroWriteActive === 5376 && JSON.stringify(songTicks) === '[5243,19294,24262]'
  && traceSha256 === 'bec18b0ff0df8bcf713154a6226dd389abb1298d83e3cdb4d9d3fad58d03e26a';
const exact = complete && counts.mismatches === 0;
const code = ['js/audio/SecondRealityGusProgram.js', 'js/audio/IBXM.js', 'js/audio/StmikGusDriver.js',
  'js/audio/StmikGusSamples.js', 'js/audio/StmikGusInitialization.js',
  'js/audio/SecondRealitySoundtrack.js', 'js/audio/SecondRealityNativeClock.js'];
const report = { schema: 1, complete, exact, counts, songTicks, route, uploads, examples, failure,
  provenance: { traceSha256, packSha256: fileSha(packPath), comparatorSha256: fileSha(fileURLToPath(import.meta.url)),
    sampleFixtureSha256: fileSha(sampleFixturePath),
    codeSha256: Object.fromEntries(code.map(file => [file, fileSha(path.join(root, file))])),
    sourceSegmentSha256: '294f0bcdd96b9ddc9605178e1d954504f4227a7d27e3efee82e30eb56865d92e',
    sourceCallOrder: {
      'MAIN/U2.ASM': fileSha(path.join(root, '.verification/reference/original-source/MAIN/U2.ASM')),
      'MAIN/STARTEMS.C': fileSha(path.join(root, '.verification/reference/original-source/MAIN/STARTEMS.C')),
    } },
  scope: 'Production sequencer, retained state, driver and initialization routines generate all925149 register writes in one source-ordered program. Captured registers are assertion targets only. Includes all zero-write active ticks and explicit lifecycle/upload groups.',
  limitations: ['Uses the existing native486 tick/master-volume schedule; it does not generate per-register or lifecycle timestamps.',
    'RAM uploads are aggregate source-prepared ranges; byte-write timing, readbacks and card-discovery RAM probes remain external.',
    'Twelve unknown heap bytes use the explicit existing signed-zero policy, not captured data.',
    'This standalone generator does not change current playback or establish PCM or physical-card equality.'] };
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify({ complete, exact, counts, songTicks, failure, examples }));
if (!exact) process.exitCode = 1;
