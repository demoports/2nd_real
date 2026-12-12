// PAM.EXE (OUTTAA.C): the Praxis FLI and its copper-driven white wash.

import { decodeFLI } from '../runtime/FLI.js';
import { clamp } from '../runtime/MATH.js';
import {
  pacingProfileId,
  PALETTE_BYTES,
  paletteToward,
  retraceAt,
  STILL_FRAME_RATE,
  VGA_WHITE,
} from './BASE.js';
import { PAM_HANDOFF_RETRACES } from '../runtime/LOADER_TIMING.js';
import { pamNormal486StateAt } from '../runtime/PAM_PACING.js';

export const PAM_WFADE = Object.freeze([
  63, 32, 16, 8, 4, 2, 1, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  1, 2, 4, 6, 9, 14, 20, 28, 37, 46,
  56, 63, 63, 63, 63, 63,
]);

function pamSchedule(
  profileId, modeSwitchRetrace, presentationStarts, finalPaletteRetrace,
) {
  return Object.freeze({
    profileId,
    modeSwitchRetrace,
    presentationStarts: Object.freeze([...presentationStarts]),
    finalPaletteRetrace,
    handoffRetrace: PAM_HANDOFF_RETRACES[profileId],
  });
}

// The 486 schedule is blast-relative and pairs captured mixer and raster
// landmarks. The 386 proxy can coalesce presentations while decoding.
export const PAM_PACING_SCHEDULES = Object.freeze({
  ideal: pamSchedule(
    'ideal', 0, Array.from({ length: 40 }, (_, index) => 4 + index * 4), 164,
  ),
  '486dx33': pamSchedule('486dx33', 8, [
    16, 20, 23, 27, 31, 35, 39, 43, 47, 51, 55, 59, 63, 67, 71, 75,
    79, 83, 87, 91, 95, 99, 103, 107, 111, 115, 119, 123, 127, 131,
    135, 140, 144, 148, 152, 156, 160, 164, 168, 173,
  ], 175),
  '386dx33': pamSchedule('386dx33', 9, [
    17, 21, 22, 26, 30, 34, 38, 42, 46, 50, 54, 58, 62, 66, 70, 74,
    78, 82, 86, 90, 94, 99, 103, 107, 111, 115, 119, 123, 127, 131,
    136, 140, 144, 148, 152, 157, 161, 165, 169,
  ], 174),
});

export class PraxisEffect {
  constructor(fliData, inherited = null, { pacing = 'ideal', normal486Scanout = false } = {}) {
    this.animation = decodeFLI(fliData);
    this.basePalette = this.animation.frames[0].palette;
    this.finalPalette = paletteToward(
      this.basePalette,
      VGA_WHITE,
      PAM_WFADE[PAM_WFADE.length - 1],
    );
    this.pacingId = pacingProfileId(pacing, 'PAM');
    this.normal486Scanout = normal486Scanout && this.pacingId === '486dx33';
    this.timing = PAM_PACING_SCHEDULES[this.pacingId];
    this.inherited = inherited;
    // OUTTAA selects one of 46 asset-derived washes per presentation.
    this.washPalettes = Object.freeze(PAM_WFADE.map(
      (wash) => paletteToward(this.basePalette, VGA_WHITE, wash),
    ));
  }

  render(screen, localTime, state) {
    if (this.normal486Scanout && state?.processLocalMs !== undefined) {
      const frame = pamNormal486StateAt(state.processLocalMs);
      if (frame.sourceFrame === -2) this.inherited.render(screen, 1000 / STILL_FRAME_RATE);
      else if (frame.sourceFrame === -1) screen.clear(0);
      else screen.pixels.set(this.animation.frames[frame.sourceFrame].pixels);
      if (frame.wash >= 0) screen.setPalette(this.washPalettes[frame.wash]);
      return;
    }
    const retrace = retraceAt(localTime);
    if (retrace < this.timing.modeSwitchRetrace) {
      if (typeof this.inherited?.render === 'function') {
        // Tick 1000 is beyond every public U2A cleanup schedule and therefore
        // reconstructs its exact settled U2ABG page for a direct PAM seek.
        this.inherited.render(screen, 1000 / STILL_FRAME_RATE);
      } else {
        screen.clear(0);
        screen.setPalette(new Uint8ClampedArray(PALETTE_BYTES));
      }
      return;
    }

    const starts = this.timing.presentationStarts;
    let low = 0;
    let high = starts.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (starts[middle] <= retrace) low = middle + 1;
      else high = middle;
    }
    if (low === 0) {
      // The mode set clears VRAM but the captured ET4000 retains pal[63].
      screen.clear(0);
      screen.setPalette(this.finalPalette);
      return;
    }

    if (retrace >= this.timing.finalPaletteRetrace) {
      screen.pixels.set(this.animation.frames[39].pixels);
      screen.setPalette(this.finalPalette);
      return;
    }

    const iteration = low;
    const frameIndex = clamp(iteration - 1, 0, 39);
    screen.pixels.set(this.animation.frames[frameIndex].pixels);
    screen.setPalette(this.washPalettes[iteration]);
  }
}
