import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { loadSecondRealityAssets } from '../../js/ASSETS.js';
import { SecondRealityDemo } from '../../js/SECONDREALITY.js';
import { sceneAtInScenes } from '../../js/TIMELINE.js';
import { resolveIndexedRaster6, vga6ToRgb8 } from '../../js/runtime/VGA.js';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const PROGRAMS = { 1: 'normal', 2: 'start2', 3: 'start3', 4: 'start4', 5: 'start5', U: 'hidden' };

export function args(argv = process.argv.slice(2)) {
  const result = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) throw new Error(`Expected --option, got ${argv[i]}`);
    const key = argv[i].slice(2);
    result[key] = argv[i + 1] !== undefined && !argv[i + 1].startsWith('--') ? argv[++i] : true;
  }
  return result;
}

export function number(value, fallback, name) {
  const result = value === undefined ? fallback : Number(value);
  if (!Number.isFinite(result)) throw new Error(`${name} must be a finite number`);
  return result;
}

export async function createRenderer({ program = '1', machine = '486dx33', page = false } = {}) {
  const route = PROGRAMS[String(program).toUpperCase()] ?? program;
  if (!Object.values(PROGRAMS).includes(route)) throw new Error(`Unknown program: ${program}`);
  if (!['486dx33', '386dx33', 'ideal'].includes(machine)) throw new Error(`Unknown machine: ${machine}`);
  // Local files pass through the production asset decoders without HTTP.
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (resource) => {
    const path = resolve(ROOT, String(resource));
    if (!path.startsWith(`${ROOT}/data/`)) throw new Error(`Unexpected asset path: ${resource}`);
    return new Response(await readFile(path));
  };
  let assets;
  try { assets = await loadSecondRealityAssets(); }
  finally { globalThis.fetch = originalFetch; }
  const demo = new SecondRealityDemo(assets, null, { program: route, pacing: machine });
  return {
    demo, program: route, machine, page,
    render(time) {
      if (!Number.isFinite(time) || time < 0) throw new Error(`Invalid render time: ${time}`);
      demo.render(time);
      const screen = demo.screen;
      const frame = (!page && screen.presentationFrame) || screen;
      const rgb6 = frame.resolvedRgb6
        ?? resolveIndexedRaster6(frame.pixels, screen.palette, frame.paletteEvents ?? []);
      const rgb = Buffer.alloc(rgb6.length);
      for (let i = 0; i < rgb.length; i++) rgb[i] = vga6ToRgb8(rgb6[i]);
      const scene = sceneAtInScenes(time, demo.scenes);
      return {
        width: frame.width, height: frame.height, rgb, rgb6: Buffer.from(rgb6),
        indices: Buffer.from(frame.pixels), palette: Buffer.from(screen.palette),
        paletteEvents: frame.paletteEvents ?? [],
        time, audioFrame: scene.frame, scene: scene.id, localTime: scene.localTime,
        presentation: !page && Boolean(screen.presentationFrame),
      };
    },
  };
}

export function sha256(bytes) { return createHash('sha256').update(bytes).digest('hex'); }

export function codeState() {
  const revision = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' });
  const changes = spawnSync('git', ['diff', 'HEAD', '--', 'js', 'data', 'index.html'], { cwd: ROOT });
  const untracked = spawnSync('git', ['ls-files', '--others', '--exclude-standard', '-z', '--', 'js', 'data', 'index.html'], { cwd: ROOT, encoding: 'utf8' });
  if (revision.status !== 0 || changes.status !== 0 || untracked.status !== 0) throw new Error('Cannot record repository version');
  const untrackedProduction = untracked.stdout.split('\0').filter(Boolean).sort().map(path => ({ path, sha256: sha256(readFileSync(resolve(ROOT, path))) }));
  return { revision: revision.stdout.trim(), productionDiffSha256: sha256(changes.stdout), untrackedProduction, productionModified: changes.stdout.length !== 0 || untrackedProduction.length !== 0 };
}

const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]);
  let crc = 0xffffffff;
  for (const byte of body) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length); body.copy(out, 4); out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, out.length - 4);
  return out;
}
export function png(rgb, width, height) {
  if (rgb.length !== width * height * 3) throw new Error('Invalid RGB length');
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
  const rows = Buffer.alloc(height * (width * 3 + 1));
  for (let y = 0; y < height; y++) rgb.copy(rows, y * (width * 3 + 1) + 1, y * width * 3, (y + 1) * width * 3);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

export async function saveFrame(frame, directory, stem, { raw = false } = {}) {
  await mkdir(directory, { recursive: true });
  await writeFile(resolve(directory, `${stem}.png`), png(frame.rgb, frame.width, frame.height));
  const { rgb, rgb6, indices, palette, ...metadata } = frame;
  const entry = { ...metadata, png: `${stem}.png`, sha256: sha256(rgb) };
  if (raw) {
    for (const [extension, bytes] of Object.entries({ rgb, rgb6, indices, palette })) {
      if (bytes) await writeFile(resolve(directory, `${stem}.${extension}`), bytes);
    }
    Object.assign(entry, { rgb: `${stem}.rgb`, rgb6: `${stem}.rgb6`, indices: `${stem}.indices`, palette: `${stem}.palette` });
  }
  return entry;
}

export function probe(path) {
  const result = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_streams', '-show_format', '-of', 'json', path], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(result.stderr || result.error?.message || 'ffprobe failed');
  const data = JSON.parse(result.stdout);
  if (!data.streams[0]) throw new Error('No video stream');
  return { ...data.streams[0], format: data.format };
}
export function readImage(path) {
  const info = probe(path);
  const result = spawnSync('ffmpeg', ['-v', 'error', '-i', path, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(String(result.stderr || result.error?.message || 'ffmpeg failed'));
  return { width: info.width, height: info.height, rgb: result.stdout };
}

export function expand(frame, width, height) {
  if (frame.width === width && frame.height === height) return frame;
  const sx = width / frame.width, sy = height / frame.height;
  if (!Number.isInteger(sx) || !Number.isInteger(sy) || sx < 1 || sy < 1) {
    throw new Error(`Cannot exactly expand ${frame.width}x${frame.height} to ${width}x${height}`);
  }
  const rgb = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const src = ((Math.floor(y / sy) * frame.width) + Math.floor(x / sx)) * 3;
    const dst = (y * width + x) * 3;
    rgb[dst] = frame.rgb[src]; rgb[dst + 1] = frame.rgb[src + 1]; rgb[dst + 2] = frame.rgb[src + 2];
  }
  return { ...frame, width, height, rgb, expansion: { x: sx, y: sy } };
}

export function commonRaster(reference, candidate) {
  const width = Math.max(reference.width, candidate.width);
  const height = Math.max(reference.height, candidate.height);
  return { reference: expand(reference, width, height), candidate: expand(candidate, width, height) };
}

export function compare(reference, candidate, { difference = true } = {}) {
  if (reference.width !== candidate.width || reference.height !== candidate.height) {
    return { exact: false, dimensionMismatch: true, referenceSize: [reference.width, reference.height], candidateSize: [candidate.width, candidate.height] };
  }
  const a = reference.rgb, b = candidate.rgb;
  if (a.length !== b.length || a.length !== reference.width * reference.height * 3) throw new Error('Invalid RGB frame length');
  let changedPixels = 0, changedChannels = 0, abs = 0, squared = 0, maxError = 0;
  let x0 = reference.width, y0 = reference.height, x1 = -1, y1 = -1;
  const diff = difference ? Buffer.alloc(a.length) : undefined;
  for (let p = 0; p < a.length; p += 3) {
    if (a[p] === b[p] && a[p + 1] === b[p + 1] && a[p + 2] === b[p + 2]) continue;
    let changed = false;
    for (let c = 0; c < 3; c++) {
      const error = Math.abs(a[p + c] - b[p + c]);
      if (diff) diff[p + c] = error;
      if (error) { changed = true; changedChannels++; }
      abs += error; squared += error * error; maxError = Math.max(maxError, error);
    }
    if (changed) {
      changedPixels++;
      const x = (p / 3) % reference.width, y = Math.floor(p / 3 / reference.width);
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
  }
  return { exact: changedPixels === 0, changedPixels, totalPixels: a.length / 3,
    changedFraction: changedPixels / (a.length / 3), changedChannels,
    mae: abs / a.length, rmse: Math.sqrt(squared / a.length), maxError,
    bounds: changedPixels ? { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 } : null,
    diff,
  };
}
