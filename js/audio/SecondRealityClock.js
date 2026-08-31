// Exact tracker clocks used by the released player and calibrated 486 replay.

import { getPacingProfile } from '../runtime/PACING.js';
import { SECOND_REALITY_TRACKS } from './SecondRealitySoundtrack.js';

export const SECOND_REALITY_SAMPLE_RATE = 44_100;

const STMIK_ACCUMULATOR_MODULUS = 65_536;
const IDEAL_TICK_FRAMES = Object.freeze({
  skaven: 918,
  'purple-motion': 848,
});

function trackDescriptor(track) {
  const descriptor = typeof track === 'number'
    ? SECOND_REALITY_TRACKS[track]
    : SECOND_REALITY_TRACKS.find(({ id }) => id === track);
  if (!descriptor) throw new RangeError(`Unknown Second Reality track: ${track}`);
  return descriptor;
}

function gcdBigInt(left, right) {
  let a = left < 0n ? -left : left;
  let b = right < 0n ? -right : right;
  while (b !== 0n) [a, b] = [b, a % b];
  return a;
}

function reducedRational(numerator, denominator) {
  const divisor = gcdBigInt(numerator, denominator);
  return Object.freeze({
    numerator: (numerator / divisor).toString(),
    denominator: (denominator / divisor).toString(),
  });
}

// STMIK.300 adds zspeedadjust2 to a 16-bit accumulator once per copper frame
// and advances one tracker tick on overflow. GUS pitch uses a separate clock.
export function secondReality486AudioClock(track) {
  const descriptor = trackDescriptor(track);
  const profile = getPacingProfile('486dx33');
  const transportNumerator = BigInt(profile.soundtrackTimeNumerator);
  const transportDenominator = BigInt(profile.soundtrackTimeDenominator);
  const pollNumerator = BigInt(profile.soundtrackPollHzNumerator);
  const pollDenominator = BigInt(profile.soundtrackPollHzDenominator);
  const increment = BigInt(descriptor.gusPollIncrement);
  const accumulator = BigInt(STMIK_ACCUMULATOR_MODULUS);
  const sampleRate = BigInt(SECOND_REALITY_SAMPLE_RATE);
  const wallTick = reducedRational(
    accumulator * sampleRate * pollDenominator,
    increment * pollNumerator,
  );
  const canonicalTick = reducedRational(
    accumulator * sampleRate * pollDenominator * transportDenominator,
    increment * pollNumerator * transportNumerator,
  );
  return Object.freeze({
    track: descriptor.id,
    pollIncrement: descriptor.gusPollIncrement,
    pollRate: reducedRational(pollNumerator, pollDenominator),
    transport: reducedRational(transportNumerator, transportDenominator),
    tickClock: canonicalTick,
    wallTick,
    pitchScale: reducedRational(transportNumerator, transportDenominator),
  });
}

// Convert an ideal-replay tracker boundary to the frame where the selected
// player reaches the same tick. Fixed process waits must be added afterwards.
export function secondRealityTrackerEventFrame(track, idealFrame, pacing = 'ideal') {
  const descriptor = trackDescriptor(track);
  const frame = Number(idealFrame);
  const tickFrames = IDEAL_TICK_FRAMES[descriptor.id];
  if (!Number.isSafeInteger(frame) || frame < 0 || frame % tickFrames !== 0) {
    throw new RangeError(
      `${descriptor.id} tracker frame must be a non-negative multiple of ${tickFrames}; got ${idealFrame}`,
    );
  }
  if (getPacingProfile(pacing).id !== '486dx33') return frame;

  const { tickClock } = secondReality486AudioClock(descriptor.id);
  const ticks = BigInt(frame / tickFrames);
  return Number(
    ticks * BigInt(tickClock.numerator) / BigInt(tickClock.denominator),
  );
}

export const SECOND_REALITY_IDEAL_TICK_FRAMES = IDEAL_TICK_FRAMES;
