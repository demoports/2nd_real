// Synthetic arithmetic probes plus released-source initialization commands.
// No emulator observations, PCM or voice state feed these inputs.
import { normalStmikGusInitializationRoute } from './stmik-initialization-route.mjs';

const w = (r, value, v = 0) => ['w', v, r, value];
const b = (r, value, v = 0) => w(r, value << 8, v);
const address = (r, value, v = 0) => [w(r, value >>> 16, v), w(r + 1, value & 65535, v)];
const on = [b(0x4c, 0), b(0x4c, 1), b(0x4c, 7), b(14, 15)];
const wave = ({ start = 0, end = 2048, position = 0, frequency = 1024, volume = 4095,
  pan = 2, control = 8, voice = 0 } = {}) => [
  ...address(2, start, voice), ...address(4, end, voice), ...address(10, position, voice),
  w(1, frequency, voice), w(9, volume << 4, voice), b(12, pan, voice), b(0, control, voice),
];
const ram = ['u', 0, [127, 128, 42, 255, 0, 77, 201, 1, 17, 231, 128, 127, 3, 255, 99, 16]];

export function dosboxXGf1Vectors() {
  const cases = [];
  const add = (name, operations) => cases.push({ name, operations });
  add('startup-reset-dac-partial-address-and-retention', [
    ['s'], ...on, ram, ...wave({ frequency: 229, position: 257 }), ['f', 7],
    b(0x4c, 1), ['f', 3], ['s'], b(0x4c, 7), ['f', 3],
    w(10, 3), ['s'], w(11, 513), ['f', 1],
    b(0x4c, 6), ['s'], ['f', 1], b(0x4c, 7), ['s'], ['f', 1], b(0x4c, 7),
    ['f', 1], ['s'], b(14, 15), ['s'],
  ]);
  add('source-generated-initialization-route', normalStmikGusInitializationRoute().flatMap(group => [
    ...group.commands.map(c => w(c.register, c.value, c.voice)), ['f', 1], ['s'],
  ]));
  for (const frequency of [1, 3, 229, 1025, 65535]) {
    add(`odd-frequency-${frequency}`, [...on, ram,
      ...wave({ start: 32, end: 1536, position: 257, frequency }), ['f', 24], ['s']]);
  }
  for (const [name, values, rampControl] of [
    ['forward-equality-and-stop', { end: 1024, position: 512, control: 0x20 }, 3],
    ['reverse-equality-and-stop', { start: 512, position: 1024, control: 0x60 }, 3],
    ['forward-loop-overshoot', { start: 512, end: 1536, position: 1280, control: 0x28 }, 3],
    ['reverse-loop-overshoot', { start: 512, end: 1536, position: 768, control: 0x68 }, 3],
    ['bidirectional-loop', { start: 512, end: 1536, position: 1280, control: 0x38 }, 3],
    ['reverse-underflow-wrap-before-compare', { start: 0, end: 1536, position: 128, control: 0x60 }, 3],
    ['forward-address-wrap-before-extra', { start: 0, end: 0x1fffffff, position: 0x1fffff80, control: 0x28 }, 3],
    ['rollover-continues', { end: 1024, position: 1024, control: 0x20 }, 7],
    ['loop-precedes-rollover', { start: 512, end: 1024, position: 1024, control: 0x28 }, 7],
    ['stopped-irq-and-held-sample', { end: 1024, position: 1024, control: 0x23 }, 3],
  ]) add(name, [...on, ram, ['u', 0xffffe, [128, 127]], ...wave(values), b(13, rampControl), ['f', 6], ['s']]);
  for (const rate of [0, 1, 9, 63, 65, 73, 129, 137, 193, 201, 255]) {
    add(`fractional-ramp-rate-${rate}`, [...on, ram, ...wave({ volume: 1279, control: 3 }),
      b(7, 0x4f), b(8, 0x51), b(6, rate), b(13, 0x20), ['f', 19], ['s'],
      // Changing rate has no hidden divide counter or phase reset: RampVol is Q10.
      b(6, 65), ['f', 17], ['s'], b(13, 0x60), ['f', 7], ['s']]);
  }
  for (const control of [0x20, 0x28, 0x38, 0x60, 0x68, 0x78]) {
    const decreasing = control & 0x40;
    add(`ramp-boundary-${control}`, [...on, ram, ...wave({ volume: decreasing ? 32 : 16, control: 3 }),
      b(7, 1), b(8, 2), b(6, 16), b(13, control), ['f', 5], ['s'],
      b(6, 63), ['f', 6], ['s']]);
  }
  add('ramp-rails-and-forced-irqs', [...on, ram, ...wave({ volume: 4095, control: 3 }),
    b(7, 0), b(8, 255), b(6, 63), b(13, 0x38), ['f', 4], ['s'],
    w(9, 0), b(13, 0x78), ['f', 4], ['s'],
    b(0, 0xa3), b(13, 0xa3), ['s'], b(0, 0x23), b(13, 0x23), ['s']]);
  add('all-pan-positions-held-negative-interpolation', [...on, ram, ...wave({ position: 513, control: 3 }),
    ...Array.from({ length: 16 }, (_, pan) => [b(12, pan), ['f', 1]]).flat(), ['s']]);
  for (const [name, byte, count] of [['positive-clip', 127, 3], ['negative-clip', 128, 3],
    ['positive-signed32-wrap', 127, 16], ['negative-signed32-wrap', 128, 16], ['32-voice-wrap', 127, 32]]) {
    add(name, [...on, b(14, count < 14 ? 13 : count - 1), ['u', 0, [byte, byte]],
      ...Array.from({ length: count }, (_, voice) => wave({ control: 3, voice, pan: 0 })).flat(),
      ['f', 3], ['s']]);
  }
  add('active-count-and-voice-latch', [...on, ram, ...wave({ voice: 15 }), ['v', 31],
    b(14, 13), ['f', 2], ['s'], b(14, 15), ['f', 2], ['s'], b(0x4c, 0), ['s']]);
  return cases;
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  process.stdout.write(JSON.stringify(dosboxXGf1Vectors()));
}
