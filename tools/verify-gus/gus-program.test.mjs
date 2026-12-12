import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createNormal486StmikGusProgram } from '../../js/audio/SecondRealityGusProgram.js';

const root = new URL('../../', import.meta.url);
const pack = fs.readFileSync(new URL('data/MAIN/DATA/REALITY.FC', root));
const json = file => JSON.parse(fs.readFileSync(new URL(file, root)));
const initialization = json('verification/fixtures/music-gus-initialization.json');
const driver = json('verification/fixtures/music-gus-driver.json');
const samples = json('verification/fixtures/music-gus-samples.json');
const tuples = commands => commands.map(c => [c.voice, c.register, c.value, c.sourceIp]);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function nextActive(iterator) {
  for (let next = iterator.next(); !next.done; next = iterator.next()) {
    if (next.value.kind === 'active') return next.value;
  }
  throw new Error('Program ended before an active tick');
}

test('scope is explicit and source bytes are required', () => {
  for (const options of [{ program: 'start3' }, { pacing: 'ideal' }, { looping: true },
    { looping: 0 }, { timestamp: 1 }, [], null]) {
    assert.throws(() => createNormal486StmikGusProgram(pack, options));
  }
  assert.throws(() => createNormal486StmikGusProgram('capture.json'));
  assert.throws(() => createNormal486StmikGusProgram(new Uint8Array(16)));
});

test('first two commits match independent original writes and cannot be changed by consumers', () => {
  const source = Uint8Array.from(pack);
  const iterator = createNormal486StmikGusProgram(source);
  source.fill(0);
  const first = nextActive(iterator);
  assert.deepEqual(tuples(first.commands), driver.ticks[0].expectedWrites);
  first.commands[0].value ^= 65535;
  first.logical[0].mixedVolume = 0;
  first.driverStateAfter.channels[0].hardwareVoice = 255;
  first.driverStateAfter.busy.fill(false);
  const second = nextActive(iterator);
  assert.deepEqual(tuples(second.commands), driver.ticks[1].expectedWrites);
  assert.deepEqual(second.driverStateAfter.channels, driver.ticks[1].expectedDriverState);
});

test('all initialization groups, uploads, boundaries and finite tick counts follow source order', () => {
  const iterator = createNormal486StmikGusProgram(pack.buffer.slice(pack.byteOffset, pack.byteOffset + pack.byteLength));
  const route = [], ticks = [0, 0, 0], activeWrites = [0, 0, 0];
  let initIndex = 0, uploadGroups = 0, shutdownGroups = 0, zeroWrites = 0;
  let firstUploadHash;
  for (const group of iterator) {
    assert.ok(!Object.hasOwn(group, 'picMs') && !Object.hasOwn(group, 'timestamp'));
    if (group.kind === 'active') {
      assert.equal(group.tick, ticks[group.song]++);
      activeWrites[group.song] += group.commands.length;
      zeroWrites += Number(group.commands.length === 0);
      if (group.tick === 0) route.push(`active${group.song}`);
    } else if (group.kind === 'initialization') {
      assert.equal(group.initializationIndex, initIndex);
      assert.equal(group.routine, initialization.groups[initIndex].routine);
      assert.deepEqual(tuples(group.commands), initialization.groups[initIndex++].expectedWrites);
      route.push(`init${group.initializationIndex}`);
    } else if (group.kind === 'ram-upload') {
      uploadGroups++;
      route.push(`upload${group.song}`);
      assert.equal(group.timing, 'aggregate-per-module');
      assert.equal(group.clearsOtherRam, false);
      for (const upload of group.uploads) {
        const expected = samples.uploads.find(row => row.module === group.moduleIndex && row.instrument === upload.instrument);
        assert.ok(expected);
        assert.equal(upload.address, expected.address);
        assert.equal(upload.byteLength, expected.byteLength);
        assert.equal(hash(upload.bytes.filter((_, index) => upload.knownMask[index])), expected.knownSignedBytesSha256);
      }
      if (group.song === 0) {
        firstUploadHash = hash(group.uploads[0].bytes);
        group.uploads[0].bytes.fill(123);
        group.uploads[0].knownMask.fill(0);
        group.uploads[0].address = 999999;
      }
      if (group.song === 2) assert.equal(hash(group.uploads[0].bytes), firstUploadHash);
    } else if (group.kind === 'shutdown') {
      shutdownGroups++;
      assert.equal(group.commands.length, [42, 40, 15][group.song]);
      route.push(`shutdown${group.song}`);
    } else {
      assert.equal(group.kind, 'lifecycle');
      assert.deepEqual(group.commands, []);
      if (group.label === 'sample-allocator-reset') {
        assert.equal(group.nextSampleBlock, 1);
        assert.equal(group.clearsRam, false);
      }
      route.push(`${group.label}${group.song}`);
    }
  }
  assert.deepEqual(ticks, [5243, 19294, 24262]);
  assert.equal(activeWrites.reduce((a, b) => a + b, 0), 924193);
  assert.equal(zeroWrites, 5376);
  assert.equal(initIndex, 21); assert.equal(uploadGroups, 3); assert.equal(shutdownGroups, 3);
  assert.deepEqual(route, [
    'init0', 'init1', 'init2', 'init3', 'stop-sequencing0', 'init4',
    'sample-allocator-reset0', 'init5', 'upload0',
    'init6', 'init7', 'init8', 'init9', 'init10', 'init11', 'init12', 'start-sequencing0',
    'active0', 'stop-sequencing0', 'shutdown0',
    'sample-allocator-reset1', 'init13', 'upload1', 'init14', 'init15', 'start-sequencing1',
    'active1', 'stop-sequencing1', 'shutdown1',
    'sample-allocator-reset2', 'init16', 'upload2', 'init17', 'init18', 'start-sequencing2',
    'active2', 'shutdown2', 'stop-sequencing2', 'init19', 'init20', 'complete2',
  ]);
  assert.deepEqual(iterator.next(), { value: undefined, done: true });
});
