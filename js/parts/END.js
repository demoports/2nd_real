// ENDLOGO.EXE (END.C): the closing picture. It flashes white over U2E's
// carried page (or `SECOND 5`'s cleared mode-13 page), fades PIC.LBM in, and
// fades back to black on the music gate that hands over to CRED.

import {
  AUDIO_FRAMES_PER_RETRACE,
  TIMELINE_SAMPLE_RATE,
  U2E_ANIMATION_GATE_AUDIO_FRAMES,
} from '../TIMELINE.js';
import { secondRealityTrackerEventFrame } from '../audio/SecondRealityClock.js';
import { u2eEndActiveTick } from '../runtime/PACING.js';
import { endNormal486StateAt, END_NORMAL_486_PROVENANCE } from '../runtime/END_PACING.js';
import {
  centeredTallImage,
  pacingProfileId,
  PALETTE_BYTES,
  partialDacWrite,
  retraceAt,
  STILL_FRAME_RATE,
  TALL_PHYSICAL_HEIGHT,
  TallStillEffect,
  tallFadePalette,
  paletteAmount,
  VGA_WHITE,
} from './BASE.js';

export const END_PACING_SCHEDULES = Object.freeze({
  ideal: Object.freeze({
    profileId: 'ideal', standaloneWhiteStartRetrace: 1,
    decodeCompleteRetrace: 34, fadeInDelayRetrace: 35, firstNonWhiteRetrace: 36,
  }),
  '486dx33': Object.freeze({
    profileId: '486dx33', standaloneWhiteStartRetrace: 6,
    decodeCompleteRetrace: 48, fadeInDelayRetrace: 49, firstNonWhiteRetrace: 50,
  }),
  '386dx33': Object.freeze({
    profileId: '386dx33', standaloneWhiteStartRetrace: 12,
    decodeCompleteRetrace: 64, fadeInDelayRetrace: 65, firstNonWhiteRetrace: 66,
  }),
});

// END.C:61-99 clears CRTC 09 scan doubling after the first wait, latches start
// address 0, retains offset 40, and blits 400 single-scanline rows. The first
// complete 320x400 presentation is retrace 2 on every profile.
export const END_CRTC_TWEAK_RETRACE = 2;

const END_CRTC_WIDTH = 320;
const END_VGA_PLANE_COUNT = 4;
const END_VGA_PLANE_SIZE = 0x10000;
const END_CRTC_ROW_BYTES = END_CRTC_WIDTH / END_VGA_PLANE_COUNT;

// END.C:70-73 latches CRTC start address zero, then :74-82 clears scanline
// doubling without changing the inherited offset register. BIOS mode 13h and
// U2E both leave offset=40, i.e. 80 bytes per plane per physical row. Decode
// those addresses from U2E's explicit four-plane handoff instead of doubling
// whichever 320x200 page happened to be visible at the end of the part.
function scanTerminalVram(state) {
  const { planeMemory, planeCount, planeSize, rowBytes } = state ?? {};
  if (!(planeMemory instanceof Uint8Array)
      || planeCount !== END_VGA_PLANE_COUNT
      || planeSize !== END_VGA_PLANE_SIZE
      || rowBytes !== END_CRTC_ROW_BYTES
      || planeMemory.length !== planeCount * planeSize) {
    throw new TypeError('END requires four contiguous 64 KiB VGA planes with an 80-byte row');
  }
  const pixels = new Uint8Array(END_CRTC_WIDTH * TALL_PHYSICAL_HEIGHT);
  for (let y = 0; y < TALL_PHYSICAL_HEIGHT; y += 1) {
    const rowAddress = y * rowBytes;
    for (let x = 0; x < END_CRTC_WIDTH; x += 1) {
      const plane = x & 3;
      const address = rowAddress + (x >>> 2);
      pixels[y * END_CRTC_WIDTH + x] = planeMemory[plane * planeSize + address];
    }
  }
  return Object.freeze({
    pixels, width: END_CRTC_WIDTH, height: TALL_PHYSICAL_HEIGHT,
  });
}

const STANDALONE_TALL_CLEAR = Object.freeze({
  pixels: new Uint8Array(END_CRTC_WIDTH * TALL_PHYSICAL_HEIGHT),
  width: END_CRTC_WIDTH,
  height: TALL_PHYSICAL_HEIGHT,
});

export class EndLogoEffect extends TallStillEffect {
  constructor(asset, inherited = null, { standalone = false, pacing = 'ideal', normal486Scanout = false } = {}) {
    const profileId = pacingProfileId(pacing, 'END');
    const timing = END_PACING_SCHEDULES[profileId];
    super(asset, {
      fromWhite: true,
      // END.C has two leading waits plus its explicit 32-wait hold. The c=0
      // fade iteration consumes one further wait and remains pure white, so
      // c=1 is the first non-white output on process retrace 36.
      fadeDelay: timing.fadeInDelayRetrace / STILL_FRAME_RATE,
      fadeIn: 128 / STILL_FRAME_RATE,
      fadeOut: 64 / STILL_FRAME_RATE,
    });
    this.pacingId = profileId;
    this.timing = timing;
    this.inheritedU2eAudioFrame = secondRealityTrackerEventFrame(
      'skaven', U2E_ANIMATION_GATE_AUDIO_FRAMES, profileId,
    )
      + u2eEndActiveTick(profileId) * AUDIO_FRAMES_PER_RETRACE;
    this.inherited = inherited;
    this.standalone = Boolean(standalone);
    this.normal486Scanout = Boolean(normal486Scanout && profileId === '486dx33' && !standalone);
    this.normalPalettes = new Map();
    if (this.standalone && inherited) {
      throw new TypeError('Standalone END cannot also inherit U2E state');
    }
    this.standaloneInitialPalette = new Uint8ClampedArray(PALETTE_BYTES);
    this.standaloneHoldPalette = new Uint8ClampedArray(PALETTE_BYTES).fill(VGA_WHITE << 2);
    // `SECOND 5` enters through BIOS mode 13h. END's two 765-component white
    // uploads leave colour 255 at the mode palette's black value.
    this.standaloneHoldPalette.fill(0, 255 * 3);
    // Build lazily because the inherited renderer may still be constructing.
    this.carriedPresentation = undefined;
  }

  /**
   * The page END carries untouched until :95-99 decodes PIC into it. False
   * when nothing is carried, i.e. the picture is already what render() writes.
   */
  renderCarriedPage(screen, frame) {
    if (this.inherited?.render) {
      // END.C performs two setup waits and 32 explicit hold waits before it
      // decodes PIC into the inherited U2E page. U2E's DAC is already white,
      // but retaining its indexed city bytes matters for exact carried state.
      this.inherited.render(
        screen,
        this.inheritedU2eAudioFrame / TIMELINE_SAMPLE_RATE,
      );
      return true;
    }
    if (this.standalone) {
      // With loader mask 5 there is no U2E page. Mode 13h contributes a
      // cleared index-zero page: black until END's first wait, then white
      // while its partial DAC setup and 32 explicit waits complete.
      screen.clear(0);
      screen.setPalette(frame < this.timing.standaloneWhiteStartRetrace
        ? this.standaloneInitialPalette : this.standaloneHoldPalette);
      return true;
    }
    return false;
  }

  /** The CRTC scanout is constant throughout END's setup window. */
  carriedPresentationFrame() {
    if (this.carriedPresentation === undefined) {
      if (this.standalone) {
        // `SECOND 5` enters through BIOS mode 13h, whose page END inherits
        // cleared. Resetting start address and scan doubling still exposes
        // zero throughout the first 32,000 bytes of every plane.
        this.carriedPresentation = STANDALONE_TALL_CLEAR;
      } else if (typeof this.inherited?.terminalVramState === 'function') {
        this.carriedPresentation = scanTerminalVram(this.inherited.terminalVramState());
      } else {
        // Without inherited VGA planes only the logical page is available.
        this.carriedPresentation = null;
      }
    }
    return this.carriedPresentation;
  }

  presentationFrame(localTime, state = {}) {
    if (this.normal486Scanout && state.processLocalMs !== undefined) {
      const scan = endNormal486StateAt(state.processLocalMs);
      if (scan.height === 200) return null;
      return scan.pass < 0 ? this.carriedPresentationFrame() : super.presentationFrame();
    }
    const frame = retraceAt(localTime);
    // Retraces 0-1 are still U2E's scan-doubled 200-row raster (U2E.C:305-308).
    if (frame < END_CRTC_TWEAK_RETRACE) return null;
    if (frame >= this.timing.decodeCompleteRetrace) return super.presentationFrame();
    // From the tweak until :95-99 blits PIC, scan the exact terminal U2E
    // backing store at start=0. The four page bodies are 0x4000 bytes apart,
    // but each is only 16,000 bytes long; consequently physical rows 200..204
    // include the retained 384-byte gap and row 204 crosses into page 1.
    return this.carriedPresentationFrame();
  }

  render(screen, localTime, state = {}) {
    if (this.normal486Scanout && state.processLocalMs !== undefined) {
      const scan = endNormal486StateAt(state.processLocalMs);
      if (scan.pass < 0 && this.inherited) {
        this.inherited.render(screen, 0, { processLocalMs: END_NORMAL_486_PROVENANCE.inheritedProcessDurationMs });
      } else centeredTallImage(screen, this.asset);
      let palette = this.normalPalettes.get(scan.pass);
      if (!palette) {
        const source = scan.pass <= 128
          ? tallFadePalette(this.asset.palette, Math.max(0, scan.pass), 128)
          : paletteAmount(this.asset.palette, 192 - scan.pass, 64);
        // END's510 component writes commit170 colors. U2E leaves every
        // other entry white, including255, throughout this process.
        palette = partialDacWrite(source, 510, false);
        this.normalPalettes.set(scan.pass, palette);
      }
      screen.setPalette(palette);
      return;
    }
    const frame = retraceAt(localTime);
    if (frame < this.timing.decodeCompleteRetrace
        && this.renderCarriedPage(screen, frame)) return;
    centeredTallImage(screen, this.asset);
    // END's _setpalarea shifts count instead of multiplying by three, so
    // count=255 writes 510 components. PIC.LBM uses no index above 71, making
    // the untouched upper DAC entries invisible.
    screen.setPalette(partialDacWrite(this.paletteAt(localTime, state), 255 * 2, this.standalone));
  }
}
