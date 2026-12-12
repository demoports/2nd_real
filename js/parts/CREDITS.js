// CRED.EXE (CREDITS/MAIN.C): the 21 credit cards. Each card slides its
// picture and FONA text in, holds for 200 retraces, then accelerates out.

import {
  CREDIT_PACING_CARD_COUNT,
  CREDIT_PACING_CARD_RETRACES,
  CREDIT_PACING_SCHEDULES as RUNTIME_CREDIT_PACING_SCHEDULES,
} from '../runtime/CREDIT_PACING.js';
import {
  component6,
  makeGlyphAtlas,
  pacingProfileId,
  PALETTE_BYTES,
  retraceAt,
  vgaPalette,
} from './BASE.js';
import { IndexedFramebuffer } from '../runtime/VGA.js';
import { creditsNormal486StateAt, CREDITS_NORMAL_486_PROVENANCE } from '../runtime/CREDITS_TIMING.js';

// CREDITS/MAIN.C:32. ALKU uses a different order for the same FONA atlas.
export const CREDITS_FONT_ORDER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789/?!:,."()+-';

// The released CRED.EXE differs from the CREDITS/MAIN.C snapshot. These
// strings come from its unpacked data segment (file offsets 0x67c12..0x67ff2).
export const CREDIT_TEXT = Object.freeze([
  ['GRAPHICS - MARVEL', 'MUSIC - SKAVEN', 'CODE - WILDFIRE'],
  ['GRAPHICS - MARVEL', 'MUSIC - SKAVEN', 'CODE - PSI', 'OBJECTS - WILDFIRE'],
  ['GRAPHICS - MARVEL', 'MUSIC - SKAVEN', 'CODE - WILDFIRE', 'ANIMATION - TRUG'],
  ['', 'GRAPHICS - PIXEL'],
  ['GRAPHICS - PIXEL', 'MUSIC - PURPLE MOTION', 'CODE - PSI'],
  ['', 'MUSIC - PURPLE MOTION', 'CODE - TRUG'],
  ['', 'MUSIC - PURPLE MOTION', 'CODE - PSI'],
  ['', 'MUSIC - PURPLE MOTION', 'CODE - PSI'],
  ['', 'GRAPHICS - PIXEL', 'MUSIC - PURPLE MOTION'],
  ['GRAPHICS - PIXEL', 'MUSIC - PURPLE MOTION', 'CODE - TRUG', 'RENDERING - TRUG'],
  ['SKETCH - SKAVEN', 'GRAPHICS - PIXEL', 'MUSIC - PURPLE MOTION', 'CODE - PSI'],
  ['SKETCH - SKAVEN', 'GRAPHICS - PIXEL', 'MUSIC - PURPLE MOTION', 'CODE - PSI'],
  ['', 'MUSIC - PURPLE MOTION', 'CODE - WILDFIRE'],
  ['', 'MUSIC - PURPLE MOTION', 'CODE - WILDFIRE'],
  ['', 'MUSIC - PURPLE MOTION', 'CODE - PSI'],
  ['GRAPHICS - PIXEL', 'MUSIC - PURPLE MOTION', 'CODE - TRUG', 'RENDERING - TRUG'],
  ['', 'MUSIC - PURPLE MOTION', 'CODE - PSI'],
  ['GRAPHICS - MARVEL', 'MUSIC - PURPLE MOTION', 'CODE - PSI'],
  ['MUSIC - SKAVEN', 'CODE - PSI', 'WORLD - TRUG'],
  ['GRAPHICS - PIXEL', 'MUSIC - SKAVEN'],
  ['GRAPHICS - PIXEL', 'MUSIC - SKAVEN', 'CODE - WILDFIRE'],
]);

// screenin()'s entrance: MAIN.C:176 `for(y=200*128;y>0;y=y*12L/13)`, one
// dis_waitb() per iteration (:178).
const CREDIT_ENTRANCE = Object.freeze((() => {
  const values = [];
  for (let y = 200 * 128; y > 0; y = Math.trunc(y * 12 / 13)) values.push(y);
  return values;
})());

// screenin()'s exit: MAIN.C:196 `for(y=0,v=0;y<128*200;y=y+v,v+=15)`, again
// one dis_waitb() per iteration (:198).
const CREDIT_EXIT = Object.freeze((() => {
  const values = [];
  for (let y = 0, velocity = 0; y < 200 * 128; y += velocity, velocity += 15) values.push(y);
  return values;
})());

// MAIN.C:194 `for(a=0;a<200 && !dis_exit();a++) dis_waitb();`
export const CREDIT_HOLD_FRAMES = 200;
// The single dis_waitb() at MAIN.C:168, between tw_clrscr() and the palette
// upload, so one retrace of every card is a cleared black split screen.
export const CREDIT_SETUP_FRAMES = 1;
export const CREDIT_ENTRANCE_FRAMES = CREDIT_ENTRANCE.length;
export const CREDIT_EXIT_FRAMES = CREDIT_EXIT.length;
export const CREDIT_CARD_FRAMES = CREDIT_SETUP_FRAMES
  + CREDIT_ENTRANCE_FRAMES + CREDIT_HOLD_FRAMES + CREDIT_EXIT_FRAMES;
export const CREDIT_TOTAL_FRAMES = CREDIT_CARD_FRAMES * CREDIT_TEXT.length;
export const CREDIT_CANONICAL_HANDOFF_RETRACE = CREDIT_TOTAL_FRAMES - 1;

if (CREDIT_CARD_FRAMES !== CREDIT_PACING_CARD_RETRACES
    || CREDIT_TEXT.length !== CREDIT_PACING_CARD_COUNT) {
  throw new Error('CRED source dimensions disagree with calibrated pacing data');
}
export const CREDIT_PACING_SCHEDULES = RUNTIME_CREDIT_PACING_SCHEDULES;

function creditPhase(cardFrame) {
  if (cardFrame < CREDIT_SETUP_FRAMES) return ['setup', cardFrame];
  const visualFrame = cardFrame - CREDIT_SETUP_FRAMES;
  if (visualFrame < CREDIT_ENTRANCE_FRAMES) return ['entrance', visualFrame];
  if (visualFrame < CREDIT_ENTRANCE_FRAMES + CREDIT_HOLD_FRAMES) {
    return ['hold', visualFrame - CREDIT_ENTRANCE_FRAMES];
  }
  return ['exit', visualFrame - CREDIT_ENTRANCE_FRAMES - CREDIT_HOLD_FRAMES];
}

export function creditPresentationAt(retrace, pacing = 'ideal', cardCount = CREDIT_TEXT.length) {
  if (!Number.isSafeInteger(cardCount) || cardCount < 1 || cardCount > CREDIT_TEXT.length) {
    throw new RangeError(`CREDITS cardCount must be in 1..${CREDIT_TEXT.length}`);
  }
  const profileId = pacingProfileId(pacing, 'CREDITS');
  const schedule = CREDIT_PACING_SCHEDULES[profileId];
  const tick = Number.isFinite(retrace) ? Math.max(0, Math.trunc(retrace)) : Number.MAX_SAFE_INTEGER;
  const starts = schedule.cardStarts;
  let low = 0;
  let high = cardCount;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (starts[middle] <= tick) low = middle + 1;
    else high = middle;
  }
  const cardIndex = Math.max(0, low - 1);
  const cardFrame = tick < starts[0]
    ? 0 : Math.min(CREDIT_CARD_FRAMES - 1, tick - starts[cardIndex]);
  const [phase, phaseFrame] = creditPhase(cardFrame);
  return Object.freeze({
    profileId,
    cardIndex,
    cardFrame,
    sourceFrame: cardIndex * CREDIT_CARD_FRAMES + cardFrame,
    phase,
    phaseFrame,
  });
}

// prtc(), MAIN.C:236-243. An unmapped byte has static `fonaw` width 0 but still
// contributes the two-pixel spacing added at :240.
export function atlasTextWidth(atlas, text, spacing = 2, includeTrailingSpacing = false) {
  let width = 0;
  for (const character of String(text)) width += (atlas.glyphs.get(character)?.[1] ?? 0) + spacing;
  return Math.max(0, width - (includeTrailingSpacing ? 0 : spacing));
}

// prt(), MAIN.C:215-234. An unmapped byte draws no columns and advances the
// same two pixels counted by prtc(); ENDSCRL/MAIN.C:71,77 uses the same rule.
export function drawAtlasText(screen, atlas, text, x, y, options = {}) {
  if (!atlas) return;
  const spacing = options.spacing ?? 2;
  const scaleX = options.scaleX ?? 1;
  const scaleY = options.scaleY ?? 1;
  const width = atlasTextWidth(
    atlas, text, spacing, Boolean(options.includeTrailingSpacing),
  ) * scaleX;
  let cursor;
  if (options.align === 'center') {
    cursor = options.integerCenter ? x - Math.trunc(width / 2) : x - width / 2;
  } else cursor = options.align === 'right' ? x - width : x;
  const color = options.color ?? ((value) => value);
  for (const character of String(text)) {
    const glyph = atlas.glyphs.get(character);
    const glyphWidth = glyph?.[1] ?? 0;
    if (glyph) {
      const sourceX = glyph[0];
      for (let gy = 0; gy < atlas.asset.height; gy += 1) {
        const top = Math.floor(y + gy * scaleY);
        // TWEAK.ASM:43 uses a 160-byte display pitch while tw_putpixel
        // (:104-110) steps 80 bytes, so only even source rows are scanned.
        // When two source rows map together, retain the first (even) row.
        if (gy > 0 && Math.floor(y + (gy - 1) * scaleY) === top) continue;
        const bottom = Math.max(top + 1, Math.ceil(y + (gy + 1) * scaleY));
        for (let gx = 0; gx < glyphWidth; gx += 1) {
          const value = atlas.asset.pixels[gy * atlas.asset.width + sourceX + gx];
          if (!value) continue;
          const left = Math.floor(cursor + gx * scaleX);
          const right = Math.max(left + 1, Math.ceil(cursor + (gx + 1) * scaleX));
          screen.fillRect(left, top, right - left, bottom - top, color(value) & 255);
        }
      }
    }
    cursor += (glyphWidth + spacing) * scaleX;
  }
}

export function parseCreditsFont(source) {
  if (source?.pixels && source.width && source.height) return source;
  if (source === undefined || source === null) return null;
  const text = typeof source === 'string'
    ? source
    : new TextDecoder('ascii').decode(source instanceof Uint8Array ? source : new Uint8Array(source));
  const values = text.match(/\d+/g)?.map(Number) ?? [];
  const required = 32 * 1500;
  if (values.length < required) return null;
  return Object.freeze({
    width: 1500,
    height: 32,
    pixels: Uint8Array.from(values.slice(0, required), (value) => value & 255),
    palette: null,
  });
}

// MAIN.C:273-293 memmove each picture blob's 240-entry CMAP up by 16 DAC
// colours (dest &pic[16*3+16], src &pic[16], 720 bytes -- the blob's palette
// starts at byte 16), which is what makes room for the ten grey font shades
// :294-317 then write over colours 0..9 as `7*a`. screenin() uploads the
// result from &pic[0][16] (:169).
function creditPalette(card) {
  const palette = vgaPalette(card.palette);
  for (let color = 0; color < 240; color += 1) {
    for (let component = 0; component < 3; component += 1) {
      palette[(color + 16) * 3 + component] = component6(card.palette[color * 3 + component]) * 4;
    }
  }
  for (let shade = 0; shade < 10; shade += 1) {
    palette.fill(shade * 7 * 4, shade * 3, shade * 3 + 3);
  }
  return palette;
}

// MAIN.C:174 blits the 160x100 card with the matching `+16` on every source
// index, onto the lower half of the split screen.
function drawCreditCard(screen, card, x) {
  const left = Math.trunc(x);
  for (let y = 0; y < Math.min(100, card.height); y += 1) {
    const sourceRow = y * card.width;
    const targetRow = y * screen.width;
    for (let sourceX = 0; sourceX < Math.min(160, card.width); sourceX += 1) {
      const targetX = left + sourceX;
      if (targetX >= 0 && targetX < screen.width) {
        screen.pixels[targetRow + targetX] = (card.pixels[sourceRow + sourceX] + 16) & 255;
      }
    }
  }
}

export class CreditsEffect {
  constructor(credits, fontSource = null, { pacing = 'ideal', normal486Scanout = false } = {}) {
    this.cards = Object.values(credits);
    this.font = makeGlyphAtlas(parseCreditsFont(fontSource), CREDITS_FONT_ORDER, 8);
    if (!this.font) throw new Error('CREDITS requires the released FONA.INC font atlas');
    this.pacingId = pacingProfileId(pacing, 'CREDITS');
    this.normal486Scanout = Boolean(normal486Scanout) && this.pacingId === '486dx33';
    this.timing = CREDIT_PACING_SCHEDULES[this.pacingId];
    // The palette is pure in the card; cache all 21.
    this.cardPalettes = Object.freeze(this.cards.map((card) => creditPalette(card)));
    if (this.normal486Scanout) {
      this.normalMemory = new Uint8Array(262144);
      this.normalPixels = new Uint8Array(320 * 200);
      this.normalTall = { pixels: new Uint8Array(320 * 400), width: 320, height: 400 };
      this.normalBlackPalette = new Uint8ClampedArray(PALETTE_BYTES);
      this.normalMemoryCard = -1;
      this.normalFrame = -1;
    }
  }

  prepareNormalCard(index) {
    if (this.normalMemoryCard === index) return;
    this.normalMemory.fill(0);
    const text = new IndexedFramebuffer(320, 200);
    CREDIT_TEXT[index].forEach((line, row) => {
      drawAtlasText(text, this.font, line, 160, 16 + 42 * row, {
        align: 'center', spacing: 2, includeTrailingSpacing: true, integerCenter: true,
      });
    });
    this.normalMemory.set(text.pixels);
    const card = this.cards[index];
    // tw_putpixel writes text with a 320-pixel pitch, but the active VGA
    // scan uses 640. Its card starts at source coordinate (400,400).
    for (let y = 0; y < 100; y++) for (let x = 0; x < 160; x++) {
      this.normalMemory[128400 + y * 640 + x] = card.pixels[y * card.width + x] + 16;
    }
    this.normalMemoryCard = index;
  }

  renderNormal486(processLocalMs) {
    const state = creditsNormal486StateAt(processLocalMs);
    if (this.normalFrame === state.index) return;
    this.normalPixels.fill(0);
    if (state.card >= 0) {
      this.prepareNormalCard(state.card);
      let address = state.address, reset = 0;
      for (let y = 0; y < 200; y++) {
        // tw_setsplit writes the low byte before overflow bit 8. A scan
        // can observe both splits; the traced callbacks retain each reset.
        if (reset < state.resets.length && state.resets[reset] === y) { address = 0; reset++; }
        this.normalPixels.set(this.normalMemory.subarray(address, address + 320), y * 320);
        address += state.pitch;
      }
      this.normalPalette = this.cardPalettes[state.card];
    } else this.normalPalette = this.normalBlackPalette;
    this.normalHeight = state.height;
    this.normalFrame = state.index;
  }

  presentationFrame(localTime, state = null) {
    if (!this.normal486Scanout || !Number.isFinite(state?.processLocalMs)) return null;
    this.renderNormal486(state.processLocalMs);
    return this.normalHeight === 400 ? this.normalTall : null;
  }

  renderPresentation(screen, presentation) {
    const { cardIndex, cardFrame } = presentation;
    const card = this.cards[cardIndex];
    let displacement = 0;
    let entering = false;
    let exiting = false;
    if (cardFrame < CREDIT_SETUP_FRAMES) {
      // MAIN.C:165-168: screenin() clears the split screen and waits one
      // retrace before it installs the card palette and pixels.
      screen.clear(0);
      screen.setPalette(new Uint8ClampedArray(PALETTE_BYTES));
      return;
    }
    const visualFrame = cardFrame - CREDIT_SETUP_FRAMES;
    if (visualFrame < CREDIT_ENTRANCE.length) {
      displacement = CREDIT_ENTRANCE[visualFrame];
      entering = true;
    } else if (visualFrame >= CREDIT_ENTRANCE.length + CREDIT_HOLD_FRAMES) {
      displacement = CREDIT_EXIT[visualFrame - CREDIT_ENTRANCE.length - CREDIT_HOLD_FRAMES];
      exiting = true;
    }

    screen.clear(0);
    const horizontal = Math.trunc(displacement / 80);
    drawCreditCard(screen, card, 80 + (entering ? horizontal : exiting ? -horizontal : 0));
    screen.setPalette(this.cardPalettes[cardIndex]);

    const vertical = Math.trunc(displacement / 256);
    const textOffset = entering || exiting ? vertical : 0;
    // creditPresentationAt() validates cardCount and clamps cardIndex.
    CREDIT_TEXT[cardIndex].forEach((line, index) => {
      if (!line) return;
      const y = 108 + index * 21 + textOffset;
      drawAtlasText(screen, this.font, line, 160, y, {
        align: 'center', spacing: 2, scaleY: 0.5,
        includeTrailingSpacing: true, integerCenter: true,
      });
    });
  }

  renderRetrace(screen, retrace) {
    this.renderPresentation(
      screen,
      creditPresentationAt(retrace, this.pacingId, this.cards.length),
    );
  }

  renderFinalHandoff(screen) {
    if (this.normal486Scanout) {
      this.render(screen, 0, { processLocalMs: CREDITS_NORMAL_486_PROVENANCE.lastFrameCycle / 12019 });
      return;
    }
    // CPU setup delays CRED completion on calibrated profiles; ENDSCRL inherits
    // that profile's final completed page.
    this.renderRetrace(screen, this.timing.presentationFrames - 1);
  }

  render(screen, localTime, state = null) {
    if (this.normal486Scanout && Number.isFinite(state?.processLocalMs)) {
      this.renderNormal486(state.processLocalMs);
      screen.pixels.set(this.normalPixels);
      screen.setPalette(this.normalPalette);
      return;
    }
    this.renderRetrace(screen, retraceAt(localTime));
  }
}
