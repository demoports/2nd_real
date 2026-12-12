import fs from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { args, createRenderer, commonRaster, compare, png, codeState } from '../verify/common.mjs';
import { IndexedFramebuffer, resolveIndexedRaster6, vga6ToRgb8 } from '../../js/runtime/VGA.js';
import { u2eNormal486StateAt } from '../../js/runtime/U2E_PACING.js';

const options = args();
if (!options.timing || !options.capture || !options.out) throw new Error('Use --timing u2e-timing.json --capture directory --out directory');
const timing = JSON.parse(fs.readFileSync(options.timing));
const out = resolve(options.out); await mkdir(out, { recursive: true });
const { demo } = await createRenderer();
const effect = demo.effects.u2e;
effect.normal486Scanout = true; effect.reset();
const screen = new IndexedFramebuffer();
const grouped = Map.groupBy(timing.frames, frame => frame.file);
const records = [];
const summary = { code: codeState(), timing: timing.provenance, comparedFrames: 0, exactFrames: 0, phases: {}, examples: [] };
for (const [file, selected] of grouped) {
  const path = resolve(options.capture, file);
  const probe = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_frames', '-show_entries', 'frame=width,height', '-of', 'json', path], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (probe.status !== 0) throw new Error(probe.stderr);
  const dimensions = JSON.parse(probe.stdout).frames;
  const { width, height } = dimensions[0];
  if (dimensions.some(frame => frame.width !== width || frame.height !== height)) throw new Error('Variable-resolution AVI');
  const mapping = new Map(selected.map(frame => [frame.frame, frame]));
  const decoder = spawn('ffmpeg', ['-v', 'error', '-i', path, '-map', '0:v:0', '-fps_mode', 'passthrough', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = once(decoder, 'close'); let error = ''; decoder.stderr.on('data', chunk => error += chunk);
  let pending = Buffer.alloc(0), index = 0; const frameBytes = width * height * 3;
  try {
    for await (const chunk of decoder.stdout) {
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      let used = 0;
      while (used + frameBytes <= pending.length) {
        const record = mapping.get(index);
        if (record) {
          const processMs = record.cycle / 12019;
          const state = u2eNormal486StateAt(processMs);
          effect.render(screen, processMs / 1000, { processLocalMs: processMs });
          const frame = effect.presentationFrame(processMs / 1000, { processLocalMs: processMs }) ?? screen;
          const rgb6 = resolveIndexedRaster6(frame.pixels, screen.palette, frame.paletteEvents ?? []);
          const rgb = Buffer.alloc(rgb6.length);
          for (let i = 0; i < rgb.length; i++) rgb[i] = vga6ToRgb8(rgb6[i]);
          const pair = commonRaster({ rgb: pending.subarray(used, used + frameBytes), width, height }, { rgb, width: frame.width, height: frame.height });
          const metrics = compare(pair.reference, pair.candidate, { difference: false });
          const result = { file, frame: index, processMs, snapshot: state.snapshot, phase: state.phase, ...metrics };
          records.push(result); summary.comparedFrames++; summary.exactFrames += +metrics.exact;
          const phase = summary.phases[state.phase] ??= { frames: 0, exactFrames: 0, changedPixels: 0, rmseSum: 0 };
          phase.frames++; phase.exactFrames += +metrics.exact; phase.changedPixels += metrics.changedPixels; phase.rmseSum += metrics.rmse;
          if (!metrics.exact && (summary.examples.length < 12 || summary.examples.at(-1).phase !== state.phase)) {
            const stem = `${file.replace('.avi', '')}-${index}`;
            const diff = compare(pair.reference, pair.candidate).diff;
            for (const [suffix, data] of [['reference', pair.reference.rgb], ['port', pair.candidate.rgb], ['difference', diff]]) {
              await writeFile(resolve(out, `${stem}-${suffix}.png`), png(data, width, height));
            }
            summary.examples.push({ ...result, stem });
          }
          if (summary.comparedFrames % 500 === 0) console.error(`${summary.comparedFrames} U2E frames, ${summary.exactFrames} exact`);
        }
        index++; used += frameBytes;
      }
      pending = pending.subarray(used);
    }
  } catch (error) { decoder.kill(); throw error; }
  const [exitCode] = await exited;
  if (exitCode !== 0 || pending.length || index !== dimensions.length) throw new Error(`Incomplete decode ${index}/${dimensions.length}: ${error}`);
}
if (summary.comparedFrames !== timing.frames.length) throw new Error('Incomplete selected process coverage');
summary.exact = summary.comparedFrames === summary.exactFrames;
await writeFile(resolve(out, 'frames.json'), JSON.stringify(records));
await writeFile(resolve(out, 'summary.json'), JSON.stringify(summary, null, 2));
console.log(JSON.stringify({ comparedFrames: summary.comparedFrames, exactFrames: summary.exactFrames, phases: summary.phases }));
process.exitCode = summary.exact ? 0 : 1;
