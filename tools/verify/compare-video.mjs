#!/usr/bin/env node
import { mkdir, writeFile } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { args, number, createRenderer, probe, expand, commonRaster, compare, png, codeState } from './common.mjs';

const options = args();
if (options.help || !options.video || options.offset === undefined) {
  console.log('node tools/verify/compare-video.mjs --video reference.avi --offset PORT_SECONDS_AT_VIDEO_ZERO [--scale-time 1] [--program 1] [--machine 486dx33] [--expand-port] [--start-frame 0] [--frames N] [--out /tmp/comparison]\nEvery decoded frame is compared at portTime = offset + videoPTS * scaleTime. No alignment search, tolerance, filtering, or dropped frames. --page compares underlying completed pages; default compares production presentation. Exit 0 only if every selected frame matches exactly.');
  process.exit(options.help ? 0 : 2);
}
const video = resolve(options.video), info = probe(video);
const offset = number(options.offset, 0, 'offset'), scaleTime = number(options['scale-time'], 1, 'scale-time');
const startFrame = number(options['start-frame'], 0, 'start-frame');
const count = number(options.frames, Number.MAX_SAFE_INTEGER, 'frames');
if (!Number.isInteger(startFrame) || startFrame < 0 || !Number.isInteger(count) || count < 1 || scaleTime <= 0) throw new Error('Invalid frame range or time scale');
const timestamps = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'frame=best_effort_timestamp,width,height', '-of', 'json', video], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
if (timestamps.status !== 0) throw new Error(timestamps.stderr || 'ffprobe timestamps failed');
const [timeBaseNumerator, timeBaseDenominator] = info.time_base.split('/').map(Number);
if (!(timeBaseNumerator > 0 && timeBaseDenominator > 0)) throw new Error('Invalid video time base');
const probedFrames = JSON.parse(timestamps.stdout).frames;
if (probedFrames.some(frame => frame.width !== info.width || frame.height !== info.height)) {
  throw new Error('Variable-resolution video is unsupported: split it at mode changes without resizing');
}
// Use integer PTS and the rational time base, avoiding ffprobe's six-decimal display rounding.
const pts = probedFrames.map(frame => Number(frame.best_effort_timestamp) * timeBaseNumerator / timeBaseDenominator);
if (!pts.length || pts.some(time => !Number.isFinite(time))) throw new Error('Video lacks reliable frame timestamps');
if (pts.some((time, i) => i && time <= pts[i - 1])) throw new Error('Video frame timestamps are not strictly increasing');
if (startFrame >= pts.length) throw new Error('Requested start-frame is beyond EOF');
if (count !== Number.MAX_SAFE_INTEGER && count > pts.length - startFrame) throw new Error('Requested frame count exceeds the available reference frames');
const code = codeState();
const renderer = await createRenderer(options);
const out = resolve(options.out ?? '/tmp/second-reality-video-comparison');
await mkdir(out, { recursive: true });
const metricsFile = createWriteStream(resolve(out, 'frames.jsonl'));
const summary = {
  version: 1, code, video, program: renderer.program, machine: renderer.machine, page: renderer.page,
  alignment: { formula: 'portTime = offset + videoPTS * scaleTime', offset, scaleTime },
  expandPort: Boolean(options['expand-port']), commonRaster: Boolean(options['common-raster']), referenceSize: [info.width, info.height],
  referenceCodec: info.codec_name, referenceFrameCount: pts.length,
  requestedStartFrame: startFrame, requestedFrameCount: count === Number.MAX_SAFE_INTEGER ? null : count,
  comparedFrames: 0, exactFrames: 0, dimensionMismatches: 0, changedPixels: 0, totalPixels: 0,
  scenes: {},
};
const examples = new Map();
const midpointExamples = new Map();
const sceneMidpoints = new Map(renderer.demo.scenes.map(scene => [scene.id, (scene.endTime - scene.startTime) / 2]));
const decoder = spawn('ffmpeg', ['-v', 'error', '-i', video, '-map', '0:v:0', '-fps_mode', 'passthrough', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { stdio: ['ignore', 'pipe', 'pipe'] });
let decoderError = '';
decoder.stderr.on('data', chunk => { decoderError += chunk.toString(); });
const exited = once(decoder, 'close');
const frameBytes = info.width * info.height * 3;
let pending = Buffer.alloc(0), index = 0, stoppedEarly = false, readCompleted = false;
try {
  outer: for await (const chunk of decoder.stdout) {
    pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    let used = 0;
    while (pending.length - used >= frameBytes) {
      let reference = { width: info.width, height: info.height, rgb: pending.subarray(used, used + frameBytes) };
      used += frameBytes;
      if (index >= pts.length) throw new Error('Decoded more frames than ffprobe reported');
      const time = offset + pts[index] * scaleTime;
      if (index >= startFrame) {
        if (time < 0) throw new Error(`Negative mapped time at frame ${index}; choose --start-frame or correct --offset`);
        let candidate = renderer.render(time);
        const nativeSize = [candidate.width, candidate.height];
        if (options['common-raster']) {
          try { ({ reference, candidate } = commonRaster(reference, candidate)); } catch { /* report incompatible dimensions */ }
        }
        if (options['expand-port']) {
          // A scene boundary may temporarily produce incompatible modes; log it as a mismatch.
          try { candidate = expand(candidate, reference.width, reference.height); } catch { /* dimensions reported below */ }
        }
        const { diff, ...metrics } = compare(reference, candidate, { difference: false });
        const record = { frame: index, videoTime: pts[index], portTime: time,
          scene: candidate.scene, localTime: candidate.localTime, nativeSize,
          referenceExpansion: reference.expansion ?? null, expansion: candidate.expansion ?? null, ...metrics };
        if (!metricsFile.write(`${JSON.stringify(record)}\n`)) await once(metricsFile, 'drain');
        summary.comparedFrames++;
        summary.exactFrames += Number(metrics.exact);
        summary.dimensionMismatches += Number(Boolean(metrics.dimensionMismatch));
        summary.changedPixels += metrics.changedPixels ?? 0;
        summary.totalPixels += metrics.totalPixels ?? 0;
        const scene = summary.scenes[candidate.scene] ??= {
          firstFrame: index, lastFrame: index, frames: 0, exactFrames: 0, dimensionMismatches: 0,
          minRmse: null, maxRmse: null, rmseSum: 0, changedPixels: 0, totalPixels: 0,
        };
        scene.lastFrame = index; scene.frames++; scene.exactFrames += Number(metrics.exact);
        scene.dimensionMismatches += Number(Boolean(metrics.dimensionMismatch));
        scene.changedPixels += metrics.changedPixels ?? 0; scene.totalPixels += metrics.totalPixels ?? 0;
        if (metrics.rmse !== undefined) {
          scene.minRmse = scene.minRmse === null ? metrics.rmse : Math.min(scene.minRmse, metrics.rmse);
          scene.maxRmse = scene.maxRmse === null ? metrics.rmse : Math.max(scene.maxRmse, metrics.rmse);
          scene.rmseSum += metrics.rmse;
          const previous = examples.get(candidate.scene);
          if (!previous || metrics.rmse > previous.metrics.rmse) {
            examples.set(candidate.scene, { reference: { ...reference, rgb: Buffer.from(reference.rgb) }, candidate, metrics: record });
          }
          const distance = Math.abs(candidate.localTime - sceneMidpoints.get(candidate.scene));
          if (!midpointExamples.has(candidate.scene) || distance < midpointExamples.get(candidate.scene).distance) {
            midpointExamples.set(candidate.scene, { reference: { ...reference, rgb: Buffer.from(reference.rgb) }, candidate, metrics: record, distance });
          }
        }
        if (summary.comparedFrames % 1000 === 0) console.error(`${summary.comparedFrames} frames; ${summary.exactFrames} exact; ${candidate.scene}`);
        if (summary.comparedFrames >= count) {
          stoppedEarly = true; decoder.kill('SIGTERM'); break outer;
        }
      }
      index++;
    }
    pending = pending.subarray(used);
  }
  readCompleted = true;
} finally {
  if (!readCompleted && !decoder.killed && decoder.exitCode === null) decoder.kill('SIGTERM');
  metricsFile.end(); await once(metricsFile, 'finish');
}
const [exitCode] = await exited;
if (!stoppedEarly && exitCode !== 0) throw new Error(`ffmpeg exited ${exitCode}: ${decoderError}`);
if (!stoppedEarly && index !== pts.length) throw new Error(`Decoded ${index}/${pts.length} frames`);
if (!stoppedEarly && pending.length) throw new Error(`Trailing partial RGB frame: ${pending.length} bytes`);
if (!summary.comparedFrames) throw new Error('No frames compared');
if (count !== Number.MAX_SAFE_INTEGER && summary.comparedFrames !== count) throw new Error(`Compared ${summary.comparedFrames}/${count} requested frames`);
summary.coverage = {
  firstComparedFrame: startFrame, lastComparedFrame: startFrame + summary.comparedFrames - 1,
  skippedBefore: startFrame, skippedAfter: pts.length - startFrame - summary.comparedFrames,
  allReferenceFramesCompared: summary.comparedFrames === pts.length,
};
summary.exact = summary.exactFrames === summary.comparedFrames;
for (const [name, scene] of Object.entries(summary.scenes)) {
  scene.meanRmse = scene.rmseSum / (scene.frames - scene.dimensionMismatches);
  delete scene.rmseSum;
  for (const [kind, example] of [['worst', examples.get(name)], ['midpoint', midpointExamples.get(name)]]) if (example) {
    const prefix = `${name.replace(/[^a-zA-Z0-9_-]/g, '_')}-${kind}`;
    const { reference, candidate, metrics } = example;
    const { diff } = compare(reference, candidate);
    for (const [suffix, rgb] of [['reference', reference.rgb], ['port', candidate.rgb], ['difference', diff]]) {
      await writeFile(resolve(out, `${prefix}-${suffix}.png`), png(rgb, reference.width, reference.height));
    }
    scene[`${kind}Example`] = { ...metrics, reference: `${prefix}-reference.png`, port: `${prefix}-port.png`, difference: `${prefix}-difference.png` };
  }
}
await writeFile(resolve(out, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
console.log(JSON.stringify({ out, comparedFrames: summary.comparedFrames, exactFrames: summary.exactFrames, dimensionMismatches: summary.dimensionMismatches, exact: summary.exact }));
process.exitCode = summary.exact ? 0 : 1;
