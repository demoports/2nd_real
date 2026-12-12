// Scene boundaries use the same 44.1 kHz clock as the soundtrack. The default
// route also retains sub-sample process times for mid-scan palette and VGA writes.
import {
  MAX_TRANSPORT_FRAMES, SECOND_REALITY_PROGRAMS, secondRealityFrameAt,
} from './audio/SecondRealityReplay.js';
import { secondRealityTrackerEventFrame } from './audio/SecondRealityClock.js';
import {
  NATIVE_486_CLOCK_PROVENANCE, NATIVE_486_PROCESSES, usesNative486Clock,
} from './audio/SecondRealityNativeClock.js';
import {
  assertSecondRealityLooping, FADE_MUSIC_FRAMES, loaderTiming, SECOND_REALITY_LOOPING,
  LOADER_FRAMES_PER_RETRACE, LOADER_SAMPLE_RATE, NORMAL_486_WATER_FIRST_VISIBLE_PIC_MS,
  NORMAL_486_DOTS_FIRST_VISIBLE_DELAY_MS, NORMAL_486_JPLOGO_FIRST_VISIBLE_DELAY_MS,
} from './runtime/LOADER_TIMING.js';
import { getPacingProfile } from './runtime/PACING.js';
import { ENDSCROLL_EXIT_RETRACE } from './parts/ENDSCRL.js';
import { forestReturnRetrace, waterReturnRetrace } from './parts/SCROLLERS.js';

export {
  JPLOGO_PROCESS_LEAD_AUDIO_FRAMES, U2E_ANIMATION_GATE_AUDIO_FRAMES,
} from './runtime/LOADER_TIMING.js';
export const TIMELINE_SAMPLE_RATE = LOADER_SAMPLE_RATE;
export const AUDIO_FRAMES_PER_RETRACE = LOADER_FRAMES_PER_RETRACE;
// TUN10.PAS waits once before its loop over frames 0 through 1060.
export const TUNNEL_EXIT_LOGICAL_FRAME = 1060;
export const TUNNEL_FIXED_WAIT_RETRACES = TUNNEL_EXIT_LOGICAL_FRAME + 2;
export const JPLOGO_FIXED_RETRACES = 786;

const seconds = (frames) => frames / LOADER_SAMPLE_RATE;
const PROGRAM = SECOND_REALITY_PROGRAMS;
const PROCESS_ORDER = [
  [3, 'alkutekstit-i', 'alku'],
  [4, 'alkutekstit-ii', 'u2a'],
  [5, 'alkutekstit-iii', 'outta'],
  [6, 'logo', 'beg'],
  [8, 'glenz', 'glenz'],
  [9, 'dottitunneli', 'tunnel'],
  [10, 'techno', 'techno'],
  [11, 'panicfake', 'panic'],
  [12, 'vuori-scrolli', 'forest'],
  [13, 'rotazoomer', 'lens'],
  [14, 'plasmacube', 'plz'],
  [15, 'mini-vector-balls', 'dots'],
  [16, 'peilipalloscroll', 'water'],
  [17, '3d-sinusfield', 'coman'],
  [18, 'jellypic', 'jplogo'],
  [20, 'vector-part-ii', 'u2e'],
  [21, 'endpictureflash', 'end'],
  [22, 'credits-greetings', 'credits'],
  [23, 'end-scrolling', 'endscrl'],
];

function finishScenes(scenes, endFrame) {
  for (const [index, scene] of scenes.entries()) {
    scene.endFrame = scenes[index + 1]?.startFrame ?? endFrame;
    scene.duration = seconds(scene.endFrame - scene.startFrame);
    Object.freeze(scene);
  }
  return Object.freeze(scenes);
}

function native486Scenes() {
  const origin = NATIVE_486_CLOCK_PROVENANCE.referenceEpochPicMs;
  const scenes = PROCESS_ORDER.map(([process, id, renderer]) => {
    const dispatch = NATIVE_486_PROCESSES.find(entry => entry.process === process).picMs;
    // The previous page can stay on screen after the loader starts a process.
    let visible = dispatch;
    if (renderer === 'alku') visible = origin;
    if (renderer === 'dots') visible += NORMAL_486_DOTS_FIRST_VISIBLE_DELAY_MS;
    if (renderer === 'water') visible = NORMAL_486_WATER_FIRST_VISIBLE_PIC_MS;
    if (renderer === 'jplogo') visible += NORMAL_486_JPLOGO_FIRST_VISIBLE_DELAY_MS;
    return {
      id, renderer, startFrame: Math.ceil((visible - origin) * 44.1),
      ...(renderer === 'end' ? { fadeOutStartRetrace: 536 } : {}),
      nativeProcessStartPicMs: dispatch, nativeVisualStartPicMs: visible,
    };
  });
  scenes.native486Clock = true;
  return finishScenes(scenes, NATIVE_486_CLOCK_PROVENANCE.durationFrames);
}

// Purple Motion starts at order 0 or, for SECOND 3, at order 42.
const PM_OFFSETS = {
  glenz: 287_472, tunnel: 1_925_808, techno: 2_605_056, panic: 5_126_160,
  forest: 5_388_192, lens: 6_685_632, plz: 8_720_832, dots: 11_651_520,
  water: 13_272_048, coman: 14_582_208, jplogo: 15_849_120,
};
const PM42_OFFSETS = {
  forest: 0, lens: 1_302_528, plz: 3_337_728, dots: 6_268_416,
  water: 7_888_944, coman: 9_199_104, jplogo: 10_466_016,
};

function appendRoute(scenes, program, timing, startFrame, includeEndScroll) {
  const { profile } = timing;
  const add = (renderer, frame, fields) => {
    const [, id] = PROCESS_ORDER.find(entry => entry[2] === renderer);
    scenes.push({ id, renderer, startFrame: frame, ...fields });
  };
  let songStart = startFrame;
  if (program === PROGRAM.normal) {
    add('alku', songStart);
    // U2A waits for Skaven 11:47, then holds the intro page for 16 interrupts.
    add('u2a', songStart + secondRealityTrackerEventFrame('skaven', 4_136_508, profile));
    add('outta', songStart + timing.pamSceneStartFrames);
    add('beg', songStart + timing.begLogoStartFrames);
    songStart += timing.introDurationFrames;
  } else if (program === PROGRAM.start2) {
    add('beg', songStart);
  }

  if (program !== PROGRAM.start4 && program !== PROGRAM.start5) {
    const from42 = program === PROGRAM.start3;
    const offsets = from42 ? PM42_OFFSETS : PM_OFFSETS;
    const frames = Object.fromEntries(Object.entries(offsets).map(([renderer, frame]) => [
      renderer, secondRealityTrackerEventFrame('purple-motion', frame, profile),
    ]));
    // The serial DOS loader cannot enter the next effect before a scroller returns.
    frames.lens = Math.max(frames.lens,
      frames.forest + forestReturnRetrace(profile, from42) * LOADER_FRAMES_PER_RETRACE);
    frames.coman = Math.max(frames.coman,
      frames.water + waterReturnRetrace(profile) * LOADER_FRAMES_PER_RETRACE);
    for (const [renderer, frame] of Object.entries(frames)) add(renderer, songStart + frame);
    songStart += from42 ? timing.purpleMotion42DurationFrames : timing.purpleMotionDurationFrames;
  }

  const from25 = program === PROGRAM.start5;
  if (!from25) add('u2e', songStart);
  add('end', songStart + (from25 ? 0 : timing.u2eEndFrames), {
    fadeOutStartRetrace: from25 ? timing.start5EndFadeStartRetrace : timing.endFadeStartRetrace,
  });
  add('credits', songStart + (from25 ? timing.finale25CreditsStartFrames : timing.finale18CreditsStartFrames));
  const scroll = from25 ? timing.finale25EndScrollStart : timing.finale18EndScrollStart;
  if (includeEndScroll) add('endscrl', songStart + scroll);
  const fade = includeEndScroll
    ? (from25 ? timing.finale25FadeStartWithEndScroll : timing.finale18FadeStartWithEndScroll)
    : scroll;
  return songStart + fade + FADE_MUSIC_FRAMES;
}

export function scenesForProgram(program, pacing, looping) {
  const profile = getPacingProfile(pacing);
  const mode = assertSecondRealityLooping(looping);
  if (usesNative486Clock(program, profile, mode)) return native486Scenes();
  if (program === PROGRAM.hidden) {
    return Object.freeze([{ id: 'hidden-ddstars', renderer: 'ddstars', startFrame: 0, openEnded: true }]);
  }
  const timing = loaderTiming(profile, ENDSCROLL_EXIT_RETRACE);
  const scenes = [];
  let end = appendRoute(scenes, program, timing, 0, mode === SECOND_REALITY_LOOPING.disabled);
  if (mode === SECOND_REALITY_LOOPING.enabled) {
    // The partial start plays once. All subsequent passes run the full program.
    scenes.openEnded = true;
    scenes.loopStartFrame = program === PROGRAM.normal ? 0 : end;
    if (program !== PROGRAM.normal) end = appendRoute(scenes, PROGRAM.normal, timing, end, false);
    scenes.loopEndFrame = end;
  }
  return finishScenes(scenes, end);
}

// Skaven row boundaries for title cards, landscape fade, credits and handoff.
const INTRO_FRAMES = [
  0, 710_532, 1_063_044, 1_321_920, 1_674_432, 2_026_944,
  2_379_456, 2_731_968, 3_084_480, 3_178_116, 4_136_508, 4_588_164,
];
export const INTRO_SYNC_CUES = INTRO_FRAMES.map(frame => ({ time: seconds(frame) }));

export function introSyncCuesForPacing(pacing) {
  if (getPacingProfile(pacing).id !== '486dx33') return INTRO_SYNC_CUES;
  return INTRO_FRAMES.map(frame => ({
    time: seconds(secondRealityTrackerEventFrame('skaven', frame, pacing)),
  }));
}

function locate(scenes, field, position) {
  let low = 0;
  let high = scenes.length;
  while (low + 1 < high) {
    const middle = (low + high) >>> 1;
    if (scenes[middle][field] <= position) low = middle;
    else high = middle;
  }
  return scenes[low];
}

export function sceneAtInScenes(time, scenes) {
  const lastScene = scenes.at(-1);
  const limit = scenes.openEnded || lastScene.openEnded ? MAX_TRANSPORT_FRAMES : lastScene.endFrame;
  const frame = secondRealityFrameAt(time, limit);
  if (scenes.native486Clock) {
    const { referenceEpochPicMs, endPicMs } = NATIVE_486_CLOCK_PROVENANCE;
    const elapsedMs = Math.min(endPicMs - referenceEpochPicMs, Math.max(0, Number(time) * 1000 || 0));
    const sourcePicMs = referenceEpochPicMs + elapsedMs;
    const scene = locate(scenes, 'nativeVisualStartPicMs', sourcePicMs + 1e-7);
    const processLocalMs = Math.max(0, sourcePicMs - scene.nativeProcessStartPicMs);
    return {
      ...scene, frame, localFrame: frame - scene.startFrame, loopCount: 0,
      processLocalMs, sourcePicMs, localTime: processLocalMs / 1000,
    };
  }
  let playbackFrame = frame;
  let loopCount = 0;
  if (scenes.openEnded && frame >= scenes.loopEndFrame) {
    const length = scenes.loopEndFrame - scenes.loopStartFrame;
    loopCount = Math.floor((frame - scenes.loopStartFrame) / length);
    playbackFrame = scenes.loopStartFrame + ((frame - scenes.loopStartFrame) % length);
  }
  const scene = locate(scenes, 'startFrame', playbackFrame);
  const localFrame = playbackFrame - scene.startFrame;
  return { ...scene, frame, localFrame, localTime: seconds(localFrame), loopCount };
}
