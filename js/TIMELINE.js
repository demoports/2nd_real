// Visual timing uses the replay's integer 44.1 kHz clock to prevent drift.

import {
  INTERSTITIAL_FRAMES,
  MAX_TRANSPORT_FRAMES,
  PAM_RETRACE_FRAMES,
  PURPLE_MOTION_CUTOFF_FRAMES,
  PURPLE_MOTION_ORDER_42_CUTOFF_FRAMES,
  SECOND_REALITY_PROGRAMS,
  SKAVEN_INTRO_CUTOFF_FRAMES,
  SECOND_REALITY_SAMPLE_RATE,
  SKAVEN_HIDDEN_SOURCE_ORDER,
  SKAVEN_HIDDEN_LOOP_FRAMES,
  SKAVEN_HIDDEN_LOOP_START_FRAMES,
  SKAVEN_ORDER_25_LOOP_FRAMES,
  SKAVEN_ORDER_25_LOOP_START_FRAMES,
  TITLE_GAP_FRAMES,
  TITLE_TRANSITION_FRAMES,
  VGA_FRAME_RATE,
  secondRealityFrameAt,
  secondRealityTrackerEventFrame,
} from './audio/SecondRealityReplay.js';
import { getPacingProfile } from './runtime/PACING.js';
import {
  NATIVE_486_CLOCK_PROVENANCE,
  NATIVE_486_PROCESSES,
  NATIVE_486_SONGS,
  usesNative486Clock,
} from './audio/SecondRealityNativeClock.js';
import {
  assertSecondRealityLooping,
  FADE_MUSIC_FRAMES,
  JPLOGO_PROCESS_LEAD_AUDIO_FRAMES,
  loaderTiming,
  SECOND_REALITY_LOOPING,
  NORMAL_486_WATER_FIRST_VISIBLE_PIC_MS,
  NORMAL_486_DOTS_FIRST_VISIBLE_DELAY_MS,
  NORMAL_486_JPLOGO_FIRST_VISIBLE_DELAY_MS,
} from './runtime/LOADER_TIMING.js';
import {
  CREDIT_PACING_CARD_COUNT,
  CREDIT_PACING_CARD_RETRACES,
  creditPresentationRetraces,
} from './runtime/CREDIT_PACING.js';
import {
  ENDSCROLL_EXIT_RETRACE,
} from './parts/ENDSCRL.js';
import {
  forestReturnRetrace,
  waterReturnRetrace,
} from './parts/SCROLLERS.js';

export {
  INTERSTITIAL_FRAMES,
  MAX_TRANSPORT_FRAMES,
  PAM_RETRACE_FRAMES,
  PURPLE_MOTION_CUTOFF_FRAMES,
  PURPLE_MOTION_ORDER_42_CUTOFF_FRAMES,
  SECOND_REALITY_PROGRAMS,
  SKAVEN_HIDDEN_LOOP_FRAMES,
  SKAVEN_HIDDEN_LOOP_START_FRAMES,
  SKAVEN_ORDER_25_LOOP_FRAMES,
  SKAVEN_ORDER_25_LOOP_START_FRAMES,
  TITLE_GAP_FRAMES,
  TITLE_TRANSITION_FRAMES,
  VGA_FRAME_RATE,
};
export { SECOND_REALITY_LOOPING } from './runtime/LOADER_TIMING.js';
export { JPLOGO_PROCESS_LEAD_AUDIO_FRAMES } from './runtime/LOADER_TIMING.js';
export { ENDSCROLL_EXIT_RETRACE } from './parts/ENDSCRL.js';

export const TIMELINE_SAMPLE_RATE = SECOND_REALITY_SAMPLE_RATE;
export const AUDIO_FRAMES_PER_RETRACE = TIMELINE_SAMPLE_RATE / VGA_FRAME_RATE;
// TUN10.PAS waits once before 1,061 loop waits for frames 0..1060. Process
// retrace zero is the cleared mode, so the last picture appears at retrace 1062.
export const TUNNEL_EXIT_LOGICAL_FRAME = 1060;
export const TUNNEL_RENDER_RETRACES = TUNNEL_EXIT_LOGICAL_FRAME + 1;
export const TUNNEL_FIXED_WAIT_RETRACES = 1 + TUNNEL_RENDER_RETRACES;
// COMAN exits at raw PM 96:57. JPLOGO's deterministic renderer anchor remains
// raw 98:00 after its CPU-only precomputation; the intervening screen is black.
export const JPLOGO_FIXED_RETRACES = 786;
// After Skaven order 19, U2E presents 1,801 snapshots at two retraces each,
// followed by its 16-retrace white fade.
export const U2E_ANIMATION_GATE_AUDIO_FRAMES = 176_256;
export const U2E_ANIMATION_RETRACES = 1_801 * 2;
export const U2E_FINAL_FADE_RETRACES = 16;
export const U2E_MODELED_END_AUDIO_FRAMES = U2E_ANIMATION_GATE_AUDIO_FRAMES
  + (U2E_ANIMATION_RETRACES + U2E_FINAL_FADE_RETRACES) * AUDIO_FRAMES_PER_RETRACE;
export const END_FADE_OUT_RETRACES = 64;
export const END_MUSIC_GATE_ORDER = 26;
export const END_MUSIC_GATE_ROW = 49;
export const END_MUSIC_GATE_FRAME_FROM_18 = 2_792_556;
export const END_MUSIC_GATE_FRAME_FROM_25 = 457_164;
export const END_POLL_RETURN_RETRACE_FROM_18 = 535;
export const END_POLL_RETURN_RETRACE_FROM_25 = 726;
export const END_FADE_START_RETRACE_FROM_18 = END_POLL_RETURN_RETRACE_FROM_18 + 1;
export const END_FADE_START_RETRACE_FROM_25 = END_POLL_RETURN_RETRACE_FROM_25 + 1;
export const FINALE_CREDITS_AUDIO_FRAMES = U2E_MODELED_END_AUDIO_FRAMES
  + (END_POLL_RETURN_RETRACE_FROM_18 + END_FADE_OUT_RETRACES)
    * AUDIO_FRAMES_PER_RETRACE;
export const START5_CREDITS_AUDIO_FRAMES = (
  END_POLL_RETURN_RETRACE_FROM_25 + END_FADE_OUT_RETRACES
) * AUDIO_FRAMES_PER_RETRACE;
export const CREDITS_CARD_RETRACES = CREDIT_PACING_CARD_RETRACES;
export const CREDITS_CARD_COUNT = CREDIT_PACING_CARD_COUNT;
export const CREDITS_TOTAL_RETRACES = CREDITS_CARD_RETRACES * CREDITS_CARD_COUNT;
// The normal route enters MNTSCRL at 42:01; SECOND 3 restarts at 42:00. Both
// use process-local zero, while the shared 45:53 fade gate shifts accordingly.
export const START3_FOREST_FADE_GATE_AUDIO_FRAMES = 1_246_560;
export const START3_FOREST_FADE_START_RETRACE = 1_979;

function finalePacing(pacing = 'ideal') {
  const timing = loaderTiming(pacing, ENDSCROLL_EXIT_RETRACE);
  return Object.freeze({
    profile: timing.profile,
    animationGateFrames: timing.u2eAnimationGateFrames,
    endAudioFrames: timing.u2eEndFrames,
    musicGateFrame: timing.endMusicGateFrameFrom18,
    endPollReturnRetrace: timing.endPollReturnRetrace,
    endFadeStartRetrace: timing.endFadeStartRetrace,
    creditsStartFrames: timing.finale18CreditsStartFrames,
  });
}

if (!Number.isInteger(TITLE_GAP_FRAMES) || !Number.isInteger(INTERSTITIAL_FRAMES)
  || !Number.isInteger(AUDIO_FRAMES_PER_RETRACE)) {
  throw new Error('Second Reality fixed gaps must resolve to whole audio frames');
}

const IDEAL_LOADER_TIMING = loaderTiming('ideal', ENDSCROLL_EXIT_RETRACE);
// Tracker-frame constants use REALITY.FC at 44.1 kHz with Skaven's tempo
// patched from 125 to 120.
const MUSIC_FRAMES = Object.freeze({
  intro: SKAVEN_INTRO_CUTOFF_FRAMES,
  purpleMotion: PURPLE_MOTION_CUTOFF_FRAMES,
  purpleMotion42: PURPLE_MOTION_ORDER_42_CUTOFF_FRAMES,
  // First raw 63 -> 33 transition; finite programs continue naturally through
  // as many score loops as ENDSCRL needs before the terminal fade.
  finaleLoopEnd: 16_008_084,
  finaleLoopStart: 4_626_720,
  finale25LoopEnd: SKAVEN_ORDER_25_LOOP_FRAMES,
  finale25LoopStart: SKAVEN_ORDER_25_LOOP_START_FRAMES,
});

const seconds = (frames) => frames / TIMELINE_SAMPLE_RATE;

function freezeSource(source) {
  return source ? Object.freeze({ ...source }) : null;
}

function introMusicSpec(timing) {
  return {
    id: 'intro', kind: 'music', track: 'skaven', moduleIndex: 0,
    durationFrames: timing.introDurationFrames,
    sourceStart: { order: 0, row: 0 },
    sourceEnd: { loaderCutoff: true, process: 'BEG.EXE' },
  };
}

function purpleMotionMusicSpec(timing, from42 = false) {
  return {
    id: 'purple-motion', kind: 'music', track: 'purple-motion', moduleIndex: 1,
    durationFrames: from42
      ? timing.purpleMotion42DurationFrames : timing.purpleMotionDurationFrames,
    sourceStart: { order: from42 ? 42 : 0, row: 0 },
    sourceEnd: { loaderCutoff: true, process: 'JPLOGO.EXE' },
  };
}

function finaleMusicSpec(timing, startOrder, includeEndScroll) {
  const fadeStartFrames = startOrder === 25
    ? (includeEndScroll
      ? timing.finale25FadeStartWithEndScroll
      : timing.finale25FadeStartWithoutEndScroll)
    : (includeEndScroll
      ? timing.finale18FadeStartWithEndScroll
      : timing.finale18FadeStartWithoutEndScroll);
  return {
    id: 'finale', kind: 'music', track: 'skaven', moduleIndex: 0,
    durationFrames: fadeStartFrames + FADE_MUSIC_FRAMES,
    fadeStartFrames,
    fadeLengthFrames: FADE_MUSIC_FRAMES,
    sourceStart: { order: startOrder, row: 0 },
    sourceEnd: { globalVolume: 0, loaderFade: true },
    trackerLoopStartFrame: secondRealityTrackerEventFrame(
      'skaven', startOrder === 25
        ? MUSIC_FRAMES.finale25LoopStart : MUSIC_FRAMES.finaleLoopStart,
      timing.profile,
    ),
    trackerLoopEndFrame: secondRealityTrackerEventFrame(
      'skaven', startOrder === 25
        ? MUSIC_FRAMES.finale25LoopEnd : MUSIC_FRAMES.finaleLoopEnd,
      timing.profile,
    ),
  };
}

const HIDDEN_MUSIC_SPECS = Object.freeze([
  {
    id: 'hidden-ddstars', kind: 'music', track: 'skaven', moduleIndex: 0,
    durationFrames: SKAVEN_HIDDEN_LOOP_FRAMES,
    sourceStart: { order: SKAVEN_HIDDEN_SOURCE_ORDER, row: 0 },
    sourceEnd: { order: 33, row: 0, loopedFromOrder: 63 },
    openEnded: true,
    loopStartFrame: SKAVEN_HIDDEN_LOOP_START_FRAMES,
    loopEndFrame: SKAVEN_HIDDEN_LOOP_FRAMES,
  },
]);

function hiddenMusicSpecs(pacing) {
  const profile = getPacingProfile(pacing);
  if (profile.id !== '486dx33') return HIDDEN_MUSIC_SPECS;
  const loopStartFrame = secondRealityTrackerEventFrame(
    'skaven', SKAVEN_HIDDEN_LOOP_START_FRAMES, profile,
  );
  const loopEndFrame = secondRealityTrackerEventFrame(
    'skaven', SKAVEN_HIDDEN_LOOP_FRAMES, profile,
  );
  return Object.freeze([Object.freeze({
    ...HIDDEN_MUSIC_SPECS[0],
    durationFrames: loopEndFrame,
    loopStartFrame,
    loopEndFrame,
  })]);
}

function routeMusicSpecs(program, timing, includeEndScroll) {
  const finale18 = finaleMusicSpec(timing, 18, includeEndScroll);
  switch (program) {
    case SECOND_REALITY_PROGRAMS.normal:
      return [introMusicSpec(timing), purpleMotionMusicSpec(timing), finale18];
    case SECOND_REALITY_PROGRAMS.start2:
      return [purpleMotionMusicSpec(timing), finale18];
    case SECOND_REALITY_PROGRAMS.start3:
      return [purpleMotionMusicSpec(timing, true), finale18];
    case SECOND_REALITY_PROGRAMS.start4:
      return [finale18];
    case SECOND_REALITY_PROGRAMS.start5:
      return [finaleMusicSpec(timing, 25, includeEndScroll)];
    default:
      throw new Error(`Unknown Second Reality music program: ${program}`);
  }
}

function musicLayout(program, pacing = 'ideal', looping = 0) {
  const profile = getPacingProfile(pacing);
  const loopMode = assertSecondRealityLooping(looping);
  if (usesNative486Clock(program, profile, loopMode)) {
    return {
      specs: NATIVE_486_SONGS.map(song => ({
        ...song, kind: 'music', sourceStart: { order: song.startOrder, row: 0 },
        sourceEnd: { nativeShutdown: true },
      })),
      openEnded: false,
      loopStartSegmentIndex: null,
    };
  }
  if (program === SECOND_REALITY_PROGRAMS.hidden) {
    return { specs: hiddenMusicSpecs(profile), openEnded: true, loopStartSegmentIndex: null };
  }
  const timing = loaderTiming(profile, ENDSCROLL_EXIT_RETRACE);
  const includeEndScroll = loopMode === SECOND_REALITY_LOOPING.disabled;
  const first = routeMusicSpecs(program, timing, includeEndScroll);
  if (loopMode !== SECOND_REALITY_LOOPING.enabled) {
    return { specs: first, openEnded: false, loopStartSegmentIndex: null };
  }
  const loopStartSegmentIndex = program === SECOND_REALITY_PROGRAMS.normal ? 0 : first.length;
  return {
    specs: program === SECOND_REALITY_PROGRAMS.normal
      ? first : [...first, ...routeMusicSpecs(SECOND_REALITY_PROGRAMS.normal, timing, false)],
    openEnded: true,
    loopStartSegmentIndex,
  };
}

function makeSegments(specs, { openEnded: programOpenEnded, loopStartSegmentIndex }) {
  let startFrame = 0;
  const segments = specs.map((spec, index) => {
    const endFrame = startFrame + spec.durationFrames;
    const segment = Object.freeze({
      ...spec,
      sourceStart: freezeSource(spec.sourceStart),
      sourceEnd: freezeSource(spec.sourceEnd),
      startFrame,
      endFrame,
      startTime: seconds(startFrame),
      endTime: seconds(endFrame),
      duration: seconds(spec.durationFrames),
      openEnded: Boolean(spec.openEnded),
      fadeStartFrames: spec.fadeStartFrames ?? null,
      fadeStartFrame: spec.fadeStartFrames === undefined
        ? null : startFrame + spec.fadeStartFrames,
      fadeLengthFrames: spec.fadeLengthFrames ?? 0,
      programLoopStart: index === loopStartSegmentIndex,
    });
    startFrame = endFrame;
    return segment;
  });
  Object.defineProperties(segments, {
    openEnded: { value: programOpenEnded, enumerable: false },
    loopStartFrame: {
      value: loopStartSegmentIndex === null ? null : segments[loopStartSegmentIndex].startFrame,
      enumerable: false,
    },
    loopEndFrame: { value: programOpenEnded ? startFrame : null, enumerable: false },
  });
  return Object.freeze(segments);
}

function makeProgramSegments(program, pacing = 'ideal', looping = 0) {
  const layout = musicLayout(program, pacing, looping);
  return makeSegments(layout.specs, layout);
}

export const PROGRAM_SEGMENTS = Object.freeze(Object.fromEntries(
  Object.values(SECOND_REALITY_PROGRAMS).map((program) => [
    program, makeProgramSegments(program, 'ideal', 0),
  ]),
));
export const SEGMENTS = PROGRAM_SEGMENTS[SECOND_REALITY_PROGRAMS.normal];
const SEGMENT_BY_ID = new Map(SEGMENTS.map((segment) => [segment.id, segment]));

const introStart = SEGMENT_BY_ID.get('intro').startFrame;
const pmStart = SEGMENT_BY_ID.get('purple-motion').startFrame;
const finaleStart = SEGMENT_BY_ID.get('finale').startFrame;

const tracker = (track, order, row, segmentFrame) => Object.freeze({
  kind: 'tracker', track, order, row, segmentFrame,
});
const fixedRetraces = (afterScene, retraces, reference) => Object.freeze({
  kind: 'fixed-retrace',
  afterScene,
  retraces,
  reference: freezeSource(reference),
  inferred: false,
});
const trackerPlusRetraces = (
  track, order, row, segmentFrame, retraces, processStartFrame, pollReturnRetrace,
) => Object.freeze({
  kind: 'tracker-plus-retraces',
  track,
  order,
  row,
  segmentFrame,
  retraces,
  processStartFrame,
  pollReturnRetrace,
  pollReturnFrame: processStartFrame + pollReturnRetrace * AUDIO_FRAMES_PER_RETRACE,
  waitOvershootFrames: processStartFrame
    + pollReturnRetrace * AUDIO_FRAMES_PER_RETRACE - segmentFrame,
});
const animationStream = (afterScene, gateFrame, sourceFrames, retracesPerFrame,
  tailRetraces, reference) => Object.freeze({
  kind: 'animation-stream', afterScene, gateFrame, sourceFrames,
  retracesPerFrame, tailRetraces, reference: freezeSource(reference), inferred: false,
});

// Loader switch U (mask 80h) runs DDSTARS separately and restarts patched
// Skaven at source order 70. `order` retains that raw, uncompacted sequence.
export const HIDDEN_SCENE = Object.freeze({
  index: 0,
  id: 'hidden-ddstars',
  title: 'Hidden DDSTARS',
  renderer: 'ddstars',
  source: Object.freeze({
    kind: 'tracker',
    track: 'skaven',
    sourceOrder: SKAVEN_HIDDEN_SOURCE_ORDER,
    order: SKAVEN_HIDDEN_SOURCE_ORDER,
    row: 0,
    segmentFrame: 0,
  }),
  startFrame: 0,
  startTime: 0,
  openEnded: true,
});

// MAIN/U2.ASM parts in loader order.
const SCENE_SPECS = [
  ['alkutekstit-i', 'Alkutekstit I', 'alku', introStart, tracker('skaven', 0, 0, 0)],
  // U2A.C exits its 11:47 wait, holds ALKU for 16 copper interrupts, then shows
  // snapshot zero. The process gate, rather than 12:00, anchors seeking.
  ['alkutekstit-ii', 'Alkutekstit II', 'u2a', introStart + 4136508,
    tracker('skaven', 11, 47, 4136508)],
  ['alkutekstit-iii', 'Alkutekstit III', 'outta', introStart + 4588164,
    tracker('skaven', 13, 1, 4588164)],
  ['logo', 'Second Reality logo', 'beg', introStart + 4588164
      + PAM_RETRACE_FRAMES * AUDIO_FRAMES_PER_RETRACE,
    fixedRetraces('alkutekstit-iii', PAM_RETRACE_FRAMES,
      { track: 'skaven', order: 13, row: 1, frame: 4588164 })],
  // GLENZ retains BEG until `dis_musplus() >= -19` at 2:45, then calls
  // setmframe(0); that gate anchors the visual chapter.
  ['glenz', 'Glenz', 'glenz', pmStart + 287472,
    tracker('purple-motion', 2, 45, 287472)],
  ['dottitunneli', 'Dottitunneli', 'tunnel', pmStart + 1925808,
    tracker('purple-motion', 13, 49, 1925808)],
  ['techno', 'Techno', 'techno', pmStart + 2605056,
    tracker('purple-motion', 18, 60, 2605056)],
  ['panicfake', 'Panicfake', 'panic', pmStart + 5126160,
    tracker('purple-motion', 37, 59, 5126160)],
  ['vuori-scrolli', 'Vuori-Scrolli', 'forest', pmStart + 5388192,
    tracker('purple-motion', 42, 1, 5388192)],
  ['rotazoomer', 'Rotazoomer', 'lens', pmStart + 6685632,
    tracker('purple-motion', 47, 0, 6685632)],
  ['plasmacube', 'Plasmacube', 'plz', pmStart + 8720832,
    tracker('purple-motion', 62, 0, 8720832)],
  ['mini-vector-balls', 'MiniVectorBalls', 'dots', pmStart + 11651520,
    tracker('purple-motion', 77, 0, 11651520)],
  ['peilipalloscroll', 'Peilipalloscroll', 'water', pmStart + 13272048,
    tracker('purple-motion', 86, 61, 13272048)],
  ['3d-sinusfield', '3D-Sinusfield', 'coman', pmStart + 14582208,
    tracker('purple-motion', 93, 0, 14582208)],
  ['jellypic', 'Jellypic', 'jplogo', pmStart + 15849120,
    tracker('purple-motion', 96, 57, 15849120)],
  ['vector-part-ii', 'Vector Part II', 'u2e', finaleStart,
    tracker('skaven', 18, 0, 0)],
  ['endpictureflash', 'Endpictureflash', 'end', finaleStart + U2E_MODELED_END_AUDIO_FRAMES,
    animationStream('vector-part-ii', U2E_ANIMATION_GATE_AUDIO_FRAMES, 1801, 2,
      U2E_FINAL_FADE_RETRACES,
      { track: 'skaven', nearestOrder: 25, nearestRow: 22, frame: 2456568 }),
    { fadeOutStartRetrace: END_FADE_START_RETRACE_FROM_18 }],
  // END's 26:49 poll returns at process retrace 535; its 64 fade waits precede
  // CRED.EXE.
  ['credits-greetings', 'Credits / Greetings', 'credits',
    finaleStart + FINALE_CREDITS_AUDIO_FRAMES,
    trackerPlusRetraces(
      'skaven', END_MUSIC_GATE_ORDER, END_MUSIC_GATE_ROW,
      END_MUSIC_GATE_FRAME_FROM_18, END_FADE_OUT_RETRACES,
      U2E_MODELED_END_AUDIO_FRAMES, END_POLL_RETURN_RETRACE_FROM_18,
    )],
  ['end-scrolling', 'End scrolling', 'endscrl',
    finaleStart + FINALE_CREDITS_AUDIO_FRAMES
      + CREDITS_TOTAL_RETRACES * AUDIO_FRAMES_PER_RETRACE,
    fixedRetraces('credits-greetings', CREDITS_TOTAL_RETRACES,
      { track: 'skaven', order: 43, row: 0, frame: 7483536 })],
];

const NORMAL_SCENE_SPEC_BY_ID = new Map(SCENE_SPECS.map((spec) => [spec[0], spec]));

const NATIVE_486_VISUAL_PROCESSES = Object.freeze([
  [3, 'alkutekstit-i'], [4, 'alkutekstit-ii'], [5, 'alkutekstit-iii'], [6, 'logo'],
  [8, 'glenz'], [9, 'dottitunneli'], [10, 'techno'], [11, 'panicfake'],
  [12, 'vuori-scrolli'], [13, 'rotazoomer'], [14, 'plasmacube'],
  [15, 'mini-vector-balls'], [16, 'peilipalloscroll'], [17, '3d-sinusfield'],
  [18, 'jellypic'], [20, 'vector-part-ii'], [21, 'endpictureflash'],
  [22, 'credits-greetings'], [23, 'end-scrolling'],
]);

function native486Scenes() {
  const origin = NATIVE_486_CLOCK_PROVENANCE.referenceEpochPicMs;
  const specs = NATIVE_486_VISUAL_PROCESSES.map(([process, id], index) => {
    const source = NORMAL_SCENE_SPEC_BY_ID.get(id);
    const dispatch = NATIVE_486_PROCESSES.find(entry => entry.process === process).picMs;
    const visible = index === 0 ? origin
      : process === 15 ? dispatch + NORMAL_486_DOTS_FIRST_VISIBLE_DELAY_MS
      : process === 16 ? NORMAL_486_WATER_FIRST_VISIBLE_PIC_MS
      : process === 18 ? dispatch + NORMAL_486_JPLOGO_FIRST_VISIBLE_DELAY_MS : dispatch;
    return [source[0], source[1], source[2], Math.ceil((visible - origin) * 44.1),
      Object.freeze({ kind: 'native-process', process, dispatchPicMs: dispatch }),
      { ...(source[5] ?? {}), nativeProcess: process, nativeProcessStartPicMs: dispatch, nativeVisualStartPicMs: visible }];
  });
  return makeScenes(specs, NATIVE_486_CLOCK_PROVENANCE.durationFrames, { native486Clock: true });
}
const loaderStart = (command, track, order, {
  freshMode13 = false,
} = {}) => Object.freeze({
  kind: 'loader-start',
  command,
  track,
  order,
  row: 0,
  segmentFrame: 0,
  freshMode13,
});

// Scene specs are [id, title, renderer, startFrame, source, fields?].
function normalSceneAt(id, startFrame, source = undefined, fields = undefined) {
  const normal = NORMAL_SCENE_SPEC_BY_ID.get(id);
  if (!normal) throw new Error(`Unknown normal Second Reality scene: ${id}`);
  return [
    normal[0], normal[1], normal[2], startFrame,
    source ?? normal[4], fields ?? normal[5],
  ];
}

function trackerFrame(track, idealFrame, pacing) {
  return secondRealityTrackerEventFrame(track, idealFrame, pacing);
}

function pacedIntroSceneSpecs(startFrame, pacing) {
  const timing = loaderTiming(pacing, ENDSCROLL_EXIT_RETRACE);
  const u2aGate = trackerFrame('skaven', 4_136_508, timing.profile);
  const pamStart = timing.pamSceneStartFrames;
  const pamSource = timing.profile.id === '486dx33'
    ? tracker('skaven', 13, 0, pamStart)
    : tracker('skaven', 13, 1, pamStart);
  return [
    normalSceneAt('alkutekstit-i', startFrame),
    normalSceneAt('alkutekstit-ii', startFrame + u2aGate,
      tracker('skaven', 11, 47, u2aGate)),
    normalSceneAt('alkutekstit-iii', startFrame + pamStart, pamSource),
    normalSceneAt('logo', startFrame + timing.begLogoStartFrames,
      fixedRetraces('alkutekstit-iii', timing.pamHandoffRetraces, {
        track: 'skaven', order: pamSource.order, row: pamSource.row,
        frame: pamStart, publicGateFrame: timing.pamPublicGateFrames,
      })),
  ];
}

const FINALE_SCENE_OFFSETS = Object.freeze({
  u2e: 0,
  end: U2E_MODELED_END_AUDIO_FRAMES,
  credits: FINALE_CREDITS_AUDIO_FRAMES,
  endScroll: FINALE_CREDITS_AUDIO_FRAMES
    + CREDITS_TOTAL_RETRACES * AUDIO_FRAMES_PER_RETRACE,
});

function finaleSceneSpecs(startFrame) {
  return [
    normalSceneAt('vector-part-ii', startFrame + FINALE_SCENE_OFFSETS.u2e),
    normalSceneAt('endpictureflash', startFrame + FINALE_SCENE_OFFSETS.end),
    normalSceneAt('credits-greetings', startFrame + FINALE_SCENE_OFFSETS.credits),
    normalSceneAt('end-scrolling', startFrame + FINALE_SCENE_OFFSETS.endScroll),
  ];
}

function pacedFinaleSceneSpecs(startFrame, pacing, includeEndScroll = true) {
  const timing = finalePacing(pacing);
  if (timing.profile.identity) {
    const specs = finaleSceneSpecs(startFrame);
    return includeEndScroll ? specs : specs.slice(0, -1);
  }
  const creditRetraces = creditPresentationRetraces(timing.profile);
  const creditsStartFrame = startFrame + timing.creditsStartFrames;
  const terminalReferenceFrame = trackerFrame('skaven', 2_456_568, timing.profile);
  const endScrollReferenceFrame = trackerFrame('skaven', 7_483_536, timing.profile);

  const specs = [
    normalSceneAt('vector-part-ii', startFrame),
    normalSceneAt('endpictureflash', startFrame + timing.endAudioFrames,
      animationStream('vector-part-ii', timing.animationGateFrames, 1801, 2,
        U2E_FINAL_FADE_RETRACES,
        { track: 'skaven', nearestOrder: 25, nearestRow: 22,
          frame: terminalReferenceFrame }), {
        fadeOutStartRetrace: timing.endFadeStartRetrace,
      }),
    normalSceneAt('credits-greetings', creditsStartFrame,
      trackerPlusRetraces(
        'skaven', END_MUSIC_GATE_ORDER, END_MUSIC_GATE_ROW,
        timing.musicGateFrame, END_FADE_OUT_RETRACES,
        timing.endAudioFrames, timing.endPollReturnRetrace,
      )),
    normalSceneAt(
      'end-scrolling',
      creditsStartFrame + creditRetraces * AUDIO_FRAMES_PER_RETRACE,
      fixedRetraces('credits-greetings', creditRetraces,
        { track: 'skaven', order: 43, row: 0, frame: endScrollReferenceFrame }),
    ),
  ];
  return includeEndScroll ? specs : specs.slice(0, -1);
}

// MAIN/U2.ASM's four SECOND # paths start process-local clocks at zero. They
// are programs, not seeks; skipped executables change inherited VGA state.
const START2_SCENE_SPECS = [
  normalSceneAt('logo', 0, loaderStart(2, 'purple-motion', 0, { freshMode13: true })),
  normalSceneAt('glenz', 287_472),
  normalSceneAt('dottitunneli', 1_925_808),
  normalSceneAt('techno', 2_605_056),
  normalSceneAt('panicfake', 5_126_160),
  normalSceneAt('vuori-scrolli', 5_388_192),
  normalSceneAt('rotazoomer', 6_685_632),
  normalSceneAt('plasmacube', 8_720_832),
  normalSceneAt('mini-vector-balls', 11_651_520),
  normalSceneAt('peilipalloscroll', 13_272_048),
  normalSceneAt('3d-sinusfield', 14_582_208),
  normalSceneAt('jellypic', 15_849_120),
  ...finaleSceneSpecs(MUSIC_FRAMES.purpleMotion),
];

const START3_SCENE_SPECS = [
  normalSceneAt('vuori-scrolli', 0, loaderStart(3, 'purple-motion', 42), {
    fadeGateAudioFrames: START3_FOREST_FADE_GATE_AUDIO_FRAMES,
    fadeStart: START3_FOREST_FADE_START_RETRACE / VGA_FRAME_RATE,
  }),
  normalSceneAt('rotazoomer', 1_302_528,
    tracker('purple-motion', 47, 0, 1_302_528)),
  normalSceneAt('plasmacube', 3_337_728,
    tracker('purple-motion', 62, 0, 3_337_728)),
  normalSceneAt('mini-vector-balls', 6_268_416,
    tracker('purple-motion', 77, 0, 6_268_416)),
  normalSceneAt('peilipalloscroll', 7_888_944,
    tracker('purple-motion', 86, 61, 7_888_944)),
  normalSceneAt('3d-sinusfield', 9_199_104,
    tracker('purple-motion', 93, 0, 9_199_104)),
  normalSceneAt('jellypic', 10_466_016,
    tracker('purple-motion', 96, 57, 10_466_016)),
  ...finaleSceneSpecs(MUSIC_FRAMES.purpleMotion42),
];

const START4_SCENE_SPECS = finaleSceneSpecs(0).map((spec, index) => (
  index === 0
    ? normalSceneAt('vector-part-ii', 0, loaderStart(4, 'skaven', 18))
    : spec
));

const START5_END_SCROLL_FRAME = START5_CREDITS_AUDIO_FRAMES
  + CREDITS_TOTAL_RETRACES * AUDIO_FRAMES_PER_RETRACE;
const START5_SCENE_SPECS = [
  normalSceneAt('endpictureflash', 0,
    loaderStart(5, 'skaven', 25, { freshMode13: true }),
    { fadeOutStartRetrace: END_FADE_START_RETRACE_FROM_25 }),
  normalSceneAt('credits-greetings', START5_CREDITS_AUDIO_FRAMES,
    trackerPlusRetraces(
      'skaven', END_MUSIC_GATE_ORDER, END_MUSIC_GATE_ROW,
      END_MUSIC_GATE_FRAME_FROM_25, END_FADE_OUT_RETRACES,
      0, END_POLL_RETURN_RETRACE_FROM_25,
    )),
  normalSceneAt('end-scrolling', START5_END_SCROLL_FRAME,
    fixedRetraces('credits-greetings', CREDITS_TOTAL_RETRACES,
      { track: 'skaven', order: 43, row: 0, frame: 5_148_144 })),
];

function pacedStart5SceneSpecs(pacing, includeEndScroll = true) {
  const profile = getPacingProfile(pacing);
  if (profile.identity) {
    return includeEndScroll ? START5_SCENE_SPECS : START5_SCENE_SPECS.slice(0, -1);
  }
  const timing = loaderTiming(profile, ENDSCROLL_EXIT_RETRACE);
  const creditRetraces = timing.creditRetraces;
  const creditsStartFrame = timing.finale25CreditsStartFrames;
  const specs = [
    normalSceneAt('endpictureflash', 0, START5_SCENE_SPECS[0][4], {
      fadeOutStartRetrace: timing.start5EndFadeStartRetrace,
    }),
    normalSceneAt('credits-greetings', creditsStartFrame,
      trackerPlusRetraces(
        'skaven', END_MUSIC_GATE_ORDER, END_MUSIC_GATE_ROW,
        timing.endMusicGateFrameFrom25, END_FADE_OUT_RETRACES,
        0, timing.start5EndPollReturnRetrace,
      )),
    normalSceneAt(
      'end-scrolling',
      creditsStartFrame + creditRetraces * AUDIO_FRAMES_PER_RETRACE,
      fixedRetraces('credits-greetings', creditRetraces,
        { track: 'skaven', order: 43, row: 0,
          frame: trackerFrame('skaven', 5_148_144, profile) }),
    ),
  ];
  return includeEndScroll ? specs : specs.slice(0, -1);
}

function makeScenes(specs, endFrame, {
  openEnded: programOpenEnded = false,
  loopStartFrame = null,
  loopEndFrame = null,
  native486Clock = false,
} = {}) {
  const scenes = specs.map((spec, index) => {
    const [id, title, renderer, startFrame, source, fields] = spec;
    const next = specs[index + 1];
    const sceneEndFrame = next ? next[3] : endFrame;
    return Object.freeze({
      ...(fields ?? {}),
      index,
      id,
      title,
      renderer,
      source,
      startFrame,
      endFrame: sceneEndFrame,
      durationFrames: sceneEndFrame - startFrame,
      startTime: seconds(startFrame),
      endTime: seconds(sceneEndFrame),
      duration: seconds(sceneEndFrame - startFrame),
      openEnded: programOpenEnded && index === specs.length - 1,
    });
  });
  Object.defineProperties(scenes, {
    openEnded: { value: programOpenEnded, enumerable: false },
    loopStartFrame: { value: loopStartFrame, enumerable: false },
    loopEndFrame: { value: loopEndFrame, enumerable: false },
    native486Clock: { value: native486Clock, enumerable: false },
  });
  return Object.freeze(scenes);
}

export const SCENES = makeScenes(SCENE_SPECS, SEGMENTS.at(-1).endFrame);
export const PROGRAM_SCENES = Object.freeze({
  [SECOND_REALITY_PROGRAMS.normal]: SCENES,
  [SECOND_REALITY_PROGRAMS.start2]: makeScenes(
    START2_SCENE_SPECS, PROGRAM_SEGMENTS[SECOND_REALITY_PROGRAMS.start2].at(-1).endFrame,
  ),
  [SECOND_REALITY_PROGRAMS.start3]: makeScenes(
    START3_SCENE_SPECS, PROGRAM_SEGMENTS[SECOND_REALITY_PROGRAMS.start3].at(-1).endFrame,
  ),
  [SECOND_REALITY_PROGRAMS.start4]: makeScenes(
    START4_SCENE_SPECS, PROGRAM_SEGMENTS[SECOND_REALITY_PROGRAMS.start4].at(-1).endFrame,
  ),
  [SECOND_REALITY_PROGRAMS.start5]: makeScenes(
    START5_SCENE_SPECS, PROGRAM_SEGMENTS[SECOND_REALITY_PROGRAMS.start5].at(-1).endFrame,
  ),
  [SECOND_REALITY_PROGRAMS.hidden]: Object.freeze([HIDDEN_SCENE]),
});

const PACED_PROGRAM_SCENES = new Map();
const PACED_PROGRAM_SEGMENTS = new Map();

const PM_SCENE_OFFSETS = Object.freeze({
  glenz: 287_472,
  tunnel: 1_925_808,
  techno: 2_605_056,
  panic: 5_126_160,
  forest: 5_388_192,
  lens: 6_685_632,
  plz: 8_720_832,
  dots: 11_651_520,
  water: 13_272_048,
  coman: 14_582_208,
  jplogo: 15_849_120,
});

const PM42_SCENE_OFFSETS = Object.freeze({
  forest: 0,
  lens: 1_302_528,
  plz: 3_337_728,
  dots: 6_268_416,
  water: 7_888_944,
  coman: 9_199_104,
  jplogo: 10_466_016,
});

function pmSceneSpecs(baseFrame, pacing, { from42 = false, withLogo = false } = {}) {
  const profile = getPacingProfile(pacing);
  const idealOffsets = from42 ? PM42_SCENE_OFFSETS : PM_SCENE_OFFSETS;
  const offsets = Object.fromEntries(Object.entries(idealOffsets).map(([id, frame]) => [
    id, trackerFrame('purple-motion', frame, profile),
  ]));
  const sourceAt = (id, frame) => {
    const source = NORMAL_SCENE_SPEC_BY_ID.get(id)?.[4];
    return source?.kind === 'tracker'
      ? tracker(source.track, source.order, source.row, frame) : source;
  };
  const forestStart = baseFrame + offsets.forest;
  const waterStart = baseFrame + offsets.water;
  const forestReturn = forestReturnRetrace(profile, from42);
  const waterReturn = waterReturnRetrace(profile);
  const trackerLensStart = baseFrame + offsets.lens;
  const trackerComanStart = baseFrame + offsets.coman;
  const lensStart = Math.max(
    trackerLensStart,
    forestStart + forestReturn * AUDIO_FRAMES_PER_RETRACE,
  );
  const comanStart = Math.max(
    trackerComanStart,
    waterStart + waterReturn * AUDIO_FRAMES_PER_RETRACE,
  );
  const lensReturnSource = lensStart > trackerLensStart
    ? fixedRetraces('vuori-scrolli', forestReturn, {
      track: 'purple-motion', missedGateFrame: offsets.lens,
    }) : undefined;
  const comanReturnSource = comanStart > trackerComanStart
    ? fixedRetraces('peilipalloscroll', waterReturn, {
      track: 'purple-motion', missedGateFrame: offsets.coman,
    }) : undefined;
  if (from42) {
    return [
      normalSceneAt('vuori-scrolli', forestStart),
      normalSceneAt('rotazoomer', lensStart, lensReturnSource
        ?? sourceAt('rotazoomer', offsets.lens)),
      normalSceneAt('plasmacube', baseFrame + offsets.plz,
        sourceAt('plasmacube', offsets.plz)),
      normalSceneAt('mini-vector-balls', baseFrame + offsets.dots,
        sourceAt('mini-vector-balls', offsets.dots)),
      normalSceneAt('peilipalloscroll', waterStart,
        sourceAt('peilipalloscroll', offsets.water)),
      normalSceneAt('3d-sinusfield', comanStart, comanReturnSource
        ?? sourceAt('3d-sinusfield', offsets.coman)),
      normalSceneAt('jellypic', baseFrame + offsets.jplogo,
        sourceAt('jellypic', offsets.jplogo)),
    ];
  }
  const specs = [
    normalSceneAt('glenz', baseFrame + offsets.glenz,
      sourceAt('glenz', offsets.glenz)),
    normalSceneAt('dottitunneli', baseFrame + offsets.tunnel,
      sourceAt('dottitunneli', offsets.tunnel)),
    normalSceneAt('techno', baseFrame + offsets.techno,
      sourceAt('techno', offsets.techno)),
    normalSceneAt('panicfake', baseFrame + offsets.panic,
      sourceAt('panicfake', offsets.panic)),
    normalSceneAt('vuori-scrolli', forestStart,
      sourceAt('vuori-scrolli', offsets.forest)),
    normalSceneAt('rotazoomer', lensStart, lensReturnSource
      ?? sourceAt('rotazoomer', offsets.lens)),
    normalSceneAt('plasmacube', baseFrame + offsets.plz,
      sourceAt('plasmacube', offsets.plz)),
    normalSceneAt('mini-vector-balls', baseFrame + offsets.dots,
      sourceAt('mini-vector-balls', offsets.dots)),
    normalSceneAt('peilipalloscroll', waterStart,
      sourceAt('peilipalloscroll', offsets.water)),
    normalSceneAt('3d-sinusfield', comanStart, comanReturnSource
      ?? sourceAt('3d-sinusfield', offsets.coman)),
    normalSceneAt('jellypic', baseFrame + offsets.jplogo,
      sourceAt('jellypic', offsets.jplogo)),
  ];
  if (withLogo) {
    specs.unshift(normalSceneAt(
      'logo', baseFrame, loaderStart(2, 'purple-motion', 0, { freshMode13: true }),
    ));
  }
  return specs;
}

function routeSceneSpecs(program, pacing, includeEndScroll, routeStartFrame = 0) {
  const timing = loaderTiming(pacing, ENDSCROLL_EXIT_RETRACE);
  switch (program) {
    case SECOND_REALITY_PROGRAMS.normal: {
      const pmStartFrame = routeStartFrame + timing.introDurationFrames;
      const finaleStartFrame = pmStartFrame + timing.purpleMotionDurationFrames;
      return [
        ...pacedIntroSceneSpecs(routeStartFrame, pacing),
        ...pmSceneSpecs(pmStartFrame, pacing),
        ...pacedFinaleSceneSpecs(finaleStartFrame, pacing, includeEndScroll),
      ];
    }
    case SECOND_REALITY_PROGRAMS.start2:
      return [
        ...pmSceneSpecs(routeStartFrame, pacing, { withLogo: true }),
        ...pacedFinaleSceneSpecs(
          routeStartFrame + timing.purpleMotionDurationFrames, pacing, includeEndScroll,
        ),
      ];
    case SECOND_REALITY_PROGRAMS.start3: {
      const pmSpecs = pmSceneSpecs(routeStartFrame, pacing, { from42: true });
      const fadeGateAudioFrames = trackerFrame(
        'purple-motion', START3_FOREST_FADE_GATE_AUDIO_FRAMES, pacing,
      );
      pmSpecs[0] = normalSceneAt('vuori-scrolli', routeStartFrame,
        loaderStart(3, 'purple-motion', 42), {
          fadeGateAudioFrames,
          fadeStart: Math.ceil(fadeGateAudioFrames / AUDIO_FRAMES_PER_RETRACE)
            / VGA_FRAME_RATE,
        });
      return [
        ...pmSpecs,
        ...pacedFinaleSceneSpecs(
          routeStartFrame + timing.purpleMotion42DurationFrames, pacing, includeEndScroll,
        ),
      ];
    }
    case SECOND_REALITY_PROGRAMS.start4: {
      const specs = pacedFinaleSceneSpecs(routeStartFrame, pacing, includeEndScroll);
      specs[0] = normalSceneAt(
        'vector-part-ii', routeStartFrame, loaderStart(4, 'skaven', 18),
      );
      return specs;
    }
    case SECOND_REALITY_PROGRAMS.start5: {
      const specs = pacedStart5SceneSpecs(pacing, includeEndScroll)
        .map((spec) => normalSceneAt(
          spec[0], routeStartFrame + spec[3], spec[4], spec[5],
        ));
      return specs;
    }
    default:
      throw new Error(`Unknown Second Reality visual program: ${program}`);
  }
}

export function scenesForHiddenExit(
  exitFrame,
  pacing = 'ideal',
  looping = SECOND_REALITY_LOOPING.disabled,
) {
  const frame = Number(exitFrame);
  const resolvedPacing = getPacingProfile(pacing);
  const loopMode = assertSecondRealityLooping(looping);
  const normal = loopMode === SECOND_REALITY_LOOPING.enabled
    ? segmentsForProgram(
      SECOND_REALITY_PROGRAMS.normal,
      resolvedPacing,
      SECOND_REALITY_LOOPING.enabled,
    ) : null;
  const appendedFrames = normal?.loopEndFrame ?? 0;
  const maximumExitFrame = MAX_TRANSPORT_FRAMES
    - FADE_MUSIC_FRAMES - appendedFrames;
  if (!Number.isSafeInteger(frame) || frame < 0 || frame > maximumExitFrame) {
    throw new RangeError('Hidden DDSTARS exit frame cannot fit a safe monotonic loader clock');
  }
  const restartFrame = frame + FADE_MUSIC_FRAMES;
  const specs = [
    [
      HIDDEN_SCENE.id,
      HIDDEN_SCENE.title,
      HIDDEN_SCENE.renderer,
      0,
      HIDDEN_SCENE.source,
      { hiddenExitFrame: frame },
    ],
    [
      'hidden-loader-fade',
      'DDSTARS loader fade',
      'loader-fade',
      frame,
      Object.freeze({
        kind: 'fixed-retrace',
        afterScene: HIDDEN_SCENE.id,
        retraces: FADE_MUSIC_FRAMES / AUDIO_FRAMES_PER_RETRACE,
        reference: Object.freeze({
          process: 'DDSTARS.EXE',
          requestedMode: 3,
          interceptedBy: 'MAIN/VMODE.ASM',
          display: 'held-ddstars-page',
        }),
        inferred: false,
      }),
      {
        fadeStartFrame: frame,
        fadeLengthFrames: FADE_MUSIC_FRAMES,
      },
    ],
  ];

  if (loopMode !== SECOND_REALITY_LOOPING.enabled) {
    return makeScenes(specs, restartFrame);
  }

  // U2.ASM:919-933 holds DDSTARS through the 64-retrace fade, replaces the
  // hidden mask with 07fh, restarts Skaven, and joins the complete route.
  specs.push(...routeSceneSpecs(
    SECOND_REALITY_PROGRAMS.normal,
    resolvedPacing,
    false,
    restartFrame,
  ));
  const loopEndFrame = restartFrame + normal.loopEndFrame;
  return makeScenes(specs, loopEndFrame, {
    openEnded: true,
    loopStartFrame: restartFrame,
    loopEndFrame,
  });
}

export function scenesForProgram(
  program = SECOND_REALITY_PROGRAMS.normal,
  pacing = 'ideal',
  looping = SECOND_REALITY_LOOPING.disabled,
) {
  const resolvedPacing = getPacingProfile(pacing);
  const loopMode = assertSecondRealityLooping(looping);
  const canonical = PROGRAM_SCENES[program];
  if (!canonical) throw new Error(`Unknown Second Reality visual program: ${program}`);
  if (program === SECOND_REALITY_PROGRAMS.hidden) return canonical;
  if (resolvedPacing.identity && loopMode === SECOND_REALITY_LOOPING.disabled) return canonical;

  const key = `${resolvedPacing.id}:${program}:${loopMode}`;
  let pacedScenes = PACED_PROGRAM_SCENES.get(key);
  if (!pacedScenes) {
    if (usesNative486Clock(program, resolvedPacing, loopMode)) {
      pacedScenes = native486Scenes();
      PACED_PROGRAM_SCENES.set(key, pacedScenes);
      return pacedScenes;
    }
    const segments = segmentsForProgram(program, resolvedPacing, loopMode);
    const includeEndScroll = loopMode === SECOND_REALITY_LOOPING.disabled;
    let specs = routeSceneSpecs(program, resolvedPacing, includeEndScroll);
    if (loopMode === SECOND_REALITY_LOOPING.enabled
        && program !== SECOND_REALITY_PROGRAMS.normal) {
      specs = [
        ...specs,
        ...routeSceneSpecs(
          SECOND_REALITY_PROGRAMS.normal,
          resolvedPacing,
          false,
          segments.loopStartFrame,
        ),
      ];
    }
    pacedScenes = makeScenes(specs, segments.at(-1).endFrame, {
      openEnded: segments.openEnded,
      loopStartFrame: segments.loopStartFrame,
      loopEndFrame: segments.loopEndFrame,
    });
    PACED_PROGRAM_SCENES.set(key, pacedScenes);
  }
  return pacedScenes;
}

export function segmentsForProgram(
  program = SECOND_REALITY_PROGRAMS.normal,
  pacing = 'ideal',
  looping = SECOND_REALITY_LOOPING.disabled,
) {
  const resolvedPacing = getPacingProfile(pacing);
  const loopMode = assertSecondRealityLooping(looping);
  const canonical = PROGRAM_SEGMENTS[program];
  if (!canonical) throw new Error(`Unknown Second Reality music program: ${program}`);
  if (resolvedPacing.identity && loopMode === SECOND_REALITY_LOOPING.disabled) {
    return canonical;
  }
  const key = `${resolvedPacing.id}:${program}:${loopMode}`;
  let segments = PACED_PROGRAM_SEGMENTS.get(key);
  if (!segments) {
    segments = makeProgramSegments(program, resolvedPacing, loopMode);
    PACED_PROGRAM_SEGMENTS.set(key, segments);
  }
  return segments;
}

export const CHAPTERS = Object.freeze(SCENES.map((scene) => Object.freeze({
  id: scene.id,
  title: scene.title,
  sceneIndex: scene.index,
  frame: scene.startFrame,
  time: scene.startTime,
})));

function makeCue(id, title, frame, source, sceneId = null) {
  return Object.freeze({ id, title, frame, time: seconds(frame), source, sceneId });
}

// These navigation cues use conventional row boundaries. STMIK publishes its
// public next-row status one tick earlier; PAM records that edge separately.
export const INTRO_SYNC_CUES = Object.freeze([
  makeCue('intro-sync-0', 'Intro start', 0, tracker('skaven', 0, 0, 0), 'alkutekstit-i'),
  makeCue('intro-sync-1', 'A Future Crew Production', 710532,
    tracker('skaven', 2, 1, 710532), 'alkutekstit-i'),
  makeCue('intro-sync-2', 'First presented at Assembly 93', 1063044,
    tracker('skaven', 3, 1, 1063044), 'alkutekstit-i'),
  makeCue('intro-sync-3', 'Country card', 1321920,
    tracker('skaven', 3, 48, 1321920), 'alkutekstit-i'),
  // ALKU's `switch(tptr++)` shows caption n at sync 5+n. Cue 4 controls the
  // 128-retrace landscape fade; MAIN.C:511-533's comment contradicts the code.
  makeCue('intro-sync-4', 'Landscape fade-in', 1674432,
    tracker('skaven', 4, 48, 1674432), 'alkutekstit-i'),
  makeCue('intro-sync-5', 'Intro credits: graphics', 2026944,
    tracker('skaven', 5, 48, 2026944), 'alkutekstit-i'),
  makeCue('intro-sync-6', 'Intro credits: music', 2379456,
    tracker('skaven', 6, 48, 2379456), 'alkutekstit-i'),
  makeCue('intro-sync-7', 'Intro credits: code', 2731968,
    tracker('skaven', 7, 48, 2731968), 'alkutekstit-i'),
  makeCue('intro-sync-8', 'Intro credits: additional design', 3084480,
    tracker('skaven', 8, 48, 3084480), 'alkutekstit-i'),
  makeCue('intro-sync-9', 'Intro credits clear / 3D intro lead-in', 3178116,
    tracker('skaven', 9, 1, 3178116), 'alkutekstit-i'),
  makeCue('intro-u2a-ready', 'U2A source readiness gate', 4136508,
    tracker('skaven', 11, 47, 4136508), 'alkutekstit-i'),
  makeCue('intro-sync-10', 'Order 13:01 audio boundary', 4588164,
    tracker('skaven', 13, 1, 4588164), 'alkutekstit-iii'),
]);

const PACED_INTRO_SYNC_CUES = new Map();

export function introSyncCuesForPacing(pacing = 'ideal') {
  const profile = getPacingProfile(pacing);
  if (profile.id !== '486dx33') return INTRO_SYNC_CUES;
  let cues = PACED_INTRO_SYNC_CUES.get(profile.id);
  if (!cues) {
    cues = Object.freeze(INTRO_SYNC_CUES.map((cue) => {
      const frame = trackerFrame('skaven', cue.frame, profile);
      return makeCue(
        cue.id,
        cue.title,
        frame,
        tracker(cue.source.track, cue.source.order, cue.source.row, frame),
        cue.sceneId,
      );
    }));
    PACED_INTRO_SYNC_CUES.set(profile.id, cues);
  }
  return cues;
}

export const SCENE_CUES = Object.freeze(SCENES.map((scene) => makeCue(
  `scene-${String(scene.index).padStart(2, '0')}-${scene.id}`,
  scene.title,
  scene.startFrame,
  scene.source,
  scene.id,
)));

export const CUES = Object.freeze(
  [...INTRO_SYNC_CUES, ...SCENE_CUES].sort((a, b) => a.frame - b.frame || a.id.localeCompare(b.id)),
);

// Order 13 breaks at row 35, making 13:42 unreachable. Audio uses 14:00; the
// visual handoff follows PAM's fixed 180 retraces.
export const UNREACHABLE_SOURCE_CUES = Object.freeze([
  Object.freeze({
    id: 'intro-title-13-42',
    track: 'skaven',
    requested: Object.freeze({ order: 13, row: 42 }),
    lastReachable: Object.freeze({ order: 13, row: 35 }),
    replacement: Object.freeze({ order: 14, row: 0 }),
    visualReplacement: Object.freeze({ frame: 4_701_564, afterPamRetraces: PAM_RETRACE_FRAMES }),
    reason: 'Raw order 13 has a C00 pattern break on row 35.',
  }),
]);

export const durationFrames = SEGMENTS.at(-1).endFrame;
export const duration = seconds(durationFrames);
export const openEnded = false;

function normalizedFrame(time, infiniteFrame = durationFrames) {
  return secondRealityFrameAt(time, infiniteFrame);
}

export function timelineFrameAt(time, infiniteFrame = MAX_TRANSPORT_FRAMES) {
  return normalizedFrame(time, infiniteFrame);
}

function locate(items, frame) {
  let low = 0;
  let high = items.length;
  while (low + 1 < high) {
    const middle = (low + high) >> 1;
    if (items[middle].startFrame <= frame) low = middle;
    else high = middle;
  }
  return items[low];
}

// Effects use localTime. Omitting normalized progress also supports the
// open-ended HIDDEN_SCENE, which has no duration.
function positionResult(item, frame, extra = {}, playbackFrame = frame) {
  const localFrame = playbackFrame - item.startFrame;
  return {
    ...item,
    frame,
    time: seconds(frame),
    localFrame,
    localTime: seconds(localFrame),
    playbackFrame,
    playbackTime: seconds(playbackFrame),
    ...extra,
  };
}

function foldProgramFrame(items, frame) {
  const loopStartFrame = items.loopStartFrame;
  const loopEndFrame = items.loopEndFrame;
  if (loopStartFrame == null || loopEndFrame == null || frame < loopEndFrame) {
    return { playbackFrame: frame, loopCount: 0 };
  }
  const loopLength = loopEndFrame - loopStartFrame;
  return {
    playbackFrame: loopStartFrame + ((frame - loopStartFrame) % loopLength),
    loopCount: Math.floor((frame - loopStartFrame) / loopLength),
  };
}

export function sceneAtInScenes(time, scenes) {
  const lastScene = scenes.at(-1);
  const infiniteFrame = scenes.openEnded || lastScene.openEnded
    ? MAX_TRANSPORT_FRAMES : lastScene.endFrame;
  const frame = normalizedFrame(time, infiniteFrame);
  if (scenes.native486Clock) {
    const numeric = Number(time);
    const elapsedMs = Math.min(NATIVE_486_CLOCK_PROVENANCE.endPicMs - NATIVE_486_CLOCK_PROVENANCE.referenceEpochPicMs,
      numeric === Infinity ? Infinity : Math.max(0, Number.isFinite(numeric) ? numeric * 1000 : 0));
    const sourcePicMs = NATIVE_486_CLOCK_PROVENANCE.referenceEpochPicMs + elapsedMs;
    let low = 0, high = scenes.length;
    while (low + 1 < high) {
      const middle = (low + high) >>> 1;
      if (scenes[middle].nativeVisualStartPicMs <= sourcePicMs + 1e-7) low = middle;
      else high = middle;
    }
    const scene = scenes[low];
    const processLocalMs = Math.max(0, sourcePicMs - scene.nativeProcessStartPicMs);
    return positionResult(scene, frame, {
      processLocalMs, sourcePicMs, localTime: processLocalMs / 1000,
      loopCount: 0, ended: frame >= lastScene.endFrame,
    });
  }
  const folded = foldProgramFrame(scenes, frame);
  return positionResult(
    locate(scenes, folded.playbackFrame),
    frame,
    {
      loopCount: folded.loopCount,
      ended: !scenes.openEnded && !lastScene.openEnded && frame >= lastScene.endFrame,
    },
    folded.playbackFrame,
  );
}

export function sceneAt(
  time,
  program = SECOND_REALITY_PROGRAMS.normal,
  pacing = 'ideal',
  looping = SECOND_REALITY_LOOPING.disabled,
) {
  return sceneAtInScenes(time, scenesForProgram(program, pacing, looping));
}

export function segmentAt(
  time,
  program = SECOND_REALITY_PROGRAMS.normal,
  pacing = 'ideal',
  looping = SECOND_REALITY_LOOPING.disabled,
) {
  const segments = segmentsForProgram(program, pacing, looping);
  const lastSegment = segments.at(-1);
  const infiniteFrame = segments.openEnded || lastSegment.openEnded
    ? MAX_TRANSPORT_FRAMES : lastSegment.endFrame;
  const frame = normalizedFrame(time, infiniteFrame);
  const programFold = foldProgramFrame(segments, frame);
  const segment = locate(segments, programFold.playbackFrame);
  const rawLocalFrame = programFold.playbackFrame - segment.startFrame;
  let segmentPlaybackFrame = rawLocalFrame;
  let trackerLoopCount = 0;

  if (segment.openEnded && rawLocalFrame >= segment.loopEndFrame) {
    const loopLength = segment.loopEndFrame - segment.loopStartFrame;
    trackerLoopCount = Math.floor((rawLocalFrame - segment.loopStartFrame) / loopLength);
    segmentPlaybackFrame = segment.loopStartFrame
      + ((rawLocalFrame - segment.loopStartFrame) % loopLength);
  }

  return positionResult(segment, frame, {
    playbackFrame: segmentPlaybackFrame,
    playbackTime: seconds(segmentPlaybackFrame),
    programPlaybackFrame: programFold.playbackFrame,
    programPlaybackTime: seconds(programFold.playbackFrame),
    loopCount: programFold.loopCount || trackerLoopCount,
    loaderLoopCount: programFold.loopCount,
    trackerLoopCount,
    ended: !segments.openEnded && !lastSegment.openEnded && frame >= lastSegment.endFrame,
  }, programFold.playbackFrame);
}
