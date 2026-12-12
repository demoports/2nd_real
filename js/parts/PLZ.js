// PLZPART's 400-scanline plasma and cube. presentationFrame() publishes the
// physical raster; render() retains its even-scanline 320x200 inheritance page.
// The implementation preserves copper dither/drop/fade state, 640x134 Mode-X
// cube pages, fixed-point geometry, lighting, and PLZA.ASM's affine mapper.

import { clamp, signed16, truncDiv } from '../runtime/MATH.js';
import { plzCubeFrameAt } from '../runtime/EFFECT_PACING.js';
import { getPacingProfile } from '../runtime/PACING.js';
import { plzNormal486ProcessStateAt } from '../runtime/PLZ_PROCESS.js';
import { plz486ScanoutAt, forEachPlz486Span } from '../runtime/PLZ_PACING.js';
import { plz486CubeFrameAt } from '../runtime/PLZ_CUBE_PACING.js';

const SOURCE_RATE = 70;
const SCREEN_WIDTH = 320;
const SCREEN_HEIGHT = 200;
const PLASMA_PHYSICAL_HEIGHT = 400;
const PLASMA_SOURCE_HEIGHT = 280;
const PLASMA_BASE_LINE_COMPARE = 60;
// plzline is unrolled over 84 groups (ASMYT.ASM:41), each writing one unchained
// byte per selected plane, so every source row is 336 pixels wide inside the
// 384-pixel logical line tw_opengraph2's offset 30h gives it (TWEAK.ASM:65-66,
// and PLZ.C:100's y*6 segment step = 96 bytes = 384 unchained pixels).  Only
// 320 of them are displayed -- tw_opengraph2 leaves mode 13h's horizontal
// timing alone -- and the pel pan chooses which 320.
const PLASMA_GROUPS = 84;
// pompota writes cop_scrl 4/0 to attribute register 13h through index 33h,
// which keeps the palette-address-source bit set (COPPER.ASM:77-81,128).
// Attribute mode 10h remains mode 13h's 41h: in its 256-colour column, even
// pan value 4 shifts two pixels and 0 shifts none. Pixel-panning mode is clear,
// so the shift remains active below the line compare and moves the plasma.
const PLASMA_COP_SCRL = 4;
const PLASMA_PEL_PAN_PIXELS = PLASMA_COP_SCRL >> 1;
const CUBE_WIDTH = 640;
const CUBE_HEIGHT = 134;
const CUBE_PAGE_COUNT = 3;
// tw_opengraph writes CRTC maximum-scan-line (register 9) = 2 and marks the
// mode "134 y" (PLZPART/TWEAK.ASM:30-36), so each of the 134 page rows is
// scanned out three times inside the same 400-line display the plasma uses.
// 134*3 = 402, so rows 0..132 get three scanlines each and row 133 gets the
// single remaining one.
const CUBE_PHYSICAL_HEIGHT = 400;
const CUBE_ROW_SCANLINES = 3;
// Three completed passes replace all Mode-X pages, parity slots, and live clear
// tables. Rebuild older palette history with geometry-only passes, bounding
// textured advances per render to three.
export const PLZ_CUBE_MAX_ADVANCES_PER_RENDER = CUBE_PAGE_COUNT;

// PLZPART plays over MUSIC1.S3M (Purple Motion).  Its header tempo is 130 and
// no Txx command changes it anywhere between raw orders 62 and 77, so one
// STMIK player tick lasts trunc(44100*5 / (130*2)) = 848 samples, the same
// length used by IBXM replay, while one 70 Hz retrace is 630 samples.
const AUDIO_SAMPLE_RATE = 44100;
const MUSIC_TEMPO = 130;
const MUSIC_TICK_SAMPLES = Math.trunc(AUDIO_SAMPLE_RATE * 5 / (MUSIC_TEMPO * 2));
const RETRACE_SAMPLES = AUDIO_SAMPLE_RATE / SOURCE_RATE;

// PLZ.C:46,79 compares the timetable with STMIK's free-running music ticks,
// not retraces (DIS/DISC.ASM:150-159). From dis_setmframe(0) at raw PM 62:00,
// each 64*6 step is a speed-6 pattern; the -45 lead lets do_drop's 64-retrace
// collapse finish on its downbeat (COPPER.ASM:189-213). The released EXE fires
// three entries despite PLZ.C:94's `curpal==5`: it compares against 4. Three
// cues also let the last collapse reach raw PM 68, whose rows dis_musplus reports.
const PLZ_TIMETABLE_TICKS = Object.freeze([723, 1491, 1875]);
// The busy main loop first observes `dis_getmframe() > T` on the retrace by
// which the player has entered tick T+1.  PLZ_TIMETABLE keeps this file's
// "frame > entry" convention, so it stores that retrace minus one.
const PLZ_TIMETABLE = Object.freeze(PLZ_TIMETABLE_TICKS.map((ticks) => (
  Math.ceil((ticks + 1) * MUSIC_TICK_SAMPLES / RETRACE_SAMPLES) - 1
)));
// PLZ.C:82 sets cop_drop from the main thread right after the tracker-frame
// comparison; the next copper interrupt takes it 1 -> 2, so initpparas()
// (COPPER.ASM:256-264, 270) does not reload il1..ik4 until the one reaching 65.
const PLZ_RESET_FRAMES = Object.freeze(PLZ_TIMETABLE.map((frame) => frame + 65));
// plz() breaks out of its loop on the retrace where the third cop_drop reaches
// 65, which the timetable places three ticks past raw PM 68:00.
const PLASMA_END_FRAME = PLZ_TIMETABLE[PLZ_TIMETABLE.length - 1] + 65;
// PLZ.C:119-121 blanks the plasma after one more retrace; vect() then waits for
// `dis_musplus() >= 13` (VECT.C:116). musplus reports rows only in a pattern
// following an FE separator (DIS/DISINT.ASM:242-282), here raw PM 68 at speed
// 3. Row 13 is tick 64*6*5 + 13*3 = 1959 = 1,661,232 samples, leaving 47 black
// retraces after the collapse.
const CUBE_GATE_TICKS = 64 * 6 * 5 + 13 * 3;
const CUBE_START_FRAME = Math.ceil(CUBE_GATE_TICKS * MUSIC_TICK_SAMPLES / RETRACE_SAMPLES);
// vect() leaves on the FE separator before raw PM 76, at 75:60 = frame 4636;
// its last completed page remains inherited during DOTS' setup.  The 1,999
// retraces in between are what RATA.INC is authored for: getspl() walks the
// spline at 4/256 of a control point per retrace from control point 4
// (VECT.C:137), so frame 1998 lands on control point 35 -- the last authored
// row (RATA.INC:48) -- with the cube settled head-on at kx=ky=kz=16, just
// before the REPT 100 park rows (RATA.INC:50-52) freeze it completely.
const CUBE_EXIT_FRAME = 4636;
const CUBE_LAST_FRAME = CUBE_EXIT_FRAME - CUBE_START_FRAME - 1;

export const PLZ_ASSET_PATHS = Object.freeze({
  spline: 'PLZPART/SPLINE.INC',
  rata: 'PLZPART/RATA.INC',
  tile: 'PLZPART/TILE.INC',
  tilePalette: 'PLZPART/TILEPAL.INC',
  sinit: 'PLZPART/SINIT.INC',
  releasedRata: 'PLZPART/RELEASE_RATA.INC',
  releasedSinit: 'PLZPART/RELEASE_SINIT.INC',
  psini: 'PLZPART/PSINI.INC',
  lsini4: 'PLZPART/LSINI4.INC',
  lsini16: 'PLZPART/LSINI16.INC',
  ptau: 'PLZPART/PTAU.PRE',
});

export const PLZ_SOURCE_SIGNATURE = Object.freeze({
  spline: Object.freeze({ values: 1024, fnv1a: 'ebec9def' }),
  rata: Object.freeze({ values: 1088, fnv1a: 'a4113126' }),
  tile: Object.freeze({ values: 20335, fnv1a: '39b0c6d7' }),
  tilePalette: Object.freeze({ values: 768, fnv1a: 'd5a09391' }),
  sinit: Object.freeze({ values: 2575, fnv1a: 'fe036a91' }),
  releasedRata: Object.freeze({ values: 1088, fnv1a: '1c8b6f2b' }),
  releasedSinit: Object.freeze({ values: 10240, fnv1a: 'c911e425' }),
  psini: Object.freeze({ values: 16384, fnv1a: 'f5bdf9fa' }),
  lsini4: Object.freeze({ values: 8192, fnv1a: '70fddc9b' }),
  lsini16: Object.freeze({ values: 8192, fnv1a: '5bb23317' }),
  ptau: Object.freeze({ values: 129, fnv1a: 'bee16e78' }),
});

function sourceFrame(localTime) {
  return Math.max(0, Math.floor(localTime * SOURCE_RATE + 1e-7));
}

function add32(left, right) {
  return (left + right) | 0;
}

function sub32(left, right) {
  return (left - right) | 0;
}

function mul32(left, right) {
  return Math.imul(left, right);
}

function rgb6(value) {
  return clamp(value | 0, 0, 63) << 2;
}

function setPalette6(palette, color, red, green, blue) {
  const offset = color * 3;
  palette[offset] = rgb6(red);
  palette[offset + 1] = rgb6(green);
  palette[offset + 2] = rgb6(blue);
}

function asText(value, name) {
  if (typeof value === 'string') return value;
  if (value instanceof ArrayBuffer) return new TextDecoder().decode(value);
  if (ArrayBuffer.isView(value)) {
    return new TextDecoder().decode(
      new Uint8Array(value.buffer, value.byteOffset, value.byteLength),
    );
  }
  throw new TypeError(`PLZ ${name} source must be text or bytes`);
}

function expressionTokens(source, description) {
  const compact = source.replace(/\s+/g, '');
  const tokens = compact.match(/[A-Za-z_][A-Za-z_0-9]*|[0-9A-Fa-f]+[Hh]|\d+|[()+\-*/]/g) ?? [];
  if (tokens.join('') !== compact) {
    throw new Error(`PLZ ${description}: unsupported expression ${JSON.stringify(source)}`);
  }
  return tokens;
}

function evaluateExpression(source, symbols, description) {
  const tokens = expressionTokens(source, description);
  let cursor = 0;

  function primary() {
    const token = tokens[cursor];
    if (token === '(') {
      cursor += 1;
      const value = addSubtract();
      if (tokens[cursor] !== ')') throw new Error(`PLZ ${description}: missing ')'`);
      cursor += 1;
      return value;
    }
    if (token === '+' || token === '-') {
      cursor += 1;
      const value = primary();
      return token === '-' ? -value : value;
    }
    cursor += 1;
    if (/^[0-9A-Fa-f]+[Hh]$/.test(token ?? '')) return Number.parseInt(token.slice(0, -1), 16);
    if (/^\d+$/.test(token ?? '')) return Number.parseInt(token, 10);
    if (/^[A-Za-z_]/.test(token ?? '') && symbols.has(token.toLowerCase())) {
      return symbols.get(token.toLowerCase());
    }
    throw new Error(`PLZ ${description}: unknown token ${JSON.stringify(token)}`);
  }

  function multiplyDivide() {
    let value = primary();
    while (tokens[cursor] === '*' || tokens[cursor] === '/') {
      const operator = tokens[cursor];
      cursor += 1;
      const operand = primary();
      if (operator === '*') value *= operand;
      else {
        if (!operand) throw new Error(`PLZ ${description}: division by zero`);
        value = truncDiv(value, operand);
      }
    }
    return value;
  }

  function addSubtract() {
    let value = multiplyDivide();
    while (tokens[cursor] === '+' || tokens[cursor] === '-') {
      const operator = tokens[cursor];
      cursor += 1;
      const operand = multiplyDivide();
      value = operator === '+' ? value + operand : value - operand;
    }
    return value;
  }

  if (!tokens.length) throw new Error(`PLZ ${description}: empty expression`);
  const result = addSubtract();
  if (cursor !== tokens.length || !Number.isSafeInteger(result)) {
    throw new Error(`PLZ ${description}: invalid expression ${JSON.stringify(source)}`);
  }
  return result;
}

// Parser for the generated .INC subset only: nested REPT/ENDM, assignments,
// decimal/`h` literals, unary minus, and truncating division. Handwritten ASM's
// `768d` radix suffix is unsupported.
const MAX_ASSEMBLER_OPERATIONS = 100_000;

function parseAssemblerData(value, name, expectedDirective, maximumValues) {
  const text = asText(value, name);
  const lines = text.split(/\r?\n/);
  const symbols = new Map();
  const output = [];
  let operations = 0;

  function accountOperation(lineNumber) {
    operations += 1;
    if (operations > MAX_ASSEMBLER_OPERATIONS) {
      throw new Error(`PLZ ${name}:${lineNumber}: expanded source exceeds operation budget`);
    }
  }

  function parseLines(first, last) {
    let lineIndex = first;
    while (lineIndex < last) {
      const lineNumber = lineIndex + 1;
      const source = lines[lineIndex].replace(/;.*/, '').trim();
      lineIndex += 1;
      if (!source) continue;
      accountOperation(lineNumber);

      const repeat = source.match(/^rept\s+(.+)$/i);
      if (repeat) {
        let depth = 1;
        let end = lineIndex;
        while (end < last && depth) {
          const candidate = lines[end].replace(/;.*/, '').trim();
          if (/^rept\b/i.test(candidate)) depth += 1;
          else if (/^endm\b/i.test(candidate)) depth -= 1;
          end += 1;
        }
        if (depth) throw new Error(`PLZ ${name}:${lineNumber}: unterminated REPT`);
        const count = evaluateExpression(repeat[1], symbols, `${name}:${lineNumber}`);
        if (count < 0 || count > 100000) {
          throw new Error(`PLZ ${name}:${lineNumber}: invalid REPT count ${count}`);
        }
        for (let repetition = 0; repetition < count; repetition += 1) {
          accountOperation(lineNumber);
          parseLines(lineIndex, end - 1);
        }
        lineIndex = end;
        continue;
      }
      if (/^endm\b/i.test(source)) {
        throw new Error(`PLZ ${name}:${lineNumber}: unexpected ENDM`);
      }

      const assignment = source.match(/^([A-Za-z_][A-Za-z_0-9]*)\s*=\s*(.+)$/);
      if (assignment) {
        symbols.set(
          assignment[1].toLowerCase(),
          evaluateExpression(assignment[2], symbols, `${name}:${lineNumber}`),
        );
        continue;
      }

      const data = source.match(/^(db|dw)\s+(.+)$/i);
      if (!data) throw new Error(`PLZ ${name}:${lineNumber}: unsupported directive ${source}`);
      if (data[1].toLowerCase() !== expectedDirective) {
        throw new Error(`PLZ ${name}:${lineNumber}: expected ${expectedDirective.toUpperCase()}`);
      }
      for (const expression of data[2].split(',')) {
        if (output.length >= maximumValues) {
          throw new Error(
            `PLZ ${name}:${lineNumber}: expanded data exceeds ${maximumValues} values`,
          );
        }
        output.push(evaluateExpression(expression, symbols, `${name}:${lineNumber}`));
      }
    }
  }

  parseLines(0, lines.length);
  return output;
}

function parseCByteInitializer(value, name) {
  const text = asText(value, name).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  const remainder = text.replace(/[+-]?\d+/g, '').replace(/[{},;\s]/g, '');
  if (remainder) throw new Error(`PLZ ${name}: unsupported C initializer syntax`);
  return [...text.matchAll(/[+-]?\d+/g)].map((match) => Number(match[0]));
}

function requireLength(values, expected, name) {
  if (values.length !== expected) {
    throw new Error(`PLZ ${name}: expected ${expected} values, found ${values.length}`);
  }
}

function fnv1a(values) {
  let hash = 2166136261;
  for (const value of values) {
    hash ^= value & 255;
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function wordsToBytes(words) {
  const bytes = new Uint8Array(words.length * 2);
  for (let index = 0; index < words.length; index += 1) {
    bytes[index * 2] = words[index] & 255;
    bytes[index * 2 + 1] = (words[index] >> 8) & 255;
  }
  return bytes;
}

export function decodePlzAssets(sources) {
  if (!sources || typeof sources !== 'object') {
    throw new TypeError('PlasmaEffect requires the PLZ source include assets');
  }

  const splineValues = parseAssemblerData(sources.spline, 'SPLINE.INC', 'dw', 1024);
  const rataValues = parseAssemblerData(sources.rata, 'RATA.INC', 'dw', 136 * 8);
  // TILE.INC/TILEPAL.INC are provenance only. PLZFILL.C:57-65 procedurally
  // fills INCLUDE.ASM's uninitialized kuva/dist tables.
  const tileValues = parseAssemblerData(sources.tile, 'TILE.INC', 'db', 20335);
  const tilePaletteValues = parseAssemblerData(sources.tilePalette, 'TILEPAL.INC', 'db', 768);
  const releasedRataValues = parseAssemblerData(sources.releasedRata, 'RELEASE_RATA.INC', 'dw', 1088);
  const releasedSinitValues = parseAssemblerData(sources.releasedSinit, 'RELEASE_SINIT.INC', 'dw', 10240);
  const sinitValues = parseAssemblerData(sources.sinit, 'SINIT.INC', 'db', 2575);
  const psiniValues = parseAssemblerData(sources.psini, 'PSINI.INC', 'db', 16384);
  const lsini4Values = parseAssemblerData(sources.lsini4, 'LSINI4.INC', 'dw', 8192);
  const lsini16Values = parseAssemblerData(sources.lsini16, 'LSINI16.INC', 'dw', 8192);
  const ptauValues = parseCByteInitializer(sources.ptau, 'PTAU.PRE');

  requireLength(splineValues, 1024, 'SPLINE.INC');
  requireLength(rataValues, 136 * 8, 'RATA.INC (expanded REPT)');
  requireLength(tileValues, 20335, 'TILE.INC');
  requireLength(tilePaletteValues, 768, 'TILEPAL.INC');
  requireLength(releasedRataValues, 1088, 'RELEASE_RATA.INC');
  requireLength(releasedSinitValues, 10240, 'RELEASE_SINIT.INC');
  requireLength(sinitValues, 2575, 'SINIT.INC');
  requireLength(psiniValues, 16384, 'PSINI.INC');
  requireLength(lsini4Values, 8192, 'LSINI4.INC');
  requireLength(lsini16Values, 8192, 'LSINI16.INC');
  requireLength(ptauValues, 129, 'PTAU.PRE');

  for (const [name, values] of [
    ['TILE.INC', tileValues], ['TILEPAL.INC', tilePaletteValues], ['SINIT.INC', sinitValues],
    ['PSINI.INC', psiniValues], ['PTAU.PRE', ptauValues],
  ]) {
    if (values.some((entry) => entry < 0 || entry > 255)) {
      throw new Error(`PLZ ${name}: byte value outside 0..255`);
    }
  }
  if (tilePaletteValues.some((entry) => entry > 63)) {
    throw new Error('PLZ TILEPAL.INC: VGA component outside 0..63');
  }
  if (ptauValues.some((entry) => entry > 63)) {
    throw new Error('PLZ PTAU.PRE: VGA component outside 0..63');
  }

  const spline = Int16Array.from(splineValues, signed16);
  const releasedRata = Int16Array.from(releasedRataValues, signed16);
  const releasedSinit = Int16Array.from(releasedSinitValues, signed16);
  const rata = Int16Array.from(rataValues, signed16);
  const tile = Uint8Array.from(tileValues);
  const tilePalette = Uint8Array.from(tilePaletteValues);
  const sinitBytes = Uint8Array.from(sinitValues);
  // SINIT.INC holds an odd 2,575 bytes, but VECT.C only ever reads sinit[] and
  // kosinit[] = sinit + 512 bytes = +256 words, so the highest word index the
  // part can reach is 1023 + 256 = 1279.  1,280 words consume 2,560 bytes; the
  // 15 trailing bytes are unreachable padding, not an off-by-one.
  const sinit = new Int16Array(1280);
  for (let index = 0; index < sinit.length; index += 1) {
    sinit[index] = signed16(sinitBytes[index * 2] | (sinitBytes[index * 2 + 1] << 8));
  }
  const psini = Uint8Array.from(psiniValues);
  const lsini4 = Int16Array.from(lsini4Values, signed16);
  const lsini16 = Int16Array.from(lsini16Values, signed16);
  const ptau = Uint8Array.from(ptauValues);

  const provenance = Object.freeze({
    spline: Object.freeze({ values: spline.length, fnv1a: fnv1a(wordsToBytes(spline)) }),
    releasedRata: Object.freeze({ values: releasedRata.length, fnv1a: fnv1a(wordsToBytes(releasedRata)) }),
    releasedSinit: Object.freeze({ values: releasedSinit.length, fnv1a: fnv1a(wordsToBytes(releasedSinit)) }),
    rata: Object.freeze({ values: rata.length, fnv1a: fnv1a(wordsToBytes(rata)) }),
    tile: Object.freeze({ values: tile.length, fnv1a: fnv1a(tile) }),
    tilePalette: Object.freeze({ values: tilePalette.length, fnv1a: fnv1a(tilePalette) }),
    sinit: Object.freeze({ values: sinitBytes.length, fnv1a: fnv1a(sinitBytes) }),
    psini: Object.freeze({ values: psini.length, fnv1a: fnv1a(psini) }),
    lsini4: Object.freeze({ values: lsini4.length, fnv1a: fnv1a(wordsToBytes(lsini4)) }),
    lsini16: Object.freeze({ values: lsini16.length, fnv1a: fnv1a(wordsToBytes(lsini16)) }),
    ptau: Object.freeze({ values: ptau.length, fnv1a: fnv1a(ptau) }),
  });
  for (const name of Object.keys(PLZ_SOURCE_SIGNATURE)) {
    if (provenance[name].values !== PLZ_SOURCE_SIGNATURE[name].values
      || provenance[name].fnv1a !== PLZ_SOURCE_SIGNATURE[name].fnv1a) {
      throw new Error(`PLZ ${PLZ_ASSET_PATHS[name]} does not match the shipped source data`);
    }
  }

  return Object.freeze({
    spline,
    rata,
    tile,
    tilePalette,
    sinit,
    releasedRata,
    releasedSinit,
    psini,
    lsini4,
    lsini16,
    ptau,
    provenance,
  });
}

// PLZ.C:55-60's inittable[], reloaded into il1..ik4 after every cue (PLZ.C:
// 85-92).  Only rows 0..3 are reachable: row 0 is PLZ.C:52-53's initial state
// and the three cues advance ttptr to 3.
const PLZ_INITIAL = Object.freeze([
  [1000, 2000, 3000, 4000, 3500, 2300, 3900, 3670],
  [1000, 2000, 4000, 4000, 1500, 2300, 3900, 1670],
  [3500, 1000, 3000, 1000, 3500, 3300, 2900, 2670],
  [1000, 2000, 3000, 4000, 3500, 2300, 3900, 3670],
  [1000, 2000, 3000, 4000, 3500, 2300, 3900, 3670],
]);

// moveplz steps the eight parameters by a fixed amount every retrace and masks
// each to 12 bits (COPPER.ASM:145-173); initpparas reloads them from inittable
// at every cop_drop=65.  Accumulating age*step and masking once in plasmaValue
// is the same value modulo 4096.
function plasmaParameters(frame) {
  let reset = 0;
  while (reset < PLZ_RESET_FRAMES.length && frame >= PLZ_RESET_FRAMES[reset]) reset += 1;
  const start = reset ? PLZ_RESET_FRAMES[reset - 1] : 0;
  const age = frame - start;
  const initial = PLZ_INITIAL[reset];
  return {
    l: [initial[0] - age, initial[1] - age * 2, initial[2] + age * 2, initial[3] + age * 3],
    k: [initial[4] - age * 3, initial[5] - age * 2, initial[6] + age, initial[7] + age * 2],
  };
}

// One plasma pixel group: two psini[] lookups, each bent by an lsini table, all
// four indices wrapped to their table size.  setplzparas patches these four
// displacements straight into plzline's unrolled code (ASMYT.ASM:26-95).
function plasmaValue(tables, y, column, parameters) {
  const c1 = parameters[0] & 4095;
  const c2 = parameters[1] & 4095;
  const c3 = parameters[2] & 4095;
  const c4 = parameters[3] & 4095;
  const bend1 = tables.lsini16[(c2 + 320 - column * 4 + y) & 8191];
  const bend2 = tables.lsini4[(c4 + column * 16 + y) & 8191];
  return (tables.psini[(c1 + column * 8 + bend1) & 16383]
    + tables.psini[(c3 + 320 - column * 4 + bend2 + y * 2) & 16383]) & 255;
}

// init_plz's five fade targets, in PLZ.C's own declaration order (PLZ.C:
// 182-213; note pals[3] "RB-white" is written before pals[2] "white").
function makePlasmaPalettes(ptauTable) {
  // PTAU.PRE only initialises ptau[0..128] of C's `char ptau[256]`
  // (PLZ.C:41-42), so the rest of the array reads as zero.
  const ptau = (index) => ptauTable[index] ?? 0;
  const palettes = Array.from({ length: 5 }, () => new Uint8ClampedArray(768));
  for (let color = 1; color < 64; color += 1) setPalette6(palettes[0], color, ptau(color), 0, 0);
  for (let color = 0; color < 64; color += 1) {
    setPalette6(palettes[0], 64 + color, ptau(63 - color), 0, 0);
    setPalette6(palettes[0], 128 + color, 0, 0, ptau(color));
    setPalette6(palettes[0], 192 + color, ptau(color), 0, ptau(63 - color));

    setPalette6(palettes[1], color, ptau(color), 0, 0);
    setPalette6(palettes[1], 64 + color, ptau(63 - color), 0, ptau(color));
    setPalette6(palettes[1], 128 + color, 0, ptau(color), ptau(63 - color));
    setPalette6(palettes[1], 192 + color, ptau(color), ptau(63), ptau(color));

    const grayA = truncDiv(ptau(color), 2);
    const grayB = truncDiv(ptau(63 - color), 2);
    setPalette6(palettes[2], color, 0, 0, 0);
    setPalette6(palettes[2], 64 + color, grayA, grayA, grayA);
    setPalette6(palettes[2], 128 + color, grayB, grayB, grayB);
    setPalette6(palettes[2], 192 + color, 0, 0, 0);

    setPalette6(palettes[3], color, ptau(color), 0, 0);
    setPalette6(palettes[3], 64 + color, ptau(63), ptau(color), ptau(color));
    setPalette6(palettes[3], 128 + color, ptau(63 - color), ptau(63 - color), ptau(63));
    setPalette6(palettes[3], 192 + color, 0, 0, ptau(63));
  }
  for (let color = 1; color < 75; color += 1) {
    const value = ptau(63 - truncDiv(color * 64, 75));
    setPalette6(palettes[4], color, value, value, value);
  }
  for (let color = 181; color < 256; color += 1) {
    const value = ptau(truncDiv((color - 181) * 64, 75));
    setPalette6(
      palettes[4], color,
      truncDiv(value * 8, 10), truncDiv(value * 9, 10), value,
    );
  }
  return palettes;
}

// The VGA DAC keeps only the low six bits of each byte written to port 3C9h,
// so an 8-bit RAM palette reaches the screen as (value & 63) << 2.
function expandDacPalette(source) {
  const palette = new Uint8ClampedArray(768);
  for (let component = 0; component < palette.length; component += 1) {
    palette[component] = (source[component] & 63) << 2;
  }
  return palette;
}

// PLZ.C:216-217 rewrites the finished palettes as signed 8.8 per-interrupt
// deltas: pals[0] as (v-63)*2, so it walks 128 steps from init_plz's white DAC,
// and every later palette as v*8, so it reaches black in 32.
function paletteDelta(palettes, paletteIndex, component) {
  const target = palettes[paletteIndex][component] >> 2;
  return paletteIndex === 0 ? (target - 63) * 2 : target * 8;
}

// do_drop's fade step (COPPER.ASM:236-255): `add [di+ccc+768], al` then
// `adc [di+ccc], ah`, so fadepal's second 768 bytes are the fractional half and
// the carry out of them is what advances the integer half.
function accumulateFadePalette(integer, fraction, palettes, paletteIndex) {
  for (let component = 0; component < integer.length; component += 1) {
    const word = paletteDelta(palettes, paletteIndex, component) & 0xffff;
    const sum = fraction[component] + (word & 255);
    fraction[component] = sum & 255;
    integer[component] = (
      integer[component] + (word >>> 8) + (sum > 255 ? 1 : 0)
    ) & 255;
  }
}

function makePlasmaPaletteFrames(palettes) {
  // fadepal is 768*2 bytes of a zero-filled gap in COPPER.ASM's linked code
  // segment (COPPER.ASM:183-184).  PLZ.C:81 clears only the 768 integer bytes
  // at a cue, so the fractional half survives and carries into every later
  // fade -- which is why the second collapse is not a repeat of the first.
  const integer = new Uint8Array(768);
  const fraction = new Uint8Array(768);
  const hardware = new Uint8Array(768);
  hardware.fill(63);

  const frames = [expandDacPalette(hardware)];
  let doPalette = false;
  let copDrop = 128;
  let paletteIndex = 0;
  let cueIndex = 0;

  // Include the first post-plasma wait: the pending zero palette selected by
  // the final cop_drop=65 interrupt is uploaded on the following interrupt.
  for (let frame = 1; frame <= PLASMA_END_FRAME + 1; frame += 1) {
    // copper2 uploads a pending palette before moveplz() and do_drop().
    if (doPalette) {
      hardware.set(integer);
      doPalette = false;
    }

    // do_drop (COPPER.ASM:189-267).  cop_drop 1..64 programs line compare from
    // dtau; 65..96 and 128..255 queue a DAC upload, and all but 65 accumulate a
    // fade step first -- 65 instead blanks the display and calls initpparas.
    // 97..127 and 256 switch do_drop off.
    if (copDrop) {
      copDrop = (copDrop + 1) & 0xffff;
      if (copDrop > 64) {
        if (copDrop >= 256) {
          copDrop = 0;
        } else if (copDrop >= 128 || copDrop <= 96) {
          doPalette = true;
          if (copDrop !== 65) accumulateFadePalette(integer, fraction, palettes, paletteIndex);
        } else {
          copDrop = 0;
        }
      }
    }

    // The busy main loop observes the just-completed music frame and changes
    // these variables after this interrupt. Hardware DAC state is unchanged.
    if (cueIndex < PLZ_TIMETABLE.length && frame > PLZ_TIMETABLE[cueIndex]) {
      integer.fill(0);
      copDrop = 1;
      paletteIndex = cueIndex + 1;
      cueIndex += 1;
    }

    // PLZ.C:94 exits as soon as the last cue's cop_drop reaches 65 and PLZ.C:119
    // cancels do_drop, but the zero-palette upload stays pending for one IRQ.
    if (cueIndex === PLZ_TIMETABLE.length && copDrop === 65) copDrop = 0;
    frames[frame] = expandDacPalette(hardware);
  }
  return frames;
}

// The modelled DAC program ends one interrupt after plz() breaks out, but the
// part stays on screen for the whole 47-retrace musplus wait, so the last 45 of
// those retraces fall past the table.  Clamping holds its final entry, which is
// the all-zero palette the pending upload left in the DAC: the tail is
// deliberately black-held, not extrapolated.
function plasmaPaletteAt(paletteFrames, frame) {
  const index = clamp(Math.trunc(frame), 0, paletteFrames.length - 1);
  return paletteFrames[index];
}

// do_drop indexes dtau[cop_drop] for the first 64 interrupts after a cue
// (COPPER.ASM:189-213); dtau is REPT-generated as ccc*ccc/4*43/128+60
// (COPPER.ASM:175-181), which is 60 for both ccc=0 and ccc=1.
function dtau(count) {
  return truncDiv(truncDiv(count * count, 4) * 43, 128) + PLASMA_BASE_LINE_COMPARE;
}

// copper1 uploads cop_scrl just before retrace; copper2 then calls pompota
// in retrace (DIS/DISINT.ASM:284-287, COPPER.ASM:47-65,68-128). pompota's
// CRTC writes take effect for this display, but its new cop_scrl waits for
// the next copper1 call. Thus odd displays use line compare 61/pan 2 and
// even displays line compare 60/pan 0. do_drop runs afterward and replaces
// the line compare while active, but never the alternating pan.
function makePlasmaRasterStates() {
  const lineCompares = new Int16Array(PLASMA_END_FRAME + 2);
  const pans = new Uint8Array(PLASMA_END_FRAME + 2);
  // Frame 0 is the display before the first copper2 interrupt: init_plz's
  // set_plzstart(60) (PLZ.C:177) with cop_scrl still at its `dw 0` initialiser
  // (COPPER.ASM:18), so pompi has not flipped anything yet.
  lineCompares[0] = PLASMA_BASE_LINE_COMPARE;
  pans[0] = 0;
  let copDrop = 128;
  let cueIndex = 0;
  let pendingPan = 0;
  for (let frame = 1; frame < lineCompares.length; frame += 1) {
    const pan = pendingPan;
    // pompota: pompi equals the number of interrupts that have run.
    const odd = (frame & 1) === 1;
    let lineCompare = PLASMA_BASE_LINE_COMPARE + (odd ? 1 : 0);
    pendingPan = odd ? 0 : PLASMA_PEL_PAN_PIXELS;
    if (copDrop) {
      copDrop = (copDrop + 1) & 0xffff;
      if (copDrop <= 64) {
        lineCompare = dtau(copDrop);
      } else if (copDrop >= 256) {
        copDrop = 0;
      } else if (copDrop >= 128 || copDrop <= 96) {
        // @@lll: cop_drop 65 blanks the 400-line display, every other interrupt
        // in the fade windows forces line compare back to 60.
        lineCompare = copDrop === 65 ? PLASMA_PHYSICAL_HEIGHT : PLASMA_BASE_LINE_COMPARE;
      } else {
        copDrop = 0;
      }
    }
    lineCompares[frame] = lineCompare;
    pans[frame] = pan;
    // The busy main loop arms the next drop after this interrupt (PLZ.C:80-83).
    if (cueIndex < PLZ_TIMETABLE.length && frame > PLZ_TIMETABLE[cueIndex]) {
      copDrop = 1;
      cueIndex += 1;
    }
    if (cueIndex === PLZ_TIMETABLE.length && copDrop === 65) copDrop = 0;
  }
  return Object.freeze({ lineCompares, pans });
}

const PLASMA_RASTER_STATES = makePlasmaRasterStates();

function plasmaRasterStateAt(frame, states = PLASMA_RASTER_STATES) {
  const index = clamp(Math.trunc(frame), 0, states.lineCompares.length - 1);
  return {
    lineCompare: states.lineCompares[index],
    pan: states.pans[index],
  };
}

// VECT.C:72-93's `object`: eight points and six quads, each quad carrying the
// palette bank ("color") its shade is written into.
const CUBE_VERTICES = Object.freeze([
  [125, 125, 125], [125, -125, 125], [-125, -125, 125], [-125, 125, 125],
  [125, 125, -125], [125, -125, -125], [-125, -125, -125], [-125, 125, -125],
]);

const CUBE_FACES = Object.freeze([
  Object.freeze({ vertices: [1, 2, 3, 0], color: 0 }),
  Object.freeze({ vertices: [7, 6, 5, 4], color: 0 }),
  Object.freeze({ vertices: [0, 4, 5, 1], color: 1 }),
  Object.freeze({ vertices: [1, 5, 6, 2], color: 2 }),
  Object.freeze({ vertices: [2, 6, 7, 3], color: 1 }),
  Object.freeze({ vertices: [3, 7, 4, 0], color: 2 }),
]);

// do_poly's txt[4] (PLZFILL.C:88): the one sub-rectangle of the 256x64 texture
// every cube face is mapped from.  Its bounds are what keep the mapper's table
// reads inside kuva1/dist1 -- see assertTextureEdge().
const TEXTURE_CORNERS = Object.freeze([
  [64, 4], [190, 4], [190, 60], [64, 60],
]);
const TEXTURE_WINDOW = Object.freeze({
  minX: Math.min(...TEXTURE_CORNERS.map((corner) => corner[0])),
  maxX: Math.max(...TEXTURE_CORNERS.map((corner) => corner[0])),
  minY: Math.min(...TEXTURE_CORNERS.map((corner) => corner[1])),
  maxY: Math.max(...TEXTURE_CORNERS.map((corner) => corner[1])),
});

// initvect()'s procedurally built cube material (PLZFILL.C:28-67).  kuva1/2/3
// and dist1 are the `dup(?)` reservations in INCLUDE.ASM; nothing links
// TILE.INC into PLZPART, so these tables are the only texture data the part has.
function makeCubeMaterial() {
  // sini[] runs to 1,524 entries (PLZFILL.C:28-32) though nothing reads past
  // 1,016; the trailing entries are the source's own slack.
  const localSine = new Int16Array(1524);
  for (let index = 0; index < localSine.length; index += 1) {
    localSine[index] = Math.trunc(Math.sin(index / 1024 * Math.PI * 4) * 127);
  }

  // pal[], six 32-entry banks, one per face colour (PLZFILL.C:40-54).
  const basePalette = new Uint8Array(768);
  for (let color = 1; color < 32; color += 1) {
    const offset = color * 3;
    basePalette[offset + 2] = color * 2;
  }
  for (let color = 0; color < 32; color += 1) {
    let offset = (32 + color) * 3;
    basePalette[offset] = color * 2;
    basePalette[offset + 1] = color * 2;
    basePalette[offset + 2] = 63;

    offset = (64 + color) * 3;
    basePalette[offset] = color * 2;

    offset = (96 + color) * 3;
    basePalette[offset] = 63;
    basePalette[offset + 1] = color * 2;

    offset = (128 + color) * 3;
    basePalette[offset] = color;
    basePalette[offset + 2] = truncDiv(color * 2, 3);

    offset = (160 + color) * 3;
    basePalette[offset] = 31 - color;
    basePalette[offset + 1] = color * 2;
    basePalette[offset + 2] = 21;
  }

  // PLZFILL.C:57-62.  The C declares kuva1[128][256] but fills and allocates
  // only 64 rows (INCLUDE.ASM:5-9 reserves 16,384 bytes), so 64x256 it is.
  const textures = Array.from({ length: 3 }, () => new Uint8Array(64 * 256));
  for (let y = 0; y < 64; y += 1) {
    for (let x = 0; x < 256; x += 1) {
      const wave = truncDiv(localSine[(y * 4 + localSine[x * 2]) & 511], 4) + 32;
      const offset = y * 256 + x;
      textures[0][offset] = wave;
      textures[1][offset] = wave + 64;
      textures[2][offset] = wave + 128;
    }
  }

  // PLZFILL.C:64-65, a per-row constant over 128 rows (INCLUDE.ASM:12-15).
  const distortion = new Uint8Array(128 * 256);
  for (let y = 0; y < 128; y += 1) {
    const value = truncDiv(localSine[y * 8], 3) & 255;
    distortion.fill(value, y * 256, (y + 1) * 256);
  }
  return Object.freeze({ basePalette, textures: Object.freeze(textures), distortion });
}

const CUBE_MATERIAL = makeCubeMaterial();

export const PLZ_CUBE_MATERIAL_SIGNATURE = Object.freeze({
  palette: fnv1a(CUBE_MATERIAL.basePalette),
  texture0: fnv1a(CUBE_MATERIAL.textures[0]),
  texture1: fnv1a(CUBE_MATERIAL.textures[1]),
  texture2: fnv1a(CUBE_MATERIAL.textures[2]),
  distortion: fnv1a(CUBE_MATERIAL.distortion),
});

// getspl(4*256 + frames*4) (VECT.C:137): each of RATA.INC's eight channels is
// weighted against four control points by SPLINE.INC's four 256-entry
// coefficient tables, accumulated in signed 32 bits and returned as the top 17
// bits, which `shld cx,bx,1` makes a >>15 (SPLINE.ASM:35-72).
export function plzSplineStateAt(decoded, frame) {
  const position = 4 * 256 + frame * 4;
  const point = position >> 8;
  const fraction = position & 255;
  if (point < 0 || point + 3 >= decoded.releasedRata.length / 8) {
    throw new RangeError(`PLZ spline frame ${frame} is outside RATA.INC`);
  }

  const output = new Int16Array(8);
  for (let channel = 0; channel < 8; channel += 1) {
    let sum = 0;
    sum = add32(sum, mul32(decoded.releasedRata[(point + 3) * 8 + channel], decoded.spline[fraction]));
    sum = add32(sum, mul32(decoded.releasedRata[(point + 2) * 8 + channel], decoded.spline[256 + fraction]));
    sum = add32(sum, mul32(decoded.releasedRata[(point + 1) * 8 + channel], decoded.spline[512 + fraction]));
    sum = add32(sum, mul32(decoded.releasedRata[point * 8 + channel], decoded.spline[768 + fraction]));
    output[channel] = signed16(sum >> 15);
  }

  return Object.freeze({
    tx: output[0], ty: output[1], dis: output[2],
    kx: output[3], ky: output[4], kz: output[5],
    lsKx: output[6], lsKy: output[7],
  });
}

// The released count_const (image 12D40) retains 15 fractional bits and
// uses an 8192-step sine table. VECT.C's 1024-step/8-bit matrix is stale.
// Its composed terms still round with +16384 before the inner >>15.
function matrixConstants(sine, state) {
  const kx = state.kx & 8191;
  const ky = state.ky & 8191;
  const kz = state.kz & 8191;
  const sx = sine[kx];
  const sy = sine[ky];
  const sz = sine[kz];
  const cx = sine[kx + 2048];
  const cy = sine[ky + 2048];
  const cz = sine[kz + 2048];
  const roundedSxCz = add32(mul32(sx, cz), 16384) >> 15;
  const roundedSxSy = add32(mul32(sx, sy), 16384) >> 15;
  const roundedCxCz = add32(mul32(cx, cz), 16384) >> 15;
  const roundedCxSy = add32(mul32(cx, sy), 16384) >> 15;
  return Object.freeze({
    cxx: signed16(mul32(cy, cz) >> 15),
    cxy: signed16(mul32(cy, sz) >> 15),
    cxz: signed16(-sy),
    cyx: signed16(sub32(mul32(roundedSxCz, sy), mul32(cx, sz)) >> 15),
    cyy: signed16(add32(mul32(roundedSxSy, sz), mul32(cx, cz)) >> 15),
    cyz: signed16(mul32(cy, sx) >> 15),
    czx: signed16(add32(mul32(roundedCxCz, sy), mul32(sx, sz)) >> 15),
    czy: signed16(sub32(mul32(roundedCxSy, sz), mul32(sx, cz)) >> 15),
    czz: signed16(mul32(cy, cx) >> 15),
  });
}

// Released rotate (image 1307A) retains four subpixel bits through projection.
// Only the world coordinates used by face culling/lighting are shifted >>4.
function rotateAndProject(decoded, state) {
  const matrix = matrixConstants(decoded.releasedSinit, state);
  return CUBE_VERTICES.map(([x, y, z]) => {
    const transform = (a, b, c, translation) => signed16((add32(
      add32(mul32(x, a), mul32(y, b)), mul32(z, c),
    ) >> 11) + (translation << 4));
    const xx = transform(matrix.cxx, matrix.cxy, matrix.cxz, state.tx);
    const yy = transform(matrix.cyx, matrix.cyy, matrix.cyz, state.ty);
    const zz = transform(matrix.czx, matrix.czy, matrix.czz, state.dis);
    if (!zz) throw new Error('PLZ released spline projected a vertex at z=0');
    return Object.freeze({
      x: xx >> 4, y: yy >> 4, z: zz >> 4,
      screenX: signed16(truncDiv(xx * 256, zz) + 320),
      screenY: signed16(truncDiv(yy * 142, zz) + 66),
    });
  });
}

// sort_faces' normal and view dot product (VECT.C:203-232).  Despite the name
// it does not sort: it culls `s>0` and appends the survivors in face order,
// which is what makes lls[] positional -- see CubeRenderer.reset().
function crossAndView(vertices, face) {
  const origin = vertices[face.vertices[0]];
  const pointA = vertices[face.vertices[1]];
  const pointB = vertices[face.vertices[2]];
  const ax = pointA.x - origin.x;
  const ay = pointA.y - origin.y;
  const az = pointA.z - origin.z;
  const bx = pointB.x - origin.x;
  const by = pointB.y - origin.y;
  const bz = pointB.z - origin.z;
  const nx = sub32(mul32(ay, bz), mul32(az, by));
  const ny = sub32(mul32(az, bx), mul32(ax, bz));
  const nz = sub32(mul32(ax, by), mul32(ay, bx));
  const view = add32(
    add32(mul32(-origin.x, nx), mul32(-origin.y, ny)),
    mul32(-origin.z, nz),
  );
  return { nx, ny, nz, view };
}

export function plzCubeGeometryAt(decoded, frame) {
  const state = plzSplineStateAt(decoded, frame);
  const vertices = rotateAndProject(decoded, state);
  const lsKx = state.lsKx & 8191;
  const lsKy = state.lsKy & 8191;
  const lightY = decoded.releasedSinit[lsKx + 2048] >> 8;
  const lightX = mul32(decoded.releasedSinit[lsKx] >> 8, decoded.releasedSinit[lsKy] >> 8) >> 7;
  const lightZ = mul32(decoded.releasedSinit[lsKx] >> 8, decoded.releasedSinit[lsKy + 2048] >> 8) >> 7;
  const faces = [];
  for (let index = 0; index < CUBE_FACES.length; index += 1) {
    const face = CUBE_FACES[index];
    const normal = crossAndView(vertices, face);
    if (normal.view > 0) continue;
    const lighting = add32(
      add32(mul32(lightX, normal.nx), mul32(lightY, normal.ny)),
      mul32(lightZ, normal.nz),
    );
    faces.push(Object.freeze({
      index,
      color: face.color,
      // VECT.C:234, the light dot product scaled into one 32-entry bank.
      shade: signed16(truncDiv(lighting, 250000) + 32),
      points: Object.freeze(face.vertices.map((vertex) => Object.freeze([
        vertices[vertex].screenX, vertices[vertex].screenY,
      ]))),
    }));
  }
  return Object.freeze({ state, vertices: Object.freeze(vertices), faces: Object.freeze(faces) });
}

// do_poly's two fixed-point idioms: `((long)v<<16)+0x8000L` and
// `65536L*delta/lines`, which Turbo C truncates toward zero (PLZFILL.C:101-117).
function fixedAt(value) {
  return (value * 65536 + 0x8000) | 0;
}

function fixedStep(delta, lines) {
  return truncDiv(delta * 65536, lines) | 0;
}

function highWord(value) {
  return (value >>> 16) & 0xffff;
}

// PLZA.ASM:152-166 forms BX from txy/txx high bytes, adds dist1, and wraps the
// kuva offset to 16 bits. assertTextureEdge() proves both reads in range; no
// fallback may hide a malformed coordinate.
function sampleTexturePacked(texture, distortion, phase, packed) {
  const distorted = distortion[phase * 256 + packed];
  return texture[(packed + distorted) & 0xffff];
}

function sampleTexture(texture, distortion, phase, textureX, textureY) {
  const x = highWord(textureX) & 255;
  const y = highWord(textureY) & 255;
  return sampleTexturePacked(texture, distortion, phase, (y << 8) | x);
}

// `rol r32,16` -- the halves swap, so a step's fraction lands in the high word
// and its integer part in the low word (PLZA.ASM:117, :119).
function rol32by16(value) {
  return (((value >>> 0) << 16) | ((value >>> 0) >>> 16)) >>> 0;
}

// PLZFILL.C:88 constrains interpolated texture coordinates to x 64..190,
// y 4..60. This bounds kuva1 to 15,805/16,384 and dist1 to 31,678/32,768;
// validate once per scanline and reject non-texture edge coordinates.
function assertTextureEdge(edge, y) {
  const x = highWord(edge.textureX);
  const v = highWord(edge.textureY);
  if (x < TEXTURE_WINDOW.minX || x > TEXTURE_WINDOW.maxX
    || v < TEXTURE_WINDOW.minY || v > TEXTURE_WINDOW.maxY) {
    throw new RangeError(
      `PLZ texture coordinate ${x},${v} at page row ${y} is outside PLZFILL.C:88's window`,
    );
  }
}

// One unchained byte under map mask 0Fh, i.e. the four pixels 4c..4c+3.  There
// is no clipping here on purpose: PLZA.ASM:79-93 never tests x, and every
// caller has already applied do_block's y clip (PLZA.ASM:73-77).
function writeFullGroup(page, y, byteX, color) {
  const offset = y * CUBE_WIDTH + byteX * 4;
  page.fill(color, offset, offset + 4);
}

// A partial group, written through a plane mask.  `right < left` is the one
// real clip in the mapper and it does fire: @@singlebyte ANDs start_mask[xx2&3]
// with end_mask[xx1&3] (PLZA.ASM:220-235), which can select no planes at all.
// x is never clipped -- nothing in PLZFILL.C or PLZA.ASM clips it, and the
// callers already clip y -- so a span leaving the page row means the caller is
// broken.  Refuse it: clamping would hide it, and dropping the clamp silently
// would bleed the fill into the neighbouring row.
function writeMaskedSpan(page, y, left, right, color) {
  if (y < 0 || y >= CUBE_HEIGHT || right < left) return;
  if (left < 0 || right >= CUBE_WIDTH) {
    throw new RangeError(`PLZ masked span ${left}..${right} leaves the ${CUBE_WIDTH}px page row`);
  }
  page.fill(color, y * CUBE_WIDTH + left, y * CUBE_WIDTH + right + 1);
}

// One page row of one face.  The two edges are do_poly's xx2/txx2/txy2 (left)
// and xx1/txx1/txy1 (right): `.x` is the screen coordinate the span is cut
// from, `.textureX`/`.textureY` are the txx/txy pair carried alongside it for
// the mapper (PLZFILL.C:104-117).  Sampling the mapper from `.x` instead --
// and from a `.y` that does not exist, which reads as texture row 0 -- makes
// every face a function of screen x alone, which still renders.
function drawScanline(page, y, leftEdge, rightEdge, texture, distortion, phase) {
  const left = highWord(leftEdge.x);
  const right = highWord(rightEdge.x);
  const leftByte = left >>> 2;
  const rightByte = right >>> 2;
  const difference = rightByte - leftByte;
  if (difference < 0) return;                     // PLZA.ASM:91-92
  assertTextureEdge(leftEdge, y);
  assertTextureEdge(rightEdge, y);

  // @@singlebyte (PLZA.ASM:220-235): one group, masked by start_mask[xx2&3]
  // ANDed with end_mask[xx1&3], carrying the LEFT edge's texel.
  if (difference === 0) {
    const color = sampleTexture(
      texture, distortion, phase, leftEdge.textureX, leftEdge.textureY,
    );
    writeMaskedSpan(page, y, left, right, color);
    return;
  }

  // The interior full groups, map mask 0Fh (PLZA.ASM:98-100).  The unrolled
  // plz_y<N> chain walks inward from the right edge, stepping the texture by
  // (edge2 - edge1)/interior per group (PLZA.ASM:105-116, 149-166).
  const interior = difference - 1;
  if (interior > 0) {
    const addX = truncDiv(sub32(leftEdge.textureX, rightEdge.textureX), interior) | 0;
    const addY = truncDiv(sub32(leftEdge.textureY, rightEdge.textureY), interior) | 0;
    // PLZA.ASM:102-124 packs [ylo:16][ty:8][tx:8] in EBX. :110 overwrites ECX's
    // X fraction with addy, so X starts from addy and `adc ebx,edx` can carry
    // from ty into ylo. The shipped object consequently shifts about 22% of
    // cube pixels by one texel step.
    let ebx = (((rightEdge.textureY & 0xffff) << 16)
      | (((rightEdge.textureY >>> 16) & 0xff) << 8)
      | ((rightEdge.textureX >>> 16) & 0xff)) >>> 0;
    let ecx = addY >>> 0;                     // :110's clobber
    let eax = rol32by16(addX);
    const rolled = rol32by16(addY);
    let stepHigh = rolled & 0xff;             // mov dh,dl
    const stepLow = eax & 0xff;               // mov dl,al
    // :121-123 pre-pays the tx -> ty byte carry a negative X step will produce.
    if (stepLow & 0x80) stepHigh = (stepHigh - 1) & 0xff;
    const edx = ((rolled & 0xffff0000) | (stepHigh << 8) | stepLow) >>> 0;
    for (let index = 0; index < interior; index += 1) {
      const packed = ebx & 0xffff;
      const color = sampleTexturePacked(texture, distortion, phase, packed);
      writeFullGroup(page, y, rightByte - 1 - index, color);
      const nextX = ecx + eax;                // add ecx,eax
      ecx = nextX >>> 0;
      // The unrolled mapper holds the x step AND output pair in EAX. Each
      // MOV AH/AL,texel changes the low word used by the next ADD ECX,EAX.
      // The odd leading group writes AL; each pair then writes AH followed
      // by AL (released image F720..F75E, PLZA.ASM:133..164).
      eax = ((interior - index) & 1)
        ? ((eax & 0xffffff00) | color) >>> 0
        : ((eax & 0xffff00ff) | (color << 8)) >>> 0;
      const nextB = ebx + edx + (nextX >= 0x100000000 ? 1 : 0); // adc ebx,edx
      ebx = nextB >>> 0;
      if (nextB >= 0x100000000) {             // adc bh,0
        ebx = ((ebx & 0xffff00ff) | (((((ebx >>> 8) & 0xff) + 1) & 0xff) << 8)) >>> 0;
      }
    }
  }

  // plz_y0 falls straight through into @@twobyte (PLZA.ASM:167-192), so the two
  // partial edge groups are written for EVERY span of two groups or more, not
  // only for the two-group case: the left group under start_mask[xx2&3] with
  // edge 2's texel, the right under end_mask[xx1&3] with edge 1's.  Both reload
  // the edge coordinates from memory, so neither sees the stepping the interior
  // chain just did in registers.  Omitting them insets every span by up to four
  // pixels at each end and quantises the outline to whole groups.
  const leftColor = sampleTexture(
    texture, distortion, phase, leftEdge.textureX, leftEdge.textureY,
  );
  const rightColor = sampleTexture(
    texture, distortion, phase, rightEdge.textureX, rightEdge.textureY,
  );
  writeMaskedSpan(page, y, left, leftByte * 4 + 3, leftColor);
  writeMaskedSpan(page, y, rightByte * 4, right, rightColor);
}

function makeEdge(points, texturePoints, start, end) {
  let lines = points[end][1] - points[start][1];
  if (!lines) lines += 1;                         // PLZFILL.C:102 `if(dy1==0) dy1++`
  return {
    x: fixedAt(points[start][0]),
    textureX: fixedAt(texturePoints[start][0]),
    textureY: fixedAt(texturePoints[start][1]),
    xStep: fixedStep(points[end][0] - points[start][0], lines),
    textureXStep: fixedStep(texturePoints[end][0] - texturePoints[start][0], lines),
    textureYStep: fixedStep(texturePoints[end][1] - texturePoints[start][1], lines),
  };
}

function advanceEdge(edge) {
  edge.x = add32(edge.x, edge.xStep);
  edge.textureX = add32(edge.textureX, edge.textureXStep);
  edge.textureY = add32(edge.textureY, edge.textureYStep);
}

function drawTexturedPolygon(page, extents, points, texture, distortion, distortionFrame) {
  const phase = ((distortionFrame + 1) & 63);     // PLZFILL.C:91 `dd=(dd+1)&63`
  let top = 0;
  for (let index = 1; index < 4; index += 1) {
    if (points[index][1] < points[top][1]) top = index;
  }

  let startRight = top;
  let startLeft = top;
  let endRight = (startRight + 1) & 3;
  let endLeft = (startLeft - 1) & 3;
  let rightEdge = makeEdge(points, TEXTURE_CORNERS, startRight, endRight);
  let leftEdge = makeEdge(points, TEXTURE_CORNERS, startLeft, endLeft);
  let y = points[top][1];
  let completed = 0;

  while (completed < 4) {
    const endY = Math.min(points[endRight][1], points[endLeft][1]);
    const count = endY - y;
    for (let line = 0; line < count; line += 1) {
      if (y >= CUBE_HEIGHT) return;
      if (y >= 0) {
        const left = highWord(leftEdge.x);
        const right = highWord(rightEdge.x);
        const extent = extents[y];
        if (left <= extent[0]) extent[0] = left;
        if (right >= extent[1]) extent[1] = right;
        drawScanline(page, y, leftEdge, rightEdge, texture, distortion, phase);
      }
      y += 1;
      advanceEdge(rightEdge);
      advanceEdge(leftEdge);
    }

    if (points[endRight][1] === points[endLeft][1]) {
      startRight = endRight;
      endRight = (startRight + 1) & 3;
      startLeft = endLeft;
      endLeft = (startLeft - 1) & 3;
      completed += 2;
      rightEdge = makeEdge(points, TEXTURE_CORNERS, startRight, endRight);
      leftEdge = makeEdge(points, TEXTURE_CORNERS, startLeft, endLeft);
    } else if (points[endRight][1] < points[endLeft][1]) {
      startRight = endRight;
      endRight = (startRight + 1) & 3;
      completed += 1;
      rightEdge = makeEdge(points, TEXTURE_CORNERS, startRight, endRight);
    } else {
      startLeft = endLeft;
      endLeft = (startLeft - 1) & 3;
      completed += 1;
      leftEdge = makeEdge(points, TEXTURE_CORNERS, startLeft, endLeft);
    }
  }
}

function clearFullGroups(page, y, firstByte, lastByte) {
  for (let byteX = firstByte; byteX <= lastByte; byteX += 1) writeFullGroup(page, y, byteX, 0);
}

// do_clear: @@lineloop erases the whole-group parts of last-but-two's shape
// that the new one does not cover (PLZA.ASM:311-341), then @@maskloop erases
// the partial group just outside each end of the NEW shape, unconditionally on
// all 134 rows (PLZA.ASM:343-368).  The old table is reset to {640,0} as it
// goes (PLZA.ASM:335-336), which is also PLZFILL.C:67's initial state.
function clearOldShape(page, oldExtents, currentExtents) {
  for (let y = 0; y < CUBE_HEIGHT; y += 1) {
    const oldLeftByte = oldExtents[y][0] >>> 2;
    const newLeftByte = currentExtents[y][0] >>> 2;
    if (newLeftByte >= oldLeftByte) clearFullGroups(page, y, oldLeftByte, newLeftByte - 1);

    const newRightByte = currentExtents[y][1] >>> 2;
    const oldRightByte = oldExtents[y][1] >>> 2;
    if (oldRightByte >= newRightByte) clearFullGroups(page, y, newRightByte + 1, oldRightByte);

    const beforeLeft = currentExtents[y][0] - 1;
    const afterRight = currentExtents[y][1] + 1;
    writeMaskedSpan(page, y, beforeLeft & ~3, beforeLeft, 0);
    writeMaskedSpan(page, y, afterRight, afterRight | 3, 0);
    oldExtents[y][0] = 640;
    oldExtents[y][1] = 0;
  }
}

// One of clrtau[8][256][2] (PLZFILL.C:22), the per-row [leftmost, rightmost]
// extents of a drawn shape, initialised to the empty {640, 0} (PLZFILL.C:67).
// 256 rows for a 134-row page because do_poly indexes it by the unclipped yy
// (PLZFILL.C:123) and only do_block clips.
function makeClearTable() {
  return Array.from({ length: 256 }, () => [640, 0]);
}

// shadepal (PLZA.ASM:264-284): 192 bytes of `lodsb / mul dl / shr ax,6 /
// stosb`, so the shade is used as its low byte and the result truncated to one.
function shadePaletteBank(target, base, bank, shade) {
  const first = bank * 64 * 3;
  const multiplier = shade & 255;
  for (let component = 0; component < 192; component += 1) {
    target[first + component] = (base[first + component] * multiplier >> 6) & 255;
  }
}

class CubeRenderer {
  constructor(decoded) {
    this.decoded = decoded;
    this.reset();
  }

  reset() {
    this.pages = Array.from(
      { length: CUBE_PAGE_COUNT }, () => new Uint8Array(CUBE_WIDTH * CUBE_HEIGHT),
    );
    this.pageParity = new Uint8Array(CUBE_PAGE_COUNT);
    this.physical = new Uint8Array(SCREEN_WIDTH * CUBE_PHYSICAL_HEIGHT);
    this.extents = Array.from({ length: 8 }, makeClearTable);
    this.clearPointer = 0;
    this.page = 0;
    this.visiblePage = 0;
    this.visibleParity = 0;
    this.processedFrame = 0;
    this.processedWallFrame = 0;
    // fpal is 768 bytes of zero-initialised far BSS (VECT.C:36), and sort_faces
    // shades only the banks of the faces that survive culling, so the rest of
    // it uploads as black.
    this.facePalette = new Uint8Array(768);
    // The cube inherits plz()'s all-zero DAC: the last cue clears fadepal, the
    // cop_drop=65 interrupt queues it without accumulation, and PLZ.C:118-119
    // waits for the upload (COPPER.ASM:223-228). tw_opengraph touches no DAC
    // port, and vect() queues zero-initialised fpal only after the first retrace
    // (TWEAK.ASM:19-37; VECT.C:121-123). This palette is visible only over a
    // blank page before the first shadepal upload (VECT.C:237-241).
    this.visiblePalette = new Uint8Array(768);
    this.palettePending = false;
    // lls[] is indexed by draw position, retaining the prior occupant's shade
    // (VECT.C:102,237-241).
    this.lastLight = new Int16Array(6);
    // render() and renderPaced() reset this counter and obey the exported bound.
    this.lastRenderAdvanceCount = 0;
  }

  prepareGeometry(frame) {
    // cop_pal=fpal; do_pal=1 (VECT.C:123) queues LAST pass's shaded palette.
    if (this.palettePending) this.visiblePalette.set(this.facePalette);

    const geometry = plzCubeGeometryAt(this.decoded, frame);
    for (let position = 0; position < geometry.faces.length; position += 1) {
      const face = geometry.faces[position];
      if (this.lastLight[position] !== face.shade) {
        shadePaletteBank(
          this.facePalette, CUBE_MATERIAL.basePalette, face.color, face.shade,
        );
        this.lastLight[position] = face.shade;
      }
    }
    this.palettePending = true;
    return geometry;
  }

  // One vect() iteration: swappage, then calculate/draw/clear (VECT.C:117-128).
  advance(frame) {
    this.lastRenderAdvanceCount += 1;
    // swappage cycles six states over three pages, alternating cop_scrl between
    // 4 and 0 (VECT.C:265-298).  That pan is what pageParity records, so a page
    // is presented through the same window it was drawn for.
    this.page = (this.page + 1) % 6;
    const drawPage = this.page % 3;
    this.visiblePage = (drawPage + 2) % 3;
    this.visibleParity = this.pageParity[this.visiblePage];
    const geometry = this.prepareGeometry(frame);

    const page = this.pages[drawPage];
    const currentExtents = this.extents[this.clearPointer];
    for (const face of geometry.faces) {
      // draw() adds the page's +(page&1)*2 pan to every x and passes
      // frames&63 as the distortion phase (VECT.C:257-261).
      const points = face.points.map(([x, y]) => [x + (this.page & 1) * 2, y]);
      drawTexturedPolygon(
        page,
        currentExtents,
        points,
        CUBE_MATERIAL.textures[face.color],
        CUBE_MATERIAL.distortion,
        frame & 63,
      );
    }

    // clear() erases against the shape drawn three passes ago, one full turn of
    // the three-page cycle: clrtau[(clrptr-3)&7] (PLZFILL.C:180-182).
    const oldExtents = this.extents[(this.clearPointer - 3) & 7];
    clearOldShape(page, oldExtents, currentExtents);
    this.clearPointer = (this.clearPointer + 1) & 7;
    this.pageParity[drawPage] = this.page & 1;
    this.processedFrame = frame;
  }

  rebuildFromCompletedFrames(completedFrames, wallFrame = 0) {
    this.reset();
    const tailStart = Math.max(
      0, completedFrames.length - PLZ_CUBE_MAX_ADVANCES_PER_RENDER,
    );

    // Lighting/DAC state can retain a bank whose face has been culled for many
    // frames.  Recreate that history without touching a Mode-X page: geometry
    // and shadepal are cheap, while drawTexturedPolygon is the seek bottleneck.
    for (let index = 0; index < tailStart; index += 1) {
      this.prepareGeometry(completedFrames[index]);
    }

    // Each prior completed pass advanced both rings once.  The final three
    // passes overwrite every page/parity slot, and leave exactly the three live
    // extent tables; all older tables are empty after clearOldShape.
    this.page = tailStart % 6;
    this.clearPointer = tailStart & 7;
    this.processedFrame = tailStart ? completedFrames[tailStart - 1] : 0;
    for (let index = tailStart; index < completedFrames.length; index += 1) {
      this.advance(completedFrames[index]);
    }
    this.processedWallFrame = wallFrame;
  }

  rebuild(frame) {
    const completedFrames = Array.from({ length: frame }, (_unused, index) => index + 1);
    this.rebuildFromCompletedFrames(completedFrames);
  }

  rebuildPaced(wallFrame, pacing) {
    const completedFrames = [];
    let logicalFrame = 0;
    for (let age = 1; age <= wallFrame; age += 1) {
      const nextFrame = plzCubeFrameAt(age, pacing);
      if (nextFrame > logicalFrame) {
        completedFrames.push(nextFrame);
        logicalFrame = nextFrame;
      }
    }
    this.rebuildFromCompletedFrames(completedFrames, wallFrame);
  }

  // The authoritative cube output, at the scanline count the CRTC actually
  // drove.  Folding these 134 rows into a 200-row page gives rows alternating
  // between one and two output rows and never shows row 133 at all, so
  // presentationFrame() publishes this and present() keeps the 320x200 page
  // only as the state later parts inherit.
  presentationRaster() {
    const page = this.pages[this.visiblePage];
    const sourceX = 160 + this.visibleParity * 2;
    for (let y = 0; y < CUBE_PHYSICAL_HEIGHT; y += 1) {
      const sourceY = Math.floor(y / CUBE_ROW_SCANLINES);
      const from = sourceY * CUBE_WIDTH + sourceX;
      this.physical.set(page.subarray(from, from + SCREEN_WIDTH), y * SCREEN_WIDTH);
    }
    return this.physical;
  }

  // The inherited 320x200 page is presentationRaster()'s even scanlines.
  present(screen) {
    const page = this.pages[this.visiblePage];
    const sourceX = 160 + this.visibleParity * 2;
    for (let y = 0; y < SCREEN_HEIGHT; y += 1) {
      const sourceY = Math.floor(y * 2 / CUBE_ROW_SCANLINES);
      screen.pixels.set(
        page.subarray(sourceY * CUBE_WIDTH + sourceX, sourceY * CUBE_WIDTH + sourceX + SCREEN_WIDTH),
        y * SCREEN_WIDTH,
      );
    }
    screen.setPalette(expandDacPalette(this.visiblePalette));
  }

  seek(frame) {
    this.lastRenderAdvanceCount = 0;
    if (frame < this.processedFrame
        || frame - this.processedFrame > PLZ_CUBE_MAX_ADVANCES_PER_RENDER) {
      this.rebuild(frame);
    } else {
      for (let next = this.processedFrame + 1; next <= frame; next += 1) this.advance(next);
    }
  }

  render(screen, frame) {
    this.seek(frame);
    this.present(screen);
  }

  renderPaced(screen, wallFrame, pacing) {
    this.lastRenderAdvanceCount = 0;
    if (wallFrame < this.processedWallFrame
        || wallFrame - this.processedWallFrame > PLZ_CUBE_MAX_ADVANCES_PER_RENDER) {
      this.rebuildPaced(wallFrame, pacing);
    } else {
      for (let next = this.processedWallFrame + 1; next <= wallFrame; next += 1) {
        const logicalFrame = plzCubeFrameAt(next, pacing);
        // VECT.C adds the elapsed frame_count to its spline clock, but performs
        // only one swappage/calculate/draw pass. A held tick performs no pass;
        // the following completion can therefore jump logical geometry without
        // rotating through the skipped output pages.
        if (logicalFrame > this.processedFrame) this.advance(logicalFrame);
        this.processedWallFrame = next;
      }
    }
    this.present(screen);
  }
}

export class PlasmaEffect {
  constructor(sources, { pacing = 'ideal', normal486Scanout = false } = {}) {
    this.assets = decodePlzAssets(sources);
    this.plasmaPalettes = makePlasmaPalettes(this.assets.ptau);
    this.plasmaPaletteFrames = makePlasmaPaletteFrames(this.plasmaPalettes);
    this.cube = new CubeRenderer(this.assets);
    this.pacing = getPacingProfile(pacing);
    this.plasmaPhysical = new Uint8Array(SCREEN_WIDTH * PLASMA_PHYSICAL_HEIGHT);
    this.plasmaRasterFrame = -1;
    this.normal486Scanout = normal486Scanout && this.pacing.id === '486dx33';
    this.plasmaScanout = new Uint8Array(SCREEN_WIDTH * PLASMA_PHYSICAL_HEIGHT);
    this.plasmaScanoutRgb6 = new Uint8Array(this.plasmaScanout.length * 3);
    this.plasmaScanoutFrame = -1;
  }

  reset() {
    this.cube.reset();
    this.scanoutCube?.reset();
  }

  render(screen, localTime, state) {
    if (screen.width !== SCREEN_WIDTH || screen.height !== SCREEN_HEIGHT) {
      throw new RangeError('PlasmaEffect requires the original 320x200 indexed framebuffer');
    }
    const process = this.normal486Scanout && state?.processLocalMs !== undefined
      ? plzNormal486ProcessStateAt(state.processLocalMs) : null;
    if (process?.inherited) {
      // LENS MAIN.C:274-275 leaves all 256 DAC entries white during loading.
      screen.clear(0);
      this.inheritedPalette ??= new Uint8Array(768).fill(252);
      screen.setPalette(this.inheritedPalette);
      return;
    }
    const frame = process?.frame ?? sourceFrame(localTime);
    if (frame < PLASMA_END_FRAME) {
      if (this.cube.processedFrame || this.cube.processedWallFrame) this.cube.reset();
      this.renderPlasma(screen, frame);
    } else if (frame < CUBE_START_FRAME) {
      if (this.cube.processedFrame || this.cube.processedWallFrame) this.cube.reset();
      screen.clear(0);
      screen.setPalette(plasmaPaletteAt(this.plasmaPaletteFrames, frame));
    } else {
      screen.clear(0);
      const cubeFrame = Math.min(CUBE_LAST_FRAME, frame - CUBE_START_FRAME);
      if (this.pacing.identity) this.cube.render(screen, cubeFrame);
      else this.cube.renderPaced(screen, cubeFrame, this.pacing);
    }
  }

  // PLZ.C:96-117 renders complementary 0Ah/05h plane masks with swapped k/l
  // parameters, producing a 320x400 checkerboard of two plasmas. pompota's
  // (2,1) shift inverts that dither each retrace for 70 Hz CRT fusion; render()
  // retains only the even-scanline inheritance page.
  plasmaRaster(frame) {
    if (this.plasmaRasterFrame === frame) return this.plasmaPhysical;
    const raster = this.plasmaPhysical;
    raster.fill(0);
    const parameters = plasmaParameters(frame);
    const { lineCompare, pan } = plasmaRasterStateAt(frame);
    // set_plzstart(60) (PLZ.C:177) restarts addressing after the line-compare
    // scanline, so with pompota's 60 the 280 authored rows occupy lines
    // 61..340 and with its 61 they occupy 62..341; everything outside comes
    // from cop_start = 96*(682-400) (PLZ.C:176), which is never drawn.
    for (let y = 0; y < PLASMA_SOURCE_HEIGHT; y += 1) {
      const physicalY = y + lineCompare + 1;
      if (physicalY >= PLASMA_PHYSICAL_HEIGHT) break;
      const first = (y & 1) ? parameters.k : parameters.l;
      const second = (y & 1) ? parameters.l : parameters.k;
      const row = physicalY * SCREEN_WIDTH;
      // Group c holds logical pixels 4c..4c+3.  PLZ.C:96-117 renders the frame
      // twice with the map mask splitting the planes 0Ah/05h and the k/l sets
      // swapped between the passes, so within a group the odd logical pixels
      // carry one parameter set and the even ones the other.  The pan slides
      // the displayed 320-pixel window right along the logical row, requiring
      // all 84 plzline groups rather than only the first 80.
      for (let column = 0; column < PLASMA_GROUPS; column += 1) {
        const base = column * 4 - pan;
        if (base >= SCREEN_WIDTH) break;
        const a = plasmaValue(this.assets, y, column, first);
        const b = plasmaValue(this.assets, y, column, second);
        for (let offset = 0; offset < 4; offset += 1) {
          const x = base + offset;
          if (x < 0 || x >= SCREEN_WIDTH) continue;
          raster[row + x] = (offset & 1) ? b : a;
        }
      }
    }
    this.plasmaRasterFrame = frame;
    return raster;
  }

  renderPlasma(screen, frame) {
    const raster = this.plasmaRaster(frame);
    // The same even-physical-scanline subsample the other 320x400 parts use.
    for (let targetY = 0; targetY < SCREEN_HEIGHT; targetY += 1) {
      const source = targetY * 2 * SCREEN_WIDTH;
      screen.pixels.set(raster.subarray(source, source + SCREEN_WIDTH), targetY * SCREEN_WIDTH);
    }
    screen.setPalette(plasmaPaletteAt(this.plasmaPaletteFrames, frame));
  }

  // The normal 486 executable continuously writes four complementary passes.
  // A scanline can therefore contain several parameter ages. The calibration
  // stores independently traced pass ages and store/scanout boundaries; every
  // pixel still uses ASMYT's original lookup arithmetic and source tables.
  calibratedPlasmaScanout(frame, scanout) {
    if (this.plasmaScanoutFrame !== frame) {
      const pixels = this.plasmaScanout;
      pixels.fill(0);
      const snapshots = new Map();
      forEachPlz486Span(scanout, (plane, y, firstColumn, endColumn, state) => {
        const screenY = y + scanout.lineCompare + 1;
        if (screenY >= PLASMA_PHYSICAL_HEIGHT || state === 65535) return;
        const kind = ((y & 1) ^ plane) ? 1 : 0;
        const key = state * 2 + kind;
        let parameters = snapshots.get(key);
        if (!parameters) {
          const initial = PLZ_INITIAL[state >> 12];
          const age = state & 4095;
          parameters = kind
            ? [initial[4] - age * 3, initial[5] - age * 2, initial[6] + age, initial[7] + age * 2]
            : [initial[0] - age, initial[1] - age * 2, initial[2] + age * 2, initial[3] + age * 3];
          snapshots.set(key, parameters);
        }
        for (let column = firstColumn; column < endColumn; column++) {
          const value = plasmaValue(this.assets, y, column, parameters);
          for (let duplicate = 0; duplicate < 2; duplicate++) {
            const x = column * 4 + plane + duplicate * 2 - scanout.pan;
            if (x >= 0 && x < SCREEN_WIDTH) pixels[screenY * SCREEN_WIDTH + x] = value;
          }
        }
      });
      const palette = scanout.extraPalette6
        ?? Uint8Array.from(plasmaPaletteAt(this.plasmaPaletteFrames, scanout.paletteFrame), value => value >> 2);
      for (let pixel = 0; pixel < pixels.length; pixel++) {
        const color = pixels[pixel] * 3;
        this.plasmaScanoutRgb6[pixel * 3] = palette[color];
        this.plasmaScanoutRgb6[pixel * 3 + 1] = palette[color + 1];
        this.plasmaScanoutRgb6[pixel * 3 + 2] = palette[color + 2];
      }
      this.plasmaScanoutFrame = frame;
    }
    return Object.freeze({ pixels: this.plasmaScanout, width: SCREEN_WIDTH,
      height: PLASMA_PHYSICAL_HEIGHT, resolvedRgb6: this.plasmaScanoutRgb6 });
  }

  // Plasma, black wait and cube are all 400-scanline modes -- tw_opengraph2 for
  // the first two, tw_opengraph for the cube -- so every phase publishes 400
  // lines.  Returning null for the cube would drop the canvas to the 320x200
  // page mid-part: a resolution loss and a visible change of scanline structure
  // partway through the effect.
  presentationFrame(localTime, state) {
    const process = this.normal486Scanout && state?.processLocalMs !== undefined
      ? plzNormal486ProcessStateAt(state.processLocalMs) : null;
    if (process?.inherited) {
      this.inheritedScanout ??= { pixels: new Uint8Array(320 * 200), width: 320, height: 200,
        resolvedRgb6: new Uint8Array(320 * 200 * 3).fill(63) };
      return this.inheritedScanout;
    }
    const frame = process?.frame ?? sourceFrame(localTime);
    if (this.normal486Scanout) {
      const scanout = plz486ScanoutAt(frame);
      if (scanout) return this.calibratedPlasmaScanout(frame, scanout);
      const logicalFrame = plz486CubeFrameAt(frame);
      if (logicalFrame !== null) {
        // Keep captured presentation independent of the completed page that
        // render() hands to the next part. The guest trace fixes this clock.
        this.scanoutCube ??= new CubeRenderer(this.assets);
        this.scanoutCube.seek(logicalFrame);
        const pixels = this.scanoutCube.presentationRaster();
        const palette = this.scanoutCube.visiblePalette;
        for (let i = 0; i < pixels.length; i += 1) {
          for (let channel = 0; channel < 3; channel += 1) {
            this.plasmaScanoutRgb6[i * 3 + channel] = palette[pixels[i] * 3 + channel] & 63;
          }
        }
        return Object.freeze({ pixels, width: SCREEN_WIDTH, height: CUBE_PHYSICAL_HEIGHT,
          resolvedRgb6: this.plasmaScanoutRgb6 });
      }
    }
    if (frame < PLASMA_END_FRAME) {
      // Copper alternates the scanline offset and pixel pan every source
      // retrace. Preserve that phase when presenting the physical raster.
      return Object.freeze({
        pixels: this.plasmaRaster(frame),
        width: SCREEN_WIDTH,
        height: PLASMA_PHYSICAL_HEIGHT,
      });
    }
    // The authored black wait between the third drop and vect()'s music gate
    // is the same mode with a cleared page, so it publishes the same raster.
    return Object.freeze({
      pixels: this.cube.presentationRaster(),
      width: SCREEN_WIDTH,
      height: CUBE_PHYSICAL_HEIGHT,
    });
  }
}

export const PLZ_MUSIC_TICK_SAMPLES = MUSIC_TICK_SAMPLES;
export const PLZ_RETRACE_SAMPLES = RETRACE_SAMPLES;
export const PLZ_PLASMA_CUE_TICKS = PLZ_TIMETABLE_TICKS;
export const PLZ_PLASMA_CUE_FRAMES = PLZ_TIMETABLE;
export const PLZ_PLASMA_END_FRAME = PLASMA_END_FRAME;
export const PLZ_CUBE_GATE_TICKS = CUBE_GATE_TICKS;
export const PLZ_CUBE_START_FRAME = CUBE_START_FRAME;
export const PLZ_CUBE_EXIT_FRAME = CUBE_EXIT_FRAME;
export const PLZ_CUBE_LAST_FRAME = CUBE_LAST_FRAME;
