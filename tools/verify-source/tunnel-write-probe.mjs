// Diagnostic only: expose the production renderer's ordered VGA writes so an
// independent instruction trace can validate addresses, colors, and timing.
// This does not alter playback or infer any timestamps from reference pixels.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

async function instrumentTunnel() {
  const sourceUrl = new URL('../../js/parts/TUNNEL.js', import.meta.url);
  let source = fs.readFileSync(sourceUrl, 'utf8');
  source = source.replace(/'\.\.\/([^']+)'/g, (_, relative) => (
    JSON.stringify(new URL(`../../js/${relative}`, import.meta.url).href)
  ));
  for (const [anchor, replacement] of [
    ['vram[oldPositions[oldSlot]] = 0;',
      'trace?.push({kind:"erase",ring,point,address:oldPositions[oldSlot],color:0}); vram[oldPositions[oldSlot]] = 0;'],
    ['vram[address] = color;',
      'trace?.push({kind:"plot",ring,point,address,color}); vram[address] = color;'],
    ['function drawCurrentPage(state, scanout = null) {', 'function drawCurrentPage(state, trace = null, scanout = null) {'],
  ]) {
    assert.equal(source.split(anchor).length, 2, `unique instrumentation anchor: ${anchor}`);
    source = source.replace(anchor, replacement);
  }
  source += '\nexport { createState, drawCurrentPage, advanceLogicalOnce };\n';
  const { createState, drawCurrentPage, advanceLogicalOnce } = await import(
    `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`
  );
  const state = createState();
  return {
    next(trace = true) {
      const logicalFrame = state.logicalFrame;
      const writes = trace ? [] : null;
      const before = trace ? Buffer.from(state.vram) : null;
      drawCurrentPage(state, writes);
      const result = trace ? { logicalFrame, writes, before, after: Buffer.from(state.vram) } : null;
      advanceLogicalOnce(state);
      return result;
    },
  };
}

export const createTunnelWriteStepper = instrumentTunnel;

export async function tunnelWriteProbe(logicalFrames) {
  const stepper = await instrumentTunnel();
  const requested = new Set(logicalFrames);
  for (const frame of requested) assert.ok(Number.isSafeInteger(frame) && frame >= 0 && frame <= 1061);
  const result = [];
  for (let frame = 0; frame <= Math.max(...requested); frame += 1) {
    const sample = stepper.next(requested.has(frame));
    if (sample) result.push(sample);
  }
  return result;
}

// Counts from the released, de-PKLITE image. DOSBox-X's normal core spends one
// cycle in its outer loop per instruction. These counts exclude interrupts and
// extra I/O delay; comparing them with watch timestamps measures that overhead.
// Origin is return from INT FC at CS:0048; each count includes its VGA write.
export function withTunnelInstructionCounts(writes) {
  let instructions = 15; // 0048..006c, then 0318..0323.
  let cursor = 0;
  const timedWrites = [];
  for (let ring = 74; ring >= 4; ring -= 1) {
    instructions += 42; // 0329..039e: center, radius, color, active test.
    if (writes[cursor]?.ring === ring) {
      instructions += 10; // 03a0..03bb: active ring setup.
      for (let point = 0; point < 64; point += 1) {
        instructions += 3; // 03bf..03c5: load old address and erase.
        const erase = writes[cursor++];
        assert.equal(erase.kind, 'erase');
        assert.equal(erase.ring, ring);
        assert.equal(erase.point, point);
        timedWrites.push({ ...erase, instructions });
        instructions += 4; // 03c9..03d1: calculate and clip X.
        const plot = writes[cursor];
        if (plot?.kind === 'plot' && plot.ring === ring && plot.point === point) {
          instructions += 5; // 03d3..03de: calculate Y/address and plot.
          timedWrites.push({ ...plot, instructions });
          cursor += 1;
        }
        instructions += 6; // 03e2..03ef: save address, advance point, loop.
      }
      instructions += 2; // 03f1..03f2: restore BP and save oldpos offset.
    }
    instructions += 2; // 03f5..03fa: final-ring test.
    if (ring !== 4) instructions += 2; // 03fc,0325: jump and decrement ring.
  }
  assert.equal(cursor, writes.length);
  return { writes: timedWrites, drawInstructions: instructions };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const frames = (process.argv[2] ?? '26,38,58,78,118,531,570').split(',').map(Number);
  const result = await tunnelWriteProbe(frames);
  const report = result.map(({ before, after, ...entry }) => ({
    ...entry, ...withTunnelInstructionCounts(entry.writes),
  }));
  if (process.argv[3]) fs.writeFileSync(process.argv[3], `${JSON.stringify(report)}\n`);
  console.log(JSON.stringify(result.map(({ logicalFrame, writes }) => ({
    logicalFrame, erases: writes.filter(write => write.kind === 'erase').length,
    plots: writes.filter(write => write.kind === 'plot').length,
  })), null, 2));
}
