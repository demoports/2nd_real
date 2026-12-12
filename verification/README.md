# Fidelity verification — 2026-12-12

**The integrated normal, non-looping 486 route passes the full comparison:**
69,091 of 69,091 graphical frame times match, with zero differing RGB pixels
across 11,365,696,000 pixels. The additional healthy mini-balls sweep also passes
all 2,586 frames and 165,504,000 pixels.

This result uses the user-selected healthy original mini-balls execution in
place of the released normal route's memory corruption. It is a match to the
pinned emulator reference, with the scope and audio limitations below.
The fresh comparison follows the vendor-audio browser integration at
`a8ab98def53f475de872c17b5f029cce64f84f86`. Its complete evidence is recorded in
[integration validation](native-gus-integration-validation.json).

## Current frame comparison

The [complete report](native-gus-browser-frames.json) records production commit
`a8ab98def53f475de872c17b5f029cce64f84f86`, a clean production tree, unchanged
comparison/aggregation code, complete per-stream coverage, and zero dimension
mismatches. Every original completed graphics frame is sampled through the
production global timeline at its independently recorded PIC time.

| Reference coverage | Exact frames | Compared frames |
| --- | ---: | ---: |
| Unchanged original normal reference | 66,491 | 66,491 |
| Healthy mini-balls at normal frame times | 2,600 | 2,600 |
| **Primary total** | **69,091** | **69,091** |
| Supplemental healthy run at its own frame times | 2,586 | 2,586 |

The comparator uses exact RGB equality. Only horizontal duplication of the
port's 320×400 raster into the emulator's 640×400 raster is accepted. There is
no vertical scaling, interpolation, cropping, masking, color adjustment, image
search, fitted audio offset, or discarded graphical frame. Timing profiles
store source operations, page ages, register values and observed execution
boundaries; they contain no captured pixels.

| Scene | Compared frames | Exact frames |
| --- | ---: | ---: |
| Intro | 5,609 | 5,609 |
| Opening vectors | 1,472 | 1,472 |
| Praxis | 365 | 365 |
| Title | 280 | 280 |
| Vector balls | 3,054 | 3,054 |
| Tunnel | 1,069 | 1,069 |
| Techno | 3,975 | 3,975 |
| Fake crash | 454 | 454 |
| Mountain scroller | 2,011 | 2,011 |
| Lens / rotazoom | 3,207 | 3,207 |
| Plasma / vector cube | 4,703 | 4,703 |
| Mini vector balls (healthy reference) | 2,600 | 2,600 |
| Water | 2,069 | 2,069 |
| Terrain | 2,021 | 2,021 |
| Jelly logo | 867 | 867 |
| City vectors | 3,896 | 3,896 |
| Closing picture | 603 | 603 |
| Credits | 7,794 | 7,794 |
| Closing scroll and DOS exit | 23,042 | 23,042 |

The [native-clock harness](../tools/verify/native-README.md) pins input hashes,
frame dimensions/counts/timestamps and the explicit healthy-reference policy.
Every stream must have its expected identity, complete coverage and matching
production/harness fingerprints. Duplicate or stale reports cannot pass by
adding up to the expected headline count. Per-frame metrics are retained under
`.verification/native/gus-browser-001/`. The earlier
[frozen report](native-final-001.json) and its `final-001` metrics retain their
original production fingerprint and have not been overwritten.

## Reference and healthy mini-balls policy

The reference is DOSBox-X 2026.12.01, normal core, 486, fixed 12019 cycles/ms,
ET4000 VGA and 1 MB Gravis UltraSound. This is a reproducible 486DX-33 proxy,
not a physical-machine measurement. VGA refresh remains native, approximately
70.086304 Hz. The released `SECOND.EXE` is used, not a rebuilt development
executable. [Reference provenance](reference.json), [capture hashes](captures.json)
and [observer equivalence](reference-trace-equivalence.json) record the inputs.

The instrumented emulator records loader dispatches, CPU work, sequencer
calls, VGA latches, palette writes and scan completion without changing guest
memory. Trace/control comparisons preserve all 69,091 graphics packets.
There are 2,026 separate setup/returned text-mode frames outside the graphics
scope; the browser provides its own launcher. The last partial graphics scan
during the BIOS mode transition is included and matches exactly.

The released normal route starts mini-balls with uninitialized `j=6351`,
selecting particle 1320 from a 512-element array. Its writes overwrite its own
music-query code. The healthy original START3 run starts with `j=20` and
completes all 2,450 animation steps. The user chose this working effect as the
port's target. [Direct corruption evidence](dots-original-corruption.json)
and [healthy comparison](dots-healthy-486-comparison.json) document that choice.

The healthy run is transplanted by its actual process clock. At each normal
sample, the reference is its last completed healthy frame; the final frame
holds until WATER's original visible entrance. All 2,600 replaced normal
samples are identified individually. The supplemental sweep covers every one
of the 2,586 healthy completed-frame times, so no healthy frame can disappear
between the normal capture's sampling epochs. The policy is pinned in
[native-reference-policy.json](native-reference-policy.json).

The selected healthy capture and its trace-disabled control match all 5,070
DOTS/water frames. An older Homebrew build differs by 110 pixels across 35 DOTS
frames; that [build variation](dots-healthy-build-variation.json) remains
explicit and is not silently mixed into the reference.

## Source verification and corrections

The [asset audit](asset-audit.json) and [source audit](source-audit.json) verify:

- All 118 assets with source counterparts are byte-identical.
- Embedded credit pictures, the final-scroll font and `REALITY.FC` match the release.
- All 41 displayed FLI frames match FFmpeg's independent decoder.
- All 33,429 checked sine, cosine and tunnel-table entries match original data.
- Forward playback, reverse seeks and cold reconstruction agree at tested boundaries.

Corrections include translated arithmetic, clipping and shading; released
assets or wording that differ from the surviving source; page queues and
loader waits; palette/CRTC updates during scanout; and music-clock integration.
The original mini-balls corruption and errors found in verification scripts
are separately documented. The changes are not all errors in literal source
translation.

The reproducible section reports include
[intro](alku-global-full-comparison.json), [opening vectors](u2a-global-full-comparison.json),
[title](beg-process-comparison.json), [vector balls](glenz-process-comparison.json),
[tunnel](tunnel-process-comparison.json), [techno](techno-comparison.json),
[fake crash](panic-comparison.json), [forest](forest-comparison.json),
[lens](lens-comparison.json), [plasma/cube](plasma-process-comparison.json),
[water](water-comparison.json), [terrain](coman-normal-486-comparison.json),
[jelly logo](jplogo-normal-486-comparison.json), [closing picture](end-process-comparison.json),
[credits](credits-normal-486-comparison.json), and [closing scroll](endscroll-comparison.json).
Each records source/trace provenance, the runtime construction and exact comparison.

## Music and visual synchronization

Music and visuals share one native elapsed-time clock, starting at the original
`_zplaysong` enable at PIC 3972.608370080706 ms, CPU cycle 47,746,780.
Normal `486dx33` playback with `looping=0` now uses the source STMIK command
program and vendor GF1 core. The [complete timing audit](native-stmik-gus-complete-timing.json)
checks all **925,149** generated voice/reset writes against the original tuples
and absolute CPU cycles. Source instruction paths/costs determine write offsets;
dispatcher entries, initialization anchors and CPU slice placement remain
explicit normal-core execution calibration. Captured commands, RAM or PCM do
not supply synthesis values. The program retains all 48,799 sequencer calls,
three song enables, loader gaps and shutdown. No fitted tempo stretch or
waveform-derived correction enters playback. Other routes keep IBXM.

The [live provider](../tools/verify-gus/VENDOR-PROVIDER.md) declares a cycle-zero
service epoch, applies writes before the next whole native frame, and preserves
phase through 14/16-voice changes. It reconstructs canonical 44.1 kHz samples
from timestamped native frames. Actual physical-card latch phase, internal
truncation, DAC and analog response remain unmeasured. The native clock's rounded
tick table remains useful for source/UI metadata and legacy replay; its
11.34-microsecond maximum rounding is not the live register-write timebase.

The [vendor output audit](native-gus-vendor-provider.json) renders all
43,488,678 public stereo frames with no unknown audible RAM reads. Its unchanged
application gain `0.5503638706` gives peak `0.9806108493`, RMS `0.1427051353`,
and zero samples above unity. The [worker audit](native-gus-worker-preparation.json)
checks all 988 prepared checkpoints and bounded seeks. The
[real browser transport report](native-gus-browser-transport.json) passes six
48 kHz checks covering play, pause/resume, fractional cross-song seeks,
cancellation, reset reuse, EOF once and restart/disposal. It renders a muted
graph and does not measure physical audio/display latency.

The separate [source-timed DOSBox-X diagnostic](native-stmik-gus-source-timed-waveform.json)
reproduces **all 43,703,011 captured stereo PCM frames byte for byte**, using
emulator-specific voice/mixer arithmetic and capture bookkeeping. It shares
source-generated commands and timing, but is not the browser synthesizer or a
physical-card oracle. [Reproduction and scope](../tools/verify-gus/WAVEFORM.md)
preserve the distinction and the earlier per-write-calibrated baseline.

The current comparison samples all 69,091 visual frames through this shared clock. End-of-playback
waits for the audible device timestamp, including the final silent graphics
tail. The 43,488,678-sample duration reaches the last graphics scan while
preserving observed tick lengths and the voice-shutdown boundary.

### Historical IBXM alignment and correction evidence

The following onset measurements, channel baselines and incremental correction
counts describe their recorded revisions. They are retained without changing
their results. In particular, the old IBXM attack offsets do not describe the
current vendor provider or establish its physical acoustic onset.

The original threshold-detected first attacks followed the earlier IBXM replay's first
nonzero samples by **0.255–0.278 ms**, **0.402–0.425 ms** and
**0.287–0.309 ms**. These intervals use the original mixer accumulator and
44-sample WAV offset, independently checked against all 1,232,153 audio blocks.
The source WAV's 44,694,953-sample PCM prefix matches its trace-disabled control.
Both detections belong to the same original tracker tick. Original threshold
crossings occur after the sequencer call returns. Subsequent GUS register
updates are separate from that computation, so the call span alone does not
bound the measured differences.

That measurement established sequence/clock alignment, not waveform identity or exact
per-voice acoustic onset. GUS and IBXM differ in interpolation, volume
quantization and envelopes. All 95 full-song diagnostic windows for each of
two methods remain in the report, including ambiguous correlation outliers;
none adjusts playback. Browser device-clock projection is tested, but physical
audio/display latency has not been measured.

The [baseline channel audit](native-tracker-channels.json), frozen at revision
`9efe77a` before compatibility fixes, checks all 48,799
ticks and 390,392 channel states. Every packed row token, field-presence flag,
note target and delayed-note tick agrees. **Playback-state equality fails.**
For example, STMIK reuses a shared last-nonzero effect parameter for E/F pitch
slides and D/K/L volume slides, while IBXM keeps separate memories; an F00
after E02 can therefore produce a different audible pitch slide. STMIK also
clamps channel volume to 63 and uses integer period/rate
calculations. Matching tracker commands is not a claim that all effects,
sample restarts, pitches or volumes agree.

The [baseline GUS register audit](gus-waveform-observations.json) additionally records
16 emulator voices at rounded 38,588 Hz, pan positions 2/13 versus the then-port's
3/12, voice rotation with overlapping volume ramps, and 127 additional sample
restarts without corresponding port events. Actual register writes
follow sequencer return; an oscillator start-control write is not an acoustic
onset because a stopped GUS voice can output its held sample. Integer phase,
gain quantization, rate conversion, DOSBox DC correction and IBXM's filtering
also differ; the [source audit](waveform-source-audit.json) identifies each
processing stage. No production audio changes are included in that baseline audit.

The [shared effect-memory correction](native-effect-memory-fix.json) adds an
explicit STMIK compatibility mode to this demo's replay. E/F and D/K/L zero
parameters now reuse the source's shared last-nonzero parameter. Raw S3M
parameters also survive normalization when their effect command is zero:
the original remembers those bytes even though the row performs no effect.
Generic IBXM playback keeps its existing semantics. The original pitch and
volume examples now have the correct per-tick changes; integer tuning and
the volume ceiling remain separate discrepancies. The full-channel audit
also retains 60 memory-state differences originating when STMIK retires a
silent channel, including 48 after reactivation. They do not create another
audible slide difference in this capture: the relevant slides have zero
volume, and an explicit parameter replaces the stale memory before its next
audible use. Retirement still required its own correction at that revision.

The next [volume-limit correction](native-volume-ceiling-fix.json) applies
STMIK's limit of 63 at instrument/explicit-volume assignment and after slides
and retriggers, before subsequent effects use the value. This removes all
147,125 direct ceiling differences. Across the full soundtrack, logical
volume differences fall from 202,446 to 10,523: 8,848 retained key-off values,
1,050 dormant-channel values, and 625 numerical differences on K commands or
their subsequent carry. K-command timing and silent-channel behavior remained
separate work at that stage; this was not a waveform-identity claim.

The [K/L timing correction](native-k-timing-fix.json) suppresses their
tick-zero volume slide in STMIK mode, matching the released dispatch table.
All 625 remaining numerical volume differences disappear in the full-song
comparison. The 9,898 residual raw differences are retained key-off or
dormant state, all port-inactive; this does not establish matching GUS ramp
tails or hardware output. Captured K01/K00/K02/carry fixtures and a separate
source-rule L check retain generic IBXM behavior as a control.

The [key-off state correction](native-keyoff-fix.json) clears current volume
and sample availability for the 106 effective cuts, while preserving the
source's treatment of 22 cuts before instrument selection. Explicit volume
is applied after a valid cut; another note without an instrument cannot
restore the cleared sample. All 8,848 retained key-off volume discrepancies
disappear. The remaining 1,050 raw volume differences are dormant values
carried across song boundaries. All 48,799 ticks still pass the event checks.
The port PCM is unchanged across all 43,381,003 audited sample frames, since
its existing mixer already muted these cuts. Native period sentinels,
silent-channel retirement and GUS ramp tails were separate work at that stage.

The [silent-channel retirement correction](native-retirement-fix.json)
preserves packed-token presence and the original unsigned row counter.
Retirement skips effect processing before the memory update; an explicit
empty token can reactivate processing and wrap the counter to 255. All 60
remaining shared-memory differences disappear, and sample availability
matches all 390,392 channel states. Remaining volume, active-state and
counter differences occur before the first instrument selection and require
the original carry between songs. Retirement preserves oscillator phase;
the hardware driver handles later allocation cleanup separately.

The [native song-handoff correction](native-retained-state-fix.json) derives
initial volume and silence counters by executing the preceding song through
its last observed tick. Both handoffs are prepared during loading and reused
by continuous playback, direct seeks and rewinds. Captured channel records
are verification data only. All 390,392 channel states now agree on volume,
shared effect memory, sample availability, activation and silence counters.
This removes the 1,050 volume, 915 activation and 1,005 counter discrepancies
without changing the then-current port PCM. Integer pitch and GUS rendering
were still open at that stage.

The [integer-tuning correction](native-integer-tuning-fix.json) uses the
released semitone table, octave shifts and exact selected-instrument C2 rate,
with truncating period and frequency division. All 18,403 note-target periods
now match. Nonzero-period frequency-state mismatches fall from 384,394 to
22,159; this includes dormant state and is not an audible-error count.
All previously corrected channel fields and event checks remain exact.
Current/base period semantics, vibrato/arpeggio and key-off sentinels were
subsequently resolved by the [modulation correction](native-modulation-fix.json):
all ten explicit pitch fields match across all 390,392 channel states, while
stale logical source frequency remains distinct from zero playback speed.
Driver generation, cycle timing and vendor/diagnostic rendering are covered by
the newer reports above rather than inferred from this earlier tuning result.

The [independent hardware cross-check](gus-hardware-crosscheck.json) records
disagreements between the vendor rules and three emulator implementations.
The [GF1 core](../tools/verify-gus/README.md) implements those documented digital
rules and now supplies normal non-looping 486 playback. It does not claim
physical DAC equality. The [output-stage audit](../tools/verify-gus/RESAMPLING.md)
also identifies IBXM's tick crossfade and decimation, DOSBox-X's integer
resampling and DC correction, and the browser-only output gain. These stages
must be accounted for separately when comparing waveforms.

The new observer's [full on/off control](music-channel-trace-equivalence.json)
matches all 69,091 graphics frames and 43,703,011 stereo PCM frames exactly.
Against the [earlier emulator build](music-channel-previous-build-comparison.json),
all graphics still match, but a short PCM interval differs. There are 407
changed sequencer call times, bounded by 1.249 microseconds, retained explicitly
in the audit. The new binary reproduces that interval with tracing disabled;
the older native clock is unchanged and no alignment correction is applied.

See [native clock evidence](native-music-ticks.json),
[tracker sequence audit](native-tracker-sequence.json),
[bounded onset evidence](native-audio-onsets.json),
[PCM diagnostics](native-pcm-clock.json), and
[implementation/reproduction](../tools/reference-timing/NATIVE-MUSIC.md).

## Limits and historical reports

The exact result applies to this pinned normal, non-looping 486 reference and
the explicitly selected healthy effect. It does not certify other CPU/VGA
combinations, alternative loader routes, physical monitor cadence, speaker
delay or bit-identical GUS audio. Browser presentation samples the audible clock
on every display refresh; a 60 Hz monitor cannot display every native VGA scan.

The [initial fixed-alignment result](frame-comparison-native.json) and
[first native-clock diagnostic](native-diagnostic-001.json) remain historical
evidence. Their failed counts and fitted alignments are superseded by the
exact results above. Individual nearest-state searches never contributed to
its pass count.

## Validation and reproduction

The frozen visual regression run and its earlier browser smoke check are recorded in
[native-final-validation.json](native-final-validation.json). The harness
self-test additionally checks Canvas color conversion, 19 scene seek points,
eight synthetic lossless frames and deliberate malformed-input failures.
The [original worker/worklet browser run](native-gus-browser-transport.json)
provides the baseline for the [packaged audio startup measurement](native-gus-fast-browser-startup.json).
The [startup cache audit](native-gus-startup-cache.json) compares the packaged
seek states and their full audio output with a fresh synthesis pass.
The [integration validation](native-gus-integration-validation.json) binds the
fresh frame comparison, current audio proof fingerprints and browser checks to
the integrated production revision.

With the preserved captures/traces under `.verification/reference/`:

```sh
node --test tools/verify-source/*.test.mjs tools/verify-alku/process.test.mjs tools/verify-u2a/process.test.mjs tools/verify/native-*.test.mjs
node --test tools/verify-tracker-channels/*.test.mjs tools/verify-gus/*.test.mjs
node tools/verify-gus/audit-vendor-provider.mjs
node tools/verify-gus/audit-worker-preparation.mjs
node tools/verify-gus/audit-startup-cache.mjs
node tools/verify/self-test.mjs
node tools/verify/native-manifest.mjs
node tools/verify/native-run.mjs --out .verification/native/new-run --workers 2
```

Use a new empty output directory. The run exits nonzero if any frame differs,
coverage is incomplete, or code/reference fingerprints change. Lossless
captures and full per-frame metrics remain ignored local evidence; compact
hashes, fixtures, source checks and final summaries are committed.
