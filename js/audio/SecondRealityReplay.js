// Continuous S3M replay segmented by MAIN/U2.ASM loader program. Audio and
// js/TIMELINE.js share the canonical 44.1 kHz frame clock.

import { clamp } from '../runtime/MATH.js';
import {
  assertSecondRealityLooping,
  FADE_MUSIC_FRAMES,
  LOADER_FRAMES_PER_RETRACE,
  loaderTiming,
  SECOND_REALITY_LOOPING,
} from '../runtime/LOADER_TIMING.js';
import { getPacingProfile } from '../runtime/PACING.js';
import { ENDSCROLL_EXIT_RETRACE } from '../parts/ENDSCRL.js';
import { IBXMModule, IBXMReplay } from './IBXM.js';
import { prepareStmikGusSamples } from './StmikGusSamples.js';
import {
  SECOND_REALITY_SAMPLE_RATE,
  secondReality486AudioClock,
} from './SecondRealityClock.js';
import {
  SECOND_REALITY_TRACKS,
  prepareSecondRealityModule,
} from './SecondRealitySoundtrack.js';
import { NATIVE_486_SONGS, native486SongSchedule, usesNative486Clock } from './SecondRealityNativeClock.js';

export {
  SKAVEN_PLAYBACK_TEMPO,
  SKAVEN_TEMPO_OFFSET,
  prepareSecondRealityModule,
} from './SecondRealitySoundtrack.js';
export {
  SECOND_REALITY_SAMPLE_RATE,
  secondReality486AudioClock,
  secondRealityTrackerEventFrame,
} from './SecondRealityClock.js';
export { SECOND_REALITY_LOOPING } from '../runtime/LOADER_TIMING.js';

// Four ULPs remain below half a frame through 2^49 - 1 but can cross a frame
// near 2^50. All floating-point transport clocks share this inclusive ceiling.
export const MAX_TRANSPORT_FRAMES = 2 ** 49 - 1;
export const VGA_FRAME_RATE = 70;

// The released demo uses STMIK 3.00's S3M semantics for every CPU profile.
// Keep these separate from the selected tracker clock and oscillator scale.
export const SECOND_REALITY_TRACKER_OPTIONS = Object.freeze({ stmikCompatibility: true });

function ibxmOptionsFor(moduleIndex, pacing) {
  if (getPacingProfile(pacing).id !== '486dx33') return SECOND_REALITY_TRACKER_OPTIONS;
  const clock = secondReality486AudioClock(moduleIndex);
  return Object.freeze({
    ...SECOND_REALITY_TRACKER_OPTIONS,
    tickClock: clock.tickClock,
    pitchScale: clock.pitchScale,
  });
}

function createSegmentReplay(modules, moduleIndex, sampleRate, pacing, nativeSongIndex = null, stmikInitialChannels = null) {
  const options = nativeSongIndex === null
    ? ibxmOptionsFor(moduleIndex, pacing)
    : { ...SECOND_REALITY_TRACKER_OPTIONS, ...native486SongSchedule(nativeSongIndex), pitchScale: { numerator: 1, denominator: 1 } };
  return new IBXMReplay(
    modules[moduleIndex], sampleRate, { ...options, stmikInitialChannels,
      stmikGusSamples: modules[moduleIndex].stmikGusSamples },
  );
}

// Derive the resident player's retained fields from prior song execution.
// Captured channel states are verification data, never playback inputs.
export function native486StmikInitialChannels(modules, songIndex, cache = new Map()) {
  if (!Number.isInteger(songIndex) || songIndex < 0 || songIndex >= NATIVE_486_SONGS.length) {
    throw new RangeError('Invalid native song index for retained tracker state');
  }
  if (songIndex === 0) return null;
  if (cache.has(songIndex)) return cache.get(songIndex);
  const previous = NATIVE_486_SONGS[songIndex - 1];
  const initial = native486StmikInitialChannels(modules, songIndex - 1, cache);
  const replay = createSegmentReplay(modules, previous.moduleIndex,
    SECOND_REALITY_SAMPLE_RATE, '486dx33', songIndex - 1, initial);
  const activeLength = previous.activeEndFrames - previous.activeStartFrames;
  // Stop at the final observed tick. Mixing it advances IBXM into another
  // sequencer tick that the native song never executed.
  replay.seekFromSequencePos(previous.startOrder, activeLength - 1);
  const retained = Object.freeze(replay.getStmikRetainedState().map(Object.freeze));
  cache.set(songIndex, retained);
  return retained;
}

function secondRealityFrameRoundTripSlop(framePosition) {
  return Number.EPSILON * Math.max(1, Math.abs(framePosition)) * 4;
}

export function secondRealityFrameAt(time, maximumFrame = MAX_TRANSPORT_FRAMES) {
  const numericMaximum = Number(maximumFrame);
  const cap = clamp(
    Number.isFinite(numericMaximum) ? Math.trunc(numericMaximum) : MAX_TRANSPORT_FRAMES,
    0,
    MAX_TRANSPORT_FRAMES,
  );
  const value = Number(time);
  if (Number.isNaN(value) || value <= 0) return 0;
  if (!Number.isFinite(value)) return cap;
  const scaled = value * SECOND_REALITY_SAMPLE_RATE;
  // Correct exact frame ratios that multiply back just below their integer;
  // every seconds-to-frame path must use the same boundary rule.
  const roundTripSlop = secondRealityFrameRoundTripSlop(scaled);
  return Math.min(cap, Math.floor(scaled + roundTripSlop));
}
// PAM/OUTTAA.C:45-47 steps 45 animation frames, waiting four retraces each.
export const PAM_RETRACE_FRAMES = 45 * 4;
// BEG/BEG.C:24 holds for 32 retraces; BEG.C:80-83 fades for 129 (c = 0..128).
const TITLE_HOLD_RETRACE_FRAMES = 32;
const TITLE_FADE_RETRACE_FRAMES = 129;
export const TITLE_TRANSITION_FRAMES = TITLE_HOLD_RETRACE_FRAMES + TITLE_FADE_RETRACE_FRAMES;
// The ideal loader model keeps PAM's 180 waits and BEG's 161 waits. Calibrated
// process boundaries live in LOADER_TIMING.js.
const SKAVEN_ORDER_14_FRAMES = 4_780_944;
const SKAVEN_INTRO_TAIL_FRAMES = 22_050;
export const SKAVEN_INTRO_CUTOFF_FRAMES =
  SKAVEN_ORDER_14_FRAMES + SKAVEN_INTRO_TAIL_FRAMES;
// The raw replay has no synthetic title gap; TIMELINE.js names the zero span.
export const TITLE_GAP_FRAMES = 0;
// JPLOGO exits 786 retraces after raw PM order 98, before the song wraps.
export const PURPLE_MOTION_CUTOFF_FRAMES = 16_379_916;
// `SECOND 3` restarts Purple Motion at raw order 42 (U2.ASM:860-863), then
// follows the same order-98 plus 786-retrace JPLOGO cutoff as the complete run.
export const PURPLE_MOTION_ORDER_42_CUTOFF_FRAMES = 10_996_812;
// `SECOND 5` restarts Skaven at raw order 25 (U2.ASM:902-905). These are the
// first raw order-33 entry and the first later 63 -> 33 jump on that path.
export const SKAVEN_ORDER_25_LOOP_START_FRAMES = 2_291_328;
export const SKAVEN_ORDER_25_LOOP_FRAMES = 13_672_692;
// Bare `U` starts at raw order 70 (U2.ASM:891-894), then joins the 33..63 loop.
export const SKAVEN_HIDDEN_LOOP_START_FRAMES = 5_537_376;
export const SKAVEN_HIDDEN_LOOP_FRAMES = 16_918_740;
// U2E's lead-in is visual; no PCM is inserted between segments. TIMELINE.js
// names both units and requires an integral audio-frame span.
export const INTERSTITIAL_SECONDS = 0;
export const INTERSTITIAL_FRAMES = 0;

export function assertSecondRealitySampleRate(sampleRate) {
  if (!Number.isFinite(sampleRate)
      || sampleRate !== SECOND_REALITY_SAMPLE_RATE) {
    throw new RangeError(
      `Second Reality's canonical S3M replay requires ${SECOND_REALITY_SAMPLE_RATE} Hz; got ${sampleRate}`,
    );
  }
  return SECOND_REALITY_SAMPLE_RATE;
}

export const SECOND_REALITY_PROGRAMS = Object.freeze({
  normal: 'normal',
  start2: 'start2',
  start3: 'start3',
  start4: 'start4',
  start5: 'start5',
  hidden: 'hidden',
});

// Preserve the released raw order index, including separator slots.
export const SKAVEN_HIDDEN_SOURCE_ORDER = 70;

const FINALE_REACHED_END = (order, _row, previousOrder, _previousRow, songEnd) => (
  (previousOrder === 63 && order === 33) || songEnd
);

// MAIN/U2.ASM:333-346 (`fademusic`) waits, then decrements global volume on each
// of 64 retraces. Finale duration includes that terminal-or-restart fade.
function finaleSpec(startOrder, durationFrames, fadeStartFrames) {
  return Object.freeze({
    id: 'finale',
    track: 'skaven',
    moduleIndex: 0,
    startOrder,
    // Raw order 63 uses B21 to jump to order 33 for the finale loop.
    endOrder: 33,
    durationFrames,
    fadeStartFrames,
    fadeLengthFrames: FADE_MUSIC_FRAMES,
    loopStartOrder: 33,
    loopAfterOrder: 63,
    reachedEnd: FINALE_REACHED_END,
  });
}

const PURPLE_MOTION_FROM_ZERO = Object.freeze({
  id: 'purple-motion',
  track: 'purple-motion',
  moduleIndex: 1,
  startOrder: 0,
  endOrder: 98,
  durationFrames: PURPLE_MOTION_CUTOFF_FRAMES,
});

const PURPLE_MOTION_FROM_42 = Object.freeze({
  id: 'purple-motion',
  track: 'purple-motion',
  moduleIndex: 1,
  startOrder: 42,
  endOrder: 98,
  durationFrames: PURPLE_MOTION_ORDER_42_CUTOFF_FRAMES,
});

// Keep the intro cutoff within raw orders 14/15 (pattern 31). Orders 16/17 are
// ST3 0xFF end markers, but IBXM.js:266-282 treats them as skips and would
// continue at order 18. Reachable separators are 0xFE; IBXM.js:1348-1349 trims
// MUSIC0's trailing 0xFF entries from the loaded sequence.
const INTRO_SEGMENT_SPEC = Object.freeze({
  id: 'intro',
  track: 'skaven',
  moduleIndex: 0,
  startOrder: 0,
  endOrder: 14,
  durationFrames: SKAVEN_INTRO_CUTOFF_FRAMES,
});

// MAIN/U2.ASM's bare `U` route restarts Skaven at raw order 70.
// Orders 70..77 jump to 25, continue through 63, then enter the 33..63 loop.
const HIDDEN_SEGMENT_SPECS = Object.freeze([
  Object.freeze({
    id: 'hidden-ddstars',
    track: 'skaven',
    moduleIndex: 0,
    startOrder: SKAVEN_HIDDEN_SOURCE_ORDER,
    endOrder: 33,
    openEnded: true,
    loopStartOrder: 33,
    loopAfterOrder: 63,
    reachedEnd: FINALE_REACHED_END,
  }),
]);

function fixedMusicSpec(spec, durationFrames, fields = {}) {
  return Object.freeze({ ...spec, ...fields, durationFrames });
}

function routeSpecs(program, timing, includeEndScroll) {
  const finale18FadeStart = includeEndScroll
    ? timing.finale18FadeStartWithEndScroll
    : timing.finale18FadeStartWithoutEndScroll;
  const finale25FadeStart = includeEndScroll
    ? timing.finale25FadeStartWithEndScroll
    : timing.finale25FadeStartWithoutEndScroll;
  const finale18 = finaleSpec(18, finale18FadeStart + FADE_MUSIC_FRAMES, finale18FadeStart);
  const finale25 = finaleSpec(25, finale25FadeStart + FADE_MUSIC_FRAMES, finale25FadeStart);
  const intro = fixedMusicSpec(INTRO_SEGMENT_SPEC, timing.introDurationFrames);
  const pm0 = fixedMusicSpec(PURPLE_MOTION_FROM_ZERO, timing.purpleMotionDurationFrames);
  const pm42 = fixedMusicSpec(PURPLE_MOTION_FROM_42, timing.purpleMotion42DurationFrames);

  switch (program) {
    case SECOND_REALITY_PROGRAMS.normal:
      return [intro, pm0, finale18];
    case SECOND_REALITY_PROGRAMS.start2:
      return [pm0, finale18];
    case SECOND_REALITY_PROGRAMS.start3:
      return [pm42, finale18];
    case SECOND_REALITY_PROGRAMS.start4:
      return [finale18];
    case SECOND_REALITY_PROGRAMS.start5:
      return [finale25];
    default:
      throw new Error(`Unknown Second Reality playback program: ${program}`);
  }
}

function segmentSpecsForOptions(program, pacing, looping) {
  if (usesNative486Clock(program, pacing, looping)) {
    return Object.freeze({ specs: NATIVE_486_SONGS, openEnded: false, loopStartSegmentIndex: null });
  }
  if (program === SECOND_REALITY_PROGRAMS.hidden) {
    return Object.freeze({
      specs: HIDDEN_SEGMENT_SPECS,
      openEnded: true,
      loopStartSegmentIndex: null,
    });
  }
  const timing = loaderTiming(pacing, ENDSCROLL_EXIT_RETRACE);
  const includeEndScroll = looping === SECOND_REALITY_LOOPING.disabled;
  const firstRoute = routeSpecs(program, timing, includeEndScroll);
  if (looping !== SECOND_REALITY_LOOPING.enabled) {
    return Object.freeze({
      specs: Object.freeze(firstRoute),
      openEnded: false,
      loopStartSegmentIndex: null,
    });
  }

  // U2.ASM sets whattorun=07fh before restarting: a partial first pass is
  // followed by complete normal passes.
  const loopStartSegmentIndex = program === SECOND_REALITY_PROGRAMS.normal
    ? 0 : firstRoute.length;
  const specs = program === SECOND_REALITY_PROGRAMS.normal
    ? firstRoute : [...firstRoute, ...routeSpecs(SECOND_REALITY_PROGRAMS.normal, timing, false)];
  return Object.freeze({
    specs: Object.freeze(specs),
    openEnded: true,
    loopStartSegmentIndex,
  });
}

export function createSecondRealityModules(moduleSources) {
  if (!Array.isArray(moduleSources) || moduleSources.length !== 2) {
    throw new Error('Second Reality needs exactly two S3M modules');
  }
  return moduleSources.map((source, index) => {
    const bytes = prepareSecondRealityModule(source, index);
    const module = new IBXMModule(new Int8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    module.stmikGusSamples = prepareStmikGusSamples(bytes);
    return module;
  });
}

function moduleMetadata(module, index) {
  return Object.freeze({
    id: SECOND_REALITY_TRACKS[index].id,
    title: module.songName.trimEnd(),
    channels: module.numChannels,
    instruments: module.numInstruments,
    patterns: module.numPatterns,
    sequenceLength: module.sequenceLength,
    speed: module.defaultSpeed,
    tempo: module.defaultTempo,
  });
}

function buildSegmentLayout(modules, sampleRate, specs, pacing = 'ideal') {
  let startFrame = 0;
  return specs.map((spec) => {
    const module = modules[spec.moduleIndex];
    const durationFrames = spec.durationFrames !== undefined
      ? Math.round(spec.durationFrames * sampleRate / SECOND_REALITY_SAMPLE_RATE)
      : createSegmentReplay(modules, spec.moduleIndex, sampleRate, pacing)
        .calculateDurationUntil(spec.startOrder, spec.reachedEnd);
    if (!Number.isSafeInteger(durationFrames) || durationFrames <= 0) {
      throw new Error(`Could not measure the ${spec.id} music segment`);
    }
    const loopStartFrames = spec.openEnded
      ? createSegmentReplay(modules, spec.moduleIndex, sampleRate, pacing).calculateDurationUntil(
        spec.startOrder,
        (order, _row, previousOrder) => (
          order === spec.loopStartOrder && previousOrder !== spec.loopStartOrder
        ),
      )
      : null;
    const loopLengthFrames = loopStartFrames === null
      ? null
      : durationFrames - loopStartFrames;
    if (spec.openEnded && (!(loopStartFrames > 0) || !(loopLengthFrames > 0))) {
      throw new Error(`Could not measure the ${spec.id} music loop`);
    }
    const segment = Object.freeze({
      id: spec.id,
      track: spec.track,
      moduleIndex: spec.moduleIndex,
      startOrder: spec.startOrder,
      endOrder: spec.endOrder,
      startFrame,
      endFrame: startFrame + durationFrames,
      durationFrames,
      startTime: startFrame / sampleRate,
      endTime: (startFrame + durationFrames) / sampleRate,
      duration: durationFrames / sampleRate,
      ...(spec.nativeSongIndex === undefined ? {} : {
        nativeSongIndex: spec.nativeSongIndex,
        activeStartFrames: spec.activeStartFrames,
        activeEndFrames: spec.activeEndFrames,
      }),
      openEnded: Boolean(spec.openEnded),
      ...(spec.fadeStartFrames === undefined ? {} : {
        fadeStartFrames: spec.fadeStartFrames,
        fadeLengthFrames: spec.fadeLengthFrames,
      }),
      loopStartOrder: spec.loopStartOrder ?? null,
      loopAfterOrder: spec.loopAfterOrder ?? null,
      loopStartFrames,
      loopLengthFrames,
      loopStartTime: loopStartFrames === null ? null : loopStartFrames / sampleRate,
      loopLength: loopLengthFrames === null ? null : loopLengthFrames / sampleRate,
    });
    startFrame += durationFrames;
    return segment;
  });
}

function shiftSegment(segment, offsetFrames, sampleRate) {
  const startFrame = segment.startFrame + offsetFrames;
  const endFrame = segment.endFrame + offsetFrames;
  return Object.freeze({
    ...segment,
    startFrame,
    endFrame,
    startTime: startFrame / sampleRate,
    endTime: endFrame / sampleRate,
  });
}

export class SecondRealityReplay {
  constructor(moduleSources, sampleRate = SECOND_REALITY_SAMPLE_RATE, program = 'normal') {
    this.sampleRate = assertSecondRealitySampleRate(sampleRate);
    const options = typeof program === 'string' ? { program } : (program ?? {});
    this.program = options.program ?? SECOND_REALITY_PROGRAMS.normal;
    if (!Object.values(SECOND_REALITY_PROGRAMS).includes(this.program)) {
      throw new Error(`Unknown Second Reality playback program: ${this.program}`);
    }
    this.pacing = getPacingProfile(options.pacing ?? 'ideal').id;
    this.looping = assertSecondRealityLooping(options.looping ?? SECOND_REALITY_LOOPING.disabled);
    this.nativeClock = usesNative486Clock(this.program, this.pacing, this.looping);
    this.modules = createSecondRealityModules(moduleSources);
    this.metadata = Object.freeze(this.modules.map(moduleMetadata));
    const layout = segmentSpecsForOptions(this.program, this.pacing, this.looping);
    this.segments = Object.freeze(buildSegmentLayout(
      this.modules, this.sampleRate, layout.specs, this.pacing,
    ));
    this.durationFrames = this.segments.at(-1).endFrame;
    this.duration = this.durationFrames / this.sampleRate;
    this.openEnded = layout.openEnded;
    this.loopStartSegmentIndex = layout.loopStartSegmentIndex;
    this.loopStartFrame = this.loopStartSegmentIndex === null
      ? null : this.segments[this.loopStartSegmentIndex].startFrame;
    this.loopEndFrame = this.openEnded && this.program !== SECOND_REALITY_PROGRAMS.hidden
      ? this.durationFrames : null;
    this.initialLayout = Object.freeze({
      segments: this.segments,
      durationFrames: this.durationFrames,
      duration: this.duration,
      openEnded: this.openEnded,
      loopStartSegmentIndex: this.loopStartSegmentIndex,
      loopStartFrame: this.loopStartFrame,
      loopEndFrame: this.loopEndFrame,
    });
    this.hiddenExitFrame = null;
    this.muted = false;
    this.ended = false;
    this.loopCount = 0;
    this.segmentIndex = 0;
    this.segmentPositionFrames = 0;
    this.positionFrames = 0;
    this.replay = null;
    this.nativeRetainedStateCache = new Map();
    if (this.nativeClock) {
      // Build both handoffs while loading, before a live audio callback can
      // transition into the next song. Later transitions and seeks use cache.
      native486StmikInitialChannels(this.modules, NATIVE_486_SONGS.length - 1, this.nativeRetainedStateCache);
    }
    this.discardLeft = new Float32Array(4096);
    this.discardRight = new Float32Array(4096);
    this.openSegment(0);
  }

  openSegment(index) {
    this.segmentIndex = clamp(Math.trunc(index), 0, this.segments.length - 1);
    const segment = this.segments[this.segmentIndex];
    const initial = this.nativeClock
      ? native486StmikInitialChannels(this.modules, segment.nativeSongIndex, this.nativeRetainedStateCache)
      : null;
    this.replay = createSegmentReplay(
      this.modules, segment.moduleIndex, this.sampleRate, this.pacing, segment.nativeSongIndex ?? null, initial,
    );
    this.replay.setInterpolation(true);
    this.replay.setSequencePos(segment.startOrder);
    this.segmentPositionFrames = 0;
    this.ended = false;
  }

  advanceSegment() {
    if (this.segmentIndex + 1 < this.segments.length) {
      this.openSegment(this.segmentIndex + 1);
      return true;
    }
    if (this.loopStartSegmentIndex !== null) {
      this.loopCount += 1;
      this.openSegment(this.loopStartSegmentIndex);
      return true;
    }
    this.ended = true;
    return false;
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    return this.muted;
  }

  exitHidden(targetFrames = this.positionFrames) {
    if (this.program !== SECOND_REALITY_PROGRAMS.hidden) {
      throw new Error('Only the hidden Second Reality loader route can return from DDSTARS');
    }
    if (this.hiddenExitFrame !== null) return this.hiddenExitFrame;

    let normal = [];
    if (this.looping === SECOND_REALITY_LOOPING.enabled) {
      const timing = loaderTiming(this.pacing, ENDSCROLL_EXIT_RETRACE);
      normal = buildSegmentLayout(
        this.modules,
        this.sampleRate,
        routeSpecs(SECOND_REALITY_PROGRAMS.normal, timing, false),
        this.pacing,
      );
    }
    const appendedFrames = normal.at(-1)?.endFrame ?? 0;
    const maximumExitFrame = MAX_TRANSPORT_FRAMES
      - FADE_MUSIC_FRAMES - appendedFrames;
    const numericTarget = Number(targetFrames);
    const finiteTarget = Number.isFinite(numericTarget) ? Math.trunc(numericTarget) : 0;
    if (numericTarget === Infinity || finiteTarget > maximumExitFrame) {
      throw new RangeError('Hidden DDSTARS exit is too late for a safe monotonic loader clock');
    }
    const exitFrame = clamp(finiteTarget, 0, maximumExitFrame);
    if (exitFrame !== this.positionFrames) this.seekFrames(exitFrame);

    const fadeEndFrame = exitFrame + FADE_MUSIC_FRAMES;
    const initialHidden = this.initialLayout.segments[0];
    const hidden = Object.freeze({
      ...initialHidden,
      endFrame: fadeEndFrame,
      durationFrames: fadeEndFrame,
      endTime: fadeEndFrame / this.sampleRate,
      duration: fadeEndFrame / this.sampleRate,
      openEnded: false,
      fadeStartFrames: exitFrame,
      fadeLengthFrames: FADE_MUSIC_FRAMES,
      hiddenExitFrame: exitFrame,
    });

    let segments = [hidden];
    let loopStartSegmentIndex = null;
    let openEnded = false;
    if (this.looping === SECOND_REALITY_LOOPING.enabled) {
      // After DDSTARS returns, U2.ASM:919 sets whattorun=07fh. Enabled looping
      // fades order 70, restarts Skaven at zero, and enters the no-ENDSCRL route.
      normal = normal.map(
        (segment) => shiftSegment(segment, fadeEndFrame, this.sampleRate),
      );
      loopStartSegmentIndex = 1;
      openEnded = true;
      segments = [...segments, ...normal];
    }

    this.segments = Object.freeze(segments);
    this.durationFrames = this.segments.at(-1).endFrame;
    this.duration = this.durationFrames / this.sampleRate;
    this.openEnded = openEnded;
    this.loopStartSegmentIndex = loopStartSegmentIndex;
    this.loopStartFrame = loopStartSegmentIndex === null ? null : fadeEndFrame;
    this.loopEndFrame = openEnded ? this.durationFrames : null;
    this.hiddenExitFrame = exitFrame;
    this.segmentIndex = 0;
    this.segmentPositionFrames = exitFrame;
    this.positionFrames = exitFrame;
    this.ended = false;
    this.loopCount = 0;
    return exitFrame;
  }

  render(left, right, count = left?.length ?? 0) {
    if (!(left instanceof Float32Array) || !(right instanceof Float32Array)) {
      throw new TypeError('Stereo Float32Array outputs are required');
    }
    const requested = Math.max(0, Math.min(Math.trunc(count), left.length, right.length));
    let outputOffset = 0;

    while (outputOffset < requested) {
      // At MAX_TRANSPORT_FRAMES, freeze decoder state and emit silence; advancing
      // behind a saturated public clock would make later output history-dependent.
      const transportRemaining = MAX_TRANSPORT_FRAMES - this.positionFrames;
      if (transportRemaining <= 0) {
        left.fill(0, outputOffset, requested);
        right.fill(0, outputOffset, requested);
        outputOffset = requested;
        break;
      }
      if (this.ended) {
        left.fill(0, outputOffset, requested);
        right.fill(0, outputOffset, requested);
        outputOffset = requested;
        break;
      }
      const segment = this.segments[this.segmentIndex];
      const isOpenEnded = segment.openEnded;
      const segmentRemaining = isOpenEnded
        ? requested - outputOffset
        : segment.durationFrames - this.segmentPositionFrames;
      if (segmentRemaining <= 0) {
        this.advanceSegment();
        continue;
      }

      let amount = Math.min(
        requested - outputOffset, segmentRemaining, transportRemaining,
      );
      const observed = segment.nativeSongIndex !== undefined;
      let silent = false;
      if (observed) {
        if (this.segmentPositionFrames < segment.activeStartFrames) {
          amount = Math.min(amount, segment.activeStartFrames - this.segmentPositionFrames);
          silent = true;
        } else if (this.segmentPositionFrames >= segment.activeEndFrames) silent = true;
        else amount = Math.min(amount, segment.activeEndFrames - this.segmentPositionFrames);
      }
      const leftSlice = left.subarray(outputOffset, outputOffset + amount);
      const rightSlice = right.subarray(outputOffset, outputOffset + amount);
      if (silent) { leftSlice.fill(0); rightSlice.fill(0); }
      else this.replay.getAudio(leftSlice, rightSlice, amount);
      if (segment.fadeStartFrames !== undefined) {
        const fadeStart = segment.fadeStartFrames;
        const fadeEnd = fadeStart + segment.fadeLengthFrames;
        for (let frame = 0; frame < amount; frame += 1) {
          const localFrame = this.segmentPositionFrames + frame;
          if (localFrame < fadeStart || localFrame >= fadeEnd) continue;
          // fademusic waits before decrementing: retraces 1..64 use volumes 64..1.
          const step = Math.floor((localFrame - fadeStart) / LOADER_FRAMES_PER_RETRACE);
          const gain = (64 - step) / 64;
          leftSlice[frame] *= gain;
          rightSlice[frame] *= gain;
        }
      }
      if (this.muted) {
        leftSlice.fill(0);
        rightSlice.fill(0);
      }
      outputOffset += amount;
      const maximumSegmentPosition = isOpenEnded
        ? MAX_TRANSPORT_FRAMES - segment.startFrame
        : segment.durationFrames;
      this.segmentPositionFrames = Math.min(
        maximumSegmentPosition, this.segmentPositionFrames + amount,
      );
      this.positionFrames = Math.min(
        MAX_TRANSPORT_FRAMES, this.positionFrames + amount,
      );

      if (!isOpenEnded && this.segmentPositionFrames >= segment.durationFrames) {
        this.advanceSegment();
      }
    }

    return outputOffset;
  }

  // IBXM fast-seek reconstructs the landing tick's ramp; drain its sub-tick
  // remainder to match uninterrupted PCM, including the first 22 frames.
  seekLocalFrames(targetFrames) {
    const segment = this.segments[this.segmentIndex];
    const maximumTarget = segment.openEnded
      ? MAX_TRANSPORT_FRAMES - segment.startFrame
      : segment.durationFrames;
    const numericTarget = Number(targetFrames);
    const finiteTarget = numericTarget === Infinity
      ? maximumTarget
      : (Number.isFinite(numericTarget) ? Math.trunc(numericTarget) : 0);
    const target = clamp(
      finiteTarget,
      0,
      maximumTarget,
    );
    let playbackTarget = target;
    if (segment.nativeSongIndex !== undefined) {
      // Silent song-enable leads and loader gaps do not advance the tracker.
      const activeLength = segment.activeEndFrames - segment.activeStartFrames;
      playbackTarget = Math.max(0, Math.min(activeLength, target - segment.activeStartFrames));
      // Seeking exactly to the finite schedule end must not peek at a tick
      // that never happened. Mix its final sample after the fast seek.
      const seekTarget = Math.min(playbackTarget, activeLength - 1);
      const reached = this.replay.seekFromSequencePos(segment.startOrder, seekTarget);
      let remainder = playbackTarget - reached;
      while (remainder > 0) {
        const amount = Math.min(remainder, this.discardLeft.length);
        this.replay.getAudio(this.discardLeft.subarray(0, amount), this.discardRight.subarray(0, amount), amount);
        remainder -= amount;
      }
      this.segmentPositionFrames = target;
      this.positionFrames = segment.startFrame + target;
      return;
    }
    const trackerLoopEndFrames = segment.loopLengthFrames === null
      ? null : segment.loopStartFrames + segment.loopLengthFrames;
    if (trackerLoopEndFrames !== null && target >= trackerLoopEndFrames) {
      // The first pass establishes carried tracker state. Later 33 -> 63 passes
      // are sample-identical, so distant seeks fold onto the second pass while
      // preserving the loop-entry tail.
      playbackTarget = trackerLoopEndFrames
        + ((target - trackerLoopEndFrames) % segment.loopLengthFrames);
    }
    const reached = this.replay.seekFromSequencePos(segment.startOrder, playbackTarget);
    let remainder = playbackTarget - reached;
    while (remainder > 0) {
      const amount = Math.min(remainder, this.discardLeft.length);
      this.replay.getAudio(
        this.discardLeft.subarray(0, amount),
        this.discardRight.subarray(0, amount),
        amount,
      );
      remainder -= amount;
    }
    this.segmentPositionFrames = target;
    this.positionFrames = segment.startFrame + target;
  }

  seekFrames(targetFrames) {
    const numericTarget = Number(targetFrames);
    const finiteTarget = numericTarget === Infinity
      ? MAX_TRANSPORT_FRAMES
      : (Number.isFinite(numericTarget) ? Math.trunc(numericTarget) : 0);
    const target = clamp(
      finiteTarget,
      0,
      this.openEnded ? MAX_TRANSPORT_FRAMES : this.durationFrames,
    );
    let playbackTarget = target;
    this.loopCount = 0;
    if (this.openEnded && this.loopEndFrame !== null && target >= this.loopEndFrame) {
      const loopLength = this.loopEndFrame - this.loopStartFrame;
      this.loopCount = Math.floor((target - this.loopStartFrame) / loopLength);
      playbackTarget = this.loopStartFrame + ((target - this.loopStartFrame) % loopLength);
    }
    let segmentIndex = this.segments.findIndex(
      (segment) => playbackTarget < segment.endFrame,
    );
    if (segmentIndex < 0) segmentIndex = this.segments.length - 1;
    this.openSegment(segmentIndex);
    const segment = this.segments[segmentIndex];
    this.seekLocalFrames(playbackTarget - segment.startFrame);
    this.positionFrames = target;
    this.ended = !this.openEnded && target >= this.durationFrames;
    return this.positionFrames;
  }

  seek(time) {
    const maximumFrame = this.openEnded ? MAX_TRANSPORT_FRAMES : this.durationFrames;
    return this.seekFrames(secondRealityFrameAt(time, maximumFrame)) / this.sampleRate;
  }

  selectSegment(segmentId, localTime = 0) {
    const index = this.segments.findIndex((segment) => segment.id === segmentId);
    if (index < 0) throw new Error(`Unknown Second Reality music segment: ${segmentId}`);
    this.openSegment(index);
    const numericLocalTime = Number(localTime);
    const maximumLocalFrames = this.segments[index].openEnded
      ? MAX_TRANSPORT_FRAMES - this.segments[index].startFrame
      : this.segments[index].durationFrames;
    const localFrames = secondRealityFrameAt(numericLocalTime, maximumLocalFrames);
    this.seekLocalFrames(localFrames);
    this.loopCount = 0;
    this.ended = !this.openEnded
      && index === this.segments.length - 1
      && this.segmentPositionFrames >= this.segments[index].durationFrames;
    return this.positionFrames / this.sampleRate;
  }

  reset() {
    const initial = this.initialLayout;
    this.segments = initial.segments;
    this.durationFrames = initial.durationFrames;
    this.duration = initial.duration;
    this.openEnded = initial.openEnded;
    this.loopStartSegmentIndex = initial.loopStartSegmentIndex;
    this.loopStartFrame = initial.loopStartFrame;
    this.loopEndFrame = initial.loopEndFrame;
    this.hiddenExitFrame = null;
    this.openSegment(0);
    this.positionFrames = 0;
    this.ended = false;
    this.loopCount = 0;
  }

  get state() {
    const segment = this.segments[this.segmentIndex];
    const trackerLoopEndFrames = segment.loopLengthFrames === null
      ? null : segment.loopStartFrames + segment.loopLengthFrames;
    const trackerLoopCount = trackerLoopEndFrames !== null
      && this.segmentPositionFrames >= trackerLoopEndFrames
      ? Math.floor(
        (this.segmentPositionFrames - segment.loopStartFrames) / segment.loopLengthFrames,
      ) : 0;
    return {
      position: this.positionFrames / this.sampleRate,
      positionFrames: this.positionFrames,
      segment: segment.id,
      segmentIndex: this.segmentIndex,
      segmentPosition: this.segmentPositionFrames / this.sampleRate,
      track: segment.track,
      moduleIndex: segment.moduleIndex,
      order: this.replay.getSequencePos(),
      row: this.replay.getRow(),
      muted: this.muted,
      pacing: this.pacing,
      looping: this.looping,
      // loopCount tracks U2 loader restarts, separate from DDSTARS's S3M loop.
      loopCount: this.loopCount,
      trackerLoopCount,
      hiddenExitFrame: this.hiddenExitFrame,
      openEnded: this.openEnded,
      ended: this.ended,
    };
  }
}
