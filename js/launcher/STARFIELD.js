const STAR_COLORS = Object.freeze([
  '#718de6', '#7897ff', '#8aa5ff', '#9ab3ff', '#b8caff', '#dce8ff',
]);

function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

export function createLauncherStars(count = 500, seed = 0x19930730) {
  const random = seededRandom(seed);
  return Object.freeze(Array.from({ length: count }, () => {
    const bright = random() < 0.009;
    return Object.freeze({
      x: 0.004 + random() * 0.992,
      y: Math.pow(random(), 1.45) * 0.62,
      size: bright ? 1.5 + random() * 0.75 : 0.5 + random() * 0.7,
      alpha: bright ? 0.88 + random() * 0.12 : 0.48 + random() * 0.5,
      color: bright ? '#fff' : STAR_COLORS[Math.floor(random() * STAR_COLORS.length)],
      bright,
    });
  }));
}

export const LAUNCHER_STARS = createLauncherStars();

export function launcherStarPixelRatio(width, height, devicePixelRatio = 1) {
  const area = Math.max(1, width * height * 2);
  const desired = Math.max(0.125, Math.min(2, Number(devicePixelRatio) || 1));
  return Math.max(0.125, Math.min(
    desired,
    Math.sqrt(12_000_000 / area),
    8192 / Math.max(1, width * 2),
    4096 / Math.max(1, height),
  ));
}

export function drawLauncherStars(
  canvas, width, height, devicePixelRatio = 1, stars = LAUNCHER_STARS,
) {
  if (!(width > 0 && height > 0)) return null;
  const requestedRatio = launcherStarPixelRatio(width, height, devicePixelRatio);
  const tilePixels = Math.max(1, Math.round(width * requestedRatio));
  const ratio = tilePixels / width;
  canvas.width = tilePixels * 2;
  canvas.height = Math.max(1, Math.round(height * ratio));

  const context = canvas.getContext('2d', { alpha: true });
  if (!context) return null;
  const pixel = 1 / ratio;
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, width * 2, height);
  context.imageSmoothingEnabled = false;

  for (const star of stars) {
    const x = Math.round(star.x * width * ratio) / ratio;
    const y = Math.round(star.y * height * ratio) / ratio;
    const size = Math.max(pixel, Math.round(star.size * 2 * ratio) / ratio);
    context.fillStyle = star.color;
    context.globalAlpha = star.alpha;
    context.fillRect(x - size / 2, y - size / 2, size, size);
  }

  context.globalAlpha = 1;
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.drawImage(
    canvas, 0, 0, tilePixels, canvas.height,
    tilePixels, 0, tilePixels, canvas.height,
  );
  return Object.freeze({ width, height, pixelRatio: ratio, stars: stars.length });
}

export function observeLauncherStars(canvas, host = globalThis) {
  const container = canvas.parentElement;
  if (!container) return () => {};
  let timer = null;
  let previous = '';

  const render = () => {
    timer = null;
    const width = container.clientWidth;
    const height = container.clientHeight;
    const ratio = host.devicePixelRatio || 1;
    const signature = `${width}x${height}@${ratio}`;
    if (signature === previous) return;
    previous = signature;
    drawLauncherStars(canvas, width, height, ratio);
  };
  const schedule = () => {
    if (timer !== null) host.clearTimeout(timer);
    timer = host.setTimeout(render, 80);
  };

  render();
  const observer = typeof host.ResizeObserver === 'function'
    ? new host.ResizeObserver(schedule) : null;
  observer?.observe(container);
  host.addEventListener?.('resize', schedule, { passive: true });

  return () => {
    observer?.disconnect();
    host.removeEventListener?.('resize', schedule);
    if (timer !== null) host.clearTimeout(timer);
  };
}
