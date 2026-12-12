// ENDSCRL.EXE (ENDSCRL/MAIN.C): the closing 640x400 EGA text scroller. It
// inherits CRED's last completed card, switches to mode 0Eh, and walks
// ENDSCROL.TXT through a 401-row circular buffer until the '%' row exits.

import { IndexedFramebuffer } from '../runtime/VGA.js';
import { endScrollNormal486StateAt, ENDSCRL_NORMAL_486_PROVENANCE } from '../runtime/ENDSCRL_PACING.js';
import {
  makeGlyphAtlas,
  pacingProfileId,
  PALETTE_BYTES,
  retraceAt,
} from './BASE.js';

// ENDSCRL displays from BIOS mode 0Eh, whose rows are 80 bytes across four
// planes, with CRTC register 9 cleared: 640x400 distinct scanlines.
const ENDSCROLL_DISPLAY_WIDTH = 640;
const ENDSCROLL_DISPLAY_HEIGHT = 400;

// MAIN.C:13's fonaorder ends `* = '` before six Finnish-credit glyphs.
// init() maps consecutive nonblank spans to that order (MAIN.C:103-122): x=997
// is the 9px `=` and x=1007 the 3px apostrophe. Swapping them prints every
// apostrophe in the released text as `=`.
const ENDSCROLL_FONT_ORDER = 'ABCDEFGHIJKLMNOPQRSTUVWXabcdefghijklmnopqrstuvwxyz0123456789!?,.:\u008f\u008f()+-*=\'Z\u0084\u0094Y/&';

export const ENDSCROLL_FONT_WIDTH = 1550;
export const ENDSCROLL_FONT_HEIGHT = 25;
export const ENDSCROLL_FONT_BYTES = ENDSCROLL_FONT_WIDTH * ENDSCROLL_FONT_HEIGHT;
export const ENDSCROLL_FONT_FNV1A = 'c52e5890';

export const ENDSCROLL_MODE_SWITCH_RETRACE = 1;
export const ENDSCROLL_FIRST_SCROLL_RETRACE = 3;
// The released text advances 11,483 scanlines before the `%` row calls
// exit(0).  The first completed scroll is presented on retrace 3 and each
// source loop consumes two retraces, so this is the exact process-return tick
// MAIN/U2.ASM observes before it starts fademusic.
export const ENDSCROLL_RELEASED_SCROLL_CALLS = 11_483;
export const ENDSCROLL_EXIT_RETRACE = ENDSCROLL_FIRST_SCROLL_RETRACE
  + (ENDSCROLL_RELEASED_SCROLL_CALLS - 1) * 2;

function endScrollSchedule(profileId, modeSwitchRetrace, firstScrollRetrace,
  retracesPerScroll) {
  return Object.freeze({
    profileId, modeSwitchRetrace, firstScrollRetrace, retracesPerScroll,
  });
}

// The outer loop waits once, then again when the first wait returns exactly
// one retrace. Captures do not expose profile-specific missed waits, so both
// proxies retain the source clock: inherited page, EGA mode switch, then one
// completed do_scroll() every two retraces.
export const ENDSCROLL_PACING_SCHEDULES = Object.freeze({
  ideal: endScrollSchedule(
    'ideal', ENDSCROLL_MODE_SWITCH_RETRACE, ENDSCROLL_FIRST_SCROLL_RETRACE, 2,
  ),
  '486dx33': endScrollSchedule(
    '486dx33', ENDSCROLL_MODE_SWITCH_RETRACE, ENDSCROLL_FIRST_SCROLL_RETRACE, 2,
  ),
  '386dx33': endScrollSchedule(
    '386dx33', ENDSCROLL_MODE_SWITCH_RETRACE, ENDSCROLL_FIRST_SCROLL_RETRACE, 2,
  ),
});

export function endScrollPresentationAt(retrace, pacing = 'ideal') {
  const profileId = pacingProfileId(pacing, 'ENDSCRL');
  const timing = ENDSCROLL_PACING_SCHEDULES[profileId];
  const tick = Number.isFinite(retrace)
    ? Math.max(0, Math.trunc(retrace)) : Number.MAX_SAFE_INTEGER;
  if (tick < timing.modeSwitchRetrace) {
    return Object.freeze({ profileId, phase: 'inherited', completedScrolls: 0 });
  }
  const completedScrolls = tick < timing.firstScrollRetrace ? 0
    : Math.floor((tick - timing.firstScrollRetrace) / timing.retracesPerScroll) + 1;
  return Object.freeze({ profileId, phase: 'ega', completedScrolls });
}

function byteString(source) {
  if (typeof source === 'string') return source;
  if (source === undefined || source === null) return '';
  const bytes = source instanceof Uint8Array
    ? source
    : new Uint8Array(source.buffer ?? source, source.byteOffset ?? 0, source.byteLength);
  let output = '';
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    output += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return output;
}

function fnv1a(values) {
  let hash = 2166136261;
  for (const value of values) {
    hash ^= value;
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function exactEndScrollFont(source) {
  if (!source?.pixels
      || source.width !== ENDSCROLL_FONT_WIDTH
      || source.height !== ENDSCROLL_FONT_HEIGHT
      || source.pixels.length !== ENDSCROLL_FONT_BYTES) {
    throw new Error('ENDSCRL requires the released 1550x25 embedded font segment');
  }
  if (fnv1a(source.pixels) !== ENDSCROLL_FONT_FNV1A) {
    throw new Error('ENDSCRL embedded font segment failed its release fingerprint');
  }
  return source;
}

function parseEndScroll(text) {
  // The linked text-mode read() discards CR before MAIN sees the bytes
  // (released image offsets 0x0cbf..0x0cce). Preserve CP437 bytes, but a CR
  // must not add an unmapped character's two-pixel advance to line centering.
  const rawLines = byteString(text).replace(/\r/g, '').split('\n');
  const entries = [];
  let cursor = 0;
  for (const raw of rawLines) {
    // MAIN's textline retains the LF that ended the translated content.
    const line = `${raw}\n`;
    if (raw.startsWith('[')) {
      // The released executable reads exactly two bytes after '[' and folds
      // them as digits without validating either: at 0x1662 it loads
      // textline[1], multiplies by ten, adds textline[2] and subtracts '0'
      // twice. `[8\n` is therefore 8 * 10 + (10 - 48) = 42 rows, not 8. It
      // also zeroes `chars` at 0x13ca, so a bracket line draws nothing.
      cursor += (line.charCodeAt(1) - 48) * 10 + (line.charCodeAt(2) - 48);
      continue;
    }
    if (raw.startsWith('%')) {
      // 0x169a: having advanced one scanline the released executable calls
      // exit(0). '%' is absent from the font order, so that row is blank and
      // the scroller stops on it instead of wrapping to the top.
      cursor += 1;
      break;
    }
    entries.push(Object.freeze({ text: raw, y: cursor }));
    cursor += ENDSCROLL_FONT_HEIGHT;
  }
  return Object.freeze({ entries: Object.freeze(entries), height: Math.max(1, cursor) });
}

// do_scroll() composes each scanline in ENDSCRL's 640-pixel source space
// (MAIN.C:77-92 walks x across four 80-byte planes). `divisor` is 1 when
// filling 640x400 presentation and 2 for the even-scanline 320x200 inheritance page.
function drawEndScrollText(target, atlas, text, sourceY, divisor, rows = ENDSCROLL_FONT_HEIGHT) {
  // Unmapped bytes have static width 0 (MAIN.C:14-15) but still advance two
  // pixels at :71/:77. The released text contains tab and quote bytes that
  // rely on this rule; treating them as spaces would recenter their lines.
  let sourceWidth = 0;
  for (const character of text) {
    sourceWidth += (atlas.glyphs.get(character)?.[1] ?? 0) + 2;
  }
  let sourceX = Math.trunc((639 - sourceWidth) / 2);
  for (const character of text) {
    const glyph = atlas.glyphs.get(character);
    const glyphWidth = glyph?.[1] ?? 0;
    if (glyph) {
      const [glyphX] = glyph;
      for (let gy = 0; gy < rows; gy += 1) {
        const top = Math.floor((sourceY + gy) / divisor);
        const bottom = Math.max(top + 1, Math.ceil((sourceY + gy + 1) / divisor));
        for (let gx = 0; gx < glyphWidth; gx += 1) {
          const value = atlas.asset.pixels[gy * ENDSCROLL_FONT_WIDTH + glyphX + gx];
          if (!value) continue;
          const left = Math.floor((sourceX + gx) / divisor);
          const right = Math.max(left + 1, Math.ceil((sourceX + gx + 1) / divisor));
          target.fillRect(left, top, right - left, bottom - top, value & 255);
        }
      }
    }
    sourceX += glyphWidth + 2;
  }
}

function endScrollPalette() {
  const palette = new Uint8ClampedArray(PALETTE_BYTES);
  const levels = [0, 20 * 4, 40 * 4, 60 * 4];
  for (let color = 1; color < 16; color += 1) {
    const value = levels[Math.min(3, color)];
    palette.fill(value, color * 3, color * 3 + 3);
  }
  return palette;
}

export class EndScrollEffect {
  constructor(text, fontAsset = null, inherited = null, { pacing = 'ideal', normal486Scanout = false } = {}) {
    const parsed = parseEndScroll(text);
    this.pacingId = pacingProfileId(pacing, 'ENDSCRL');
    this.normal486Scanout = normal486Scanout && this.pacingId === '486dx33';
    this.timing = ENDSCROLL_PACING_SCHEDULES[this.pacingId];
    this.lines = parsed.entries;
    this.contentHeight = parsed.height;
    this.font = makeGlyphAtlas(exactEndScrollFont(fontAsset), ENDSCROLL_FONT_ORDER, 16);
    // ENDSCRL cannot start until CRED's process returns, so the page it
    // inherits is CRED's final *completed* presentation, not whatever was on
    // screen at the ideal handoff tick. Only CreditsEffect can produce that.
    if (typeof inherited?.renderFinalHandoff !== 'function') {
      throw new Error('ENDSCRL requires the exact inherited CRED renderer');
    }
    this.inherited = inherited;
    this.palette = endScrollPalette();
    // MAIN.C:22-26 enters BIOS mode 0Eh and clears CRTC register 9, so the
    // display is 400 distinct rows of 80 bytes across four planes: 640x400.
    this.presentationPage = new IndexedFramebuffer(
      ENDSCROLL_DISPLAY_WIDTH, ENDSCROLL_DISPLAY_HEIGHT,
    );
    this.presentation = Object.freeze({
      pixels: this.presentationPage.pixels,
      width: this.presentationPage.width,
      height: this.presentationPage.height,
    });
    this.presentationScroll = null;
  }

  /**
   * Draw the text the 401-row ring holds at `scroll`. The released executable
   * exits at `%` rather than wrapping, so there is a single pass and the
   * display freezes on the scanline that last do_scroll() reached.
   */
  drawScroll(target, scroll, divisor) {
    const position = Math.min(scroll, this.contentHeight);
    for (const line of this.lines) {
      // setstart(yscrl*80+80) walks the ring one row per do_scroll(), so the
      // scanline written this call sits at the bottom of the 400-row view.
      const sourceY = ENDSCROLL_DISPLAY_HEIGHT + line.y - position;
      if (sourceY <= -ENDSCROLL_FONT_HEIGHT || sourceY >= ENDSCROLL_DISPLAY_HEIGHT) continue;
      drawEndScrollText(target, this.font, line.text, sourceY, divisor);
    }
  }

  presentationFrame(localTime, state = {}) {
    if (this.normal486Scanout && state.processLocalMs !== undefined) {
      const {phase, completedScrolls} = endScrollNormal486StateAt(state.processLocalMs);
      if (phase === 0) return null;
      const key = phase === 2 ? -1 : phase === 3 ? -2 : completedScrolls;
      if (this.presentationScroll !== key) {
        this.presentationPage.clear(0);
        if (phase === 2 && this.lines[0]?.y === 0) {
          drawEndScrollText(this.presentationPage, this.font, this.lines[0].text, 0, 1, 1);
        } else if (phase === 3) {
          // INT10 mode 3 clears B800 with text words 0720h before the old
          // planar renderer finishes. The two bytes land in planes 0/1.
          const word=ENDSCRL_NORMAL_486_PROVENANCE.biosClearWord;
          for(let y=0;y<ENDSCRL_NORMAL_486_PROVENANCE.finalGraphicsRows;y+=1) {
            for(let x=0;x<ENDSCROLL_DISPLAY_WIDTH;x+=1) {
              const shift=7-(x&7);
              this.presentationPage.pixels[y*ENDSCROLL_DISPLAY_WIDTH+x]=((word>>>shift)&1)|(((word>>>(8+shift))&1)<<1);
            }
          }
        } else this.drawScroll(this.presentationPage,completedScrolls,1);
        this.presentationScroll=key;
      }
      return this.presentation;
    }
    const tick = retraceAt(localTime);
    const presentation = endScrollPresentationAt(tick, this.pacingId);
    // CRED still owns the display until the EGA mode switch completes.
    if (presentation.phase === 'inherited') return null;
    const scroll = Math.min(presentation.completedScrolls, this.contentHeight);
    // The first do_scroll writes VRAM row zero before setstart(160) latches.
    // Native 486 frame 5 still scans start=0 with requestedStart=160; the
    // latch follows submission by 0.406 ms. Only that initial font scanline
    // is visible at the top until the following retrace moves it below.
    const pendingFirstLine = this.pacingId === '486dx33'
      && tick === ENDSCROLL_FIRST_SCROLL_RETRACE - 1;
    const cacheKey = pendingFirstLine ? -1 : scroll;
    if (this.presentationScroll !== cacheKey) {
      this.presentationPage.clear(0);
      if (pendingFirstLine && this.lines[0]?.y === 0) {
        drawEndScrollText(this.presentationPage, this.font, this.lines[0].text, 0, 1, 1);
      } else {
        this.drawScroll(this.presentationPage, scroll, 1);
      }
      this.presentationScroll = cacheKey;
    }
    return this.presentation;
  }

  render(screen, localTime, state = {}) {
    if (this.normal486Scanout && state.processLocalMs !== undefined) {
      const {phase, completedScrolls} = endScrollNormal486StateAt(state.processLocalMs);
      if (phase === 0) { this.inherited.renderFinalHandoff(screen); return; }
      screen.clear(0);
      if (phase === 3) {
        this.exitPalette ??= new Uint8Array(PALETTE_BYTES);
        ENDSCRL_NORMAL_486_PROVENANCE.biosPalette6.forEach((rgb,index)=>rgb.forEach((value,c)=>{this.exitPalette[index*3+c]=value*4;}));
        screen.setPalette(this.exitPalette);
      } else {
        screen.setPalette(this.palette);
        this.drawScroll(screen,completedScrolls,2);
      }
      return;
    }
    const frame = retraceAt(localTime);
    const presentation = endScrollPresentationAt(frame, this.pacingId);
    if (presentation.phase === 'inherited') {
      this.inherited.renderFinalHandoff(screen);
      return;
    }
    screen.clear(0);
    screen.setPalette(this.palette);
    // Only completed do_scroll() calls advance the circular source pointer.
    this.drawScroll(screen, presentation.completedScrolls, 2);
  }
}
