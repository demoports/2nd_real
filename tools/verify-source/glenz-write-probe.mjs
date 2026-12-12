// Literal released NEW.ASM crossing-list/span merge for comparison with native
// instruction watches. Diagnostic only; production timing is not changed here.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createRenderer } from '../verify/common.mjs';
import { GLENZ_PHASES } from '../../js/parts/GLENZ.js';

export function sourceCrossings(polygons) {
  const heads = Array.from({ length: 256 }, () => []);
  for (const polygon of polygons) {
    for (let point = 0; point < polygon.points.length; point += 1) {
      let [x1, y1] = polygon.points[point];
      let [x2, y2] = polygon.points[(point + 1) % polygon.points.length];
      if (y1 > y2) { [x1, x2] = [x2, x1]; [y1, y2] = [y2, y1]; }
      if (y1 === y2 || (y1 < 0 && y2 <= 0)) continue;
      const dx = Math.trunc(((x2 - x1) << 16) / ((y2 - y1) & 65535)) | 0;
      let x = x1 << 16;
      if (y1 < 0) { x = (x + Math.imul(dx, -y1)) | 0; y1 = 0; }
      // Rows outside the visible pass do not enter its active edge list.
      if (y1 >= 200) continue;
      const duplicate = heads[y1].find(edge => edge.y2 === y2 && edge.x === x && edge.dx === dx);
      if (duplicate) duplicate.color ^= polygon.color & 255;
      else heads[y1].unshift({ y2, x, dx, color: 0x4000 | (polygon.color & 255) });
    }
  }
  let active = [];
  const records = [];
  for (let y = 0; y < 200; y += 1) {
    active.push(...heads[y]);
    active.sort((a, b) => a.x - b.x); // Stable insertion-order ties in NEW.ASM.
    active = active.filter(edge => {
      if (y >= edge.y2) return false;
      const column = Math.max(1, Math.min(319, edge.x >> 16));
      // Released pass2 assigns CX=NE_COLOR after appending, not CX=column.
      // Every GLENZ face retains its high0x4000 flag, so the same-X fast path
      // never fires; equal-column crossings remain separate records.
      records.push({ position: y * 320 + column, color: edge.color });
      edge.x = (edge.x + edge.dx) | 0;
      return true;
    });
  }
  records.push({ position: 63999, color: 0 }, { position: 65535, color: 0 });
  return records;
}

export function mergeSourceCrossings(previous, current, background, vram, collect = true) {
  const writes = collect ? [] : null;
  let oldCursor = 0;
  let newCursor = 0;
  let oldColor = 0;
  let newColor = 0;
  let address = 0;
  // Normal-core instructions after the fill_begin watch at image64d4.
  // Fifteen setup instructions include the watched instruction itself.
  let instructions = 14;
  while (true) {
    const old = previous[oldCursor];
    const next = current[newCursor];
    assert.ok(old && next, 'Crossing-list sentinel');
    instructions += old.position < next.position ? 2 : 3;
    if (old.position === next.position) instructions += 2;
    if (old.position === 65535 && next.position === 65535) break;
    const consumeNew = next.position < old.position;
    const stop = consumeNew ? next.position : old.position;
    instructions += 2;
    if (newColor !== oldColor) {
      instructions += consumeNew ? 3 : 4;
      if (stop > address) instructions += 1;
      for (let pixel = address; pixel < stop; pixel += 1) {
        const color = newColor | background[pixel];
        instructions += 3;
        if (writes) writes.push({ kind: consumeNew ? 'fill_a' : 'fill_b', address: pixel, color, instructions });
        vram[pixel] = color;
        instructions += 2;
      }
      if (stop > address) instructions += 1;
      instructions += 1;
    }
    address = stop;
    if (consumeNew) { newColor ^= next.color & 255; newCursor += 1; }
    else { oldColor ^= old.color & 255; oldCursor += 1; }
    instructions += 6;
  }
  return writes;
}

export async function createGlenzWriteStepper() {
  const renderer = await createRenderer({ machine: 'ideal' });
  const effect = renderer.demo.effects.glenz;
  const screen = renderer.demo.screen;
  const background = Buffer.from(effect.vectorBackground);
  const vram = Buffer.from(background);
  let previous = [{ position: 65535, color: 0 }];
  let previousFrame = 0;
  const basePaletteAt = frame => {
    const base = frame >= 790 ? effect.replacementPalette : effect.backPalette;
    const numerator = frame >= 2070 ? Math.max(0, 2133 - frame)
      : frame >= 701 && frame < 790 ? Math.max(0, 764 - frame) : 64;
    return Uint8Array.from(base, value => Math.trunc(value * numerator / 64));
  };
  return { basePaletteAt, next(frame, collect = true) {
    assert.ok(frame > previousFrame);
    const beforePalette = collect ? Buffer.from(effect.history.palette) : null;
    effect.advanceHistory(frame, true);
    effect.render(screen, (frame + GLENZ_PHASES.vectorSetup) / 70);
    assert.equal(effect.historyFrame, frame);
    for (let step = previousFrame + 1; step <= frame; step += 1) {
      if (step >= 765 && step <= 789) {
        const start = (150 + (step - 765) * 2) * 320;
        background.fill(0, start, start + 640);
        vram.fill(0, start, start + 640);
      }
    }
    const crossings = sourceCrossings([...effect.history.primary, ...effect.history.secondary]);
    const before = collect ? Buffer.from(vram) : null;
    const writes = mergeSourceCrossings(previous, crossings, background, vram, collect);
    assert.deepEqual(vram, Buffer.from(screen.pixels), `Source merge completed page${frame}`);
    previous = crossings;
    previousFrame = frame;
    return { frame, writes, before, beforePalette, after: collect ? Buffer.from(vram) : null, palette: Buffer.from(screen.palette) };
  } };
}

export async function glenzWriteProbe(frames, drawFrames = null) {
  const stepper = await createGlenzWriteStepper();
  const requested = new Set(frames);
  const samples = [];
  const sequence = drawFrames ?? Array.from({ length: Math.max(...requested) }, (_, index) => index + 1);
  for (const frame of sequence) {
    if (frame > Math.max(...requested)) break;
    const sample = stepper.next(frame, requested.has(frame));
    if (sample.writes) samples.push(sample);
  }
  return samples;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const frames = (process.argv[2] ?? '97,98,438,439,797,798,851,1097,1098').split(',').map(Number);
  const samples = await glenzWriteProbe(frames);
  if (process.argv[3]) fs.writeFileSync(process.argv[3], JSON.stringify(samples.map(({ before, after, palette, ...sample }) => sample)));
  console.log(samples.map(sample => ({ frame: sample.frame, writes: sample.writes.length })));
}
