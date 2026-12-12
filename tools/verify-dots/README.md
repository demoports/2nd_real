# Healthy 486 particle scanout

The selected reference is the released `MINVBALL.EXE` running through `SECOND 3`
on the pinned DOSBox-X normal-core 486 configuration. The normal original route
uses an uninitialized sequence cursor and corrupts its own code. The user chose
the working START3 sequence as the intended behavior; its initial cursor is 20.
The pinned reference is `.verification/reference/control-dots-start3/second_003.avi`.

Both the independent source reconstruction and production `DotsEffect` match
all **2,586 native frames: 165,504,000 pixels, zero differing RGB channels**.
The durable result is
[`../../verification/dots-healthy-486-comparison.json`](../../verification/dots-healthy-486-comparison.json).

This part draws directly into the visible VGA page. A completed particle frame
cannot reproduce scanlines that the emulator reads before drawing finishes.
The verification tools therefore retain the original ordered writes and their
CPU times, plus the DAC commits and actual VGA scanline state.

## Original memory behavior

`MAIN.C` allocates a 64,000-byte background with `halloc`. `ASM.ASM` restores
three four-byte rows for each old particle, including rows beyond the bottom
of the 320×200 display. Those reads can extend beyond the allocation. The
released invalid-particle path additionally copies the low word of the third
background dword into the old-shadow address. Allocation-neighbor bytes can
therefore influence later visible writes.

The profile records 1,536 bytes of **ordinary initial guest RAM**, read through
the source FS background segment before drawing. Independent snapshots at
logical frames 1, 1,942, and 2,450 are identical. These bytes are an explicit
initial-machine-state dependency, not reference image data or pixel patches.
Zero-filling them changes 114 source stores, including 54 visible stores and
53 addresses, on this healthy run. Other machine profiles keep their existing
behavior.

## Reproduction

Root-managed captures use the patched emulator described in
[`../reference-timing/README.md`](../reference-timing/README.md). Capture a
START3 memory observation with:

```sh
SR_TRACE_PROCESS=7
SR_TRACE_PHYSICAL_FILTER='0x35df4=1|1942|2450'
SR_TRACE_WATCHES='background_tail:0x330c5'
SR_TRACE_DS_RANGE='0x41a8:4'
SR_TRACE_FS_RANGE='64000:1536'
```

Reduce its three source-memory snapshots:

```sh
node tools/verify-dots/reduce-heap.mjs \
  .verification/reference/trace-dots-memory/events.jsonl \
  .verification/reference/dots-heap.json
```

The full draw capture uses `SR_TRACE_PROCESS=7`, `SR_TRACE_DAC=1`,
`SR_TRACE_PHYSICAL_FILTER='0x35df4='`, and these 16 instruction watches:

```text
dot:0x330c8,shadow_restore:0x3313f,shadow_draw:0x33145,ball_restore0:0x3319b,ball_restore1:0x331a7,ball_restore2:0x331b3,ball_draw0:0x331da,ball_draw1:0x331e4,ball_draw2:0x331ef,invalid_restore0:0x3320e,invalid_restore1:0x3321a,invalid_restore2:0x33226,invalid_shadow:0x33233,ball_invalid0:0x3324b,ball_invalid1:0x33257,ball_invalid2:0x33263
```

Stream the trace into a FIFO to avoid retaining millions of JSON records:

```sh
node tools/verify-dots/compact-trace.mjs EVENTS_FIFO \
  .verification/reference/dots-timing-full.json \
  .verification/reference/dots-heap.json
```

The reducer validates all 9,805,409 VGA store addresses and values, traversing
the independently disassembled released instruction paths in
[`instructions.json`](instructions.json). It saves source draw origins and
sparse additional CPU cycles. A pending scanline callback can execute just after its nominal deadline;
that exception retains the actual observed `linesDone` ordering.
They do not relax the pixel comparison or change its timing through image
search. Missing draws, stores, process boundaries, or palette records fail the
reducer.

Generate the profile and run the independent reconstruction:

```sh
node tools/verify-dots/build-timing.mjs \
  .verification/reference/dots-timing-full.json \
  .verification/reference/dots-scanout.json js/runtime/DOTS_TIMING.js
node tools/verify-dots/compare-scanout.mjs \
  .verification/reference/dots-scanout.json \
  .verification/reference/dots-heap.json \
  .verification/reference/control-dots-start3/second_003.avi \
  .verification/comparison-dots-scanout js/runtime/DOTS_TIMING.js
# Exercise the production renderer using the same exact source clock:
node tools/verify-dots/compare-scanout.mjs \
  .verification/reference/dots-scanout.json \
  .verification/reference/dots-heap.json \
  .verification/reference/control-dots-start3/second_003.avi \
  .verification/comparison-dots-production js/runtime/DOTS_TIMING.js --production
node --test tools/verify-source/dots.test.mjs tools/verify-source/dots-scanout.test.mjs
```

Production usage is `new DotsEffect({ pacing: '486dx33', healthy486Scanout: true })`
followed by `render(screen, localTime, { processLocalMs })`. `processLocalMs`
is elapsed source execution time after the healthy MINVBALL loader dispatch.
`presentationFrame()` supplies the partially drawn page and DAC events; live
backing memory always retains the completed source writes. Checkpoint families
are separated by cursor and initial heap state. A seek replays at most 63
completed draws plus one scanout draw.

`drawDot` counts the released normal-core instructions from image offset
`0x56d8`. The independent disassembly traversal verifies those counts for every
store. The single row-order exception occurs in logical draw 2,286: the source
store at PIC 182111.0001664032 ms executes before row 30's callback even though
the nominal clock predicts 31 completed rows. Its actual observed row boundary
is retained explicitly. No image search or tolerance is involved.

The first three process frames still display the preceding plasma part at
640×400. The global display schedule retains that presentation until the
source switches to mode 13h; this particle comparison covers the native
320×200 sequence. Palette conversion uses VGA bit replication, and all RGB
channels must match exactly.
