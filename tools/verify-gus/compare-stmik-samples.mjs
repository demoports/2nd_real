#!/usr/bin/env node
// Original snapshot bytes are comparison targets, never generator inputs.
import assert from 'node:assert/strict';
import { createReadStream, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { prepareStmikGusSamples } from '../../js/audio/StmikGusSamples.js';
const root = fileURLToPath(new URL('../../', import.meta.url));
const args = process.argv.slice(2), options = {};
for (let i = 0; i < args.length; i += 2) {
  if (!['--trace', '--out'].includes(args[i]) || !args[i + 1]) throw new Error('Use --trace PATH --out PATH');
  options[args[i]] = args[i + 1];
}
const hash = value => createHash('sha256').update(value).digest('hex');
const fixtureBytes = readFileSync(`${root}verification/fixtures/music-gus-samples.json`);
const fixture = JSON.parse(fixtureBytes);
const proofBytes = readFileSync(`${root}verification/native-stmik-gus-samples.json`);
assert.equal(hash(proofBytes), fixture.sourceReportSha256);
const pack = readFileSync(`${root}data/MAIN/DATA/REALITY.FC`);
assert.equal(hash(pack), fixture.packSha256);
const prepared = [pack.subarray(16, 391328), pack.subarray(391328)].map(prepareStmikGusSamples);
const expected = fixture.uploads.map(row => ({ fixture: row, instrument: prepared[row.module].instruments[row.instrument] }));
const trace = options['--trace'] ?? `${root}.verification/reference/gus-upload-enabled/events.jsonl`;
const stream = createReadStream(trace), digest = createHash('sha256');
stream.on('data', data => digest.update(data));
const counts = { uploads: 0, knownBytesCompared: 0, knownByteMismatches: 0, headerBytesCompared: 0,
  headerByteMismatches: 0, guestPointerBytesExcluded: 0, unknownBytesDeterministicallyFilled: 0,
  unknownBytesDifferingFromObservedHeap: 0 };
const rows = [];
for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
  if (!line.includes('"gusUploadAddress"')) continue;
  const event = JSON.parse(line), current = expected[counts.uploads];
  assert.ok(current, 'Unexpected extra upload');
  const { fixture: reference, instrument } = current, upload = instrument.upload;
  assert.equal(event.cs, 0xb4f); assert.equal(event.ip, 0x7234);
  assert.equal(event.gusUploadAddress, upload.address); assert.equal(reference.address, upload.address);
  const original = Buffer.from(event.sampleBytes, 'hex'), header = Buffer.from(event.instrumentBytes, 'hex');
  assert.equal(original.length, upload.bytes.length); assert.equal(event.gusUploadLength, original.length);
  assert.equal(header.toString('hex'), reference.observedHeaderHex);
  assert.equal(hash(upload.bytes.filter((_, i) => upload.knownMask[i])), reference.knownSignedBytesSha256);
  assert.deepEqual([...upload.knownMask].flatMap((known, i) => known ? [] : [i]), reference.unknownOffsets);
  let mismatch = 0;
  for (let i = 0; i < original.length; i++) {
    const signedOriginal = original[i] ^ 128;
    if (upload.knownMask[i]) {
      counts.knownBytesCompared++;
      if (upload.bytes[i] !== signedOriginal) { counts.knownByteMismatches++; mismatch++; }
    } else {
      counts.unknownBytesDeterministicallyFilled++;
      assert.equal(upload.bytes[i], 0);
      if (upload.bytes[i] !== signedOriginal) counts.unknownBytesDifferingFromObservedHeap++;
    }
  }
  for (let i = 0; i < 80; i++) {
    if (reference.runtimeHeaderOffsets.includes(i)) { counts.guestPointerBytesExcluded++; continue; }
    counts.headerBytesCompared++;
    if (instrument.header[i] !== header[i]) counts.headerByteMismatches++;
  }
  assert.equal(upload.unknownNormalReadRanges.length, 0);
  rows.push({ module: reference.module, instrument: reference.instrument, address: upload.address,
    bytes: original.length, knownByteMismatches: mismatch, knownSignedBytesSha256: reference.knownSignedBytesSha256,
    unknownRanges: upload.unknownRanges });
  counts.uploads++;
}
assert.equal(digest.digest('hex'), fixture.traceSha256);
assert.equal(counts.uploads, expected.length); assert.equal(counts.uploads, 63);
const exactKnownBytesAndHeaders = counts.knownByteMismatches === 0 && counts.headerByteMismatches === 0;
const report = { schema: 1, coverageComplete: counts.uploads === 63, exactKnownBytesAndHeaders,
  codeSha256: hash(readFileSync(`${root}js/audio/StmikGusSamples.js`)),
  comparatorSha256: hash(readFileSync(fileURLToPath(import.meta.url))), fixtureSha256: hash(fixtureBytes),
  sourceReportSha256: fixture.sourceReportSha256, packSha256: fixture.packSha256, traceSha256: fixture.traceSha256,
  counts, uploads: rows, unknownBytePolicy: prepared[1].unknownBytePolicy,
  limitations: [
    'Twelve unknown heap bytes intentionally differ from captured values; production uses declared signed-zero fill.',
    'Normal/offset/END read bounds and seven muted partial-address intervals are proved separately in the frozen sample/address-transient reports.',
    'Guest DOS segment pointer bytes14..15 are excluded; all78 source-derived header bytes per instrument are compared.',
    'This verifies sample bytes/metadata, not write-time scheduling or full output PCM.',
  ] };
writeFileSync(options['--out'] ?? `${root}verification/native-stmik-gus-js-samples.json`, `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify({ exactKnownBytesAndHeaders, counts }));
assert.ok(exactKnownBytesAndHeaders);
