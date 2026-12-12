#!/usr/bin/env node
import { writeFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { args, number, createRenderer, saveFrame, codeState } from './common.mjs';

const options = args();
if (options.help) {
  console.log('node tools/verify/render.mjs --time 20 [--program 1] [--machine 486dx33] [--out /tmp/frames] [--raw]\nOr: --times 0,10,20 / --start 0 --end 1 --fps 70 / --scenes\nDefault captures the actual presented raster. --page captures completed indexed pages without presentation overrides.');
  process.exit(0);
}
const renderer = await createRenderer(options);
let times;
if (options.time !== undefined) times = [number(options.time, 0, 'time')];
else if (options.times) times = String(options.times).split(',').map(Number);
else if (options.scenes) times = renderer.demo.scenes.map(s => s.startTime + Math.min(1, (s.endTime - s.startTime) / 2));
else {
  const start = number(options.start, 0, 'start'), end = number(options.end, start, 'end');
  const fps = number(options.fps, 70, 'fps');
  if (fps <= 0 || end < start) throw new Error('fps must be positive and end >= start');
  times = Array.from({ length: Math.floor((end - start) * fps + 1e-8) + 1 }, (_, i) => start + i / fps);
}
const out = resolve(options.out ?? '/tmp/second-reality-frames');
await mkdir(out, { recursive: true });
const frames = [];
for (const [index, time] of times.entries()) {
  const frame = renderer.render(time);
  frames.push(await saveFrame(frame, out, `frame-${String(index).padStart(6, '0')}`, { raw: Boolean(options.raw) }));
}
const manifest = { version: 1, code: codeState(), program: renderer.program, machine: renderer.machine, page: renderer.page, frames };
await writeFile(resolve(out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(JSON.stringify({ out, frames: frames.length, manifest: resolve(out, 'manifest.json') }));
