// Released NEW.ASM crossing-list merge plus measured normal486 scanout.
// Geometry, addresses, palette values, and per-store instructions are computed
// from source state; the calibration contains only guest timing and pass order.
import { glenzNormal486Timing, GLENZ_NORMAL_486_LINE_CYCLES } from './GLENZ_TIMING.js';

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
    if (!old || !next) throw new Error('GLENZ crossing-list sentinel');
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

export class GlenzNormal486Scanout {
  constructor(source) {
    this.source = source;
    this.timing = glenzNormal486Timing();
    this.passByFrame = new Map(this.timing.passes.map((pass, index) => [pass.frame, index]));
    this.pixels = new Uint8Array(64000);
    this.resolvedRgb6 = new Uint8Array(192000);
    this.presentation = { pixels: this.pixels, resolvedRgb6: this.resolvedRgb6, width: 320, height: 200 };
    this.reset();
  }

  reset() {
    this.source.reset();
    this.background = Uint8Array.from(this.source.vectorBackground);
    this.completedPixels = Uint8Array.from(this.background);
    this.vram = Uint8Array.from(this.background);
    this.palette = Uint8Array.from(this.source.vectorPalette);
    this.previous = [{ position: 65535, color: 0 }];
    this.prepared = -1;
    this.writePass = 0;
    this.writeCursor = 0;
    this.paletteCursor = 0;
    this.clearCursor = 0;
    this.pending = new Map();
    this.surfacePalettes = new Map();
    this.lastCaptureFrame = -1;
  }

  prepareThrough(index) {
    while (this.prepared < index) {
      this.prepared += 1;
      const pass = this.timing.passes[this.prepared];
      const previousFrame = this.source.historyFrame;
      this.source.advanceHistory(pass.frame, true);
      for (let frame = previousFrame + 1; frame <= pass.frame; frame += 1) {
        if (frame >= 765 && frame <= 789) {
          const address = (150 + (frame - 765) * 2) * 320;
          this.background.fill(0, address, address + 640);
          this.completedPixels.fill(0, address, address + 640);
        }
      }
      const crossings = sourceCrossings([...this.source.history.primary, ...this.source.history.secondary]);
      const writes = mergeSourceCrossings(this.previous, crossings, this.background, this.completedPixels);
      if (writes.length !== pass.writeCount) throw new Error(`GLENZ source write count at pass ${pass.frame}`);
      this.previous = crossings;
      this.surfacePalettes.set(pass.frame, Uint8Array.from(this.source.history.palette));
      let stallCursor = 0, extra = 0;
      for (const write of writes) {
        while (stallCursor < pass.stalls.length && pass.stalls[stallCursor] <= write.instructions) {
          extra = pass.stalls[stallCursor + 1]; stallCursor += 2;
        }
        write.time = pass.begin + write.instructions + extra;
      }
      this.pending.set(this.prepared, writes);
    }
  }

  basePalette(frame) {
    const source = this.source;
    const base = frame >= 790 ? source.replacementPalette : source.backPalette;
    const numerator = frame >= 2070 ? Math.max(0, 2133 - frame)
      : frame >= 701 && frame < 790 ? Math.max(0, 764 - frame) : 64;
    return Uint8Array.from(base, value => Math.trunc(value * numerator / 64));
  }

  nextWrite(deadline) {
    while (this.writePass < this.timing.passes.length) {
      if (this.timing.passes[this.writePass].begin > deadline) return null;
      this.prepareThrough(this.writePass);
      const writes = this.pending.get(this.writePass);
      if (this.writeCursor < writes.length) return writes[this.writeCursor];
      this.pending.delete(this.writePass);
      this.writePass += 1;
      this.writeCursor = 0;
    }
    return null;
  }

  advance(deadline) {
    // VGA latches a DAC entry after its third component. Surface RGB comes
    // from this pass's source palette allocator, base RGB from MAIN.C's fade.
    // Consume all three streams in time order. A cold seek therefore retains
    // only the active source spans, rather than every historical write list.
    while (true) {
      const latch = this.timing.palette[this.paletteCursor];
      const write = this.nextWrite(deadline);
      const clear = this.timing.clears[this.clearCursor];
      if (latch && latch.time <= deadline && (!write || latch.time <= write.time)
          && (!clear || latch.time <= clear.time)) {
        let palette;
        if (latch.surface) {
          const index = this.passByFrame.get(latch.frame);
          if (index === undefined) throw new Error(`GLENZ palette source pass ${latch.frame}`);
          this.prepareThrough(index);
          palette = this.surfacePalettes.get(latch.frame);
        } else palette = this.basePalette(latch.frame);
        const component = latch.index * 3;
        this.palette.set(palette.subarray(component, component + 3), component);
        this.paletteCursor += 1;
      } else if (clear && clear.time <= deadline && (!write || clear.time <= write.time)) {
        // All 25 two-row memsets finish in vblank (checked by the generator).
        this.vram.fill(0, clear.row * 320, (clear.row + 2) * 320);
        this.clearCursor += 1;
      } else if (write && write.time <= deadline) {
        this.vram[write.address] = write.color;
        this.writeCursor += 1;
      } else break;
    }
  }

  render(localRetrace) {
    // One fixed source clock, established by the DIS reset and native video
    // epoch. Global soundtrack alignment is handled by the scene timeline.
    const captureFrame = Math.max(403, Math.min(2553, localRetrace - 46));
    if (captureFrame === this.lastCaptureFrame) return this.presentation;
    if (captureFrame < this.lastCaptureFrame) this.reset();
    const vertical = this.timing.verticals[captureFrame - 403];
    for (let y = 0; y < 200; y += 1) {
      this.advance(vertical + GLENZ_NORMAL_486_LINE_CYCLES[y]);
      const start = y * 320, end = start + 320;
      this.pixels.set(this.vram.subarray(start, end), start);
      for (let pixel = start; pixel < end; pixel += 1) {
        const color = this.vram[pixel] * 3, component = pixel * 3;
        this.resolvedRgb6[component] = this.palette[color];
        this.resolvedRgb6[component + 1] = this.palette[color + 1];
        this.resolvedRgb6[component + 2] = this.palette[color + 2];
      }
    }
    this.lastCaptureFrame = captureFrame;
    return this.presentation;
  }
}
