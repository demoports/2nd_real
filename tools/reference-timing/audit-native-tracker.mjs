// Independently compare the released sequencer cursor with the S3M replay.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { extractSecondRealityPack } from '../../js/audio/SecondRealitySoundtrack.js';
import { createSecondRealityModules, SECOND_REALITY_TRACKER_OPTIONS } from '../../js/audio/SecondRealityReplay.js';
import { IBXMReplay } from '../../js/audio/IBXM.js';

const [input = '.verification/reference/native-clock-calibration.json', output = 'verification/native-tracker-sequence.json'] = process.argv.slice(2);
const source = JSON.parse(fs.readFileSync(input));
const modules = createSecondRealityModules(extractSecondRealityPack(fs.readFileSync('data/MAIN/DATA/REALITY.FC')));
const songs = source.songs.map((song, index) => {
  const module = modules[index === 1 ? 1 : 0];
  const replay = new IBXMReplay(module, 44100, SECOND_REALITY_TRACKER_OPTIONS);
  let tick = 0, retainedBootstrapCursors = 0;
  const hash = createHash('sha256');
  replay.calculateDurationUntil(song.startOrder, (order, row) => {
    const native = song.ticks[tick];
    // STMIK advances its private next-row cursor on the last tick of a row;
    // IBXM enters that row on the next tick. This callback is that next tick.
    if (native.nextOrder !== order || native.nextRow !== row) {
      // zplaysong resets tick-in-row and selects the new pattern, but leaves
      // the prior published cursor until the first row's final tick. The
      // original state must be exactly the cursor retained at play_enabled.
      assert.ok(index > 0 && tick < module.defaultSpeed - 1, `Unexpected cursor at song ${index}, tick ${tick}`);
      assert.equal(native.nextOrder, song.start.nextOrder);
      assert.equal(native.nextRow, song.start.nextRow);
      retainedBootstrapCursors += 1;
    }
    hash.update(JSON.stringify([tick, native.nextOrder, native.nextRow, order, row]));
    tick += 1;
    return tick === song.ticks.length;
  });
  return { song: index, ticks: tick, retainedBootstrapCursors, sequenceErrors: 0, sequenceSha256: hash.digest('hex') };
});
assert.deepEqual(songs.map(song => song.retainedBootstrapCursors), [0, 2, 5]);
const result = {
  scope: 'All active released sequencer calls; tick order independently compared with the replay, without PCM or visual fitting.',
  provenance: source.provenance, songs, ticks: songs.reduce((sum, song) => sum + song.ticks, 0),
  firstNoteEvidence: 'Released zplaysong2555 calls reset56bc, clears tick-in-row2000, selects pattern442d, and enables playing. First overflow tick4353 calls row-reader46c2 and tick0-effects3c44. The first note is not played at play_enabled.',
  sourceImage: 'Released STMIK segment; sequencer call51B1, return51B4, private nextRow0905/nextOrder0909.',
};
fs.writeFileSync(output, `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify({ ticks: result.ticks, songs }));
