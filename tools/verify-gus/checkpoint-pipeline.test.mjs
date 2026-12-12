import assert from 'node:assert/strict';
import test from 'node:test';
import { GravisUltrasound, GF1_MIX_ONE } from '../../js/audio/GravisUltrasound.js';
import { Gf1SampleRateAdapter } from '../../js/audio/Gf1SampleRateAdapter.js';

// A declared frame-boundary scheduler for integration tests, not a model of
// the original ISA/PIC schedule or of a physical card's register latch phase.
const commands = [
  [0, 1, 229], [0, 9, 0x9000], [0, 5, 0x8000], [0, 0, 0x0800],
  [7, 7, 0x5000], [7, 8, 0xf000], [7, 6, 0x4900], [7, 13, 0],
  [19, 1, 471], [31, 0, 0x0300], [32, 11, 0x6345],
  [47, 12, 0x0d00], [59, 0, 0x0800], [73, 13, 0x4300],
  [79, 10, 1], [80, 11, 17], [93, 0, 0x0300],
];

function pipeline(rate) {
  const gus = new GravisUltrasound();
  const bytes = new Uint8Array(1 << 20);
  for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 37 + 61) & 255;
  gus.loadRAM(0, bytes); gus.writeRegister8(0x4c, 7);
  let cursor = 0;
  const source = {
    sampleRateNumerator: 617400, sampleRateDenominator: 16,
    readFrame() {
      if (gus.renderedFrames === 113) return null;
      while (cursor < commands.length && commands[cursor][0] === gus.renderedFrames) {
        const [, register, value] = commands[cursor++];
        gus.writeRegister(register, value);
      }
      const frame = gus.renderFrameFixed();
      return { left: frame.left / GF1_MIX_ONE, right: frame.right / GF1_MIX_ONE };
    },
  };
  const adapter = new Gf1SampleRateAdapter(source, rate,
    { initialPhaseNumerator: 1, initialPhaseDenominator: 3 });
  return {
    gus, adapter,
    save() { return { gus: gus.getState(), cursor, adapter: adapter.getState() }; },
    restore(state) { gus.restoreState(state.gus); cursor = state.cursor; adapter.restoreState(state.adapter); },
  };
}

test('combined GF1, command cursor and adapter restore preserve the consumed-input frontier', () => {
  for (const rate of [44100, 48000, 96000]) {
    const continuous = pipeline(rate);
    const expected = continuous.adapter.renderFrames(400);
    for (const target of [0, 1, 17, 31, 32, 51, 71, 100, 137, 301]) {
      const run = pipeline(rate);
      run.adapter.renderFrames(target);
      const saved = structuredClone(run.save());
      assert.equal(saved.gus.renderedFrames, saved.adapter.inputFrames);
      if (target && !saved.adapter.inputEnded) {
        assert.equal(saved.gus.renderedFrames, saved.adapter.pairIndex + 2);
      }
      run.adapter.renderFrames(411); // Move beyond EOF before restoring.
      run.restore(saved);
      assert.deepEqual(run.adapter.renderFrames(400 - target), expected.subarray(target * 2));
      assert.deepEqual(run.save(), continuous.save());
    }
  }
});
