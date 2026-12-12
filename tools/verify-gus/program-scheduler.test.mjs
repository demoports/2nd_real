import test from 'node:test';
import assert from 'node:assert/strict';
import { DosboxXProgramScheduler, DOSBOX_NORMAL_CYCLES_PER_MS as C } from './DosboxXProgramScheduler.mjs';

const command = (register, value, voice = 0) => ({ register, value, voice });

test('disabled startup consumes 33 outputs and the first timer consumes only 11 of 44 buffered samples', () => {
  const blocks = [];
  const scheduler = new DosboxXProgramScheduler({ onOutput: (samples, start) => blocks.push([start, samples.length / 2]) });
  assert.deepEqual(blocks, [[0, 33]]);
  assert.equal(scheduler.native, 0);
  assert.equal(scheduler.mixer.getState().rate, 44100);
  scheduler.advance(1);
  assert.deepEqual(blocks, [[0, 33], [33, 11]]);
  assert.equal(scheduler.native, 45);
  assert.equal(scheduler.output, 44);
  assert.equal(scheduler.callbacks, 1);
  assert.equal(scheduler.mixer.availableFrames, 0); // EndFrame discarded the other 33.
  assert.equal(scheduler.mixer.getState().nativeFrames, 45);
});

test('millisecond accumulation preserves the source 44/45 phase rather than rounding each tick', () => {
  const scheduler = new DosboxXProgramScheduler();
  scheduler.advance(10);
  assert.equal(scheduler.output, 440);
  assert.equal(scheduler.whole, 45);
  scheduler.advance(11);
  assert.equal(scheduler.output, 485);
  scheduler.advance(1000);
  assert.equal(scheduler.output, 44099);
  assert.equal(scheduler.whole, 45);
});

test('an OUT completing across a millisecond remains before that timer until instruction completion', () => {
  const scheduler = new DosboxXProgramScheduler();
  scheduler.write(command(1, 229), C + 5, 9);
  assert.equal(scheduler.tick, 0);
  assert.equal(scheduler.output, 44);
  assert.deepEqual(scheduler.causes, { timer: 0, register: 1 });
  scheduler.advance(1);
  assert.equal(scheduler.callbacks, 1);
  assert.equal(scheduler.output, 44);
  scheduler.write(command(1, 231), C + 11, 5);
  assert.equal(scheduler.tick, 1);
  assert.equal(scheduler.core.getVoiceState().WaveFreq, 231);
});

test('ordinary writes flush old state while reset flushes new voices at the old mixer rate', () => {
  const callbacks = [];
  const scheduler = new DosboxXProgramScheduler({ onNativeFrame: (core, frame) => {
    callbacks.push({ frame, reset: core.resetControl, voices: core.activeVoices,
      frequency: core.getVoiceState().WaveFreq, rate: scheduler.mixer.getState().rate });
  } });
  scheduler.write(command(0x4c, 0x0100), 10000, 9);
  scheduler.write(command(0x4c, 0x0700), 10020, 9);
  scheduler.write(command(14, 0xcf00), 10040, 9);
  scheduler.write(command(1, 229), C + 6000, 5);
  callbacks.length = 0;
  scheduler.write(command(1, 231), C + 11000, 5);
  assert.ok(callbacks.length > 0);
  assert.ok(callbacks.every(item => item.frequency === 229 && item.rate === 38588));
  scheduler.advance(2);
  callbacks.length = 0;
  scheduler.write(command(0x4c, 0), C * 2 + 6000, 9);
  assert.ok(callbacks.length > 0);
  assert.ok(callbacks.every(item => item.reset === 0 && item.voices === 14 && item.rate === 38588));
  assert.equal(scheduler.mixer.getState().rate, 44100);
});

test('start/end/ramp-limit writes do not synthesize an extra FillUp', () => {
  const scheduler = new DosboxXProgramScheduler();
  scheduler.advance(1);
  const native = scheduler.native;
  for (const [index, reg] of [2, 3, 4, 5, 7, 8].entries()) {
    scheduler.write(command(reg, 0x1234), C + 2000 + index * 1000, 5);
    assert.equal(scheduler.native, native);
  }
  scheduler.write(command(9, 0x1234), C + 9000, 5);
  assert.ok(scheduler.native > native);
});

test('invalid or non-increasing environment cycles cannot move the scheduler', () => {
  const scheduler = new DosboxXProgramScheduler();
  scheduler.write(command(1, 229), 10000, 5);
  const before = scheduler.getState();
  assert.throws(() => scheduler.write(command(1, 231), 9999, 5));
  assert.throws(() => scheduler.write(command(1, 231), 10000, 5));
  assert.throws(() => scheduler.write(command(1, 231), 10001, 7));
  assert.deepEqual(scheduler.getState(), before);
});
