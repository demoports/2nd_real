// CRED.EXE presentation clocks. Each screenin() lasts 362 authored retraces;
// calibrated profiles add CPU-only setup time between cards.

import { getPacingProfile } from './PACING.js';

export const CREDIT_PACING_CARD_RETRACES = 362;
export const CREDIT_PACING_CARD_COUNT = 21;

function creditSchedule(id, cardStarts) {
  const starts = Object.freeze([...cardStarts]);
  if (starts.length !== CREDIT_PACING_CARD_COUNT) {
    throw new Error(`invalid ${id} credit pacing card count`);
  }
  return Object.freeze({
    id,
    cardStarts: starts,
    presentationFrames: starts.at(-1) + CREDIT_PACING_CARD_RETRACES,
  });
}

// DOSBox-X START4/START5 captures mapped from 70.086304 Hz to the canonical
// 70 Hz clock. They affect page visibility and ENDSCRL process start only.
export const CREDIT_PACING_SCHEDULES = Object.freeze({
  ideal: creditSchedule('ideal', Array.from(
    { length: CREDIT_PACING_CARD_COUNT },
    (_value, index) => index * CREDIT_PACING_CARD_RETRACES,
  )),
  '486dx33': creditSchedule('486dx33', [
    31, 404, 776, 1144, 1514, 1883, 2253, 2622, 2992, 3364, 3736,
    4109, 4478, 4847, 5216, 5588, 5958, 6329, 6699, 7068, 7438,
  ]),
  '386dx33': creditSchedule('386dx33', [
    59, 440, 821, 1194, 1573, 1950, 2326, 2702, 3079, 3461, 3842,
    4224, 4601, 4978, 5354, 5736, 6112, 6492, 6869, 7245, 7623,
  ]),
});

export function creditPresentationRetraces(pacing = 'ideal') {
  return CREDIT_PACING_SCHEDULES[getPacingProfile(pacing).id].presentationFrames;
}
