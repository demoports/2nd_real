// Offline source-control scheduler corresponding to analyze-global-mixer.py.
// Register values come from the source program. Only absolute commit cycles
// calibrate the environment; no original callback/device/mixer state is read.
import assert from 'node:assert/strict';
import { DosboxXGf1 } from './DosboxXGf1.mjs';
import { DosboxXCaptureMixer } from './DosboxXCaptureMixer.mjs';

export const DOSBOX_NORMAL_CYCLES_PER_MS = 12019;
const FLUSH_REGISTERS = new Set([0, 1, 6, 9, 10, 11, 12, 13, 14]);

export class DosboxXProgramScheduler {
  constructor({ onOutput = () => {}, onNativeFrame = null } = {}) {
    this.core = new DosboxXGf1();
    this.mixer = new DosboxXCaptureMixer();
    this.onOutput = onOutput;
    this.onNativeFrame = onNativeFrame;
    this.tick = 0;
    this.whole = 44;
    this.fraction = 0;
    this.rendered = 0;
    this.renderN = 0;
    this.renderD = 0;
    this.lastSampleWrite = 0;
    this.enabled = false;
    this.output = 0;
    this.native = 0;
    this.callbacks = 0;
    this.causes = { timer: 0, register: 0 };
    this.previousCommitCycle = -1;
    this.currentCycle = DOSBOX_NORMAL_CYCLES_PER_MS - 3000;
    // Source GUSReset mutates core state before the disabled startup FillUp.
    this.core.writeRegister(0x4c, 0);
    this.fillup(this.currentCycle);
    this.mixer.setRate(this.core.sampleRate);
    this.enabled = true;
  }

  nativeCallback(length, cause, cycle) {
    assert.ok(Number.isSafeInteger(length) && length > 0 && length < 2048);
    const samples = new Int32Array(length * 2);
    for (let frame = 0; frame < length; frame++) {
      if (this.onNativeFrame) this.onNativeFrame(this.core, this.native + frame, cycle);
      this.core.readFrame(samples, frame * 2);
    }
    this.mixer.addNativeFrames(samples);
    this.native += length;
    this.callbacks++;
    this.causes[cause]++;
    this.lastSampleWrite = this.rendered;
  }

  mix(fracs, cause, cycle) {
    fracs = Math.min(fracs, this.whole * 1000);
    const endFrame = fracs === this.whole * 1000;
    const whole = Math.floor(fracs / 1000);
    if (whole <= this.rendered) return;
    const count = whole - this.rendered;
    let output;
    if (whole > this.renderN) {
      if (!this.enabled) output = this.mixer.consumeSilence(count);
      else {
        let state = this.mixer.getState();
        let patience = 2;
        while (state.bufferQ13.length / 2 < whole && patience--) {
          const todo = Math.floor(((whole - state.bufferQ13.length / 2) * state.rate
            + state.phase + 44100 - 1) / 44100) + Number(!state.loaded);
          this.nativeCallback(todo, cause, cycle);
          state = this.mixer.getState();
        }
        assert.ok(state.bufferQ13.length / 2 >= whole, 'Unexpected source padFill branch');
        const take = Math.min(whole - this.renderN,
          Math.min(whole, state.bufferQ13.length / 2) - state.bufferRead);
        assert.equal(take, count, 'Unexpected partial mixer-channel consumption');
        output = this.mixer.consumeOutput(take);
      }
      this.renderN = whole;
      this.renderD = fracs;
    } else assert.fail('Unexpected already rendered channel data');
    if (endFrame) {
      this.renderN = this.renderD = 0;
      this.mixer.endFrame(this.whole);
      this.lastSampleWrite -= this.whole;
    }
    this.onOutput(output, this.output, { tick: this.tick, cause, cycle });
    this.output += count;
    this.rendered = whole;
  }

  advance(tick) {
    assert.ok(Number.isSafeInteger(tick) && tick >= this.tick);
    while (this.tick < tick) {
      this.currentCycle = (this.tick + 1) * DOSBOX_NORMAL_CYCLES_PER_MS;
      this.mix(this.whole * 1000, 'timer', this.currentCycle);
      this.tick++;
      this.whole = 44;
      this.fraction += 100;
      if (this.fraction >= 1000) { this.fraction -= 1000; this.whole++; }
      this.rendered = 0;
    }
  }

  fillup(cycle) {
    const fraction = Math.max(0, Math.fround((cycle - this.tick * DOSBOX_NORMAL_CYCLES_PER_MS)
      / DOSBOX_NORMAL_CYCLES_PER_MS));
    this.mix(Math.trunc(fraction * (this.whole * 1000)), 'register', cycle);
  }

  write(command, cycle, sourceIoDelay) {
    assert.ok(Number.isSafeInteger(cycle) && cycle > this.previousCommitCycle);
    assert.ok(sourceIoDelay === 5 || sourceIoDelay === 9);
    // A timer cannot interrupt the source OUT instruction halfway through.
    const tick = Math.floor((cycle - sourceIoDelay - 1) / DOSBOX_NORMAL_CYCLES_PER_MS);
    this.advance(tick);
    this.currentCycle = cycle;
    const { register, value, voice } = command;
    if (FLUSH_REGISTERS.has(register)) this.fillup(cycle);
    this.core.writeRegister(register, value, voice);
    if (register === 0x4c && !(value & 0x100)) this.fillup(cycle);
    if (register === 0x0e || (register === 0x4c && !(value & 0x100))) {
      // Reset's flush saw new voice/reset state but the old mixer rate.
      this.mixer.setRate(this.core.sampleRate);
    }
    this.previousCommitCycle = cycle;
  }

  getState() {
    return { tick: this.tick, whole: this.whole, fraction: this.fraction,
      rendered: this.rendered, renderN: this.renderN, renderD: this.renderD,
      lastSampleWrite: this.lastSampleWrite, output: this.output, native: this.native,
      callbacks: this.callbacks, causes: { ...this.causes }, mixer: this.mixer.getState() };
  }
}
