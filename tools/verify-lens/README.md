# LENS native 486 verification

The complete normal-route LNS&ZOOM process matches all **3,207 frames** in
`second_006.avi` 2438–5644: 205,248,000 RGB pixels, zero differences. Coverage
includes ten inherited FOREST frames, the truncated BIOS mode-change frame,
setup, all reveal/moving-lens/rotazoom frames, palette transitions, and the final
loader hold. No image fitting, tolerance, masks, or resampling are used.

The normal-route profile uses elapsed milliseconds since the original loader
dispatch (265210.0895249189 ms). It stores source ages, per-row store-count
limits, and DAC upload boundaries. It contains no image pixels. The original
trace's callback times bind the profile to the global native music clock.
Ideal, 386, standalone, and partial-route rendering retain their existing
schedules. Presentation requires explicit `state.processLocalMs` and the
normal-486 option; completed-page rendering remains separate.

## Source and instruction checks

The release's executable differs from the source tree only in 2,058 background
indices that add the pentagram. The port already loads the matching
`LENSPIC.BBK` artwork. `verify-release.py` checks that binding, all six other
runtime tables, and byte equality of the executable load images everywhere
outside the face pixels. It extracts PKLITE then EXEPACK without executing DOS
code. The unpacked release SHA-256 is
`7155bf9bc6190ccc7789aba4a6e8a9446980a0a0738b05988858ca0174ead7b2`.

The reducer validates:

- All 192,000 reveal byte stores against released image values and signed
  16-bit C positions. The wrap can occur at the end of the reveal.
- All 285,272 moving-lens helper calls, their exact instruction counts, and
  8,613,997 ordered byte destinations. `DOROW` jumps into reversed word-copy
  macros; right-to-left ordering matters during scanout even when completed
  geometry is unchanged.
- All 2,000 rotazoom calls against the released path. Each has 200 plane-mask
  selections and 8,000 word writes. The two masks update different pixel pairs.
- All 28,672 complete DAC color commits against the source palette arithmetic.
  The currently drawn source frame uses its own upload phase; a guessed
  completed-page offset would advance several fades by one iteration.

Paired hardware IRQs and 180,685 in-call normal-core slices reconstruct write
times. Every checked row/rotate exit agrees within 5.83e-11 ms. Store limits
come from those times and the independently observed VGA sampling schedule.
The BIOS mode change clears rows 119–133 before the frame ends at row 134.
The rotazoom mode change ends another frame at row 11. In both cases the
uncopied suffix retains the previous host framebuffer, as the emulator does;
these boundaries are observed renderer state, not pixel-derived patches.

The observer run reproduces all 5,716 compared lossless video packets exactly
(`verification/lens-trace-equivalence.json`). The normal presentation additionally
passes 24 unmodified PNG fixtures, backwards seeking, state isolation, and the
global native clock's original capture epochs.

## Reproduce

Use the pinned DOSBox-X observer build in
[`tools/reference-timing/README.md`](../reference-timing/README.md), normal core
486/fixed12019, ET4000, native VGA, and the full normal route. Capture through
312 emulator seconds with:

```sh
SR_TRACE_PROCESS=13
SR_TRACE_DAC=1
SR_TRACE_IRQ=1
SR_TRACE_PLANES=1
SR_TRACE_BP_RANGE='-24:42'
SR_TRACE_SLICE_RANGE='0x2e44c:0x2f7f8'
SR_TRACE_WATCHES='lens_reveal_frame:0x2dcbd,lens_reveal_store1:0x2dd27,lens_reveal_store2:0x2dd40,lens_draw_enter:0x2da3f,lens_draw_exit:0x2dbfe,lens_row1_enter:0x2e44f,lens_row1_exit:0x2ea13,lens_row2_enter:0x2ea1b,lens_row2_exit:0x2ea63,lens_row3_enter:0x2ea6b,lens_row3_exit:0x2eaa3,lens_rotate_enter:0x2eb43,lens_rotate_exit:0x2f7f3,lens_bios_mode:0x2dc0a,lens_tw_init:0x2eabb,lens_clear_done:0x2eaf9'
```

Addresses are physical normal-route addresses, from released load base
`0x2d9f0`. From the repository root (Python 3, Node.js, FFmpeg, and the pinned
Deark revision in `tools/reference-audit/README.md`):

```sh
python3 tools/verify-lens/verify-release.py \
  --release .verification/reference/release/SECOND.EXE \
  --source .verification/reference/original-source --deark /path/to/deark
python3 tools/verify-lens/reduce-trace.py \
  --trace .verification/reference/trace-lens/events.jsonl \
  --clock-trace .verification/reference/trace-enabled/events.jsonl \
  --output /tmp/lens-states.json
python3 tools/verify-lens/build-profile.py --states /tmp/lens-states.json
node tools/verify-lens/compare-native.mjs \
  --capture .verification/reference/capture \
  --states /tmp/lens-states.json --output /tmp/lens-comparison
node tools/verify-lens/capture-fixtures.mjs \
  --capture .verification/reference/capture \
  --states /tmp/lens-states.json --output tools/verify-lens/fixtures
node --test tools/verify-source/lens.test.mjs
```

The reducer fails on source argument/value/count/timing disagreements. The
comparator fails on any RGB difference. Detailed checks and SHA-256 provenance
are retained in `verification/lens-{release,profile,comparison,trace-equivalence}.json`.
