// Process-return timing shared by visuals and replay. MAIN/U2.ASM is serial, so
// each executable and restartmus waits for its predecessor to return.

import { creditPresentationRetraces } from './CREDIT_PACING.js';
import { getPacingProfile, u2eEndActiveTick } from './PACING.js';
import { secondRealityTrackerEventFrame } from '../audio/SecondRealityClock.js';

export const LOADER_SAMPLE_RATE = 44_100;
export const LOADER_RETRACE_RATE = 70;
export const LOADER_FRAMES_PER_RETRACE = LOADER_SAMPLE_RATE / LOADER_RETRACE_RATE;

// The normal release's corrupted MINVBALL returns early. The working START3
// renderer is retained until WATER's first nonblack completed native scan
// (AVI008 frame2600), while WATER keeps its original process-dispatch clock.
export const NORMAL_486_WATER_FIRST_VISIBLE_PIC_MS = 415204.8379232881;
// Healthy START3 MINVBALL reaches its first completed mode13 scan after these
// measured normal-core cycles. Its first three scans still belong to PLZ.
export const NORMAL_486_DOTS_FIRST_VISIBLE_DELAY_MS = 545086 / 12019;
// JPLOGO retains COMAN's terminal black page during its mode setup.
export const NORMAL_486_JPLOGO_FIRST_VISIBLE_DELAY_MS = 1798720 / 12019;

export const SECOND_REALITY_LOOPING = Object.freeze({
  disabled: 0,
  enabled: 1,
  gravis: 2,
});

export function assertSecondRealityLooping(looping = SECOND_REALITY_LOOPING.disabled) {
  const value = Number(looping);
  if (!Number.isInteger(value) || !Object.values(SECOND_REALITY_LOOPING).includes(value)) {
    throw new RangeError(`Second Reality looping must be 0, 1, or 2; got ${looping}`);
  }
  return value;
}

const PAM_BLAST_AUDIO_FRAMES = 4_582_656;
// Public 13:01 is staged on row 13:00 tick 5, before its note boundary.
const PAM_PUBLIC_GATE_AUDIO_FRAMES = 4_587_246;
const PAM_ROW_13_1_AUDIO_FRAMES = 4_588_164;
const PAM_ACTIVE_RETRACES = 180;
export const PAM_HANDOFF_RETRACES = Object.freeze({
  ideal: PAM_ACTIVE_RETRACES,
  '486dx33': 202,
  '386dx33': PAM_ACTIVE_RETRACES,
});
// Ideal raw Skaven 13:01 plus PAM's fixed 180-retrace run.
export const BEG_LOGO_START_FRAMES = 4_701_564;
export const BEG_RETURN_RETRACES = Object.freeze({
  ideal: 161,
  '486dx33': 184,
  '386dx33': 199,
});

// JPLOGO starts at raw PM 96:57 and exits after logical frame 700. Frame 1 is
// shown at bounceFirstRetrace, so return is 699 retraces later.
export const JPLOGO_PROCESS_LEAD_AUDIO_FRAMES = 35_616;
export const JPLOGO_PROCESS_START_FRAMES = Object.freeze({
  from0: 15_849_120,
  from42: 10_466_016,
});
export const JPLOGO_BOUNCE_FIRST_RETRACES = Object.freeze({
  ideal: 87,
  '486dx33': 109,
  '386dx33': 135,
});
export const JPLOGO_RETURN_AUDIO_FRAMES = Object.freeze({
  ideal: 530_796,
  '486dx33': (109 + 699) * LOADER_FRAMES_PER_RETRACE,
  '386dx33': (135 + 699) * LOADER_FRAMES_PER_RETRACE,
});

export const U2E_ANIMATION_GATE_AUDIO_FRAMES = 176_256;
export const U2E_FINAL_FADE_RETRACES = 16;
export const END_FADE_OUT_RETRACES = 64;
export const END_MUSIC_GATE_FRAME_FROM_18 = 2_792_556;
export const END_MUSIC_GATE_FRAME_FROM_25 = 457_164;
export const END_POLL_RETURN_RETRACE_FROM_18 = 535;
export const END_POLL_RETURN_RETRACE_FROM_25 = 726;
export const END_FADE_START_RETRACE_FROM_18 = END_POLL_RETURN_RETRACE_FROM_18 + 1;
export const END_FADE_START_RETRACE_FROM_25 = END_POLL_RETURN_RETRACE_FROM_25 + 1;
export const FADE_MUSIC_RETRACES = 64;
export const FADE_MUSIC_FRAMES = FADE_MUSIC_RETRACES * LOADER_FRAMES_PER_RETRACE;

const IDEAL_U2E_END_ACTIVE_TICK = u2eEndActiveTick('ideal');
export const U2E_IDEAL_END_AUDIO_FRAMES = U2E_ANIMATION_GATE_AUDIO_FRAMES
  + IDEAL_U2E_END_ACTIVE_TICK * LOADER_FRAMES_PER_RETRACE;
// Ideal public offsets; loaderTiming derives profile-specific boundaries.
export const FINALE_CREDITS_AUDIO_FRAMES = U2E_IDEAL_END_AUDIO_FRAMES
  + (END_POLL_RETURN_RETRACE_FROM_18 + END_FADE_OUT_RETRACES)
    * LOADER_FRAMES_PER_RETRACE;
export const START5_CREDITS_AUDIO_FRAMES = (
  END_POLL_RETURN_RETRACE_FROM_25 + END_FADE_OUT_RETRACES
) * LOADER_FRAMES_PER_RETRACE;

function firstPollReturnRetrace(gateFrame, processStartFrame = 0) {
  return Math.max(1, Math.ceil(
    (gateFrame - processStartFrame) / LOADER_FRAMES_PER_RETRACE,
  ));
}

export function loaderTiming(pacing = 'ideal', endScrollExitRetrace) {
  const profile = getPacingProfile(pacing);
  const endScrollReturn = Number(endScrollExitRetrace);
  if (!Number.isSafeInteger(endScrollReturn) || endScrollReturn < 0) {
    throw new RangeError('ENDSCRL return retrace must be a non-negative safe integer');
  }
  const trackerFrame = (track, frame) => (
    secondRealityTrackerEventFrame(track, frame, profile)
  );
  const pamPublicGateFrames = trackerFrame('skaven', PAM_PUBLIC_GATE_AUDIO_FRAMES);
  const pamSceneStartFrames = trackerFrame(
    'skaven', profile.id === '486dx33'
      ? PAM_BLAST_AUDIO_FRAMES : PAM_ROW_13_1_AUDIO_FRAMES,
  );
  const pamHandoffRetraces = PAM_HANDOFF_RETRACES[profile.id];
  const begLogoStartFrames = pamSceneStartFrames
    + pamHandoffRetraces * LOADER_FRAMES_PER_RETRACE;
  const purpleMotionProcessStartFrames = trackerFrame(
    'purple-motion', JPLOGO_PROCESS_START_FRAMES.from0,
  );
  const purpleMotion42ProcessStartFrames = trackerFrame(
    'purple-motion', JPLOGO_PROCESS_START_FRAMES.from42,
  );
  const u2eAnimationGateFrames = trackerFrame(
    'skaven', U2E_ANIMATION_GATE_AUDIO_FRAMES,
  );
  const u2eEndActive = u2eEndActiveTick(profile);
  const u2eEndFrames = u2eAnimationGateFrames
    + u2eEndActive * LOADER_FRAMES_PER_RETRACE;
  const endMusicGateFrameFrom18 = trackerFrame(
    'skaven', END_MUSIC_GATE_FRAME_FROM_18,
  );
  const endMusicGateFrameFrom25 = trackerFrame(
    'skaven', END_MUSIC_GATE_FRAME_FROM_25,
  );
  const endPollReturnRetrace = firstPollReturnRetrace(
    endMusicGateFrameFrom18, u2eEndFrames,
  );
  const start5EndPollReturnRetrace = firstPollReturnRetrace(
    endMusicGateFrameFrom25,
  );
  const finale18CreditsStartFrames = u2eEndFrames
    + (endPollReturnRetrace + END_FADE_OUT_RETRACES) * LOADER_FRAMES_PER_RETRACE;
  const finale25CreditsStartFrames = (
    start5EndPollReturnRetrace + END_FADE_OUT_RETRACES
  ) * LOADER_FRAMES_PER_RETRACE;
  const creditRetraces = creditPresentationRetraces(profile);
  const finale18EndScrollStart = finale18CreditsStartFrames
    + creditRetraces * LOADER_FRAMES_PER_RETRACE;
  const finale25EndScrollStart = finale25CreditsStartFrames
    + creditRetraces * LOADER_FRAMES_PER_RETRACE;

  return Object.freeze({
    profile,
    pamPublicGateFrames,
    pamSceneStartFrames,
    pamHandoffRetraces,
    begLogoStartFrames,
    introDurationFrames: begLogoStartFrames
      + BEG_RETURN_RETRACES[profile.id] * LOADER_FRAMES_PER_RETRACE,
    purpleMotionProcessStartFrames,
    purpleMotion42ProcessStartFrames,
    purpleMotionDurationFrames: purpleMotionProcessStartFrames
      + JPLOGO_RETURN_AUDIO_FRAMES[profile.id],
    purpleMotion42DurationFrames: purpleMotion42ProcessStartFrames
      + JPLOGO_RETURN_AUDIO_FRAMES[profile.id],
    u2eAnimationGateFrames,
    u2eEndFrames,
    endMusicGateFrameFrom18,
    endMusicGateFrameFrom25,
    endPollReturnRetrace,
    endFadeStartRetrace: endPollReturnRetrace + 1,
    start5EndPollReturnRetrace,
    start5EndFadeStartRetrace: start5EndPollReturnRetrace + 1,
    finale18CreditsStartFrames,
    finale25CreditsStartFrames,
    creditRetraces,
    finale18EndScrollStart,
    finale25EndScrollStart,
    finale18FadeStartWithEndScroll: finale18EndScrollStart
      + endScrollReturn * LOADER_FRAMES_PER_RETRACE,
    finale25FadeStartWithEndScroll: finale25EndScrollStart
      + endScrollReturn * LOADER_FRAMES_PER_RETRACE,
    finale18FadeStartWithoutEndScroll: finale18EndScrollStart,
    finale25FadeStartWithoutEndScroll: finale25EndScrollStart,
  });
}
