# GLENZ normal486 scanout

`GLENZ.js` preserves the ordinary source-page renderer for ideal, 386, and
partial routes. The normal486 route opts into `normal486Scanout`, which models
the released `NEW.ASM` span merge, source palette allocation, and VGA row reads.
The fixed source phase is `localRetrace = second_004.avi frame + 46`.
Soundtrack/scene alignment is a separate verification concern.

The release executable SHA-256 is
`78851b8516036a43c71c9f834bb01a850d827983c07719185b0944706a89568c`.
It matches `MAIN/DATA/GLENZ.EXE`. Its drawing schedule contains 1,542 passes,
ending at logical frame 2150. Motion advances during skipped passes, while
palette allocation and crossing-list updates run only when the outer loop draws.

The runtime computes all edge crossings, framebuffer addresses, color indices,
and RGB values from the assets and translated source. `GLENZ_TIMING.js` contains
only actual pass order, guest cycle timing, DAC entry/source references, and
VGA clocks. The packed timing payload is 696,702 bytes; it has no video pixels
or palette channel values. A normal-core instruction model supplies per-store
timing; sparse measured interruptions account for IRQ and event-queue stalls.

The initial trace independently validated 6,640,462 framebuffer stores,
878,688 DAC components, and 6,170,327 VGA line states. All 25 source framebuffer
clears finish in vertical blank, so their measured completion suffices without
recording every memset byte. The instrumented capture's entire 2,692-frame
graphics prefix is identical to the uninstrumented baseline. Audio was not
part of that instrumentation-equivalence check.

## Reproduce the timing audit

Use the read-only DOSBox-X observer in `tools/reference-timing`. Its run must
start the normal release route from the same frozen reference configuration
(normal core, fixed 12019 cycles/ms, ET4000, GUS). Set these observer options:

```sh
SR_TRACE_PROCESS=8
SR_TRACE_DAC=1
SR_TRACE_PHYSICAL_FILTER='0x8ee6c='
SR_TRACE_WATCHES='pass2_begin:0x33f9e,fill_begin:0x33ec4,fill_a:0x33f03,fill_b:0x33f48,fill_end:0x33f77,clear_done:0x2ecd0'
```

These are physical addresses from the independently unpacked release, loaded
at segment 2d9f; frame counter physical 8ee6c is DGROUP:074c. No guest memory is
modified. The observer's JSONL stream can be a FIFO to avoid retaining 6.8 GB
of raw instruction events. Start its consumer before launching the emulator:

```sh
node tools/verify-source/compact-glenz-trace.mjs INPUT_FIFO .verification/reference/glenz-timing-full.json
node tools/verify-source/build-glenz-timing.mjs
```

The compactor rejects incorrect store branches, addresses, colors, instruction
timing, DAC components, incomplete passes, or an incomplete normal-route tail.
Its output retains a hash of the complete raw stream. The optional third
argument is only for a selected-pass diagnostic schedule and cannot produce
a full production calibration.

## Verify output

```sh
node --test tools/verify-source/glenz.test.mjs
node tools/verify-source/compare-glenz-scanout.mjs .verification/reference/capture/second_004.avi verification/glenz-scanout-comparison.json
```

The full comparison decodes each native vector frame 403–2553 exactly once,
uses one fixed source phase, and requires all 2,151 frames. It reports exact
frames separately and performs no time search. The committed fixtures are
independent native RGB samples spanning initial geometry, per-row DAC changes,
background erasure, skipped passes, and the final fade. Tests include cold,
forward, reverse, and reset seeks, plus route/profile/reuse scope.

The scanout consumes writes, DAC latches, and clear events in chronological
order. Seeking retains only active write spans and source palette snapshots;
it does not accumulate historical framebuffer rasters.

## Whole-process clock

The normal486 effect also accepts `{ processLocalMs }` as the third argument
to `render` and the second argument to `presentationFrame`. This is time since
the observed GLENZ loader dispatch, PIC 114443.27647890839 ms. It selects the
most recently completed VGA scan. With this field absent, the local-retrace
diagnostic interface above remains unchanged.

`GLENZ_PROCESS.js` stores the observed scan-completion times, not image-derived
offsets. It covers AVI003 frames 242–741 and AVI004 frames 0–2553: all 3,054 scans
owned by process 8. The process ends at TUNNEL's dispatch,
PIC 158009.30252100842 ms. Later black frames are owned by the next process.

Before `dis_setmframe`, GLENZ displays the inherited title. That reset occurs
in AVI003 frame 694, after 58 physical rows have already been scanned. ZOOMER's
first pass writes only rows 0 and 399, so its first presentation retains the
title's top row. The final 400-line frame repeats the last zoom page while
mode 13h is installed. AVI004 frame 0 is 48 retraces after the reset; its backdrop
therefore uses that source clock rather than the vector diagnostic alias.

```sh
node tools/verify-source/build-glenz-process.mjs
node --test tools/verify-source/glenz-process.test.mjs
node tools/verify-source/compare-glenz-process.mjs .verification/reference/capture verification/glenz-process-comparison.json
```

The whole-process comparison validates every horizontally doubled reference
pixel before reducing AVI003 to its native 320x400 raster. It compares all
3,054 frames using observed completion times, with no frame search or omission.
