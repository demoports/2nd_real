import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { instrumentedIbXm, labelModule } from './instrument-ibxm.mjs';
import { extractSecondRealityPack, prepareSecondRealityModule } from '../../js/audio/SecondRealitySoundtrack.js';
import { native486SongSchedule } from '../../js/audio/SecondRealityNativeClock.js';
import { SECOND_REALITY_TRACKER_OPTIONS } from '../../js/audio/SecondRealityReplay.js';

const fixture = JSON.parse(fs.readFileSync(new URL('../../verification/fixtures/music-effect-memory.json', import.meta.url)));
const noopFixture = JSON.parse(fs.readFileSync(new URL('../../verification/fixtures/music-effect-memory-noop.json', import.meta.url)));
const source = extractSecondRealityPack(fs.readFileSync(new URL('../../data/MAIN/DATA/REALITY.FC', import.meta.url)))
  .map(prepareSecondRealityModule)[1];
const observed = await instrumentedIbXm();
const schedule = native486SongSchedule(1);

function collect(options) {
  const module = labelModule(new observed.IBXMModule(new Int8Array(source)));
  const replay = new observed.IBXMReplay(module, 44100, {
    ...schedule, pitchScale: { numerator: 1, denominator: 1 }, ...options,
  });
  const snapshots = new Map();
  const wanted = new Set([...fixture.pitch.rows, ...fixture.volume.rows, ...noopFixture.rows].map(row => row.tick));
  for (let tick = 0; tick <= fixture.pitch.last; tick++) {
    if (wanted.has(tick)) snapshots.set(tick, replay.auditSnapshot());
    if (tick < fixture.pitch.last) replay.auditAdvanceTick();
  }
  return snapshots;
}

const compatible = collect(SECOND_REALITY_TRACKER_OPTIONS);

test('a packed S3M no-op parameter updates memory without becoming MOD arpeggio', () => {
  const first = compatible.get(noopFixture.rows[0].tick).channels[noopFixture.channel];
  const sourcePeriod = noopFixture.rows[0].period;
  for (const expected of noopFixture.rows) {
    const channel = compatible.get(expected.tick).channels[noopFixture.channel];
    assert.equal(channel.effectMemory.stmikLastEffectParam, expected.memory, `Memory at ${expected.tick}`);
    assert.equal(channel.arpeggioAdd, 0, `No-op arpeggio at ${expected.tick}`);
    assert.ok(Math.abs((channel.period-first.period)-(expected.period-sourcePeriod)) < 1e-9);
  }
});

test('captured E02 → E00 → F00 reuses source generic memory at every tick', () => {
  const { channel, rows } = fixture.pitch;
  const firstNative = rows[0].native.period;
  const firstPort = compatible.get(rows[0].tick).channels[channel].period;
  // Integer source periods and port tuning are separate issues; compare each
  // observed period change, including the F00 direction flip.
  for (const row of rows) {
    const state = compatible.get(row.tick);
    assert.equal(state.order, row.order); assert.equal(state.row, row.row);
    assert.ok(Math.abs((state.channels[channel].period - firstPort) - (row.native.period - firstNative)) < 1e-9,
      `Source slide step differs at tick ${row.tick}`);
  }
});

test('captured E01 → D00 changes volume using the source shared parameter', () => {
  const { channel, rows } = fixture.volume;
  const firstNative = rows[0].native.volume;
  const firstPort = compatible.get(rows[0].tick).channels[channel].volume;
  // With the independent 63-volume ceiling correction, absolute source values
  // now agree as well as each per-tick effect-memory change.
  for (const row of rows) {
    const state = compatible.get(row.tick);
    assert.equal(state.order, row.order); assert.equal(state.row, row.row);
    assert.equal(state.channels[channel].volume, row.native.volume, `Absolute source volume at ${row.tick}`);
    assert.equal(state.channels[channel].volume - firstPort, row.native.volume - firstNative,
      `Source volume step differs at tick ${row.tick}`);
  }
});

test('compatibility is opt-in for the general IBXM player', () => {
  const generic = collect({});
  for (const episode of [fixture.pitch, fixture.volume]) {
    for (const row of episode.rows) {
      const channel = generic.get(row.tick).channels[episode.channel];
      assert.equal(channel.period, row.portObservedBeforeFix.period);
      assert.equal(channel.volume, row.portObservedBeforeFix.volume);
    }
  }
});
