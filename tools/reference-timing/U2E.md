# Normal-route U2E timing and scanout

The normal 486 city schedule is derived from the released program's queue
stores, copper page selections, actual VGA page latches, and DAC writes.
`verification/u2e-normal-486-comparison.json` records the full-process
comparison: all 3,896 frames match exactly, including inherited JPLOGO memory.

The unpacked released U2E executable is byte-identical to both
`MAIN/DATA/U2E.EXE` and `VISU/C/U2E.EXE` in the original source archive:
SHA256 `3dc58f41d2adfd610b1c17edbdd65fce75ce872af3fa5581a8ee7c5b0aa0ed5d`.
Its actual normal-route code segment is 292C, and main DS is 406F.

## Record the source execution

With the read-only trace emulator described in README.md, run the normal
route through 550 emulated seconds with:

```sh
SR_TRACE_PROCESS=20 \
SR_TRACE_DS_RANGE='0x80:48' \
SR_TRACE_BP_RANGE='-64:80' \
SR_TRACE_WATCHES='animation_gate:0x2a3da,draw_begin:0x2a466,draw_end:0x2a776,queue_page:0x2a7ec,copper_select:0x2961a,copper_done:0x29653,fade_upload:0x2ad14' \
SR_TRACE_FILE=/absolute/path/events.jsonl \
  /path/to/dosbox-x -conf /path/to/reference.conf
```

`queue_page` observes CS:152C immediately before the ordinary-RAM store that
marks the page ready. DS:8E identifies its physical slot; DS:98 is the source
half-frame counter, so dividing it by two identifies the rendered animation
snapshot. The first queue is the untouched fadeset page. Subsequent queues
must match an observed draw beginning with that snapshot. The copper selects
a queued slot at CS:35A. The VGA's later `page_latch` event establishes when
that requested page actually becomes the display page.

This produces 1,831 queues, 1,830 actual drawings, 1,830 copper selections,
and 1,829 changed VGA starts. Repeated snapshots are retained. The final
visible page is snapshot 1800 in slot 1. Completed physical slots contain
`[1799, 1800, 1801, 1798]`: the last queued snapshot 1801 is never displayed,
but its bytes remain in VRAM for ENDLOGO. This differs from the old START4
calibration and must remain specific to the normal route.

Record DAC timing in a separate run, or add `SR_TRACE_DAC=1` to the above
environment. The DAC-only run needs process 20 through 492 seconds; it records
all lead-in palette writes. The final 16-step fade is already fully matched
using its actual source wait observations. Compare the new capture's video
packet prefix with the baseline before trusting the trace.

## Generate runtime schedules

```sh
python3 tools/reference-timing/build-u2e-pacing.py /path/to/queue-events.jsonl \
  --image /path/to/unpacked-released-U2E.EXE \
  --out /path/to/queue-analysis \
  --module js/runtime/U2E_PACING.js

python3 tools/reference-timing/build-u2e-palette.py /path/to/dac-events.jsonl \
  --out /path/to/palette-analysis \
  --module js/runtime/U2E_PALETTE.js
```

Every execution timestamp is on the emulator's integer 12,019-cycle/ms clock;
the reducer verifies this rather than rounding arbitrary fitted times. The
page/wait schedule occupies 11,382 packed bytes. The palette schedule occupies
7,688 packed bytes and records complete RGB commits at actual already-sampled
row counts. For example, palette entry 252 changes after row 8 during the
second ramp, so the first nine rows retain the preceding gray value. This is
not a guessed scanline cut.

The DAC reducer reconstructs a color's previous RGB after its first complete
upload. The first upload needs no earlier value for a visible pixel: used
colors 0–65 commit before row 0, while the first-upload commits during active
scanout address unused colors 162–255. The reducer validates that distinction,
and those initial frames remain in the strict RGB comparison. Event ranges
cover all subsequent active-raster palette changes, including unused colors.

`U2EEffect` accepts `{ pacing: '486dx33', normal486Scanout: true }`. Its
normal schedule takes milliseconds since the actual U2E loader dispatch from
`state.processLocalMs`, or seconds since that dispatch from `localTime`.
`u2eNormal486StateAt()` exposes the selected snapshot, physical page, palette
phase, and raster height. This clock is explicitly separate from the old
music-relative START4 clock. Enable it in the normal registry only when that
registry supplies the source process clock.

## Compare every captured process frame

```sh
node tools/reference-timing/compare-u2e.mjs \
  --timing /path/to/queue-analysis/u2e-timing.json \
  --capture .verification/reference/capture \
  --out .verification/comparison-u2e

node --test tools/verify-source/u2e-scanout.test.mjs \
  tools/verify-source/visu-clipping.test.mjs \
  tools/verify-source/visu-gouraud.test.mjs
```

The comparison covers native AVI009 frames 867–934 and AVI010 frames 0–3827:
3,896 frames in total. Integer horizontal expansion is the only raster
conversion. Every pixel and channel is compared exactly. The tests independently
retain original RGB fixtures for source clipping, observed page timing,
palette scanout, and forward/reverse access. Completed VRAM is checked
separately from the displayed page.

With the clipping fix, DAC schedule, and source-derived normal JPLOGO terminal
memory, all 3,896 process frames match exactly. This includes 68 inherited
640×400 capture frames and 3,828 320×200 frames, with 262,400,000 native pixels
compared and zero differing channels. The normal registry still needs to supply
the source process clock before enabling this opt-in schedule in full playback.

## Normal JPLOGO handoff history

The preceding JPLOGO run executes 603 bounce iterations, skipping different
source frames than START 3. That history matters because cleared rows do not
invalidate the program's row cache. The normal run redraws physical row 399
at bounce frame 379; the partial-start history leaves it blank.

`build-jplogo-history.py` independently reconstructs the original bounds and
row-cache arithmetic and checks every predicted draw/clear call against the
released instruction observations: 66,499 draws and 12,985 clears. Its runtime
module contains only the 603 source frame numbers. `JellyEffect` replays that
history to construct the completed terminal page inherited by normal U2E.

Capture process 18 through 486 seconds with:

```sh
SR_TRACE_PROCESS=18 SR_TRACE_BP_RANGE='-24:40' \
SR_TRACE_WATCHES='bounce_begin:0x2db9b,bounce_done:0x2dcbf,draw_row:0x2dc73,clear_row:0x2dca7' \
SR_TRACE_FILE=/absolute/path/events.jsonl /path/to/dosbox-x -conf reference.conf
python3 tools/reference-timing/build-jplogo-history.py --trace /path/to/events.jsonl
node --test tools/verify-source/jplogo.test.mjs
```

The independent regression fixture is native AVI009 frame 799, immediately
before JPLOGO returns. This proves its completed terminal image, not the
asynchronous scanout during the bounce itself.
