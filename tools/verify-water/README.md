# WATER frame verification

The normal-route 486 presentation matches **all 4,267 WATER-owned frames**, with
zero differences across **273,088,000 RGB pixels**. Native AVI008 frames 402–4668
include the original black setup, fade-in, scrolling, and fade-out. All **2,069
visible frames 2600–4668** match. See `verification/water-comparison.json`.
The comparison has zero tolerance and uses the original 320×200 RGB raster.

The process dispatches early because the original normal-route DOTS corrupts
itself. Its first 13 captured frames 389–401 retain DOTS pixels before BIOS clears
VRAM; those inherited pixels are excluded. The user selected a healthy DOTS
reference, so the normal scene timeline retains healthy DOTS through WATER's
first-visible gate. The original 31-second black wait is verified as a process
state, but is not inserted into the healthy presentation.

## Source and execution evidence

The packed release RAYSCRL.EXE is 90,351 bytes, SHA256
`1b791a6cf31786993aaa837a1337320d77a92bbe5371ff8974cbb6359edcb433`.
It decompresses directly with Deark's PKLITE module to 158,000 bytes, with a
208-byte MZ header and SHA256
`100ba3f82812346b1a274b08d669e22d3d759a7ecd8d00d0e61f951b8d2a2acd`.
The release binding is recorded in `verification/asset-audit.json`. Its main
program and mapping routine agree with WATER/DEMO.PAS and ROUTINES.ASM. The
released mapper additionally has two padding NOPs after its first conditional
branch and two before the background read; their instruction costs matter.

The existing completed-page renderer's mapping and palette arithmetic were
correct. Its atomic frames omitted original drawing/upload races. The new
normal-only presentation restores the preceding completed page, then evaluates
the original mapping writes that occurred before each destination row was
sampled. It resolves the palette at each row from original DAC upload times.
The completed framebuffer used by other parts remains unchanged.

Every one of the 1,524 mapping calls has its expected instruction count checked
against the original entry/exit watches after subtracting paired IRQ spans.
The simulator follows every map count, source font byte, zero/nonzero branch,
LODSW, NOP, store and loop. DOSBox's normal string engine consumes an additional
cycle for each non-REP LODSW; counting dispatches alone would miss this cost.
The 428,773 core-slice anchors account for scheduler boundaries and the failed
`while (CPU_Cycles-->0)` decrement. Every simulated exit time agrees with its
observed time to floating-point precision. No image is read by the generator.

The VGA sample time is the observed vertical epoch plus 1.25 horizontal periods,
then two hardware lines per logical row. Each row's last completed store ordinal
is encoded; the runtime still evaluates the original maps and font pixels.
Palette commits are independently checked against all 33,024 source-generated
RGB triplets: one black upload, 63 fade-in passes, and 65 fade-out passes. This
preserves the Pascal `pf=0..3` alias into the following color's red component.
Only pass numbers and upload row boundaries are stored, not captured colors.

The profile is specific to the normal route, DOSBox-X 2026.12.01, normal core,
486/fixed12019, ET4000, and native VGA cadence. The observed capture's 4,758
lossless packets are identical to the baseline prefix; see
`verification/water-trace-equivalence.json`.

## Reproduce

Use the read-only DOSBox instrumentation and reference configuration described
in `../reference-timing/README.md`. Run the complete normal route through 446
emulated seconds with:

```sh
SR_TRACE_PROCESS=16
SR_TRACE_DAC=1
SR_TRACE_IRQ=1
SR_TRACE_SLICE_RANGE='0x2de1d:0x2de4f'
SR_TRACE_WATCHES='water_scr_enter:0x2da5b,water_scr_exit:0x2dab4,water_background_copy:0x2db83,water_main_return:0x2de15,water_plot_enter:0x2de1d,water_plot_exit:0x2de4d'
SR_TRACE_DS_RANGE='0x528e:16'
SR_TRACE_BP_RANGE='0:8'
```

The released image loads at physical 0x2d9f0. These watches are main scr entry
and return (006B/00C4), completed background copy (0193), main return (0425),
and mapper entry/exit (042D/045D). Main DS:528E contains scp, 5290 contains sss,
and the following words contain the music gate and fade state. The generator
asserts these source counters against its own loop ordinals.

Captures must finish before reduction. New observer builds must pass packet
equivalence before their timing is accepted. From the repository root:

```sh
python3 tools/verify-water/reduce-trace.py \
  --trace .verification/reference/trace-water-slices2/events.jsonl \
  --output /tmp/water-states.json
python3 tools/verify-water/build-profile.py --states /tmp/water-states.json
node tools/verify-water/compare-native.mjs \
  --states /tmp/water-states.json --capture .verification/reference/capture \
  --output /tmp/water-comparison
node tools/verify-water/capture-fixtures.mjs \
  --states /tmp/water-states.json --capture .verification/reference/capture \
  --output tools/verify-water/fixtures
node --test tools/verify-source/water.test.mjs
```

Python 3, Node, and FFmpeg are required. The runtime profile is 474,147 packed
bytes. Store limits are encoded as differences from the preceding same-phase
map; this compression does not change the source timing model.

`new WaterEffect(assets, { pacing: '486dx33', normal486Scanout: true })` enables
`presentationFrame(localTime, { processLocalMs })`, with elapsed milliseconds
since the original loader dispatch. Without processLocalMs the presentation
returns null and leaves the existing localTime renderer in control. Other
machine profiles retain their existing rendering.

`WATER_NORMAL_486_PROVENANCE`, exported by `js/runtime/WATER_PACING.js`, exposes:

| Event | Original PIC milliseconds |
| --- | ---: |
| Process dispatch |383640.23288127134 |
| Startup music gate (88:00) |415151.1385306598 |
| First visible completed scanout |415204.8379232881 |
| Main source return |444696.2214826525 |

Seventeen independent captured PNG fixtures cover setup, the first visible
palette, later upload boundaries, all three mapping phases, heavy scanout
mixing, fade-out and final black. Regression tests also cover reverse seeking,
profile scoping, required process time and completed-framebuffer isolation.
