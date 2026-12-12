# Fidelity verification — 2026-12-12

**The port is not yet certified pixel-perfect.** This audit captured the released
DOS executable, corrected confirmed fidelity problems, and established a
repeatable, zero-tolerance comparison. Remaining timing and raster differences
must not be described as a successful whole-demo match.

## Code verification

The audit verified:

- All 118 assets with original-source counterparts are byte-identical.
- The seven embedded credit pictures and the end-scroll font match the released
  executable; `REALITY.FC` also matches the released archive.
- All 41 displayed FLI frames match FFmpeg's independent decoder.
- All 33,429 checked sine, cosine, and tunnel-table entries match original data.
- Direct seeks and consecutive stepping agree at 19 scene endpoints after
  2,622 intervening retraces. This checks determinism, not original fidelity.

Corrections made during the audit:

| Area | Corrected behavior | Evidence |
| --- | --- | --- |
| VGA colors | Expand six-bit DAC values by bit replication, matching DOSBox-X. The old division darkened 30 levels by one RGB unit. | An aligned landscape frame went from 42,246 different pixels to zero out of 256,000. |
| COMAN terrain | Hold completed source pages instead of interpolating the camera between them. | Interpolation changed 27,052 of 64,000 indices in the sampled frame. |
| Terrain process clock | Apply original rise controls and expose completed hidden pages at their native scan times. | All 2,021 process and inherited loader frames match exactly: 129,344,000 pixels. The full AVI008 stream also passes the global clock comparison. See `coman-normal-486-comparison.json`. |
| Praxis process clock | Use the release's preparation/music wait, completed page latches and independently validated white-wash uploads. | All 365 process frames match exactly: 23,360,000 pixels, zero differences. See `pam-process-comparison.json`. |
| Title process clock | Preserve all palette waits, the interrupted mode-change scan and the next-song loading hold. | All 280 frames match through the global native music clock: 64,384,000 pixels, zero differences. See `beg-process-comparison.json`. |
| Closing-picture clock | Preserve the inherited city page, original palette waits, music gate and fade to black. | All 603 frames match through the global native clock: 153,024,000 pixels, zero differences. See `end-process-comparison.json`. |
| Browser presentation | Sample every display callback instead of applying an additional 60 Hz gate. | A 140 Hz callback sequence now exposes every 70 Hz source page. |
| JPLOGO | Preserve the released row-cache quirk that leaves some cleared rows blank. | All tested source-state pages match; 77 completed 486-profile pages differed before the fix. |
| JPLOGO scanout | Replay generated planar row stores, partial rows and palette uploads; retain COMAN during setup. | All 867 logo and music-loader hold frames match exactly: 221,952,000 pixels. The ten inherited COMAN frames also match, and global clock fixtures verify both transitions. See `jplogo-normal-486-comparison.json`. |
| ENDSCRL | Apply DOS text-mode CR removal before centering and parsing spacing directives. Correct the exit to 11,483 scroll calls. | Five independent emulator snapshots, including late text, match exactly with one fixed time alignment. |
| Plasma | Alternate the original copper dither phase instead of pinning the even phase. | Source CRTC phase regression passes; the sampled residual difference is reduced but not eliminated. |
| Credits | Use the wording embedded in released CRED.EXE, which differs on six cards from the surviving C source. | All 21 held credit-card pages match independent native captures exactly. |
| Tunnel | Use the release's last ring 74 and dark-ramp divisor five. | Three native completed-page samples match exactly; later in-place scanout differences remain. |
| Tunnel scanout and process clock | Apply original source writes before each VGA row's deadline, using independently measured 486 CPU stalls and completed VGA scan times since dispatch. | All 1,069 process frames match exactly, including loading: 68,416,000 pixels, zero differences. See `tunnel-process-comparison.json` and `tools/verify-source/TUNNEL.md`. |
| TECHNO | Preserve original music gates, palette waits, completed page ages, scrolling after clipping, and partial first/last scanouts. | All 3,975 process frames match exactly: 364,608,000 pixels, zero differences. See `techno-comparison.json` and `tools/verify-techno/README.md`. |
| Fake crash | Preserve VGA word-latch duplication, overlapping source copies, palette readback and wait boundaries. | All 454 process frames match exactly: 34,240,000 pixels. Sixteen fixtures also pass through the global native clock. See `panic-comparison.json`. |
| Plasma scanout | Replay the four asynchronous drawing passes at independently traced CPU/VGA times. | All 2,591 plasma frames match exactly: 663,296,000 pixels, zero differences. The following vector cube remains separate. |
| Vector cube | Use the released sine/motion tables, 15-bit matrix, subpixel projection and texture-mapper register feedback. | Together with plasma, all 4,636 frames match exactly: 1,186,816,000 pixels, zero differences. |
| Plasma/cube process clock | Retain the inherited white LENS display during loading, then select original completed scans, including the cube held during MINVBALL startup. | All 4,703 frames match exactly: 1,191,104,000 pixels. See `plasma-process-comparison.json`. |
| Plasma pan | Latch the preceding copper callback's pan while applying the current line compare. | Three consecutive captured frames establish the pan phase independently; the same midpoint drops from 34,838 to 20,392 differing pixels. |
| GLENZ | Preserve the original swapped Y/Z stores around nonuniform jello scaling. | Three native completed-page samples match exactly, eliminating 10,124 / 6,315 / 7,619 differing pixels. |
| GLENZ scanout | Replay the released crossing-list writes, skipped draw passes and palette latches at measured CPU/VGA times. | All 2,151 vector-animation frames match exactly: 137,664,000 pixels. The initial zoom and process boundaries remain separate. |
| GLENZ process clock | Preserve the inherited title, partial first wipe and distinct zoom/bounce clocks using observed completed scans. | All 3,054 frames owned by the executable match exactly: 227,456,000 pixels. Global music-clock integration remains separate. |
| VISU shading | Skip the first color increment when entering the generated Gouraud fill code. | Three native city frames match exactly, eliminating 637 / 660 / 714 differing pixels. |
| VISU clipping | Preserve the released clipper's strict boundary test while an edge is hidden. | Two native regression frames match exactly; this resolves five residual pixels in the complete city animation comparison. |
| U2E page/palette timing | Replay independently observed normal-route queues, VGA latches and DAC commits; inherit JPLOGO's normal-route row-cache history. | All 3,896 process frames match exactly: 262,400,000 pixels. Normal non-looping 486 playback uses the shared native clock. |
| Mini-ball initialization | Start the 486 permutation cursor at the healthy original run's observed value 20. Keep seek checkpoints separate from other profiles. | Two independently traced completed states now match native frames exactly; other frames still expose in-place scanout differences. |
| Mini-ball scanout | Reproduce every released VGA write, palette commit and the healthy run's observed background-allocation tail. | All 2,586 healthy START3 frames match exactly: 165,504,000 pixels. All 9,805,409 source stores validate independently. See `dots-healthy-486-comparison.json`. |
| Water scanout | Apply the original scattered source stores and palette uploads at their observed CPU/VGA times. | All 4,267 WATER-owned frames match exactly: 273,088,000 pixels, including all 2,069 visible frames. The healthy mini-balls handoff excludes the corrupted route's inherited particles and long black wait. See `water-comparison.json`. |
| Forest scanout | Preserve released waits, cleared text-strip tail, scattered writes and the dim final palette. | All 2,011 process frames match exactly: 128,704,000 pixels. Eighteen fixtures also pass through the shared native music clock. See `forest-comparison.json`. |
| Intro terminal page | Include the released scroll position 320 and its insertion limit 304. | The last panorama and inherited page now match exactly, removing 28,508 differing pixels in the full-height terminal frame. Full intro timing remains separate. See `alku-terminal-source.json`. |
| Intro process clock | Replay source caption operations, copper arithmetic, latched page/pan values and the released cleanup side effect. | All 5,609 graphics frames match through the global native music clock. All 927,744 DAC components validate independently. See `alku-global-full-comparison.json`. |

The released U2A executable and the source snapshot are different builds. The
release calls `vid_setpal`, which waits for retrace; the snapshot writes the
same palette directly. Source inspection alone therefore does not establish
released U2A timing. Released U2E matches the snapshot after decompression.

Detailed evidence: [asset audit](asset-audit.json), [source audit](source-audit.json),
[color correction example](examples/intro-dac-comparison.json).

## Frame-by-frame comparison

The newer [native-clock harness](../tools/verify/native-README.md) covers all
69,091 original graphical epochs plus all 2,586 healthy DOTS epochs, using
recorded PIC times and the production global renderer. It explicitly records
the selected healthy-run substitution. Its first
[diagnostic run](native-diagnostic-001.json) retains every failure and rejects
certification because production changed during the run. A final pass requires
zero differences under one frozen production and comparison-code fingerprint.

The initial fixed-alignment run at commit `33a2c7f` compared every selected visual frame exactly
once, with one consistent production-source fingerprint: **36,823 / 69,091
frames exact (53.296%)**, zero dimension mismatches. The end-scroll AVI matches
23,033 / 23,036 frames (99.987%); its remaining differences are at capture
frames 0, 5, and 23,035, involving the inherited bottom row, one entering text
row, and mode-exit text respectively. This is a failed whole-demo exact match.
The credits, tunnel, plasma-pan, GLENZ, and VISU fixes above were committed
after that baseline. Its percentage is historical, not a current pass rate.

[Full compact results](frame-comparison-native.json) link to all per-frame
metrics and image pairs in `.verification/comparison-native-final/`.

| Scene assigned by the port timeline | Exact frames | Compared frames |
| --- | ---: | ---: |
| alkutekstit-i | 4,586 | 6,551 |
| alkutekstit-ii | 188 | 708 |
| alkutekstit-iii | 37 | 203 |
| logo | 556 | 718 |
| glenz | 329 | 2,601 |
| dottitunneli | 44 | 1,078 |
| techno | 871 | 4,000 |
| panicfake | 304 | 416 |
| vuori-scrolli | 122 | 2,060 |
| rotazoomer | 1,231 | 3,228 |
| plasmacube | 60 | 4,651 |
| mini-vector-balls | 108 | 2,573 |
| peilipalloscroll | 576 | 2,079 |
| 3d-sinusfield | 224 | 2,011 |
| jellypic | 37 | 808 |
| vector-part-ii | 193 | 3,974 |
| endpictureflash | 395 | 590 |
| credits-greetings | 3,931 | 7,809 |
| end-scrolling | 23,031 | 23,033 |

Scene attribution near a transition follows the mapped port timeline; it does
not prove that the original has entered the same process at that timestamp.

The primary reference is **DOSBox-X 2026.12.01, normal core, 486, fixed 12019
cycles, ET4000 VGA, and a 1 MB Gravis UltraSound**. This is a reproducible
486DX-33 proxy, not a physical-machine measurement. VGA refresh is left native;
the main graphics captures are approximately 70.086304 Hz. Forcing 70 Hz was
tested separately and is not the primary reference.

The original normal route completed through the end scroller and returned to
text mode. The capture contains 71,117 frames: 69,091 demo graphics frames and
2,026 setup/returned text-mode frames. The text screens are excluded because
the port replaces setup with a browser launcher. A separate START 3 DOTS
diagnostic is described below; the other partial starts and hidden DDSTARS
do not have independent emulator captures in this audit.

An instrumented DOSBox-X build now records guest tracker state, loader
dispatches, page latches, VGA timing, and PCM sample counters without modifying
the released executable. All **69,091 graphics frame packets** match the
original baseline byte for byte, and tracing on/off produces identical
graphics video and AVI audio. The entire common WAV prefix (44,694,953 stereo
sample frames) also matches. Setup text differs between builds, and the
returned DOS screen has a different capture duration; both are explicitly
reported rather than included in the graphics result. See
[trace equivalence](reference-trace-equivalence.json) and its reproducible
[checker](../tools/reference-timing/verify-captures.py).

Lossless ZMBV/PCM captures, the executable, source checkout, and executed
configuration are retained under the ignored `.verification/reference/`
directory. [Capture hashes](captures.json) and [reference provenance](reference.json)
are small repository evidence files. The reference executable is the released
`SECOND.EXE`, not a rebuilt development binary.

The comparator renders the production effect graph at every selected reference
timestamp. It compares **every RGB channel with zero tolerance**. Only explicit
integer duplication of pixels or scanlines is permitted when the emulator and
port express the same physical raster at different native sizes. No pixels are
discarded, blurred, cropped, color-normalized, or masked out.

The historical comparison independently anchored each of the three loader songs. AVI audio offsets
are found by unique, byte-exact PCM matches in the full WAV; summing AVI
durations would lose gaps at mode changes. The fitted correspondence has about
8–14 ms RMS uncertainty, with larger individual residuals. Song loads introduce
discontinuities. These fits are diagnostic correspondences, not an exact
tracker-state oracle. The end scroller uses one fixed retrace mapping, validated
against independent early and late snapshots.

An exact frame at a fitted timestamp proves that raster matches; it does not
prove the complete temporal sequence. A mismatching frame can indicate timing,
scanout, or drawing differences. Separate nearest-state searches are explicitly
diagnostic and do not count toward the strict comparison pass rate.

The raw-frame harness bypasses browser scheduling. It does not establish that a
physical 60 Hz monitor can display every VGA retrace. The separate scheduling
test checks that the port itself no longer imposes a 60 Hz software limit.

## Music and visual synchronization

Normal non-looping 486 playback now uses one native elapsed-time clock for
music and visuals. It replays all 48,799 observed tracker calls, three song
enables, loader silences, final volume writes and shutdown. Independent checks
validate 68,977 polling transitions and the complete tracker order/row
sequence. Tick times are rounded to 44.1 kHz samples, with at most 11.34
microseconds of quantization. The previous global tempo stretch and fitted
audio alignments are not used by this route.

Every visual scene receives time since its actual executable dispatch. Global
renderer fixtures independently verify PAM, GLENZ, TUNNEL, TECHNO, PLZ and U2E
against this clock, in both seek directions. The selected healthy DOTS run
replaces the original corrupted sequence and remains visible until WATER's
original musical entrance. Other routes retain their existing timing.

The three first audible attacks differ from captured GUS PCM by 1.44, 114.81
and 1.44 microseconds, within the original sequencer's voice-update span. This
does **not** establish waveform identity: GUS and IBXM differ in interpolation,
volume quantization and envelopes. All 95 full-song diagnostic windows are
retained, including ambiguous correlation outliers; none adjusts the clock.
Browser device-clock projection is tested, but physical audio/display latency
has not been measured. Whole-demo visual synchronization remains unverified
until all renderers pass through the shared clock.

See [native clock evidence](native-music-ticks.json),
[tracker sequence audit](native-tracker-sequence.json),
[PCM diagnostics](native-pcm-clock.json), and
[implementation and reproduction](../tools/reference-timing/NATIVE-MUSIC.md).

## Remaining failures and reference limitations

- **Some scene timing remains unverified.** Normal non-looping 486 playback now
  uses the observed music and loader clock described above. Several renderers
  still need their internal page, drawing and palette schedules calibrated to
  that clock. Historical nearest-state matches do not change strict counts.
- **Scanout differences remain.** The confirmed fixes above make independent
  completed-page samples in GLENZ, tunnel, U2E, and credits exact. Full playback
  still needs accurate page and palette timing. The normal 486 tunnel now
  reproduces all in-place scanout writes exactly at one fixed source phase;
  [full tunnel results](tunnel-scanout-comparison.json) cover every animation
  frame. The [plasma comparison](plasma-scanout-comparison.json) now also passes
  all 2,591 plasma frames. The later [full plasma/cube comparison](plasma-full-comparison.json)
  covers all 4,636 frames exactly. Other effects still need equivalent verification.
- **The normal-route DOTS reference blacks out early.** Starting the same
  executable at part 3 displays the complete particle sequence. Disabling
  DOSBox-X's memory-I/O optimization produces an identical START 3 RGB stream,
  so that optimization is not the cause. Instruction and memory traces now
  prove the cause: uninitialized `j=6351` selects particle 1320 from an array
  of 512. Its four stores overwrite executable music-query code, with every
  changed byte verified against the recorded before/after memory. The healthy
  START 3 run begins with `j=20`, leaves that code intact, and completes all
  2,450 animation steps. The user selected this healthy run as the reference
  for the effect. The 486 port now uses its observed initial cursor of 20;
  it preserves the working effect instead of reproducing the blackout.
  The locally built emulator's healthy trace and trace-disabled control match
  all 5,070 captured DOTS/water frames. The older Homebrew run differs by
  110 pixels across 35 DOTS frames; this [build variation](dots-healthy-build-variation.json)
  is recorded explicitly and is separate from the original corruption.
  See [direct corruption evidence](dots-original-corruption.json) and its
  [reproducer](../tools/reference-timing/dots-corruption.py).
  The earlier fixed-alignment START 3 comparison found 230 of
  2,601 frames exact; the moving particles differ in 0.8746% of pixels on
  average. This uses a frozen visual anchor, not an independent audio fit.
  See [reference diagnosis](dots-diagnostic.json) and
  [particle frame comparison](dots-frame-comparison.json).
- **Hardware and display scope remain bounded.** This is one emulator proxy,
  with complete-page browser presentation. It does not certify every physical
  486/VGA combination, arbitrary scanline tearing, the audio waveform, or all
  alternative loader routes.

## Validation

Focused source/presentation regression tests pass for the corrections above.
The harness self-test also passes, including 19 seek checkpoints, lossless frame
roundtrips, and deliberate invalid-input failures. The full capture report is
a historical baseline at its recorded production-code fingerprint; later fixes
are covered by their separate comparison reports. Whole-demo equivalence has
not yet been established.

## Reproduce

```sh
node --test tools/verify-source/*.test.mjs
node tools/verify/self-test.mjs
node tools/verify/compare-capture.mjs \
  --manifest verification/frame-alignment-native.json \
  --out .verification/comparison-native-final --jobs 3
```

A comparison exits nonzero if any selected frame differs. Each segment writes
per-frame `frames.jsonl`, a summary, and reference/port/difference images.
The batch checks frame coverage, overlap, missing frames, and consistent source
fingerprints. The comparator rejects changing-resolution streams, incomplete
requested ranges, invalid timestamps, and partial decoded frames.

See [frame-tool instructions](../tools/verify/README.md),
[reference configuration](../tools/verify/reference.dosbox-x.conf), and
[asset/audio audit instructions](../tools/reference-audit/README.md).
