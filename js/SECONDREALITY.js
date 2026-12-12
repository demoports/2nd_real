import { loadSecondRealityAssets } from './ASSETS.js';
import { SecondRealityMusic } from './audio/SecondRealityMusic.js';
import { usesNative486Clock } from './audio/SecondRealityNativeClock.js';
import {
  SECOND_REALITY_LOOPING, SECOND_REALITY_PROGRAMS, SECOND_REALITY_SAMPLE_RATE,
} from './audio/SecondRealityReplay.js';
import { sceneAtInScenes, scenesForProgram } from './TIMELINE.js';
import { getPacingProfile } from './runtime/PACING.js';
import { AnimationFramePresentationClock } from './runtime/PRESENTATION.js';
import {
  IndexedFramebuffer, context2d, downloadCanvas, present,
} from './runtime/VGA.js';
import { observeLauncherStars } from './launcher/STARFIELD.js';
import { BegLogoEffect } from './parts/BEG.js';
import { CreditsEffect } from './parts/CREDITS.js';
import { EndLogoEffect } from './parts/END.js';
import { EndScrollEffect } from './parts/ENDSCRL.js';
import { JellyEffect } from './parts/JPLOGO.js';
import { PanicEffect } from './parts/PANIC.js';
import { PraxisEffect } from './parts/PAM.js';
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

const PROGRAM_LOADER_STARTS = Object.fromEntries(
  Object.entries(LOADER_START_PROGRAMS).map(([command, program]) => [program, command]),
);

function secondRealityProgramFromSearch(search = '') {
  const params = new URLSearchParams(String(search));
  // `hidden` aliases the loader's canonical bare U/u command.
  if (params.has('hidden')) return SECOND_REALITY_PROGRAMS.hidden;
  const start = params.get('start')?.trim().toUpperCase() ?? '1';
  return LOADER_START_PROGRAMS[start] ?? SECOND_REALITY_PROGRAMS.normal;
}

function secondRealityPacingFromSearch(search = '') {
  const params = new URLSearchParams(String(search));
  const machine = params.get('machine')?.trim().toLowerCase();
  if (machine === 'ideal') return getPacingProfile('ideal');
  if (machine === '386dx33') return getPacingProfile('386dx33');
  return getPacingProfile('486dx33');
}

function secondRealityLoopingFromSearch(search = '') {
  const value = new URLSearchParams(String(search)).get('looping')?.trim();
  if (value === String(SECOND_REALITY_LOOPING.enabled)) {
    return SECOND_REALITY_LOOPING.enabled;
  }
  if (value === String(SECOND_REALITY_LOOPING.gravis)) {
    return SECOND_REALITY_LOOPING.gravis;
  }
  return SECOND_REALITY_LOOPING.disabled;
}

function secondRealityStartHref(search = '', start = '1') {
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

function disposeMusicAfterFailure(activeMusic, report = (error) => console.error(error)) {
  if (!activeMusic) return Promise.resolve();
  try {
    // Gate output before asynchronous teardown, including visual failures.
    activeMusic.setMuted(true);
  } catch (error) {
    report(error);
  }
  try {
    return Promise.resolve(activeMusic.dispose()).catch(report);
  } catch (error) {
    report(error);
    return Promise.resolve();
  }
}

function createSecondRealityVisibilityController() {
  const report = (error) => {
    if (music?.error) fail(music.error);
    else if (error?.name !== 'AbortError') console.error(error);
  };
  let epoch = 0;
  let transitions = Promise.resolve();
  let resumeOwner = null;

  const isCurrent = (activeMusic) => activeMusic
    && activeMusic === music
    && started
    && !failed
    && !activeMusic.error;
  const refreshLock = async () => {
    try {
      await updateWakeLock();
    } catch (error) {
      report(error);
    }
  };
  const applyTransition = async ({ hidden, activeMusic, transitionEpoch }) => {
    if (transitionEpoch !== epoch) return false;

    if (hidden) {
      if (!isCurrent(activeMusic)) return false;
      if (resumeOwner === activeMusic) {
        try {
          await activeMusic.pauseForVisibility();
        } catch (error) {
          report(error);
        }
      }
      // Ignore acknowledgements from an invalidated session.
      return transitionEpoch === epoch && isCurrent(activeMusic);
    }

    // Only the latest visible state may reopen output.
    if (document.hidden) return false;
    if (!isCurrent(activeMusic)) {
      if (activeMusic === music) activeMusic?.setVisibilityBlocked(false);
      if (resumeOwner === activeMusic) resumeOwner = null;
      setVisibilityPrompt(false);
      await refreshLock();
      return false;
    }

    const visibilityPaused = resumeOwner === activeMusic;
    activeMusic?.setVisibilityBlocked(false);
    setVisibilityPrompt(visibilityPaused);
    await refreshLock();
    return visibilityPaused;
  };

  return Object.freeze({
    handle(hidden = document.hidden) {
      const activeMusic = music;
      const transition = {
        hidden: Boolean(hidden),
        activeMusic,
        transitionEpoch: epoch,
      };
      if (transition.hidden) {
        // Gate output before queued transport work.
        activeMusic?.setVisibilityBlocked(true);
        if (isCurrent(activeMusic) && !activeMusic.paused) resumeOwner = activeMusic;
        setVisibilityPrompt(false);
        refreshLock();
      }
      const result = transitions.then(() => applyTransition(transition));
      transitions = result.catch(() => {});
      return result;
    },
    releaseOwnership() {
      resumeOwner = null;
      setVisibilityPrompt(false);
    },
    async prepareGesture(activeMusic = music) {
      const gestureEpoch = epoch;
      // Drain queued transitions unless the session changes.
      let pending;
      do {
        pending = transitions;
        await pending;
      } while (pending !== transitions && gestureEpoch === epoch);
      return gestureEpoch === epoch && isCurrent(activeMusic) && !document.hidden;
    },
    cancel() {
      epoch += 1;
      resumeOwner = null;
      setVisibilityPrompt(false);
      const activeMusic = music;
      activeMusic?.setVisibilityBlocked(false);
      transitions = Promise.resolve();
      refreshLock();
    },
  });
}

async function togglePlayback() {
  if (!await visibilityPlayback.prepareGesture()) return;
  const beganPaused = music.paused;
  await music.toggle();
  // A hide during a user pause must not take ownership of that pause.
  if (document.hidden) {
    if (!beganPaused && music.paused) visibilityPlayback.releaseOwnership();
    await visibilityPlayback.handle(true);
    return;
  }
  if (!await visibilityPlayback.prepareGesture()) return;
  if (!beganPaused || !music.paused) visibilityPlayback.releaseOwnership();
}

const selectedProgram = secondRealityProgramFromSearch(globalThis.location?.search ?? '');
const selectedPacing = secondRealityPacingFromSearch(globalThis.location?.search ?? '');
const selectedLooping = secondRealityLoopingFromSearch(globalThis.location?.search ?? '');
const selectedStartLabel = selectedProgram === SECOND_REALITY_PROGRAMS.normal
  ? 'START' : `START ${PROGRAM_LOADER_STARTS[selectedProgram]}`;

function freshMode13BegPalette() {
  const palette = new Uint8ClampedArray(256 * 3);
  // Standalone BEG inherits BIOS mode 13h's white palette entry 15.
  palette.fill(252, 15 * 3, 16 * 3);
  return palette;
}

function createSecondRealityEffects(assets, {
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
  if (reuse && !normalReplacements) {
    throw new Error('Effect reuse is only valid when a partial start joins the normal route');
  }
  const use = (name, create) => {
    // Every 486 renderer needs fresh scanout state when joining the full route.
    if (!reuse || normal486Scanout || normalReplacements.has(name)) return create();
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
    assets.credits, assets.creditsFontSource,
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

function createSecondRealityHiddenEffects(assets, { pacing = 'ideal' } = {}) {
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

  resetToProgramStart() {
    if (this.effectsProgram !== this.program) this.configureEffectsProgram(this.program);
    this.reset(0, { allGraphs: true });
  }

  // allGraphs also clears inactive route state; shared effects reset once.
  reset(time = 0, { allGraphs = false } = {}) {
    this.screen.clear(0);
    this.screen.clearPresentationFrame();
    this.lastTime = time;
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
    this.lastLoopCount = null;
    for (const effect of Object.values(this.effects)) {
      if (effect.rewind) effect.rewind();
      else effect.reset?.();
    }
  }

  render(time) {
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
    const effect = this.effects[scene.renderer];
    if (!effect) throw new Error(`No renderer for Second Reality part: ${scene.renderer}`);
    effect.render(this.screen, scene.localTime, scene);
    const frame = effect.presentationFrame?.(scene.localTime, scene);
    if (frame) this.screen.setPresentationFrame(frame.pixels, frame.width, frame.height, frame);
    if (this.output) present(this.output, this.screen);
    this.lastTime = time;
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

const visibilityPlayback = createSecondRealityVisibilityController();

function clearDisplay() {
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
      await music.play();
      if (failed || generation !== startGeneration || music.error) return;
      started = true;
      await updateWakeLock();
      if (failed || generation !== startGeneration || music.error || !started) return;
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
      if (event.code === 'Escape' && (started || starting)) {
        // Fullscreen owns the first Escape press.
        if (document.fullscreenElement) return;
        event.preventDefault();
        await stopToTitle();
        return;
      }
      if (!started) return;
      if (event.code === 'Space') {
        event.preventDefault();
        await togglePlayback();
        await updateWakeLock();
      } else if (event.code === 'ArrowLeft') {
        event.preventDefault();
        await music.seekBy(-5);
      } else if (event.code === 'ArrowRight') {
        event.preventDefault();
        await music.seekBy(5);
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
        if (!failed) loadStatus.textContent = `${completed}/${total} · ${path}`;
      }, { signal: applicationAbort.signal }),
      music.ready,
    ]);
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
