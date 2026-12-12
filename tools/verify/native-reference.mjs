import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { basename } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';

export async function fileSha256(file) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

export async function readNativeTrace(file) {
  const hash = createHash('sha256'), stream = fs.createReadStream(file);
  stream.on('data', chunk => hash.update(chunk));
  const videos = new Map(), dispatches = new Map();
  for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
    if (!line.includes('"event":"video_frame"') && !line.includes('"event":"loader_dispatch"')) continue;
    const e = JSON.parse(line);
    if (e.event === 'loader_dispatch') {
      assert.ok(!dispatches.has(e.process), `Duplicate process dispatch ${e.process}`);
      dispatches.set(e.process, e.picMs);
    } else {
      const name = basename(e.file), frames = videos.get(name) ?? [];
      assert.equal(e.frame, frames.length, `Contiguous captured frames in ${name}`);
      assert.ok(Number.isFinite(e.picMs) && (!frames.length || e.picMs > frames.at(-1).picMs), `Strict native clock order in ${name}`);
      frames.push({ frame: e.frame, picMs: e.picMs, verticalMs: e.verticalMs,
        process: e.process, width: e.width, height: e.height });
      videos.set(name, frames);
    }
  }
  return { sha256: hash.digest('hex'), videos, dispatches };
}

export function validateFrameInventory(frames, expected = null) {
  assert.ok(frames.length > 0, 'No decoded reference frames');
  const { width, height } = frames[0];
  assert.ok(Number.isSafeInteger(width) && width > 0 && Number.isSafeInteger(height) && height > 0);
  for (let i = 0; i < frames.length; i++) {
    assert.equal(frames[i].width, width, `Variable reference width at frame ${i}`);
    assert.equal(frames[i].height, height, `Variable reference height at frame ${i}`);
    assert.ok(Number.isFinite(frames[i].pts), `Missing reference PTS at frame ${i}`);
    if (i) assert.ok(frames[i].pts > frames[i - 1].pts, `Nonmonotonic reference PTS at frame ${i}`);
    if (expected) {
      assert.equal(frames[i].width, expected[i]?.width, `Trace width at frame ${i}`);
      assert.equal(frames[i].height, expected[i]?.height, `Trace height at frame ${i}`);
    }
  }
  if (expected) assert.equal(frames.length, expected.length, 'Complete trace/reference frame coverage');
  return { width, height, frames: frames.length };
}

export function videoInventory(file, expected = null) {
  const probe = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries',
    'frame=width,height,best_effort_timestamp', '-of', 'json', file], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  assert.equal(probe.status, 0, probe.stderr || 'ffprobe failed');
  const frames = JSON.parse(probe.stdout).frames.map(f => ({ width: f.width, height: f.height, pts: Number(f.best_effort_timestamp) }));
  return validateFrameInventory(frames, expected);
}

/** The last independently recorded frame whose completion is no later than the sample. */
export function completedFrameAt(frames, picMs) {
  assert.ok(Number.isFinite(picMs));
  let low = 0, high = frames.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (frames[middle].mappedPicMs <= picMs + 1e-7) low = middle + 1;
    else high = middle;
  }
  assert.ok(low > 0, 'Reference sample precedes the first completed healthy frame');
  return frames[low - 1];
}

export async function* decodeRgb(file, inventory) {
  const decoder = spawn('ffmpeg', ['-v', 'error', '-i', file, '-map', '0:v:0',
    '-fps_mode', 'passthrough', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = once(decoder, 'close');
  let stderr = '', pending = Buffer.alloc(0), count = 0, finished = false;
  decoder.stderr.on('data', chunk => { stderr += chunk; });
  const bytes = inventory.width * inventory.height * 3;
  try {
    for await (const chunk of decoder.stdout) {
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      let offset = 0;
      while (pending.length - offset >= bytes) {
        assert.ok(count < inventory.frames, 'Decoder emitted more frames than the validated inventory');
        yield { index: count++, rgb: pending.subarray(offset, offset + bytes) };
        offset += bytes;
      }
      pending = pending.subarray(offset);
    }
    assert.equal((await exited)[0], 0, stderr);
    assert.equal(pending.length, 0, 'Trailing incomplete RGB frame');
    assert.equal(count, inventory.frames, 'Decoder did not cover the complete reference stream');
    finished = true;
  } finally {
    if (!finished && decoder.exitCode === null) { decoder.kill(); await exited; }
  }
}

/** Only the original horizontal VGA duplication is accepted. */
export function nativeRaster(candidate, width, height) {
  if (candidate.width === width && candidate.height === height) return candidate;
  if (width !== 640 || height !== 400 || candidate.width !== 320 || candidate.height !== 400) return candidate;
  const rgb = Buffer.alloc(width * height * 3);
  for (let p = 0; p < 320 * 400; p++) {
    const source = p * 3, target = p * 6;
    rgb[target] = rgb[target + 3] = candidate.rgb[source];
    rgb[target + 1] = rgb[target + 4] = candidate.rgb[source + 1];
    rgb[target + 2] = rgb[target + 5] = candidate.rgb[source + 2];
  }
  return { ...candidate, width, height, rgb, expansion: 'Exact horizontal VGA pixel duplication' };
}
