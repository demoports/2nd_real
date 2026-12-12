import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const outputPath = process.argv[2];
const layoutPath = process.argv[3];
if (!outputPath || !layoutPath) throw new Error('Usage: node render-audio.mjs OUTPUT.f32 LAYOUT.json');
const { extractSecondRealityPack } = await import(pathToFileURL(path.join(root, 'js/audio/SecondRealitySoundtrack.js')));
const { SecondRealityOutput } = await import(pathToFileURL(path.join(root, 'js/audio/SecondRealityOutput.js')));
const modules = extractSecondRealityPack(fs.readFileSync(path.join(root, 'data/MAIN/DATA/REALITY.FC')));
const output = new SecondRealityOutput(modules, 11025, { program: 'normal', pacing: '486dx33' });
const scale = output.timeScaleNumerator / output.timeScaleDenominator;
fs.writeFileSync(layoutPath, JSON.stringify({ rate: 11025, scale, segments: output.segments }, null, 2));
const count = Math.ceil(output.duration * scale * 11025);
const block = 11025;
const left = new Float32Array(block), right = new Float32Array(block), mono = new Float32Array(block);
const fd = fs.openSync(outputPath, 'w');
try {
  for (let i = 0; i < count; i += block) {
    const n = Math.min(block, count - i);
    output.render(left, right, n);
    for (let j = 0; j < n; j++) mono[j] = (left[j] + right[j]) / 2;
    fs.writeSync(fd, Buffer.from(mono.buffer, 0, n * 4));
  }
} finally { fs.closeSync(fd); }
console.log(JSON.stringify({ outputPath, layoutPath, sampleRate: 11025, frames: count, canonicalDuration: output.duration, wallDuration: output.duration * scale }));
