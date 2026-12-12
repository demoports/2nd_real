import { decodeCreditCard, decodeLBM } from './runtime/ASSETS.js';
import { ENDSCROLL_FONT_WIDTH, ENDSCROLL_FONT_HEIGHT } from './parts/ENDSCRL.js';

const IMAGES = {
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
};

const CREDIT_NAMES = [
  'PIC01', 'PIC02', 'PIC03', 'PIC04', 'PIC05', 'PIC05B', 'PIC06',
  'PIC07', 'PIC08', 'PIC09', 'PIC10', 'PIC10B', 'PIC11', 'PIC12',
  'PIC13', 'PIC14', 'PIC14B', 'PIC15', 'PIC16', 'PIC17', 'PIC18',
];

// These seven cards differ from the artwork in the surviving source tree.
// RELEASE.BIN contains their original FCFC blocks in CRED.EXE order.
const RELEASED_CARDS = ['PIC02', 'PIC05B', 'PIC09', 'PIC14B', 'PIC16', 'PIC17', 'PIC18'];
const CARD_BYTES = 16 + 768 + 160 * 100;

async function loadCredits(binary, image) {
  const released = binary('CREDITS/RELEASE.BIN');
  return Promise.all(CREDIT_NAMES.map(async (name) => {
    const index = RELEASED_CARDS.indexOf(name);
    if (index === -1) return image(`CREDITS/PICS/${name}.LBM`);
    const bytes = await released;
    return decodeCreditCard(bytes.subarray(index * CARD_BYTES, (index + 1) * CARD_BYTES));
  }));
}

function sceneFiles(prefix, count) {
  const base = `VISU/C/SCENE/${prefix}`;
  const paths = {
    manifest: `${base}.00M`,
    animation: `${base}.0AA`,
    frames: `${base}.0AB`,
  };
  for (let index = 1; index <= count; index += 1) {
    const suffix = String(index).padStart(3, '0');
    paths[suffix] = `${base}.${suffix}`;
  }
  return paths;
}

async function loadGroup(paths, load) {
  const entries = await Promise.all(Object.entries(paths).map(async ([name, path]) => (
    [name, await load(path)]
  )));
  return Object.fromEntries(entries);
}

export async function loadSecondRealityAssets(onProgress = () => {}, { signal } = {}) {
  let completed = 0;
  let total = 0;

  // Start every request before the first response can update the progress count.
  async function load(path, decode) {
    total += 1;
    const response = await fetch(`./data/${path}`, { signal });
    if (!response.ok) throw new Error(`Failed to load ${path}: ${response.status}`);
    const value = await decode(response);
    completed += 1;
    onProgress({ completed, total, path });
    return value;
  }
  const binary = (path) => load(path, async (response) => new Uint8Array(await response.arrayBuffer()));
  const text = (path) => load(path, (response) => response.text());
  const image = async (path) => decodeLBM(await binary(path));

  const [
    images, credits, u2a, u2e, forestBackground, forestStrip, forestMaps, waterStrip,
    waterMaps, techno, lens, backdrop, plz, coman, textObject, pamFli, endScroll,
    creditsFontSource, endScrollFont,
  ] = await Promise.all([
    loadGroup(IMAGES, image),
    loadCredits(binary, image),
    loadGroup(sceneFiles('U2A', 3), binary),
    loadGroup(sceneFiles('U2E', 42), binary),
    binary('FOREST/HILLBACK.CLX'),
    binary('FOREST/O2.SCI'),
    Promise.all([1, 2, 3].map((n) => binary(`FOREST/POS${n}.DAT`))),
    binary('WATER/MIEKKA.SCI'),
    Promise.all([1, 2, 3].map((n) => binary(`WATER/WAT${n}.DAT`))),
    loadGroup({
      circle: 'TECHNO/_CIRCLE.OBK',
      circle2: 'TECHNO/_CIRCLE2.OBK',
      troll: 'TECHNO/TROLL.UP',
    }, binary),
    loadGroup({
      ex0: 'LENS/LENS.EX0',
      ex1: 'LENS/LENS.EX1',
      ex2: 'LENS/LENS.EX2',
      ex3: 'LENS/LENS.EX3',
      ex4: 'LENS/LENS.EX4',
      exp: 'LENS/LENS.EXP',
    }, binary),
    image('LENS/LENSPIC.BBK'),
    loadGroup({
      spline: 'PLZPART/SPLINE.INC',
      releasedRata: 'PLZPART/RELEASE_RATA.INC',
      releasedSinit: 'PLZPART/RELEASE_SINIT.INC',
      psini: 'PLZPART/PSINI.INC',
      lsini4: 'PLZPART/LSINI4.INC',
      lsini16: 'PLZPART/LSINI16.INC',
      ptau: 'PLZPART/PTAU.PRE',
    }, text),
    loadGroup({ wave1: 'COMAN/W1DTA.BIN', wave2: 'COMAN/W2DTA.BIN' }, binary),
    binary('DDSTARS/_TEXTPIC.OBK'),
    binary('PAM/PRAX4.FLI'),
    binary('MAIN/DATA/ENDSCROL.TXT'),
    text('CREDITS/FONA.INC'),
    binary('MAIN/DATA/ENDSCROL.FNT'),
  ]);

  return {
    images,
    credits,
    scene: { u2a, u2e },
    scrollers: {
      forest: { background: forestBackground, strip: forestStrip, maps: forestMaps },
      water: { strip: waterStrip, maps: waterMaps },
    },
    effects: {
      techno,
      lens: { ...lens, backdrop },
      plz,
      coman,
      ddstars: { textObject },
    },
    pamFli,
    endScroll,
    endScrollFont: {
      width: ENDSCROLL_FONT_WIDTH,
      height: ENDSCROLL_FONT_HEIGHT,
      pixels: endScrollFont,
    },
    creditsFontSource,
  };
}
