# TECHNO frame verification

The normal-route 486 presentation matches **all 3,975 original frames**, with
zero differences across **364,608,000 RGB pixels**. Coverage is native AVI004
frames 3623–7023 and AVI005 frames 0–573: inherited tunnel, both interference
passes, flashes and panels, three box passes, and the complete TROLL sequence.
See `verification/techno-comparison.json`. This is an exact RGB comparison;
integer duplication only reconciles captured VGA pixel/scanline doubling.

The profile is limited to DOSBox-X 2026.12.01, normal CPU core, 486/fixed12019,
ET4000, native VGA cadence, and the normal route. Both observer captures were
verified against the uninstrumented reference's compressed lossless packets:
`verification/techno-row-trace-equivalence.json` and
`verification/techno-mode-trace-equivalence.json`. No captured pixels or fitted
image/audio offsets are stored in the production profile.

## What changed

* KOEA starts with a stationary palette. In this run its first row 0/4 trigger
  arrives on iteration 8, so rotation starts seven iterations later than the
  previous implementation assumed. The final flash also displays a new CRTC
  window over the final retained overlay writes.
* Panel clearing precedes the next flash wait, while the DAC upload follows it.
  Box pages likewise use their completed drawing age separately from palette
  uploads and the panning value observed at the page latch.
* The last box pass clips/rasterizes into a fixed page before VGA scrolling.
  Moving vertices before clipping changes edge parity and produces wrong pixels
  during the slide. This arithmetic correction applies to every pacing profile.
* The first box pages are drawn while visible. Instruction trace timestamps
  place the first fully updated rows at 63 and 19. The generator compares each
  row's write interval with the VGA sample time and rejects ambiguous partial
  rows; it does not choose those boundaries from images.
* The final box display is interrupted by the original BIOS mode call. The
  observer records rows 0–55 completed before INT10, then blank VRAM through
  row 71, and a mode-change abort at `linesDone=72`. DOSBox's unrendered tail
  retains the preceding captured scanout. That previous page is regenerated
  from source state, rather than stored as pixels.

The packed release member is SHA256
`2339b059596ff0b9107e146f6bea91ca11e852ec281cbb7fc9ee2f4b21597c1f`.
Its PKLITE output equals the surviving `TECHNO/KOE.EXE` byte-for-byte. EXEPACK
decompression gives SHA256
`573d42cd6f8d74e47854f03b550e5116972e5bf9105abd3b3ffa431eb96a6c95`,
with a 752-byte MZ header. The retained map and objects identify the routines.
`verification/asset-audit.json` independently binds the packed member to the
actual release.

## Reproduce

Use the read-only DOSBox hooks and reference configuration documented in
`../reference-timing/README.md`. Run the complete normal route through 231
emulated seconds, with these additional observer settings:

```sh
SR_TRACE_PROCESS=10
SR_TRACE_WATCHES='techno_blit_row:0x30560,techno_blit2_row:0x30820,techno_wait_palette:0x2db18,techno_flash_entry:0x2dc28'
SR_TRACE_DS_RANGE='0x42:12'
SR_TRACE_BP_RANGE='-8:24'
SR_TRACE_IRQ=1
```

The released image loads at physical address `0x2d9f0`; watch offsets are
`2b70`, `2e30`, `0128`, and `0238`. The first two are the blitters' row entries;
the third records `curpal` before its upload, and the fourth enters `flash`.
A second capture through 222 seconds observes the final mode call:

```sh
SR_TRACE_PROCESS=10
SR_TRACE_WATCHES='techno_mode13_enter:0x2efb3,techno_mode13_return:0x2efb5'
SR_TRACE_DAC=1
SR_TRACE_IRQ=1
```

Those watch offsets are `15c3` (INT10) and `15c5` (return). Captures must finish
before reduction, and each new observer build must pass video equivalence.

From the repository root, using the preserved references:

```sh
python3 tools/verify-techno/reduce-trace.py \
  --trace .verification/reference/trace-techno/events.jsonl \
  --mode-trace .verification/reference/trace-techno-mode/events.jsonl \
  --output /tmp/techno-states.json
python3 tools/verify-techno/build-profile.py --states /tmp/techno-states.json
node tools/verify-techno/compare-native.mjs \
  --capture .verification/reference/capture --states /tmp/techno-states.json \
  --output /tmp/techno-comparison
node tools/verify-techno/capture-fixtures.mjs \
  --capture .verification/reference/capture --states /tmp/techno-states.json \
  --output tools/verify-techno/fixtures
node --test tools/verify-source/techno.test.mjs
```

The reducer reads DIS returns and their source call sites, VGA page/pan state,
scalar palette memory, blitter row timestamps, and BIOS boundaries. It derives
the diagnostic retrace zero from the original `dis_setmframe(0)` event and the
process epoch from the loader dispatch; neither is inferred from images.
The packed runtime data is 51,442 bytes. Python 3, Node, and FFmpeg are required.

`presentationFrame(localTime, { processLocalMs })` accepts elapsed milliseconds
since the actual TECHNO loader dispatch. Without that field, `localTime` keeps
the existing retrace-from-setmframe convention for diagnostics. The calibrated
presentation uses its own framebuffer, preserving the completed page used by
other parts. Seventeen independently captured fixtures cover the phase changes,
scrolling, both first-page races, the aborted frame, and reverse seeking.
