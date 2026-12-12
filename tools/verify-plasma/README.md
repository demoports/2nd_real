# Plasma scanout evidence

The calibrated normal-route 486 plasma matches **all 2,591 captured frames**
(663,296,000 RGB pixels), with zero differing pixels. This covers AVI007 frames
0 through 2590, including startup, three palettes and their collapses. The
following black wait and vector cube are outside this profile. See
`verification/plasma-scanout-comparison.json` for the complete comparison.

`generate-profile.py` reads the unmodified guest's CPU trace. It reconstructs
the released `plzline` dword stores from instruction counts and IRQ pauses,
then samples each row at the VGA scanline time. The normal CPU core's failed
`while (CPU_Cycles-->0)` test also consumes one PIC cycle at a slice boundary;
the recorded entry budget establishes that correction independently of images.
The profile contains parameter ages, row/column boundaries, palette state and
VGA state. It contains no captured pixels and performs no image matching.
The trace's video packets were verified identical to the uninstrumented
reference; see `.verification/reference/trace-plz-irq/equivalence.json`.

The initial 55 copper callbacks occur during `initvect`, before plasma starts.
The four drawing passes subsequently snapshot different parameter ages and can
catch the scanning beam within a row. These effects are calibrated only for
the normal route's 486 profile. `normal486Scanout` affects presentation; it
does not replace the completed framebuffer inherited by following parts.

Rebuild and validate the profile:

```sh
python3 tools/verify-plasma/generate-profile.py \
  --trace .verification/reference/trace-plz-irq/events.jsonl
node tools/verify-plasma/compare-profile.mjs \
  --capture .verification/reference/capture/second_007.avi \
  --output /tmp/plasma-comparison
node tools/verify-plasma/capture-fixtures.mjs \
  --capture .verification/reference/capture/second_007.avi \
  --output tools/verify-plasma/fixtures
node --test tools/verify-source/plasma.test.mjs
```

The trace generator uses Python 3 and Node.js; comparisons and independent
fixture extraction also require FFmpeg. The reference is DOSBox-X 2026.12.01,
normal CPU core, 486, fixed 12019 cycles, ET4000, native VGA cadence. Trace
hashes and instruction-model details are in
`verification/plasma-scanout-profile.json`. Captured fixture hashes bind the
regression tests directly to the original executable's output.

`fixtures/scanout-phase.json` records three consecutive native-rate frames of
the released demo under DOSBox-X 2026.12.01, 486, fixed 12019 cycles. The
640-pixel capture is an exact horizontal doubling of 320 source pixels.
The fixture preserves a raw RGB scanline, full-frame RGB hashes, first visible
scanline, and duplicate-pixel phase. It does not fit animation time.

Rebuild it from the preserved capture:

```sh
node tools/verify-plasma/capture-phase.mjs \
  --capture .verification/reference/capture/second_007.avi \
  --first-frame 2324 --count 3 \
  --output tools/verify-plasma/fixtures/scanout-phase.json
node --test tools/verify-source/plasma.test.mjs
```

The evidence distinguishes the current line compare from the previous
interrupt's pel pan. `DIS/DISINT.ASM` assigns callback 1 before retrace and
callback 2 during retrace. `COPPER.ASM` installs `copper1` in slot 1 to upload
`cop_scrl`; `copper2` later calls `pompota`, which sets the current line compare
and queues the next `cop_scrl`. Native frames 2324/2326 begin at row 61 with
pixel groups aligned at x=0; frame 2325 begins at row 62 with groups at x=2.

`verification/plasma-pan-phase.json` records the earlier comparison at an
unchanged animation time before and after fixing that latch order. The later
instruction-traced profile resolves the asynchronous four-pass differences.

`diagnose-passes.mjs` evaluates supplied parameter snapshots for those four
passes using the production lookup arithmetic. The state in
`verification/plasma-pass-diagnostic.json` was inferred from one reference
image. It reproduces all 256,000 captured pixels, including two bottom rows
which have already received the following pass. This isolates the remaining
error to update timing, but is **not** independent evidence for a timing model
and is not used by production code. The subsequent runtime trace independently
established the timing model used by the calibrated presentation path.

```sh
ffmpeg -v error -i .verification/reference/capture/second_007.avi \
  -vf "select='eq(n,2325)'" -frames:v 1 /tmp/plasma-reference.png
node tools/verify-plasma/diagnose-passes.mjs \
  --reference /tmp/plasma-reference.png \
  --state verification/plasma-pass-diagnostic.json \
  --time 339.9386236264126
```
