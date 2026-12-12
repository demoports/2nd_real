// Observe the port's ordered source writes without modifying production code.
import assert from 'node:assert/strict';
import fs from 'node:fs';

const decoded = JSON.parse(fs.readFileSync(new URL('./instructions.json', import.meta.url)));
const code = new Map(decoded.instructions.map(instruction => [instruction.address, instruction]));
export const STORE_LABELS = new Map([
  [0x574f, ['shadow_restore', 2]], [0x5755, ['shadow_draw', 2]],
  [0x57ab, ['ball_restore0', 4]], [0x57b7, ['ball_restore1', 4]], [0x57c3, ['ball_restore2', 4]],
  [0x57ea, ['ball_draw0', 2]], [0x57f4, ['ball_draw1', 4]], [0x57ff, ['ball_draw2', 2]],
  [0x581e, ['invalid_restore0', 4]], [0x582a, ['invalid_restore1', 4]], [0x5836, ['invalid_restore2', 4]], [0x5843, ['invalid_shadow', 2]],
  [0x585b, ['ball_invalid0', 4]], [0x5867, ['ball_invalid1', 4]], [0x5873, ['ball_invalid2', 4]],
]);

export async function createDotsWriteStepper({ backgroundTail } = {}) {
  let source = fs.readFileSync(new URL('../../js/parts/DOTS.js', import.meta.url), 'utf8');
  source = source.replace(/'\.\.\/([^']+)'/g, (_, relative) => JSON.stringify(new URL(`../../js/${relative}`, import.meta.url).href));
  source += '\nexport function setTrace(value) { trace = value; traceDot = null; }\n';
  source = 'let trace = null, traceDot = null;\n' + source;
  if (backgroundTail) {
    assert.equal(backgroundTail.length, 1536, 'Full unallocated background segment tail');
    const anchor = 'const BACKGROUND = makeBackground();';
    assert.equal(source.split(anchor).length, 2);
    source = source.replace(anchor, `${anchor}\nBACKGROUND.set(${JSON.stringify(Array.from(backgroundTail))}, 64000);`);
  }
  const replacements = [
    ['drawDot(index) {', 'drawDot(index) { if (trace) { traceDot = {index, bytes: []}; trace.push(traceDot); }'],
    ['vram[target] = background[target];', 'vram[target] = background[target]; traceDot?.bytes.push([target, background[target]]);'],
    ['vram[address & 0xffff] = value;', 'vram[address & 0xffff] = value; traceDot?.bytes.push([address & 0xffff, value & 255]);'],
    ['if (u16(screenX) > 319 || u16(shadowY) > 199) {', 'if (traceDot) Object.assign(traceDot, {screenX: u16(screenX), shadowY: u16(shadowY)}); if (u16(screenX) > 319 || u16(shadowY) > 199) {'],
    ['if (position >= 8105) {', 'if (traceDot) traceDot.bounced = position >= 8105; if (position >= 8105) {'],
    ['if (u16(screenY) > 199) {', 'if (traceDot) traceDot.screenY = u16(screenY); if (u16(screenY) > 199) {'],
    ['const tableIndex = ((u16(depth) >>> 6) & ~3) >>> 2;', 'if (traceDot) traceDot.depthIndex = (u16(depth) >>> 6) & ~3; const tableIndex = ((u16(depth) >>> 6) & ~3) >>> 2;'],
  ];
  for (const [anchor, replacement] of replacements) {
    assert.equal(source.split(anchor).length, 2, `Unique source anchor: ${anchor}`);
    source = source.replace(anchor, replacement);
  }
  const module = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
  const effect = new module.DotsEffect({ pacing: '486dx33' });
  let bpMin = 30000, bpMax = -30000;
  return {
    next({ buffers = false } = {}) {
      const before = buffers ? Buffer.from(effect.vram) : null;
      const dots = []; module.setTrace(dots); effect.advanceOne(); module.setTrace(null);
      assert.equal(dots.length, 512);
      const writes = [];
      let instructions = 0;
      for (const dot of dots) {
        dot.instructions = instructions;
        let pc = 0x56d8, cursor = 0;
        while (true) {
          const op = code.get(pc); assert.ok(op, `Instruction ${pc.toString(16)}`);
          const store = STORE_LABELS.get(pc);
          if (store) {
            const [kind, size] = store;
            const bytes = dot.bytes.slice(cursor, cursor + size); cursor += size;
            assert.equal(bytes.length, size, `Write bytes for ${kind}`);
            const address = bytes[0][0];
            for (let i = 0; i < size; i++) assert.equal(bytes[i][0], (address + i) & 65535);
            const value = bytes.reduce((sum, byte, i) => sum + byte[1] * 2 ** (8 * i), 0) >>> 0;
            writes.push({ kind, size, address, value, dot: dot.index, instructions });
          }
          instructions++;
          let branch;
          switch (pc) {
            case 0x5728: branch = dot.screenX > 319; break;
            case 0x5739: branch = dot.shadowY > 199; break;
            case 0x576b: branch = !dot.bounced; break;
            case 0x5795: branch = dot.screenY > 199; break;
            case 0x57d2: branch = dot.depthIndex >= bpMin; break;
            case 0x57d4: bpMin = dot.depthIndex; break;
            case 0x57de: branch = dot.depthIndex <= bpMax; break;
            case 0x57e0: bpMax = dot.depthIndex; break;
            case 0x580b: case 0x584b: case 0x587c: branch = dot.index < 511; break;
          }
          if (op.text.startsWith('jmp ')) branch = true;
          pc = branch ? Number(op.text.split(' ').at(-1)) : pc + op.bytes.length / 2;
          if (pc === 0x56d8 || pc === 0x5812) break;
        }
        assert.equal(cursor, dot.bytes.length, 'All source writes consumed');
      }
      return { frame: effect.frame, writes, dots: dots.map(({ index, instructions }) => ({ index, instructions })), instructions,
        before, after: buffers ? Buffer.from(effect.vram) : null };
    },
  };
}

if (process.argv[1]?.endsWith('/write-probe.mjs')) {
  const source = await createDotsWriteStepper();
  for (let i = 0; i < 3; i++) { const frame = source.next(); console.log(JSON.stringify({ frame: frame.frame, writes: frame.writes.length, instructions: frame.instructions, first: frame.writes[0], last: frame.writes.at(-1) })); }
}
