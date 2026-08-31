// Public import surface for the still and near-still executable renderers.
// Shared primitives live in BASE.js; pacing remains beside each renderer.
export { STILL_FRAME_RATE, TallStillEffect } from './BASE.js';
export { PAM_PACING_SCHEDULES, PAM_WFADE, PraxisEffect } from './PAM.js';
export { BEG_PACING_SCHEDULES, BegLogoEffect } from './BEG.js';
export {
  PANIC_CLOSING_SOURCE_ROW,
  PANIC_FIRST_AUTHORED_RETRACE,
  PANIC_LEAD_BANDS,
  PANIC_PACING_SCHEDULES,
  PANIC_VERTICAL_SIZES,
  PanicEffect,
} from './PANIC.js';
export {
  JP_SINE_1024,
  JPLOGO_FIRST_BOUNCE_RETRACE,
  JPLOGO_PACING_SCHEDULES,
  JPLOGO_SETTLED_SOURCE_RETRACE,
  JellyEffect,
  jpLogoPalette,
} from './JPLOGO.js';
export { END_CRTC_TWEAK_RETRACE, END_PACING_SCHEDULES, EndLogoEffect } from './END.js';
export {
  CREDIT_CANONICAL_HANDOFF_RETRACE,
  CREDIT_CARD_FRAMES,
  CREDIT_ENTRANCE_FRAMES,
  CREDIT_EXIT_FRAMES,
  CREDIT_HOLD_FRAMES,
  CREDIT_PACING_SCHEDULES,
  CREDIT_SETUP_FRAMES,
  CREDIT_TEXT,
  CREDIT_TOTAL_FRAMES,
  CreditsEffect,
  creditPresentationAt,
  parseCreditsFont,
} from './CREDITS.js';
export {
  ENDSCROLL_FIRST_SCROLL_RETRACE,
  ENDSCROLL_FONT_BYTES,
  ENDSCROLL_FONT_FNV1A,
  ENDSCROLL_FONT_HEIGHT,
  ENDSCROLL_FONT_WIDTH,
  ENDSCROLL_MODE_SWITCH_RETRACE,
  ENDSCROLL_PACING_SCHEDULES,
  EndScrollEffect,
  endScrollPresentationAt,
} from './ENDSCRL.js';
