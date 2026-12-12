// Detached UI metadata only. This source sequencer pass never renders PCM or
// supplies commands/times to the frozen GUS program.
import { IBXMModule, IBXMReplay } from './IBXM.js';
import { extractSecondRealityPack, prepareSecondRealityModule, SECOND_REALITY_TRACKS } from './SecondRealitySoundtrack.js';
import { prepareStmikGusSamples } from './StmikGusSamples.js';
import { NATIVE_486_SONGS, native486SongSchedule } from './SecondRealityNativeClock.js';
import { stmikGusSha256 } from './StmikGusTimingProfileCodec.js';

export const SECOND_REALITY_GUS_METADATA_SCHEMA = 1;
export const SECOND_REALITY_GUS_PACK_SHA256 = 'cffb5839d0660f646c2474ff46452543997c3fc9469fa64401556c2d271aa63b';
const RATE = 44100, DURATION = NATIVE_486_SONGS.at(-1).endFrame;
const integer = (value, min, max, label) => {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new RangeError(`Invalid GUS metadata ${label}`);
  return value;
};

export function normal486GusReplaySegments() {
  return NATIVE_486_SONGS.map(s => ({
    id: s.id, track: s.track, moduleIndex: s.moduleIndex, startOrder: s.startOrder, endOrder: s.endOrder,
    startFrame: s.startFrame, endFrame: s.endFrame, durationFrames: s.durationFrames,
    startTime: s.startFrame / RATE, endTime: s.endFrame / RATE, duration: s.durationFrames / RATE,
    nativeSongIndex: s.nativeSongIndex, activeStartFrames: s.activeStartFrames, activeEndFrames: s.activeEndFrames,
    openEnded: false, loopStartOrder: null, loopAfterOrder: null, loopStartFrames: null,
    loopLengthFrames: null, loopStartTime: null, loopLength: null,
  }));
}

/** Worker-only source pass. The returned transferable DTO owns every array.
 * `orders/rows` describe the actual finite sequencer ticks. `following*` is
 * display-only: legacy IBXM buffers the final tick then advances once, so its
 * public order/row during the trailing silence describes that next state.
 * The extra step cannot enter the source program, driver, or audio synthesis.
 */
export async function createSecondRealityGusReplayMetadata(pack) {
  if (!(pack instanceof Uint8Array) && !(pack instanceof ArrayBuffer)) throw new TypeError('Expected REALITY.FC bytes');
  const owned = new Uint8Array(pack).slice();
  if (await stmikGusSha256(owned) !== SECOND_REALITY_GUS_PACK_SHA256) throw new Error('GUS metadata requires the authenticated release pack');
  const sources = extractSecondRealityPack(owned).map(prepareSecondRealityModule);
  const modules = sources.map(source => new IBXMModule(new Int8Array(source)));
  const samples = sources.map(prepareStmikGusSamples);
  const metadata = modules.map((module, index) => ({
    id: SECOND_REALITY_TRACKS[index].id, title: module.songName.trimEnd(), channels: module.numChannels,
    instruments: module.numInstruments, patterns: module.numPatterns, sequenceLength: module.sequenceLength,
    speed: module.defaultSpeed, tempo: module.defaultTempo,
  }));
  let retained = null;
  const songs = NATIVE_486_SONGS.map((song, index) => {
    const schedule = native486SongSchedule(index);
    const tickFrames = new Uint32Array(song.tickCount + 1), volumes = new Uint8Array(song.tickCount + 1);
    tickFrames.set(schedule.tickFrames); tickFrames[song.tickCount] = 1;
    volumes.set(schedule.tickGlobalVolumes); volumes[song.tickCount] = schedule.tickGlobalVolumes.at(-1);
    const replay = new IBXMReplay(modules[song.moduleIndex], RATE, {
      stmikCompatibility: true, ...schedule, tickFrames, tickGlobalVolumes: volumes,
      stmikGusSamples: samples[song.moduleIndex], stmikInitialChannels: retained,
    });
    replay.setSequencePos(song.startOrder);
    const orders = new Uint8Array(song.tickCount), rows = new Uint8Array(song.tickCount);
    for (let tick = 0; tick < song.tickCount; tick++) {
      orders[tick] = replay.getSequencePos(); rows[tick] = replay.getRow();
      if (tick === song.tickCount - 1) retained = replay.getStmikRetainedState();
      if (replay.advanceStmikTick() !== schedule.tickFrames[tick]) throw new Error('Metadata sequencer tick length drift');
    }
    return { orders, rows, followingOrder: replay.getSequencePos(), followingRow: replay.getRow() };
  });
  return { schema: SECOND_REALITY_GUS_METADATA_SCHEMA, packSha256: SECOND_REALITY_GUS_PACK_SHA256,
    program: 'normal', pacing: '486dx33', looping: 0, nativeClock: true, sampleRate: RATE,
    durationFrames: DURATION, metadata, segments: normal486GusReplaySegments(), songs };
}

/** Copy and structurally validate an already trusted worker DTO. This is not
 * authentication of arbitrary external row data: the worker builds it from the
 * SHA-256-checked pack. No DTO field controls synthesis or command timing.
 */
export function copySecondRealityGusReplayMetadata(dto) {
  if (!dto || dto.schema !== SECOND_REALITY_GUS_METADATA_SCHEMA || dto.packSha256 !== SECOND_REALITY_GUS_PACK_SHA256
    || dto.program !== 'normal' || dto.pacing !== '486dx33' || dto.looping !== 0 || dto.nativeClock !== true
    || dto.sampleRate !== RATE || dto.durationFrames !== DURATION) throw new Error('Unsupported GUS replay metadata identity/scope');
  const segments = normal486GusReplaySegments();
  if (JSON.stringify(dto.segments) !== JSON.stringify(segments)) throw new Error('GUS replay segment layout mismatch');
  if (!Array.isArray(dto.metadata) || dto.metadata.length !== 2 || !Array.isArray(dto.songs) || dto.songs.length !== 3) throw new Error('Incomplete GUS replay metadata');
  const metadata = dto.metadata.map((m, index) => {
    if (!m || m.id !== SECOND_REALITY_TRACKS[index].id || typeof m.title !== 'string' || m.title.length > 28) throw new Error('Invalid GUS module metadata');
    const result = { id: m.id, title: m.title };
    for (const field of ['channels', 'instruments', 'patterns', 'sequenceLength', 'speed', 'tempo']) {
      result[field] = integer(m[field], 1, field === 'sequenceLength' ? 256 : 65535, field);
    }
    return Object.freeze(result);
  });
  const songs = dto.songs.map((s, index) => {
    const spec = NATIVE_486_SONGS[index], maximumOrder = metadata[spec.moduleIndex].sequenceLength - 1;
    if (!(s?.orders instanceof Uint8Array) || !(s.rows instanceof Uint8Array)
      || s.orders.length !== spec.tickCount || s.rows.length !== spec.tickCount) throw new Error('Invalid GUS tick cue arrays');
    const orders = s.orders.slice(), rows = s.rows.slice();
    for (let i = 0; i < orders.length; i++) {
      integer(orders[i], 0, maximumOrder, 'order'); integer(rows[i], 0, 63, 'row');
    }
    if (orders[0] !== spec.startOrder || rows[0] !== 0) throw new Error('Invalid initial GUS tick cue');
    return { orders, rows, followingOrder: integer(s.followingOrder, 0, maximumOrder, 'following order'),
      followingRow: integer(s.followingRow, 0, 63, 'following row') };
  });
  return { ...dto, metadata: Object.freeze(metadata), segments: Object.freeze(segments.map(Object.freeze)), songs };
}

// Legacy public decoder position: its last consumed tick is buffered and the
// sequencer already points to the next tick. At exact tick boundaries this is
// the just-reached tick; at the first consumed frame it becomes the next one.
export function secondRealityGusReplayCue(metadata, frame) {
  integer(frame, 0, DURATION, 'frame');
  let segmentIndex = NATIVE_486_SONGS.findIndex(s => frame < s.endFrame);
  if (segmentIndex < 0) segmentIndex = NATIVE_486_SONGS.length - 1;
  const spec = NATIVE_486_SONGS[segmentIndex], song = metadata.songs[segmentIndex];
  const starts = native486SongSchedule(segmentIndex).starts;
  let displayTick = 0;
  if (frame > starts[0]) {
    let low = 0, high = starts.length;
    while (low < high) { const middle = (low + high) >>> 1; if (starts[middle] < frame) low = middle + 1; else high = middle; }
    displayTick = low;
  }
  return { segmentIndex, segmentPositionFrames: frame - spec.startFrame,
    order: displayTick < song.orders.length ? song.orders[displayTick] : song.followingOrder,
    row: displayTick < song.rows.length ? song.rows[displayTick] : song.followingRow };
}
