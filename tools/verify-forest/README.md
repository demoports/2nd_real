# FOREST frame verification

The entire normal-route 486 process matches **2,011 of 2,011 original frames**,
with zero differences across **128,704,000 RGB pixels**. Native AVI006
frames 427–2437 include 11 inherited PANIC frames, BIOS setup, both palette
reveals, scrolling, and the released fade-out. The comparison uses exact
320×200 RGB, with no tolerance or image-fitted alignment. See
`verification/forest-comparison.json`.

## Released behavior

The packed MNTSCRL.EXE is 77,047 bytes, SHA256
`46575cd79bdd45280bc2673d2663a83985ba206040cbce8b94220688b66d05ac`.
Deark's PKLITE module directly expands it to 145,936 bytes, with a 272-byte MZ
header and SHA256
`eeefff8a4e3b87359f75dcd8b3b9d330a08d86df521cfbfa349fd57a2f7786a2`.
The actual release member is bound to MAIN/DATA by
`verification/asset-audit.json`.

The surviving FOREST/READ2.PAS is older than the release:

* Image 04D8–04E0 waits 71 retraces after the background fade, replacing the
  surviving source's music polling gate.
* Image 010F–013B advances the strip pointer to 640 and clears incoming font
  columns thereafter. The older source pins column 639, which contains nonzero
  pixels. The port now clears this tail for every pacing profile.
* Image 0666 tests music status −14, giving the 45:50 fade gate, rather than
  the old −11 gate. Image 067A–068C advances fp by the returned wait count and
  exits when fp exceeds 64. This run has 66 fade passes, all with wait count 1.
* Image 06EC/071A/0747 decrements a component only when it exceeds the wait
  count. Nonzero values therefore stop at 1 in this run. The released return
  image is dim, rather than black.

The normal-only presentation reproduces these gates and the scanout races.
The fully completed framebuffer remains separate. Existing pacing paths keep
working when an explicit process clock is not supplied.

## Independent timing model

All 1,859 mapping calls have their original instruction counts checked against
entry/exit watches after subtracting paired hardware IRQ instructions. The
released routine includes two padding NOPs after its count branch; each
LODSW also incurs an extra DOSBox normal string-engine cycle. Its 411,751
in-call core-slice anchors account for scheduler boundaries. Every predicted
exit clock agrees with the observed clock to floating-point precision.

For each logical row the generator compares source store timestamps with VGA's
sample time: vertical epoch plus 1.25 horizontal periods plus two hardware
lines per logical row. It stores the resulting store-ordinal limits. Rendering
still evaluates the source maps and shifted strip; no captured pixels are
stored in the profile. Every one of the 44,943 source DAC RGB commits is
validated against independently generated palette passes. The runtime stores
palette pass IDs and scanline upload boundaries, rather than captured colors.

The instrumented and baseline captures have identical VGA vertical epochs and
lossless video packets, but callback timestamps can differ by a few CPU
cycles. The reducer binds identical frame IDs to the canonical baseline
callback/dispatch clock, while reconstructing drawing from the instrumented
CPU/VGA observations. This gives exact global transport boundaries without
adding a tolerance. The baseline clock matches the native music calibration.

The profile is specific to the normal route, DOSBox-X 2026.12.01, normal CPU
core, 486/fixed12019, ET4000 and native VGA cadence. Packet equivalence covers
3,094 frames in the observer capture prefix; see
`verification/forest-trace-equivalence.json`.

## Reproduce

Use the reference configuration and read-only hooks from
`../reference-timing/README.md`. Run the normal route through 266 emulated
seconds with:

```sh
SR_TRACE_PROCESS=12
SR_TRACE_DAC=1
SR_TRACE_IRQ=1
SR_TRACE_SLICE_RANGE='0x2e197:0x2e1c3'
SR_TRACE_DS_RANGE='0x7418:14'
SR_TRACE_BP_RANGE='0:8'
SR_TRACE_WATCHES='forest_plot_enter:0x2e197,forest_plot_exit:0x2e1c1,forest_scr_exit:0x2db2d,forest_background_copy:0x2dc74,forest_mode_enter:0x2db51,forest_mode_return:0x2db53,forest_base_wait:0x2dcce,forest_pause_wait:0x2decb,forest_text_wait:0x2dee5,forest_main_wait:0x2e04e,forest_main_return:0x2e18f'
```

The executable image loads at physical 0x2d9f0. Mapper entry/exit are image
07A7/07D1; source stores are at 07C8. DS:7418 is scp and DS:741A is sss.
The reducer checks those source counters against its own mapping ordinals.
The four wait watches distinguish the 64 base, 71 pause, 127 reveal and
1,732 main-loop waits.

After the capture completes and passes video-packet equivalence:

```sh
python3 tools/verify-forest/reduce-trace.py \
  --trace .verification/reference/trace-forest/events.jsonl \
  --clock-trace .verification/reference/trace-enabled/events.jsonl \
  --output /tmp/forest-states.json
python3 tools/verify-forest/build-profile.py --states /tmp/forest-states.json
node tools/verify-forest/compare-native.mjs \
  --states /tmp/forest-states.json --capture .verification/reference/capture \
  --output /tmp/forest-comparison
node tools/verify-forest/capture-fixtures.mjs \
  --states /tmp/forest-states.json --capture .verification/reference/capture \
  --output tools/verify-forest/fixtures
node --test tools/verify-source/forest.test.mjs
```

Python 3, Node and FFmpeg are required. The generated runtime profile is
395,262 packed bytes. Same-phase differences compress its store limits.

`new ForestEffect(assets, { pacing: '486dx33', normal486Scanout: true })`
enables `presentationFrame(localTime, { processLocalMs })`, where the process
clock begins at canonical dispatch 236498.0558282719 ms. The calibration is
excluded from standalone routes and other CPU profiles. If processLocalMs is
absent, presentation returns null and the existing renderer remains in control.

Eighteen original PNG fixtures cover the inherited dot, mode switch, palette
reveals, all mapping phases, the cleared text tail, fade start and dim return.
Tests verify reverse seeking, scope, framebuffer isolation and exact pixels
through the global native music clock.
