# Normal-route JPLOGO scanout

The fixed-486 normal route matches every pixel of all 800 JPLOGO frames in
`second_009.avi` (frames 0–799), plus the 67 unchanged frames held while the next
program loads (800–866). This is 867 frames and 221,952,000 native RGB pixels at
640×400, with zero tolerance. The reference's horizontal pixel duplication is
reproduced exactly; the source renderer retains its 320×400 indexed raster.

The opt-in production API is `new JellyEffect(asset, { pacing: '486dx33',
normal486Scanout: true })`, followed by `render(screen, time,
{ processLocalMs })` and `presentationFrame(time, { processLocalMs })`.
The time is measured from JPLOGO's original loader dispatch, PIC
473425.83259838587 ms. The first completed new-mode frame is available after
1,798,720 normal-core cycles, or 149.656377402 ms. Before that boundary the
preceding COMAN renderer still owns the display. Its ten inherited 320×200
scans (008 frames6680–6689) are independently checked against production
COMAN at the canonical process17 clock: all are exactly black after the
released `startrise=160` has moved the terrain offscreen. The last logo frame remains
available until U2E takes over at native capture frame 867.

## What the schedule contains

`routines.json` contains released instruction bytes for the clear routine and
53 generated zoom routines. `program.mjs` independently decodes these bytes
and checks every instruction against a literal implementation of `DOL.C`.
The trace reducer checks all 79,884 row calls, 22,067,899 source instructions,
603 bounce iterations, plane-mask writes, source-row pointers and interrupt
boundaries. The first 400 calls initialize the image; the remaining 79,484
calls are the normal route's actual bounce history.

Writes are ordered against the emulator's observed VGA row frontier, using
normal-core slice boundaries and interrupt returns. This reproduces partially
drawn rows without fitting any frame to an image. Palette component writes
produce the initial upload and 168 visible palette-commit events.

The original trace's slice range omitted the first four instructions of its
clear routine. For 108 affected calls, the preceding plane-write event's exact
remaining CPU budget identifies the omitted boundary. The reducer requires
the following row-exit clock to prove precisely one failed normal-core loop
cycle, and an unchanged vertical epoch with at most one additional sampled
line. It rejects any case outside these constraints. Subsequent captures
should use the corrected lower range bound below.

The packed production schedule contains 5,899 source-row descriptors, of
which 636 describe an interrupted source program. Descriptors identify source
rows, widths and store-prefix lengths. They contain no captured image pixels.
The 259,397-byte packed data also contains row-ID changes, completed-frame
cycles and source DAC states. The rendered row cache is bounded by those 5,899
descriptors.

Completed-frame availability is bound to the canonical `trace-enabled` clock
by capture filename and frame number. Every one of the 800 detailed-trace
timestamps already equals its canonical timestamp. The independently checked
871-frame compressed-video prefix proves the additional read-only observers
preserved the reference frames.

## Reproduction

Use the pinned native DOSBox-X normal-core 486 configuration: fixed 12019
cycles/ms, ET4000, native refresh rate. Root trace instructions are in
[`../reference-timing/README.md`](../reference-timing/README.md). The JPLOGO
observer options are:

```sh
SR_TRACE_PROCESS=18
SR_TRACE_DAC=1
SR_TRACE_PLANES=1
SR_TRACE_IRQ=1
SR_TRACE_SLICE_RANGE='0x2f1c9:0x3d3d3'
SR_TRACE_BP_RANGE='-24:48'
SR_TRACE_WATCHES='row_enter:0x3d3a7,row_exit:0x3d3ce,bounce_begin:0x2db9b,bounce_done:0x2dcbf'
```

From the repository root, using the preserved local captures:

```sh
node tools/verify-jplogo/program.mjs
node tools/verify-jplogo/reduce-trace.mjs .verification/reference/trace-jplogo-full/events.jsonl .verification/reference/jplogo-timing.json
node tools/verify-jplogo/build-scanout.mjs .verification/reference/jplogo-timing.json .verification/reference/jplogo-scanout.json .verification/reference/trace-enabled/events.jsonl
node tools/verify-jplogo/build-module.mjs .verification/reference/jplogo-scanout.json js/runtime/JPLOGO_TIMING.js
node tools/verify-jplogo/compare-scanout.mjs .verification/reference/jplogo-scanout.json .verification/reference/capture/second_009.avi .verification/comparison-jplogo-scanout
node tools/verify-jplogo/compare-scanout.mjs .verification/reference/jplogo-scanout.json .verification/reference/capture/second_009.avi .verification/comparison-jplogo-production --production
node tools/verify-jplogo/compare-scanout.mjs .verification/reference/jplogo-scanout.json .verification/reference/capture/second_009.avi .verification/comparison-jplogo-handoff --production --inherited-end=866
node --test tools/verify-source/jplogo.test.mjs tools/verify-source/jplogo-scanout.test.mjs tools/verify-source/u2e-scanout.test.mjs
```

The comparator checks every decoded frame's dimensions, complete RGB frame
boundaries and exact requested coverage. It saves full metrics locally and
only writes example PNGs when a mismatch occurs. The durable aggregate report
is [`../../verification/jplogo-normal-486-comparison.json`](../../verification/jplogo-normal-486-comparison.json).

The fixtures cover the palette upload, first image, early and late partial
rows, the recovered clear-routine slice boundary, and the final page. They are
checked in both seek directions. The existing source-history tests continue
to cover ideal and 386 routes, which do not enable this normal-486 schedule.

The separate global-clock test checks 21 independently captured epochs in both
seek directions, including every inherited COMAN scan, the first JPLOGO
frame, its loader-gap holds and the first U2E frame. It also asserts that the
public timeline delay equals the generated profile’s first completed cycle.
