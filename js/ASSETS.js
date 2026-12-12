import {
  asBytes, decodeFCImage, fetchArrayBuffer, loadIndexedAsset,
} from './runtime/ASSETS.js';

const ROOT = './data';

const IMAGE_PATHS = Object.freeze({
  introLandscape: 'ALKU/HOI.LBM',
  introFont: 'ALKU/FONA.LBM',
  introShipBackground: 'VISU/C/U2ABG.LBM',
  title: 'BEG/SRTITLE.LBM',
  glenzBackground: 'GLENZ/FC.LBM',
  troll: 'TECHNO/PANICPIC.LBM',
  waterBackground: 'WATER/FINAL.LBM',
  heightFieldBackground: 'COMAN/COMBG.LBM',
  jelly: 'JPLOGO/ICEKNGDM.LBM',
  endLogo: 'END/PIC.LBM',
});
// Load linked runtime forms rather than their authoring LBMs. LENS/DOOBJS.BAT
// builds LENS.EXB from LENSPIC.UH; DDSTARS/DOTEXTS.BAT builds _TEXTPIC.OBK
// from TEXTS.16. LENSPIC.BBK is handled separately as released artwork.

// ENDSCRL.EXE embeds the released 1550x25 font; the checked-in 1500x30 LBM is
// from another build. The extracted bytes remain textual for direct loading.
// CRED.EXE supplies seven released cards that differ from CREDITS/PICS,
// including PIC02's placeholder. The other fourteen cards match their LBMs.
// LENSPIC.BBK preserves the released pentagram missing from the checked-in
// LENS.EXB. Their headers and palettes match, so only pixels are replaced.
const LENS_RELEASED_FACE_PATH = 'LENS/LENSPIC.BBK';
const LENS_FACE_WIDTH = 320;
const LENS_FACE_HEIGHT = 200;
const LENS_FACE_BYTES = LENS_FACE_WIDTH * LENS_FACE_HEIGHT;
const LENS_EXB_PIXEL_OFFSET = 16 + 768;

function applyReleasedLensFace(container, face) {
  const pixels = face?.pixels ?? face;
  if (face?.pixels
      && (face.width !== LENS_FACE_WIDTH || face.height !== LENS_FACE_HEIGHT)) {
    throw new Error(
      `${LENS_RELEASED_FACE_PATH} is ${face.width}x${face.height}; `
      + `expected ${LENS_FACE_WIDTH}x${LENS_FACE_HEIGHT}`,
    );
  }
  if (pixels?.length !== LENS_FACE_BYTES) {
    throw new Error(
      `${LENS_RELEASED_FACE_PATH} is ${pixels?.length ?? 0} bytes; expected ${LENS_FACE_BYTES}`,
    );
  }
  const required = LENS_EXB_PIXEL_OFFSET + LENS_FACE_BYTES;
  if (container.length < required) {
    throw new Error(`LENS.EXB is ${container.length} bytes, expected at least ${required}`);
  }
  const released = new Uint8Array(container);
  released.set(pixels, LENS_EXB_PIXEL_OFFSET);
  return released;
}

const PORT_BINARY_PATHS = Object.freeze({
  endScrollFont: 'data/endscrl-font.b64',
  creditCards: 'data/credit-cards.b64',
});
const RELEASED_CREDIT_CARDS = Object.freeze([
  'PIC02', 'PIC05B', 'PIC09', 'PIC14B', 'PIC16', 'PIC17', 'PIC18',
]);
const CREDIT_CARD_WIDTH = 160;
const CREDIT_CARD_HEIGHT = 100;
const CREDIT_CARD_BYTES = 16 + 768 + CREDIT_CARD_WIDTH * CREDIT_CARD_HEIGHT;
const ENDSCROLL_FONT_BYTES = 1550 * 25;
const ENDSCROLL_FONT_FNV1A = 0xc52e5890;

const SCROLLER_PATHS = Object.freeze({
  forest: Object.freeze({
    background: 'FOREST/HILLBACK.CLX',
    strip: 'FOREST/O2.SCI',
    maps: Object.freeze([
      'FOREST/POS1.DAT', 'FOREST/POS2.DAT', 'FOREST/POS3.DAT',
    ]),
  }),
  water: Object.freeze({
    strip: 'WATER/MIEKKA.SCI',
    maps: Object.freeze([
      'WATER/WAT1.DAT', 'WATER/WAT2.DAT', 'WATER/WAT3.DAT',
    ]),
  }),
});

// Linked data consumed directly by the translated renderers.
const EFFECT_BINARY_PATHS = Object.freeze({
  techno: Object.freeze({
    circle: 'TECHNO/_CIRCLE.OBK',
    circle2: 'TECHNO/_CIRCLE2.OBK',
    troll: 'TECHNO/TROLL.UP',
  }),
  lens: Object.freeze({
    ex0: 'LENS/LENS.EX0',
    ex1: 'LENS/LENS.EX1',
    ex2: 'LENS/LENS.EX2',
    ex3: 'LENS/LENS.EX3',
    ex4: 'LENS/LENS.EX4',
    exb: 'LENS/LENS.EXB',
    exp: 'LENS/LENS.EXP',
  }),
  coman: Object.freeze({
    wave1: 'COMAN/W1DTA.BIN',
    wave2: 'COMAN/W2DTA.BIN',
  }),
  ddstars: Object.freeze({
    textObject: 'DDSTARS/_TEXTPIC.OBK',
  }),
});

const EFFECT_TEXT_PATHS = Object.freeze({
  plz: Object.freeze({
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
  }),
});

const CREDIT_NAMES = Object.freeze([
  'PIC01', 'PIC02', 'PIC03', 'PIC04', 'PIC05', 'PIC05B', 'PIC06',
  'PIC07', 'PIC08', 'PIC09', 'PIC10', 'PIC10B', 'PIC11', 'PIC12',
  'PIC13', 'PIC14', 'PIC14B', 'PIC15', 'PIC16', 'PIC17', 'PIC18',
]);

function scenePaths(prefix, count) {
  const base = `VISU/C/SCENE/${prefix}`;
  const paths = {
    manifest: `${base}.00M`,
    animation: `${base}.0AA`,
    frames: `${base}.0AB`,
  };
  for (let index = 1; index <= count; index += 1) {
    paths[String(index).padStart(3, '0')] = `${base}.${String(index).padStart(3, '0')}`;
  }
  return paths;
}

async function loadBinary(path, options = {}) {
  return new Uint8Array(await fetchArrayBuffer(`${ROOT}/${path}`, options));
}

async function loadText(path, options = {}) {
  const response = await fetch(`${ROOT}/${path}`, options);
  if (!response.ok) throw new Error(`Failed to load ${path}: ${response.status}`);
  return response.text();
}

function decodeBase64(source) {
  const compact = String(source).replace(/\s/g, '');
  const decoded = globalThis.atob(compact);
  return Uint8Array.from(decoded, (character) => character.charCodeAt(0));
}

function fnv1a32(bytes) {
  let hash = 2166136261;
  for (const value of bytes) {
    hash ^= value;
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function validateEndScrollFont(bytes) {
  if (bytes.length !== ENDSCROLL_FONT_BYTES) {
    throw new Error(
      `ENDSCRL embedded font has ${bytes.length} bytes; expected ${ENDSCROLL_FONT_BYTES}`,
    );
  }
  if (fnv1a32(bytes) !== ENDSCROLL_FONT_FNV1A) {
    throw new Error('ENDSCRL embedded font failed its released FNV-1a fingerprint');
  }
  return bytes;
}

function decodeReleasedCreditCards(source) {
  const bytes = asBytes(source);
  if (!bytes) throw new TypeError('data/credit-cards.b64 must decode to bytes');
  const expectedLength = RELEASED_CREDIT_CARDS.length * CREDIT_CARD_BYTES;
  if (bytes.length !== expectedLength) {
    throw new Error(
      `data/credit-cards.b64 has ${bytes.length} decoded bytes; expected ${expectedLength}`,
    );
  }

  const cards = {};
  RELEASED_CREDIT_CARDS.forEach((name, index) => {
    const start = index * CREDIT_CARD_BYTES;
    const cardBytes = bytes.subarray(start, start + CREDIT_CARD_BYTES);
    const colorCount = cardBytes[6] | (cardBytes[7] << 8);
    if (colorCount !== 256) {
      throw new Error(
        `data/credit-cards.b64 ${name} declares ${colorCount} colors; expected 256`,
      );
    }
    const card = decodeFCImage(cardBytes);
    if (card.width !== CREDIT_CARD_WIDTH || card.height !== CREDIT_CARD_HEIGHT) {
      throw new Error(
        `data/credit-cards.b64 ${name} is ${card.width}x${card.height}; `
        + `expected ${CREDIT_CARD_WIDTH}x${CREDIT_CARD_HEIGHT}`,
      );
    }
    cards[name] = Object.freeze(card);
  });
  return Object.freeze(cards);
}

async function loadPortBase64(path, options = {}) {
  const response = await fetch(`./${path}`, options);
  if (!response.ok) throw new Error(`Failed to load ${path}: ${response.status}`);
  return decodeBase64(await response.text());
}

async function loadMap(entries, loader, progress) {
  const output = {};
  await Promise.all(entries.map(async ([name, path]) => {
    output[name] = await loader(path);
    progress(path);
  }));
  return output;
}

export async function loadSecondRealityAssets(onProgress = () => {}, { signal } = {}) {
  let completed = 0;
  const u2aPaths = scenePaths('U2A', 3);
  const u2ePaths = scenePaths('U2E', 42);
  const scrollerEntries = [
    ['forestBackground', SCROLLER_PATHS.forest.background],
    ['forestStrip', SCROLLER_PATHS.forest.strip],
    ...SCROLLER_PATHS.forest.maps.map((path, index) => [`forestMap${index + 1}`, path]),
    ['waterStrip', SCROLLER_PATHS.water.strip],
    ...SCROLLER_PATHS.water.maps.map((path, index) => [`waterMap${index + 1}`, path]),
  ];
  const effectBinaryEntries = Object.entries(EFFECT_BINARY_PATHS).flatMap(
    ([effect, paths]) => Object.entries(paths).map(([name, path]) => [`${effect}.${name}`, path]),
  );
  const effectTextEntries = Object.entries(EFFECT_TEXT_PATHS).flatMap(
    ([effect, paths]) => Object.entries(paths).map(([name, path]) => [`${effect}.${name}`, path]),
  );
  const total = Object.keys(IMAGE_PATHS).length + CREDIT_NAMES.length
    + Object.keys(u2aPaths).length + Object.keys(u2ePaths).length
    + scrollerEntries.length + effectBinaryEntries.length + effectTextEntries.length
    + Object.keys(PORT_BINARY_PATHS).length + 4;
  const progress = (path) => {
    completed += 1;
    onProgress({ completed, total, path });
  };

  const imageEntries = Object.entries(IMAGE_PATHS);
  const creditEntries = CREDIT_NAMES.map((name) => [name, `CREDITS/PICS/${name}.LBM`]);
  const requestOptions = signal ? { signal } : {};

  const [
    images, credits, u2a, u2e, scrollerData, effectBinaryData, effectTextData,
    pamFli, endScroll, creditsFontSource, endScrollFont, creditCards, lensFace,
  ] = await Promise.all([
    loadMap(
      imageEntries,
      (path) => loadIndexedAsset(`${ROOT}/${path}`, requestOptions),
      progress,
    ),
    loadMap(
      creditEntries,
      (path) => loadIndexedAsset(`${ROOT}/${path}`, requestOptions),
      progress,
    ),
    loadMap(Object.entries(u2aPaths), (path) => loadBinary(path, requestOptions), progress),
    loadMap(Object.entries(u2ePaths), (path) => loadBinary(path, requestOptions), progress),
    loadMap(scrollerEntries, (path) => loadBinary(path, requestOptions), progress),
    loadMap(effectBinaryEntries, (path) => loadBinary(path, requestOptions), progress),
    loadMap(effectTextEntries, (path) => loadText(path, requestOptions), progress),
    loadBinary('PAM/PRAX4.FLI', requestOptions).then((value) => {
      progress('PAM/PRAX4.FLI'); return value;
    }),
    loadBinary('MAIN/DATA/ENDSCROL.TXT', requestOptions).then((value) => {
      progress('MAIN/DATA/ENDSCROL.TXT');
      return value;
    }),
    loadText('CREDITS/FONA.INC', requestOptions).then((value) => {
      progress('CREDITS/FONA.INC');
      return value;
    }),
    loadPortBase64(PORT_BINARY_PATHS.endScrollFont, requestOptions).then((value) => {
      const font = validateEndScrollFont(value);
      progress(PORT_BINARY_PATHS.endScrollFont);
      return font;
    }),
    loadPortBase64(PORT_BINARY_PATHS.creditCards, requestOptions).then((value) => {
      progress(PORT_BINARY_PATHS.creditCards);
      return value;
    }),
    loadIndexedAsset(`${ROOT}/${LENS_RELEASED_FACE_PATH}`, requestOptions).then((value) => {
      progress(LENS_RELEASED_FACE_PATH);
      return value;
    }),
  ]);

  // Released CRED.EXE cards override their authoring LBMs.
  const releasedCredits = { ...credits, ...decodeReleasedCreditCards(creditCards) };

  const scrollers = Object.freeze({
    forest: Object.freeze({
      background: scrollerData.forestBackground,
      strip: scrollerData.forestStrip,
      maps: Object.freeze([
        scrollerData.forestMap1, scrollerData.forestMap2, scrollerData.forestMap3,
      ]),
    }),
    water: Object.freeze({
      strip: scrollerData.waterStrip,
      maps: Object.freeze([
        scrollerData.waterMap1, scrollerData.waterMap2, scrollerData.waterMap3,
      ]),
    }),
  });

  const effects = Object.freeze({
    techno: Object.freeze({
      circle: effectBinaryData['techno.circle'],
      circle2: effectBinaryData['techno.circle2'],
      troll: effectBinaryData['techno.troll'],
    }),
    lens: Object.freeze({
      ex0: effectBinaryData['lens.ex0'],
      ex1: effectBinaryData['lens.ex1'],
      ex2: effectBinaryData['lens.ex2'],
      ex3: effectBinaryData['lens.ex3'],
      ex4: effectBinaryData['lens.ex4'],
      exb: applyReleasedLensFace(effectBinaryData['lens.exb'], lensFace),
      exp: effectBinaryData['lens.exp'],
    }),
    plz: Object.freeze({
      spline: effectTextData['plz.spline'],
      rata: effectTextData['plz.rata'],
      tile: effectTextData['plz.tile'],
      tilePalette: effectTextData['plz.tilePalette'],
      sinit: effectTextData['plz.sinit'],
      releasedRata: effectTextData['plz.releasedRata'],
      releasedSinit: effectTextData['plz.releasedSinit'],
      psini: effectTextData['plz.psini'],
      lsini4: effectTextData['plz.lsini4'],
      lsini16: effectTextData['plz.lsini16'],
      ptau: effectTextData['plz.ptau'],
    }),
    coman: Object.freeze({
      wave1: effectBinaryData['coman.wave1'],
      wave2: effectBinaryData['coman.wave2'],
    }),
    ddstars: Object.freeze({
      textObject: effectBinaryData['ddstars.textObject'],
    }),
  });

  return Object.freeze({
    images,
    credits: releasedCredits,
    scene: { u2a, u2e },
    scrollers,
    effects,
    pamFli,
    endScroll,
    endScrollFont: Object.freeze({
      width: 1550,
      height: 25,
      pixels: endScrollFont,
      palette: null,
    }),
    creditsFontSource,
  });
}

export {
  CREDIT_NAMES, EFFECT_BINARY_PATHS, EFFECT_TEXT_PATHS, IMAGE_PATHS,
  LENS_RELEASED_FACE_PATH, PORT_BINARY_PATHS, SCROLLER_PATHS,
  applyReleasedLensFace, decodeReleasedCreditCards, validateEndScrollFont,
};
