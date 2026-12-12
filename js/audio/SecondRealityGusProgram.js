// Source-generated normal-route GF1 command program. No captured commands,
// register timestamps, audio samples or device state are inputs.
import { IBXMModule, IBXMReplay } from './IBXM.js';
import { StmikGusDriver } from './StmikGusDriver.js';
import { prepareStmikGusSamples } from './StmikGusSamples.js';
import { extractSecondRealityPack, prepareSecondRealityModule } from './SecondRealitySoundtrack.js';
import { NATIVE_486_SONGS, native486SongSchedule } from './SecondRealityNativeClock.js';
import {
  stmikGusProbeWrites, stmikGusHardwareInitializeWrites, stmikGusClearVoiceWrites,
  stmikGusPanWrites, stmikGusColdLogicalClearWrites, stmikGusResetWrites,
} from './StmikGusInitialization.js';

export const SECOND_REALITY_GUS_PROGRAM_SCOPE = Object.freeze({
  program: 'normal', pacing: '486dx33', looping: false,
  songs: 3, activeTicks: 48799, initializationGroups: 21,
  commandTiming: 'external', sampleUploadTiming: 'aggregate-per-module',
});

// The checked source call route is also independently implemented by the
// verification tool. Production does not import tools or reference fixtures.
function initializationRoute() {
  const groups = [];
  const add = (routine, caller, commands) => groups.push({
    kind: 'initialization', initializationIndex: groups.length, routine, caller, commands,
  });
  const clear = caller => add('clearVoices', caller, stmikGusClearVoiceWrites());
  const pan = caller => add('pan', caller, stmikGusPanWrites(true));
  add('probe', '6354 -> 72C8', stmikGusProbeWrites());
  add('probe', '63AF -> 72C8', stmikGusProbeWrites());
  add('initialize', '63F0 -> 6486', stmikGusHardwareInitializeWrites(0));
  clear('63F3 -> 64FC');
  add('coldLogicalClear', '25F6 -> 5614 -> 5781 -> 6FA7', stmikGusColdLogicalClearWrites());
  clear('module0: 243F -> 56BC -> 569A -> 7386 -> 64FC');
  pan('soundon: 22C1 -> 5424 -> 5345 -> 2A2C -> 65D0');
  pan('soundon: 22CD -> 2B9F -> 2A2C -> 65D0');
  add('initialize', 'soundon: 2B9F -> 6569 -> 6486', stmikGusHardwareInitializeWrites(15));
  clear('soundon: 6584 -> 64FC');
  pan('soundon: 658D -> 65D0');
  for (let song = 0; song < 3; song++) {
    if (song) clear(`module${song}: 243F -> 56BC -> 569A -> 7386 -> 64FC`);
    pan(`play${song}: 258B -> 5424 -> 5345 -> 2A2C -> 65D0`);
    clear(`play${song}: 258E -> 56BC -> 569A -> 7386 -> 64FC`);
  }
  clear('soundoff: 231A -> 2BD2 -> 6591 -> 64FC');
  add('reset', 'soundoff: 6599 -> 6470', stmikGusResetWrites(15));
  return groups;
}

function detachedUploads(prepared) {
  return prepared.uploads.map(upload => ({
    ...upload, bytes: upload.bytes.slice(), knownMask: upload.knownMask.slice(),
    unknownRanges: upload.unknownRanges.map(range => ({ ...range })),
    unknownNormalReadRanges: upload.unknownNormalReadRanges.map(range => ({ ...range })),
  }));
}

/** Return a single-use iterator of source-ordered command/lifecycle groups.
 * The iterator owns the sequencer and driver. Yielded records are detached;
 * editing them cannot alter subsequent generation. It never touches a GF1.
 *
 * Active tick/master-volume semantics use the existing native486 schedule.
 * Commands have no absolute times or per-write delays. RAM upload groups are
 * aggregate ranges, not a model of the original byte-upload execution time.
 */
export function createNormal486StmikGusProgram(pack, options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError('GUS program options must be an object');
  }
  if (Object.keys(options).some(key => !['program', 'pacing', 'looping'].includes(key))) {
    throw new TypeError('Unsupported GUS program option');
  }
  if ((options.program ?? 'normal') !== 'normal' || (options.pacing ?? '486dx33') !== '486dx33'
    || (options.looping ?? false) !== false) {
    throw new RangeError('GUS command program supports normal, 486dx33, nonloop playback only');
  }
  if (!(pack instanceof Uint8Array) && !(pack instanceof ArrayBuffer)) {
    throw new TypeError('GUS command program requires REALITY.FC bytes');
  }
  // Copy before the first yield so callers cannot change future source input.
  const sources = extractSecondRealityPack(new Uint8Array(pack).slice()).map(prepareSecondRealityModule);
  const samples = sources.map(prepareStmikGusSamples);
  const modules = sources.map((source, index) => {
    const module = new IBXMModule(new Int8Array(source));
    module.stmikGusSamples = samples[index];
    return module;
  });
  const initialization = initializationRoute();

  function* generate() {
    const driver = new StmikGusDriver();
    const lifecycle = (label, song, caller, extra = {}) => ({
      kind: 'lifecycle', label, song, caller, commands: [], ...extra,
    });
    let retained = null;
    for (let index = 0; index < 4; index++) yield initialization[index];
    yield lifecycle('stop-sequencing', 0, 'restartmus -> 25D8');
    yield initialization[4];
    for (let songIndex = 0; songIndex < NATIVE_486_SONGS.length; songIndex++) {
      const song = NATIVE_486_SONGS[songIndex];
      const prepared = samples[song.moduleIndex];
      const moduleGroup = songIndex === 0 ? 5 : (songIndex === 1 ? 13 : 16);
      // STARTEMS.C loads3mems: service102 resets the allocation pointer only;
      // service101 initializes the module BEFORE the instrument upload loop.
      yield lifecycle('sample-allocator-reset', songIndex, 'loaderservices102 -> 71D8', {
        nextSampleBlock: 1, clearsRam: false,
      });
      driver.reset();
      yield initialization[moduleGroup];
      yield {
        kind: 'ram-upload', song: songIndex, moduleIndex: song.moduleIndex,
        caller: 'STARTEMS.C loads3mems -> loaderservices100 -> 71EE', commands: [],
        uploads: detachedUploads(prepared), knownBytes: prepared.knownBytes,
        unknownBytes: prepared.unknownBytes, unknownBytePolicy: prepared.unknownBytePolicy,
        nextSampleBlock: prepared.nextBlock, timing: 'aggregate-per-module', clearsOtherRam: false,
      };
      if (songIndex === 0) {
        for (let index = 6; index <= 10; index++) yield initialization[index];
      }
      const playGroup = songIndex === 0 ? 11 : moduleGroup + 1;
      yield initialization[playGroup];
      // 258E initializes the source driver again at play, without RAM reset.
      driver.reset();
      yield initialization[playGroup + 1];
      const schedule = native486SongSchedule(songIndex);
      const replay = new IBXMReplay(modules[song.moduleIndex], 44100, {
        stmikCompatibility: true, ...schedule, stmikGusSamples: prepared,
        stmikInitialChannels: retained,
      });
      replay.setSequencePos(song.startOrder);
      yield lifecycle('start-sequencing', songIndex, '2591 -> 25A0', { startOrder: song.startOrder });
      for (let tick = 0; tick < song.tickCount; tick++) {
        if (tick) replay.advanceStmikTick();
        const logical = replay.getStmikDriverInputs();
        const driverStateBefore = driver.getState();
        const result = driver.commit(logical);
        yield { kind: 'active', song: songIndex, tick, logical, driverStateBefore,
          commands: result.commands, driverStateAfter: driver.getState() };
      }
      retained = replay.getStmikRetainedState();
      // restartmus stops the first two songs BEFORE shutup. Soundoff clears
      // the finale BEFORE clearing playing at22F9; preserve that distinction.
      if (songIndex < 2) yield lifecycle('stop-sequencing', songIndex, 'restartmus -> 25D8');
      const driverStateBefore = driver.getState();
      const shutdown = driver.shutdown();
      yield { kind: 'shutdown', song: songIndex, tick: song.tickCount - 1,
        caller: songIndex < 2 ? '25F6 -> 5614' : '22F6 -> 5614',
        logical: replay.getStmikDriverInputs(), commands: shutdown.commands,
        driverStateBefore, driverStateAfter: driver.getState() };
      if (songIndex === 2) yield lifecycle('stop-sequencing', songIndex, 'soundoff -> 22F9');
    }
    yield initialization[19];
    yield initialization[20];
    yield lifecycle('complete', 2, 'soundoff return');
  }
  return generate();
}
