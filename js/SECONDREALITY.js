import { CREDIT_NAMES, loadSecondRealityAssets } from './ASSETS.js';
import { SecondRealityMusic } from './audio/SecondRealityMusic.js';
import { usesNative486Clock } from './audio/SecondRealityNativeClock.js';
import {
  SECOND_REALITY_LOOPING, SECOND_REALITY_PROGRAMS, SECOND_REALITY_SAMPLE_RATE,
} from './audio/SecondRealityReplay.js';
import {
  HIDDEN_SCENE, sceneAtInScenes, scenesForHiddenExit, scenesForProgram,
} from './TIMELINE.js';
import { getPacingProfile } from './runtime/PACING.js';
import { AnimationFramePresentationClock } from './runtime/PRESENTATION.js';
import {
  IndexedFramebuffer, context2d, downloadCanvas, present,
} from './runtime/VGA.js';
import { observeLauncherStars } from './launcher/STARFIELD.js';
import {
  BegLogoEffect, CreditsEffect, EndLogoEffect, EndScrollEffect, JellyEffect,
  PanicEffect, PraxisEffect,
} from './parts/STILLS.js';
import { IntroEffect } from './parts/ALKU.js';
import { HeightFieldEffect } from './parts/COMAN.js';
import {
  DDSTARS_PHYSICAL_HEIGHT, DDSTARS_WIDTH, DDStarsEffect,
} from './parts/DDSTARS.js';
import { DotsEffect } from './parts/DOTS.js';
import { GlenzEffect } from './parts/GLENZ.js';
import { LensEffect } from './parts/LENS.js';
import { PlasmaEffect } from './parts/PLZ.js';
import { TechnoEffect } from './parts/TECHNO.js';
import { ForestEffect, WaterEffect } from './parts/SCROLLERS.js';
import { TunnelEffect } from './parts/TUNNEL.js';
import { U2AEffect, U2EEffect } from './parts/VISU.js';

const browserDocument = globalThis.document;
const canvas = browserDocument?.querySelector('#screen') ?? null;
const display = canvas ? context2d(canvas) : null;
const stage = browserDocument?.querySelector('#stage') ?? null;
const boot = browserDocument?.querySelector('#boot') ?? null;
const startButton = browserDocument?.querySelector('#start') ?? null;
const loadStatus = browserDocument?.querySelector('#load-status') ?? null;
const runtimeStatus = browserDocument?.querySelector('#runtime-status') ?? null;
const launcherStarCanvas = browserDocument?.querySelector('#launcher-stars') ?? null;
const programModeLinks = browserDocument?.querySelectorAll('[data-program]') ?? [];
const presentationClock = new AnimationFramePresentationClock();

if (launcherStarCanvas) observeLauncherStars(launcherStarCanvas);

const LOADER_START_PROGRAMS = Object.freeze({
  1: SECOND_REALITY_PROGRAMS.normal,
  2: SECOND_REALITY_PROGRAMS.start2,
  3: SECOND_REALITY_PROGRAMS.start3,
  4: SECOND_REALITY_PROGRAMS.start4,
  5: SECOND_REALITY_PROGRAMS.start5,
  U: SECOND_REALITY_PROGRAMS.hidden,
});

const PROGRAM_LOADER_STARTS = Object.freeze({
  [SECOND_REALITY_PROGRAMS.normal]: '1',
  [SECOND_REALITY_PROGRAMS.start2]: '2',
  [SECOND_REALITY_PROGRAMS.start3]: '3',
  [SECOND_REALITY_PROGRAMS.start4]: '4',
  [SECOND_REALITY_PROGRAMS.start5]: '5',
  [SECOND_REALITY_PROGRAMS.hidden]: 'U',
});

export const SECOND_REALITY_PROGRAM_LABELS = Object.freeze({
  [SECOND_REALITY_PROGRAMS.normal]: 'START',
  [SECOND_REALITY_PROGRAMS.start2]: 'START 2',
  [SECOND_REALITY_PROGRAMS.start3]: 'START 3',
  [SECOND_REALITY_PROGRAMS.start4]: 'START 4',
  [SECOND_REALITY_PROGRAMS.start5]: 'START 5',
  [SECOND_REALITY_PROGRAMS.hidden]: 'START U',
});

export function secondRealityProgramFromSearch(search = '') {
  const params = new URLSearchParams(String(search));
  // `hidden` aliases the loader's canonical bare U/u command.
  if (params.has('hidden')) return SECOND_REALITY_PROGRAMS.hidden;
  const start = params.get('start')?.trim().toUpperCase() ?? '1';
  return LOADER_START_PROGRAMS[start] ?? SECOND_REALITY_PROGRAMS.normal;
}

export function secondRealityPacingFromSearch(search = '') {
  const params = new URLSearchParams(String(search));
  const machine = params.get('machine')?.trim().toLowerCase();
  if (machine === 'ideal') return getPacingProfile('ideal');
  if (machine === '386dx33') return getPacingProfile('386dx33');
  return getPacingProfile('486dx33');
}

export function secondRealityLoopingFromSearch(search = '') {
  const value = new URLSearchParams(String(search)).get('looping')?.trim();
  if (value === String(SECOND_REALITY_LOOPING.enabled)) {
    return SECOND_REALITY_LOOPING.enabled;
  }
  if (value === String(SECOND_REALITY_LOOPING.gravis)) {
    return SECOND_REALITY_LOOPING.gravis;
  }
  return SECOND_REALITY_LOOPING.disabled;
}

export function secondRealityStartHref(search = '', start = '1') {
  const command = String(start).trim().toUpperCase();
  if (!Object.hasOwn(LOADER_START_PROGRAMS, command)) {
    throw new Error(`Unknown Second Reality loader start: ${start}`);
  }
  const params = new URLSearchParams(String(search));
  // An explicit start supersedes the `hidden` compatibility alias.
  params.delete('hidden');
  params.set('start', command);
  return `./?${params.toString()}`;
}

export function disposeMusicAfterFailure(activeMusic, report = (error) => console.error(error)) {
  if (!activeMusic) return Promise.resolve();
  try {
    // Gate output before asynchronous teardown, including visual failures.
    activeMusic.setMuted(true);
  } catch (error) {
    report(error);
  }
  // Teardown still runs if immediate gating fails.
  try {
    return Promise.resolve(activeMusic.dispose()).catch(report);
  } catch (error) {
    report(error);
    return Promise.resolve();
  }
}

export async function beginSecondRealityPlayback(activeMusic, {
  hasFailed = () => false,
  setStarted = () => {},
  isStarted = () => true,
  updateLock = async () => {},
} = {}) {
  await activeMusic.play();
  // A concurrent error can latch failure while play() settles.
  if (hasFailed() || activeMusic.error) return false;
  setStarted(true);
  await updateLock();
  // Wake-lock acquisition must not commit a cancelled start.
  return !hasFailed() && !activeMusic.error && isStarted();
}

export function secondRealityCanStopPlayback(started = false, starting = false) {
  return Boolean(started || starting);
}

export function createSecondRealityVisibilityController({
  getMusic = () => null,
  isStarted = () => false,
  hasFailed = () => false,
  isHidden = () => false,
  updateLock = async () => {},
  setPrompt = () => {},
  report = () => {},
} = {}) {
  let epoch = 0;
  let transitions = Promise.resolve();
  let resumeOwner = null;

  const setBlocked = (activeMusic, blocked) => {
    activeMusic?.setVisibilityBlocked?.(blocked);
  };
  const isCurrent = (activeMusic) => activeMusic
    && activeMusic === getMusic()
    && isStarted()
    && !hasFailed()
    && !activeMusic.error;
  const refreshLock = async () => {
    try {
      await updateLock();
    } catch (error) {
      report(error);
    }
  };
  const reportTransitionFailure = (error) => {
    if (error?.name !== 'AbortError') report(error);
  };

  const applyTransition = async ({ hidden, activeMusic, transitionEpoch }) => {
    if (transitionEpoch !== epoch) return false;

    if (hidden) {
      if (!isCurrent(activeMusic)) return false;
      if (resumeOwner === activeMusic) {
        try {
          await (activeMusic.pauseForVisibility?.() ?? activeMusic.pause());
        } catch (error) {
          reportTransitionFailure(error);
        }
      }
      // Ignore acknowledgements from an invalidated session.
      return transitionEpoch === epoch && isCurrent(activeMusic);
    }

    // Only the latest visible state may reopen output.
    if (isHidden()) return false;
    if (!isCurrent(activeMusic)) {
      if (activeMusic === getMusic()) setBlocked(activeMusic, false);
      if (resumeOwner === activeMusic) resumeOwner = null;
      setPrompt(false);
      await refreshLock();
      return false;
    }

    if (transitionEpoch !== epoch || !isCurrent(activeMusic) || isHidden()) return false;
    const visibilityPaused = resumeOwner === activeMusic;
    setBlocked(activeMusic, false);
    setPrompt(visibilityPaused);
    await refreshLock();
    return visibilityPaused;
  };

  return Object.freeze({
    handle(hidden = isHidden()) {
      const activeMusic = getMusic();
      const transition = {
        hidden: Boolean(hidden),
        activeMusic,
        transitionEpoch: epoch,
      };
      if (transition.hidden) {
        // Gate output before queued transport work.
        setBlocked(activeMusic, true);
        if (isCurrent(activeMusic) && !activeMusic.paused) resumeOwner = activeMusic;
        setPrompt(false);
        refreshLock();
      }
      const result = transitions.then(() => applyTransition(transition));
      transitions = result.catch(() => {});
      return result;
    },
    releaseOwnership() {
      resumeOwner = null;
      setPrompt(false);
    },
    async prepareGesture(activeMusic = getMusic()) {
      const gestureEpoch = epoch;
      // Drain queued transitions unless the session changes.
      let pending;
      do {
        pending = transitions;
        await pending;
      } while (pending !== transitions && gestureEpoch === epoch);
      return gestureEpoch === epoch && isCurrent(activeMusic) && !isHidden();
    },
    cancel() {
      epoch += 1;
      resumeOwner = null;
      setPrompt(false);
      const activeMusic = getMusic();
      setBlocked(activeMusic, false);
      // Epoch-fence stale work and give new sessions an empty queue.
      transitions = Promise.resolve();
      refreshLock();
    },
    get visibilityPaused() {
      return resumeOwner !== null;
    },
  });
}

export async function toggleSecondRealityPlaybackFromGesture(
  activeMusic,
  visibilityController,
  isHidden = () => false,
) {
  const hiddenNow = typeof isHidden === 'function'
    ? () => Boolean(isHidden())
    : () => Boolean(isHidden);
  if (hiddenNow()) return false;
  if (visibilityController?.prepareGesture
      && !await visibilityController.prepareGesture(activeMusic)) return false;
  const beganPaused = Boolean(activeMusic.paused);
  await activeMusic.toggle();
  // Reapply a hide that occurs while toggle() awaits browser or audio work.
  if (hiddenNow()) {
    // User pauses must not become visibility-owned.
    if (!beganPaused && activeMusic.paused) {
      visibilityController?.releaseOwnership?.();
    }
    await visibilityController?.handle?.(true);
    return true;
  }
  if (visibilityController?.prepareGesture
      && !await visibilityController.prepareGesture(activeMusic)) return false;
  // Retain ownership if a new hide re-paused the transport; otherwise clear it
  // only after a successful resume or user pause.
  if (!beganPaused || !activeMusic.paused) visibilityController?.releaseOwnership?.();
  return true;
}

const selectedProgram = secondRealityProgramFromSearch(globalThis.location?.search ?? '');
const selectedPacing = secondRealityPacingFromSearch(globalThis.location?.search ?? '');
const selectedLooping = secondRealityLoopingFromSearch(globalThis.location?.search ?? '');
const selectedStartLabel = SECOND_REALITY_PROGRAM_LABELS[selectedProgram];

function freshMode13BegPalette() {
  const palette = new Uint8ClampedArray(256 * 3);
  // Standalone BEG inherits BIOS mode 13h's white palette entry 15.
  palette.fill(252, 15 * 3, 16 * 3);
  return palette;
}

export function createSecondRealityEffects(assets, {
  program = SECOND_REALITY_PROGRAMS.normal,
  pacing = 'ideal',
  looping = SECOND_REALITY_LOOPING.disabled,
  reuse = null,
  reuseProgram = null,
} = {}) {
  const resolvedPacing = getPacingProfile(pacing);
  const normal486Scanout = program === SECOND_REALITY_PROGRAMS.normal
    && resolvedPacing.id === '486dx33';
  const native486Scanout = usesNative486Clock(program, resolvedPacing, looping);
  // Looping partial starts reuse compatible renderers when joining the normal
  // graph, avoiding full-graph allocation inside rAF.
  const normalReplacements = reuse && program === SECOND_REALITY_PROGRAMS.normal
    ? {
      [SECOND_REALITY_PROGRAMS.start2]: new Set(['beg']),
      [SECOND_REALITY_PROGRAMS.start3]: new Set(['forest', 'lens']),
      [SECOND_REALITY_PROGRAMS.start4]: new Set(['u2e', 'end']),
      [SECOND_REALITY_PROGRAMS.start5]: new Set(['end']),
    }[reuseProgram]
    : null;
  if (normalReplacements && normal486Scanout) {
    // Scanout timing is calibrated for the normal route. A partial start
    // joining that route needs fresh calibrated renderers and TECHNO state.
    normalReplacements.add('glenz');
    normalReplacements.add('tunnel');
    normalReplacements.add('techno');
    normalReplacements.add('plz');
    normalReplacements.add('outta');
    normalReplacements.add('beg');
    normalReplacements.add('alku');
    normalReplacements.add('u2a');
    normalReplacements.add('forest');
    normalReplacements.add('lens');
    normalReplacements.add('panic');
    normalReplacements.add('jplogo');
    normalReplacements.add('dots');
    normalReplacements.add('water');
    normalReplacements.add('coman');
    normalReplacements.add('u2e');
    normalReplacements.add('end');
    normalReplacements.add('credits');
    normalReplacements.add('endscrl');
  }
  if (reuse && !normalReplacements) {
    throw new Error('Effect reuse is only valid when a partial start joins the normal route');
  }
  const use = (name, create) => {
    if (!reuse || normalReplacements.has(name)) return create();
    if (!Object.hasOwn(reuse, name)) {
      throw new Error(`Reusable partial effect graph is missing ${name}`);
    }
    return reuse[name];
  };

  const alku = use('alku', () => new IntroEffect(assets.images, { pacing: resolvedPacing, normal486Scanout: native486Scanout }));
  const tunnel = use('tunnel', () => new TunnelEffect({
    pacing: resolvedPacing, normal486Scanout,
  }));
  const standaloneBeg = program === SECOND_REALITY_PROGRAMS.start2;
  const standaloneU2e = program === SECOND_REALITY_PROGRAMS.start4;
  const standaloneEnd = program === SECOND_REALITY_PROGRAMS.start5;
  const u2e = use('u2e', () => new U2EEffect(
    assets.scene.u2e, standaloneU2e ? null : assets.images.jelly,
    { pacing: resolvedPacing, normal486Scanout: native486Scanout },
  ));
  const credits = use('credits', () => new CreditsEffect(
    CREDIT_NAMES.map((name) => assets.credits[name]), assets.creditsFontSource,
    { pacing: resolvedPacing, normal486Scanout: native486Scanout },
  ));
  const u2a = use('u2a', () => new U2AEffect(
    assets.scene.u2a, assets.images.introShipBackground, alku, { pacing: resolvedPacing, normal486Scanout: native486Scanout },
  ));
  const praxis = use('outta', () => new PraxisEffect(
    assets.pamFli, u2a, { pacing: resolvedPacing, normal486Scanout: native486Scanout },
  ));
  const panic = use('panic', () => (
    new PanicEffect(assets.images.troll, { pacing: resolvedPacing, normal486Scanout: native486Scanout })
  ));
  const standaloneForest = program === SECOND_REALITY_PROGRAMS.start3;
  const lens = use('lens', () => new LensEffect(assets.effects.lens, {
    pacing: resolvedPacing,
    standalone: standaloneForest,
    normal486Scanout: native486Scanout,
  }));
  const forest = use('forest', () => new ForestEffect(assets, {
    pacing: resolvedPacing,
    inherited: panic,
    standalone: standaloneForest,
    normal486Scanout: native486Scanout,
    successor: lens,
  }));
  lens.inherited = forest;
  const water = use('water', () => new WaterEffect(assets, {
    pacing: resolvedPacing, normal486Scanout: native486Scanout,
  }));
  return Object.freeze({
    alku,
    u2a,
    outta: praxis,
    beg: use('beg', () => new BegLogoEffect(
      assets.images.title, standaloneBeg ? freshMode13BegPalette() : praxis.finalPalette,
      { pacing: resolvedPacing, settled: standaloneBeg, normal486Scanout: native486Scanout },
    )),
    glenz: use('glenz', () => new GlenzEffect(
      assets.images.glenzBackground, assets.images.title,
      { pacing: resolvedPacing, normal486Scanout },
    )),
    tunnel,
    techno: use('techno', () => new TechnoEffect({
      ...assets.effects.techno,
      inherited: tunnel,
      successor: panic,
      pacing: resolvedPacing, normal486Scanout,
    })),
    panic,
    forest,
    lens,
    plz: use('plz', () => new PlasmaEffect(assets.effects.plz, {
      pacing: resolvedPacing, normal486Scanout,
    })),
    dots: use('dots', () => new DotsEffect({
      pacing: resolvedPacing, healthy486Scanout: native486Scanout,
    })),
    water,
    coman: use('coman', () => new HeightFieldEffect(
      assets.images.heightFieldBackground,
      assets.effects.coman,
      { pacing: resolvedPacing, inherited: water, normal486Scanout: native486Scanout },
    )),
    jplogo: use('jplogo', () => (
      new JellyEffect(assets.images.jelly, { pacing: resolvedPacing, normal486Scanout: native486Scanout })
    )),
    // U2E transforms the inherited JPLOGO page before Skaven order 19.
    u2e,
    end: use('end', () => new EndLogoEffect(
      assets.images.endLogo, standaloneEnd ? null : u2e,
      { standalone: standaloneEnd, pacing: resolvedPacing, normal486Scanout: native486Scanout },
    )),
    credits,
    endscrl: use('endscrl', () => new EndScrollEffect(
      assets.endScroll, assets.endScrollFont, credits, { pacing: resolvedPacing, normal486Scanout: native486Scanout },
    )),
  });
}

export function createSecondRealityHiddenEffects(assets, { pacing = 'ideal' } = {}) {
  const resolvedPacing = getPacingProfile(pacing);
  return Object.freeze({
    ddstars: new DDStarsEffect(assets.effects.ddstars, { pacing: resolvedPacing }),
  });
}

export class SecondRealityDemo {
  constructor(assets, output = display, {
    program = SECOND_REALITY_PROGRAMS.normal,
    pacing = 'ideal',
    looping = SECOND_REALITY_LOOPING.disabled,
  } = {}) {
    if (!Object.values(SECOND_REALITY_PROGRAMS).includes(program)) {
      throw new Error(`Unknown Second Reality visual program: ${program}`);
    }
    this.program = program;
    this.pacing = getPacingProfile(pacing);
    this.looping = looping;
    this.scenes = scenesForProgram(program, this.pacing, this.looping);
    this.assets = assets;
    this.effectGraphs = new Map();
    this.screenPages = new Map();
    const initialEffects = this.createEffectsForProgram(program);
    const initialScreen = this.createScreenForProgram(program);
    this.effectGraphs.set(program, initialEffects);
    this.screenPages.set(program, initialScreen);
    // Prebuild a looping partial start's normal graph before playback. START U
    // stops directly and cannot enter that graph through browser controls.
    if (program !== SECOND_REALITY_PROGRAMS.normal
        && program !== SECOND_REALITY_PROGRAMS.hidden
        && looping === SECOND_REALITY_LOOPING.enabled) {
      const reuse = initialEffects;
      const normalEffects = this.createEffectsForProgram(
        SECOND_REALITY_PROGRAMS.normal, reuse, program,
      );
      this.effectGraphs.set(SECOND_REALITY_PROGRAMS.normal, normalEffects);
      this.screenPages.set(
        SECOND_REALITY_PROGRAMS.normal,
        this.createScreenForProgram(SECOND_REALITY_PROGRAMS.normal),
      );
    }
    this.screen = initialScreen;
    this.effectsProgram = program;
    this.effects = initialEffects;
    this.output = output;
    this.lastTime = -1;
    this.lastScene = null;
    this.lastLoopCount = null;
  }

  createEffectsForProgram(program, reuse = null, reuseProgram = null) {
    return program === SECOND_REALITY_PROGRAMS.hidden
      ? createSecondRealityHiddenEffects(this.assets, { pacing: this.pacing })
      : createSecondRealityEffects(this.assets, {
        program,
        pacing: this.pacing,
        looping: this.looping,
        reuse,
        reuseProgram,
      });
  }

  createScreenForProgram(program) {
    return program === SECOND_REALITY_PROGRAMS.hidden
      ? new IndexedFramebuffer(DDSTARS_WIDTH, DDSTARS_PHYSICAL_HEIGHT)
      : new IndexedFramebuffer();
  }

  configureEffectsProgram(program) {
    let effects = this.effectGraphs.get(program);
    let screen = this.screenPages.get(program);
    if (!effects) {
      effects = this.createEffectsForProgram(program);
      this.effectGraphs.set(program, effects);
    }
    if (!screen) {
      screen = this.createScreenForProgram(program);
      this.screenPages.set(program, screen);
    }
    this.effectsProgram = program;
    this.effects = effects;
    // DDSTARS requires a 320x400 page; normal routes begin at 320x200.
    this.screen = screen;
  }

  beginHiddenExit(exitFrame) {
    if (this.program !== SECOND_REALITY_PROGRAMS.hidden) {
      throw new Error('Only START U can return from the hidden DDSTARS route');
    }
    this.scenes = scenesForHiddenExit(exitFrame, this.pacing, this.looping);
    return this.scenes.loopStartFrame;
  }

  resetToProgramStart() {
    this.scenes = scenesForProgram(this.program, this.pacing, this.looping);
    if (this.effectsProgram !== this.program) this.configureEffectsProgram(this.program);
    this.reset(0, { allGraphs: true });
  }

  // allGraphs also clears inactive route state; shared effects reset once.
  reset(time = 0, { allGraphs = false } = {}) {
    this.screen.clear(0);
    this.screen.clearPresentationFrame();
    this.lastTime = time;
    this.lastScene = null;
    this.lastLoopCount = null;
    const resetEffects = new Set();
    const graphs = allGraphs && this.effectGraphs
      ? this.effectGraphs.values() : [this.effects];
    for (const graph of graphs) {
      for (const effect of Object.values(graph)) resetEffects.add(effect);
    }
    for (const effect of resetEffects) effect.reset?.();
  }

  // rewind() may retain bounded seek anchors; loader resets discard them.
  rewind(time = 0) {
    this.screen.clear(0);
    this.screen.clearPresentationFrame();
    this.lastTime = time;
    this.lastScene = null;
    this.lastLoopCount = null;
    for (const effect of Object.values(this.effects)) {
      if (effect.rewind) effect.rewind();
      else effect.reset?.();
    }
  }

  render(time) {
    // One active scene table covers static programs and hidden-return routes.
    const scene = sceneAtInScenes(time, this.scenes);
    // Forward jumps retain deterministic state; backward jumps rebuild it. The
    // tolerance absorbs small clock regressions at transport edges.
    const loopStartTime = this.scenes.loopStartFrame == null
      ? null : this.scenes.loopStartFrame / SECOND_REALITY_SAMPLE_RATE;
    const enteredFullRouteAfterPartialStart = loopStartTime > 0
      && this.lastTime < loopStartTime && time >= loopStartTime;
    const wrappedLoaderLoop = this.lastLoopCount !== null
      && scene.loopCount !== this.lastLoopCount;
    const routeProgram = loopStartTime > 0 && scene.frame >= this.scenes.loopStartFrame
      ? SECOND_REALITY_PROGRAMS.normal : this.program;
    const reconfiguredRoute = routeProgram !== this.effectsProgram;
    if (reconfiguredRoute) {
      // U2 sets whattorun=07fh at the join, replacing standalone constructors.
      this.configureEffectsProgram(routeProgram);
    }
    const movedBackwards = time + 0.05 < this.lastTime;
    const restartedGraph = reconfiguredRoute
      || enteredFullRouteAfterPartialStart || wrappedLoaderLoop;
    if (reconfiguredRoute && movedBackwards) {
      // Backward route changes restore retained caches rather than reset them.
      this.rewind(time);
    } else if (restartedGraph) {
      // Loader loop restarts reset the graph as one executable chain.
      this.reset(time);
    } else if (movedBackwards) {
      this.rewind(time);
    }
    this.screen.clearPresentationFrame();
    if (scene.renderer === 'loader-fade') {
      // VMODE.ASM:9-38 intercepts DDSTARS's mode-3 request, preserving its
      // scanout through the fade. Rebuild the held page after skips or rewinds.
      if (this.lastScene !== scene.id) {
        const effect = this.effects[HIDDEN_SCENE.renderer];
        if (!effect) throw new Error('The DDSTARS loader fade has no inherited renderer');
        effect.render(this.screen, scene.fadeStartFrame / SECOND_REALITY_SAMPLE_RATE, scene);
      }
    } else {
      const effect = this.effects[scene.renderer];
      if (!effect) throw new Error(`No renderer for Second Reality part: ${scene.renderer}`);
      effect.render(this.screen, scene.localTime, scene);
      const presentationFrame = effect.presentationFrame?.(scene.localTime, scene);
      if (presentationFrame) {
        this.screen.setPresentationFrame(
          presentationFrame.pixels, presentationFrame.width, presentationFrame.height,
          {
            paletteEvents: presentationFrame.paletteEvents ?? null,
            resolvedRgb6: presentationFrame.resolvedRgb6 ?? null,
          },
        );
      }
    }
    if (this.output) present(this.output, this.screen);
    this.lastTime = time;
    this.lastScene = scene.id;
    this.lastLoopCount = scene.loopCount;
  }
}

let demo = null;
let music = null;
let started = false;
let starting = false;
let startGeneration = 0;
let failed = false;
const applicationAbort = new AbortController();
let wakeLock = null;
let wakeLockPending = false;
let wakeLockVersion = 0;
let launcherFadeVersion = 0;

function showLauncher() {
  launcherFadeVersion += 1;
  boot.classList.remove('is-hiding', 'is-hidden');
}

function hideLauncher() {
  const version = ++launcherFadeVersion;
  boot.classList.add('is-hiding', 'is-hidden');
  const finish = () => {
    if (version === launcherFadeVersion && boot.classList.contains('is-hidden')) {
      boot.classList.remove('is-hiding');
    }
  };
  if (globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    finish();
    return;
  }
  const onEnd = (event) => {
    if (event.target !== boot || event.propertyName !== 'opacity') return;
    boot.removeEventListener('transitionend', onEnd);
    finish();
  };
  boot.addEventListener('transitionend', onEnd);
  globalThis.setTimeout(() => {
    boot.removeEventListener('transitionend', onEnd);
    finish();
  }, 600);
}

function setRuntimePrompt(message = '') {
  if (!runtimeStatus) return;
  runtimeStatus.textContent = message;
  runtimeStatus.classList.toggle('is-visible', Boolean(message));
}

function setVisibilityPrompt(visible) {
  setRuntimePrompt(visible ? 'PAUSED WHILE HIDDEN · PRESS SPACE TO RESUME' : '');
}

const visibilityPlayback = createSecondRealityVisibilityController({
  getMusic: () => music,
  isStarted: () => started,
  hasFailed: () => failed,
  isHidden: () => Boolean(document.hidden),
  updateLock: updateWakeLock,
  setPrompt: setVisibilityPrompt,
  report: (error) => {
    if (music?.error) fail(music.error);
    else if (error?.name !== 'AbortError') console.error(error);
  },
});

function clearDisplay() {
  // Blank the current native raster selected by present().
  display.fillStyle = '#000';
  display.fillRect(0, 0, display.canvas.width, display.canvas.height);
}

async function updateWakeLock() {
  const version = ++wakeLockVersion;
  const musicRunning = started && music && !music.paused;
  const shouldLock = musicRunning && !document.hidden;
  if (!shouldLock) {
    wakeLock?.release().catch(() => {});
    wakeLock = null;
    return;
  }
  if (!navigator.wakeLock || wakeLock || wakeLockPending) return;
  wakeLockPending = true;
  try {
    const lock = await navigator.wakeLock.request('screen');
    const stillNeeded = !document.hidden && started && music && !music.paused;
    if (!stillNeeded) await lock.release();
    else {
      wakeLock = lock;
      lock.addEventListener('release', () => {
        if (wakeLock === lock) wakeLock = null;
      }, { once: true });
    }
  } catch {
    // Wake-lock failures are non-fatal.
  } finally {
    wakeLockPending = false;
    if (version !== wakeLockVersion) updateWakeLock();
  }
}

function frame(animationTime) {
  try {
    const presentationTime = presentationClock.observe(animationTime, performance.now());
    // Sample every display refresh. A separate 60 Hz wall-clock gate drops
    // authored 70 Hz pages even when the display can show all of them.
    if (started && demo && music) {
      const time = presentationTime === null
        ? music.currentTime : music.positionAtPresentationTime(presentationTime);
      if (Math.abs(time - demo.lastTime) > 0.0001) demo.render(time);
    }
  } catch (error) {
    fail(error);
  }
  requestAnimationFrame(frame);
}

async function stopToTitle() {
  startGeneration += 1;
  starting = false;
  started = false;
  setRuntimePrompt('');
  const wasMuted = music?.muted ?? false;
  // Gate audio before awaiting the worklet reset.
  music?.setMuted(true);
  visibilityPlayback.cancel();
  try {
    await music?.resetForTitle();
  } catch (error) {
    fail(music?.error ?? error);
    return;
  }
  music?.setMuted(wasMuted);
  demo?.resetToProgramStart();
  await updateWakeLock();
  startButton.disabled = !music;
  startButton.textContent = selectedStartLabel;
  loadStatus.textContent = '';
  clearDisplay();
  showLauncher();
}

function fail(error) {
  if (failed) {
    console.error(error);
    return;
  }
  failed = true;
  applicationAbort.abort(error);
  startGeneration += 1;
  starting = false;
  started = false;
  setRuntimePrompt('');
  // Fatal paths fail closed during loading and playback.
  disposeMusicAfterFailure(music);
  visibilityPlayback.cancel();
  updateWakeLock();
  startButton.disabled = true;
  startButton.textContent = 'LOAD FAILED';
  loadStatus.textContent = error instanceof Error ? error.message : String(error);
  clearDisplay();
  showLauncher();
  console.error(error);
}

async function seekBy(seconds) {
  await music.seekBy(seconds);
}

async function toggleFullscreen() {
  if (document.fullscreenElement) await document.exitFullscreen();
  else if (stage.requestFullscreen) await stage.requestFullscreen();
}

function takeScreenshot() {
  const time = String(Math.floor(music.currentTime * 100)).padStart(6, '0');
  downloadCanvas(canvas, `second-reality-${time}.png`);
}

if (canvas && display && stage && boot && startButton && loadStatus) {
  for (const link of programModeLinks) {
    const command = PROGRAM_LOADER_STARTS[link.dataset.program];
    if (command) {
      link.setAttribute(
        'href',
        secondRealityStartHref(globalThis.location?.search ?? '', command),
      );
    }
    if (link.dataset.program === selectedProgram) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  startButton.addEventListener('click', async () => {
    if (failed || starting || started || !demo || !music) return;
    const generation = ++startGeneration;
    starting = true;
    startButton.disabled = true;
    visibilityPlayback.cancel();
    try {
      const current = await beginSecondRealityPlayback(music, {
        hasFailed: () => failed || generation !== startGeneration,
        setStarted: (value) => { started = value; },
        isStarted: () => started,
        updateLock: updateWakeLock,
      });
      if (generation !== startGeneration || !current || failed) return;
      starting = false;
      demo.resetToProgramStart();
      demo.render(0);
      hideLauncher();
      loadStatus.textContent = '';
      if (document.hidden) await visibilityPlayback.handle(true);
    } catch (error) {
      if (generation !== startGeneration || failed) return;
      if (music.error) {
        fail(music.error);
        return;
      }
      started = false;
      await updateWakeLock();
      startButton.disabled = false;
      startButton.textContent = selectedStartLabel;
      loadStatus.textContent = error instanceof Error ? error.message : String(error);
      showLauncher();
      console.error(error);
    } finally {
      if (generation === startGeneration) starting = false;
    }
  });

  globalThis.addEventListener('keydown', async (event) => {
    if (!music) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    try {
      if (event.code === 'Escape' && secondRealityCanStopPlayback(started, starting)) {
        // Fullscreen owns the first Escape press.
        if (document.fullscreenElement) return;
        event.preventDefault();
        await stopToTitle();
        return;
      }
      if (!started) return;
      if (event.code === 'Space') {
        event.preventDefault();
        await toggleSecondRealityPlaybackFromGesture(
          music, visibilityPlayback, () => Boolean(document.hidden),
        );
        await updateWakeLock();
      } else if (event.code === 'ArrowLeft') {
        event.preventDefault();
        await seekBy(-5);
      } else if (event.code === 'ArrowRight') {
        event.preventDefault();
        await seekBy(5);
      } else if (event.code === 'KeyF') {
        await toggleFullscreen();
      } else if (event.code === 'PrintScreen') {
        takeScreenshot();
      }
    } catch (error) {
      if (error?.name === 'AbortError') return;
      // Auxiliary-control failures are non-fatal unless audio also failed.
      if (music.error) fail(music.error);
      else console.error(error);
    }
  });

  document.addEventListener('visibilitychange', () => {
    visibilityPlayback.handle(document.hidden);
  });

  clearDisplay();
  requestAnimationFrame(frame);

  try {
    music = new SecondRealityMusic({
      program: selectedProgram,
      pacing: selectedPacing.id,
      looping: selectedLooping,
    });
    // Attach the error listener before awaiting visual assets.
    music.addEventListener('error', (event) => fail(event.detail));
    music.addEventListener('progress', (event) => {
      if (!failed) loadStatus.textContent = `Preparing audio · ${Math.round(event.detail.fraction * 100)}%`;
    });
    music.addEventListener('complete', () => {
      // Completion is emitted only after EOF crosses device buffers.
      if (!failed && started) stopToTitle().catch(fail);
    });
    const [assets] = await Promise.all([
      loadSecondRealityAssets(({ completed, total, path }) => {
        // Ignore progress that arrives after a concurrent load failure.
        if (!failed) loadStatus.textContent = `${completed}/${total} · ${path}`;
      }, { signal: applicationAbort.signal }),
      music.ready,
    ]);
    // Recheck audio after both initialization branches settle.
    if (!failed) {
      if (music.error) throw music.error;
      demo = new SecondRealityDemo(assets, display, {
        program: selectedProgram,
        pacing: selectedPacing,
        looping: selectedLooping,
      });
      demo.render(0);
      startButton.disabled = false;
      startButton.textContent = selectedStartLabel;
      loadStatus.textContent = '';
    }
  } catch (error) {
    fail(error);
  }
}
