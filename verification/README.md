# Fidelity verification — 2026-12-12

**The port is not yet certified pixel-perfect.** This audit captured the released
DOS executable, found and corrected six fidelity problems, and established a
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
| Browser presentation | Sample every display callback instead of applying an additional 60 Hz gate. | A 140 Hz callback sequence now exposes every 70 Hz source page. |
| JPLOGO | Preserve the released row-cache quirk that leaves some cleared rows blank. | All tested source-state pages match; 77 completed 486-profile pages differed before the fix. |
| ENDSCRL | Apply DOS text-mode CR removal before centering and parsing spacing directives. Correct the exit to 11,483 scroll calls. | Five independent emulator snapshots, including late text, match exactly with one fixed time alignment. |
| Plasma | Alternate the original copper dither phase instead of pinning the even phase. | Source CRTC phase regression passes; the sampled residual difference is reduced but not eliminated. |

The released U2A executable and the source snapshot are different builds. The
release calls `vid_setpal`, which waits for retrace; the snapshot writes the
same palette directly. Source inspection alone therefore does not establish
released U2A timing. Released U2E matches the snapshot after decompression.

Detailed evidence: [asset audit](asset-audit.json), [source audit](source-audit.json),
[color correction example](examples/intro-dac-comparison.json).

## Frame-by-frame comparison

The final fixed-alignment run compared every selected visual frame exactly
once, with one consistent production-source fingerprint: **36,823 / 69,091
frames exact (53.296%)**, zero dimension mismatches. The end-scroll AVI matches
23,033 / 23,036 frames (99.987%); its remaining differences are at capture
frames 0, 5, and 23,035, involving the inherited bottom row, one entering text
row, and mode-exit text respectively. This is a failed whole-demo exact match.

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

Audio independently anchors each of the three loader songs. AVI audio offsets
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

## Remaining failures and reference limitations

- **Timing still differs.** Several sampled TECHNO, COMAN, and JPLOGO rasters
  match exactly at nearby source states but fail at the audio-aligned time.
  These diagnostic matches do not change the strict counts. Loader delays and
  the original's discrete tracker polling need state-level calibration.
- **Raster differences remain.** Sampled GLENZ, tunnel, plasma, U2E, and credit
  frames did not become exact within the diagnostic local time search. These
  need further release-binary and scanout investigation; moving the timestamp
  is not a sufficient fix. The search is not exhaustive proof of a particular
  algorithmic cause.
- **The normal-route DOTS reference blacks out early.** Starting the same
  executable at part 3 displays the complete particle sequence. Disabling
  DOSBox-X's memory-I/O optimization produces an identical START 3 RGB stream,
  so that optimization is not the cause. The source uses an uninitialized local
  `j` before its first particle lookup, a plausible but unproven explanation
  for route-dependent corruption. The port has not been changed to imitate
  this blackout. A separate fixed-alignment START 3 comparison finds 230 of
  2,601 frames exact; the moving particles differ in 0.8746% of pixels on
  average. This uses a frozen visual anchor, not an independent audio fit.
  See [reference diagnosis](dots-diagnostic.json) and
  [particle frame comparison](dots-frame-comparison.json).
- **Hardware and display scope remain bounded.** This is one emulator proxy,
  with complete-page browser presentation. It does not certify every physical
  486/VGA combination, arbitrary scanline tearing, the audio waveform, or all
  alternative loader routes.

## Validation

All nine focused source/presentation regression tests pass. The harness
self-test also passes, including 19 seek checkpoints, lossless frame roundtrips,
and deliberate invalid-input failures. The current production-code fingerprint
matches the one in the full capture report. The full reference comparison
correctly exits with failure because not all frames match.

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
