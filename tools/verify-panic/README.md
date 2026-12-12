# PANICEND native 486 verification

`PANICEND.EXE` inherits TECHNO's 320×400 TROLL image, squeezes it vertically,
closes the remaining line, and pulses one pixel. The normal-route process owns
454 frames: `second_005.avi` 574–600 and `second_006.avi` 0–426. All 454 frames
match exactly (34,240,000 RGB pixels), including the inherited page and loader
hold. The 640×400 capture of the inherited page uses exact horizontal doubling
of the port's 320×400 raster. There is no interpolation, pixel tolerance, mask,
or alignment search.

The original copy is not an immutable-image resize. `PANIC/ASMYT.ASM` executes
`rep movsw` in VGA write mode 1. DOSBox-X's `VGA_UnchainedVGA_Handler::readw`
reads the low then high VGA address, leaving the second address's four planes
in the latch. Both `writew` byte writes use that latch. Each source group of
four pixels is therefore duplicated, and the 160-address copy also overwrites
the adjacent source image. Later iterations read those modified bytes.
`PANIC.js` replays these operations in an all-plane VGA buffer. The last two
row clears and the initial dot write execute before the next wait and belong
to the preceding displayed page.

The trace independently validates all 329 copy calls against `SHUTDOWN.C`,
including their source/destination addresses, word counts, and final registers.
Every copied row finishes at least 4.52 ms before its next possible VGA sample.
It also validates all 3,389 complete RGB commits against source palette
arithmetic. TECHNO's final 512-component upload commits only 170 complete RGB
triplets under the reference ET4000 full-load DAC behavior; PANIC's `getpal`
reads the committed palette, excluding the two incomplete tail components.
These source and VGA corrections apply to the authored renderer. The process
clock calibration is enabled only for the normal 486 route with an explicit
`state.processLocalMs`.

The observer capture has the same 1,063 compressed lossless video packets as
the corresponding original capture prefix. The profile uses the canonical
unobserved trace for dispatch/frame epochs and DIS wait ordinals; extra observer
callbacks have tiny CPU-cycle timestamp differences despite identical output
packets. No capture pixels enter profile generation. It stores only the source
iteration changes at original scanout epochs, not rendered images.

## Release binding

The packed release `PANICEND.EXE` is 20,584 bytes, SHA-256
`950cc1baacf34346ac0409fdac607b911b6ce989089d53feb42f1b97763dd7e7`.
The PKLITE-unpacked executable is 142,240 bytes, SHA-256
`7813f7ae95237704130e28d617811559f65edb3ef493c5468bb48d07f5cfd948`,
with a 1,024-byte MZ header. The source-tree `MAIN/DATA` executable is bound to
the release archive by the repository's asset audit. The load image begins at
physical `0x2d9f0`; the following addresses are physical addresses, not file
positions.

## Reproduce

Use the pinned DOSBox-X observer build described in
[`tools/reference-timing/README.md`](../reference-timing/README.md), native VGA,
normal core 486, fixed 12019 cycles, ET4000, and the full normal route. Capture
through 237 emulator seconds with:

```sh
SR_TRACE_PROCESS=11
SR_TRACE_DAC=1
SR_TRACE_IRQ=1
SR_TRACE_BP_RANGE='-10:26'
SR_TRACE_WATCHES='panic_first_wait:0x302dd,panic_second_wait:0x3031d,panic_third_wait:0x30335,panic_vertical_wait:0x30342,panic_horizontal_wait:0x3045e,panic_pulse_wait:0x30522,panic_copy_enter:0x30767,panic_copy_exit:0x30769,panic_crop_done:0x302cd,panic_return:0x30583'
```

From the repository root (Python 3, Node.js, and FFmpeg required):

```sh
python3 tools/verify-panic/build-profile.py \
  --trace .verification/reference/trace-panic/events.jsonl \
  --clock-trace .verification/reference/trace-enabled/events.jsonl \
  --states /tmp/panic-states.json
node tools/verify-panic/compare-native.mjs \
  --capture .verification/reference/capture \
  --states /tmp/panic-states.json --output /tmp/panic-comparison
node tools/verify-panic/capture-fixtures.mjs \
  --capture .verification/reference/capture \
  --states /tmp/panic-states.json --output tools/verify-panic/fixtures
node --test tools/verify-source/panic.test.mjs
```

The generator fails if original copy arguments, final copy registers, palette
writes, wait counts, or frame coverage change. The comparator fails on any RGB
mismatch. The committed fixtures are unmodified emulator PNGs covering startup,
word duplication, source overlap, the final row clears, the early dot, and the
pulse/hold. Tests additionally verify backwards seeks, presentation isolation,
and the global native music clock's original capture epochs.
