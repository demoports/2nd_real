// BEGLOGO.EXE (BEG.C): the Second Reality title still. It inherits PAM's
// final near-white DAC over a page it clears to index 15, then fades
// SRTITLE.LBM in from white through 128 palette passes.

import {
  centeredTallImage,
  pacingProfileId,
  partialDacWrite,
  retraceAt,
  STILL_FRAME_RATE,
  TallStillEffect,
  tallFadePalette,
} from './BASE.js';
import { BEG_RETURN_RETRACES } from '../runtime/LOADER_TIMING.js';
import { begNormal486StateAt } from '../runtime/BEG_PACING.js';

export const BEG_PACING_SCHEDULES = Object.freeze({
  ideal: Object.freeze({
    profileId: 'ideal', handoffPamRetrace: 180, pureWhiteRetrace: 32,
    fadeInDelayRetrace: 33, firstNonWhiteRetrace: 34,
    lastFadePassRetrace: BEG_RETURN_RETRACES.ideal,
  }),
  '486dx33': Object.freeze({
    profileId: '486dx33', handoffPamRetrace: 202, pureWhiteRetrace: 45,
    fadeInDelayRetrace: 56, firstNonWhiteRetrace: 57,
    lastFadePassRetrace: BEG_RETURN_RETRACES['486dx33'],
  }),
  '386dx33': Object.freeze({
    profileId: '386dx33', handoffPamRetrace: 174, pureWhiteRetrace: 51,
    fadeInDelayRetrace: 71, firstNonWhiteRetrace: 72,
    lastFadePassRetrace: BEG_RETURN_RETRACES['386dx33'],
  }),
});

export class BegLogoEffect extends TallStillEffect {
  constructor(asset, inheritedPamPalette, { pacing = 'ideal', settled = false, normal486Scanout = false } = {}) {
    const profileId = pacingProfileId(pacing, 'BEG');
    const timing = BEG_PACING_SCHEDULES[profileId];
    super(asset, {
      fromWhite: true,
      fadeIn: 128 / STILL_FRAME_RATE,
      fadeDelay: timing.fadeInDelayRetrace / STILL_FRAME_RATE,
    });
    if (!(inheritedPamPalette instanceof Uint8Array)
        && !(inheritedPamPalette instanceof Uint8ClampedArray)) {
      throw new TypeError('BEG requires PAM\'s final 256-colour palette');
    }
    this.pacingId = profileId;
    this.timing = timing;
    this.settled = Boolean(settled);
    this.normal486Scanout = Boolean(normal486Scanout && profileId === '486dx33' && !settled);
    this.normalPalettes = new Map();
    this.inheritedPamPalette = new Uint8ClampedArray(inheritedPamPalette);
    this.settledPalette = partialDacWrite(this.assetPalette, 254 * 2, true);
  }

  presentationFrame(localTime, state = {}) {
    if (this.normal486Scanout && state.processLocalMs !== undefined) {
      const scan = begNormal486StateAt(state.processLocalMs);
      if (scan.height === 400) return super.presentationFrame();
      this.normalHoldPixels ??= new Uint8Array(320 * 200).fill(15);
      // A CRTC mode change aborts one scan after22 rows; the capture's
      // uncompleted rows retain the previous scan, with PAM's final DAC.
      const paletteEvents = scan.retainedFromRow < 200 ? [{
        pixelOffset: scan.retainedFromRow * 320, index: 15, component: 2,
        value: this.inheritedPamPalette[47] >>> 2,
        committedRgb: Array.from(this.inheritedPamPalette.subarray(45, 48), value => value >>> 2),
      }] : [];
      return { pixels: this.normalHoldPixels, width: 320, height: 200, paletteEvents };
    }
    if (this.settled) return super.presentationFrame();
    // BEG.C:40-61 only clears CRTC register 9 after its 32 waits, so the
    // inherited PAM page is still the 320x200 tweak mode while the index-15
    // hold is on screen. Fall back to the logical page until the title's
    // first captured presentation.
    if (retraceAt(localTime) < this.timing.pureWhiteRetrace) return null;
    return super.presentationFrame();
  }

  render(screen, localTime, state = {}) {
    if (this.normal486Scanout && state.processLocalMs !== undefined) {
      const scan = begNormal486StateAt(state.processLocalMs);
      if (scan.height === 200) screen.clear(15);
      else centeredTallImage(screen, this.asset);
      let palette = this.inheritedPamPalette;
      if (scan.pass >= -1) {
        palette = this.normalPalettes.get(scan.pass);
        if (!palette) {
          // 508 writes commit169 RGB entries; the final red component
          // does not commit another DAC entry until its blue write.
          palette = partialDacWrite(tallFadePalette(this.asset.palette, Math.max(0, scan.pass), 128), 507, true);
          this.normalPalettes.set(scan.pass, palette);
        }
      }
      screen.setPalette(palette);
      return;
    }
    // START 2 reaches PM frame zero after BEG has settled on its title page.
    if (this.settled) {
      centeredTallImage(screen, this.asset);
      screen.setPalette(this.settledPalette);
      return;
    }
    const frame = retraceAt(localTime);
    if (frame < this.timing.pureWhiteRetrace) {
      // BEG.C selects all four planes, clears the inherited 64 KiB page to
      // index 15. Its exact 32 waits plus palette/mode/decode CPU work retain
      // this page until the profile's captured pure-white title presentation.
      // The DAC during the fixed waits is PAM's last wfade[45] palette.
      screen.clear(15);
      screen.setPalette(this.inheritedPamPalette);
      return;
    }
    centeredTallImage(screen, this.asset);
    // BEG's _setpalarea shifts count instead of multiplying by three, so
    // count=254 writes 508 components. SRTITLE.LBM uses no index above 79,
    // making the stale upper DAC entries invisible.
    screen.setPalette(partialDacWrite(this.paletteAt(localTime, state), 254 * 2, true));
  }
}
