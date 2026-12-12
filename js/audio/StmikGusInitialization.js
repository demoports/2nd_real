// Released STMIK.300 initialization register routines, segment SHA-256:
// 294f0bcdd96b9ddc9605178e1d954504f4227a7d27e3efee82e30eb56865d92e.
// These generate values/order only. The caller supplies lifecycle and timing;
// no captured commands, device reads, sample uploads or delays are replayed.

function voice(index) {
  if (!Number.isInteger(index) || index < 0 || index > 31) {
    throw new RangeError('Selected GF1 voice must be an integer from 0 to 31');
  }
  return index;
}

const command = (voice, register, value, sourceIp) => ({ voice, register, value, sourceIp });

// Successful cold-card probe at 72C8. Register-index/readback and sample-RAM
// detection are outside this register-only helper. Both original probes occur
// before any voice selection, with the GF1 selected-voice latch at zero.
export function stmikGusProbeWrites() {
  return [command(0, 0x4c, 0, 0x72e9), command(0, 0x4c, 0x0100, 0x7313)];
}

// 6486: release reset, enable output/IRQ, choose 16 active voices, then stop
// wave and ramp engines for ALL 32 physical voices. Global-register writes
// retain the caller's voice latch; they do not select that voice themselves.
export function stmikGusHardwareInitializeWrites(selectedVoice) {
  voice(selectedVoice);
  const commands = [
    command(selectedVoice, 0x4c, 0x0100, 0x6497),
    command(selectedVoice, 0x4c, 0x0700, 0x64c1),
    command(selectedVoice, 0x0e, 0xcf00, 0x64cf),
  ];
  for (let index = 0; index < 32; index++) {
    commands.push(command(index, 0, 0x0300, 0x64e8), command(index, 13, 0x0300, 0x64f4));
  }
  return commands;
}

// 64FC: this routine runs at hardware setup, module/song initialization and
// final sound-off. It clears the first 16 voices in source order and finishes
// with selected voice 15. It does not clear sample RAM or reset oscillator
// addresses/frequencies, and is separate from StmikGusDriver.shutdown().
export function stmikGusClearVoiceWrites() {
  const commands = [];
  for (let index = 0; index < 16; index++) {
    commands.push(
      command(index, 0, 0x0300, 0x651c), command(index, 9, 0, 0x652d),
      command(index, 12, 0x0700, 0x653d), command(index, 13, 0x0300, 0x654d),
    );
  }
  return commands;
}

// 65D0 -> 726E: 65D7 loads BX=0D02 for stereo, so voices 0..7 use
// BL=2, then 729D copies BH=13 for voices 8..15. Mono uses BX=0707.
export function stmikGusPanWrites(stereo) {
  if (typeof stereo !== 'boolean') throw new TypeError('STMIK stereo selection must be boolean');
  return Array.from({ length: 16 }, (_, index) => command(index, 12,
    (stereo ? (index < 8 ? 2 : 13) : 7) << 8, 0x7294));
}

// First 5614 -> 5781 -> 6FA7 call only: all 48 records are zero in the
// released segment, including hardwareVoice/rampMode/cachedPosition. Clearing
// them takes 71AE's unchanged-position path and writes frequency zero to voice
// 0 48 times. This precedes 569A's FF voice initialization. It must not run at
// later song boundaries and must not advance the driver's allocation cursor.
export function stmikGusColdLogicalClearWrites() {
  return Array.from({ length: 48 }, () => command(0, 1, 0, 0x71c0));
}

// 6470, reached by 6591 after the final 64FC voice clear. The selected-voice
// annotation is retained for comparison; reset is a global GF1 register.
export function stmikGusResetWrites(selectedVoice) {
  return [command(voice(selectedVoice), 0x4c, 0, 0x6484)];
}
