# Source-derived GUS command scheduling

The next implementation should generate register values and instruction-relative write times from the released code, with a pinned DOSBox-X execution model and an explicit GF1 clock policy. Captured write timestamps remain independent comparison targets. A fitted note delay or one simultaneous command batch per rounded tracker tick would bypass the source behavior.

The [timing report](../../verification/native-stmik-gus-scheduling.json) comes from `analyze-stmik-scheduling.py`. It preserves residuals from source-counted instruction paths; none becomes a runtime correction. The standalone driver currently proves values/order, not timing.

## Coverage and initialization

The full trace observes 925,149 voice/reset register writes. The driver generates 924,193 writes associated with active calls and 97 shutdown writes. Another 859 initialization/reset/pan writes need a separate source generator:

| Released sites | Count | Role |
| --- | ---: | --- |
| 72E9,7313 | 4 | Reset probing |
| 6497,64C1,64CF | 6 | Reset/re-enable and voice count |
| 64E8,64F4 | 128 | Initialization over 32 voice slots |
| 651C,652D,653D,654D | 576 | Nine 16-voice stop/volume/pan passes |
| 7294 | 96 | Six 16-slot pan passes |
| 71C0 before first active call | 48 | Initial zero-frequency dispatch over 48 records, before 569A sets unused voices to FF |
| 6484 | 1 | Final master reset |

This covers observed registers 00–0E and 4C only. Port selection, dummy reads, DRAM address/data writes, timer/PIC I/O and hardware reads also consume time. The 63 sample uploads do not capture every ISA transaction.

Of 48,799 active calls, 43,423 have writes. Zero-write calls still consume instructions. The first write follows sequencer return by 26.375–39.438 µs; the last can occur 1.315667 ms after call entry. Preserve channel order, rotating allocation, pending-start order, duplicate writes, overlapping old-voice ramps and the eight dummy IN instructions between duplicate writes.

The sequencer is called at 51B1 and returns at 51B4. Driver dispatch follows at 526D→5781, with per-channel 2BE7 and final batch 2BF8. Shutdown reaches the same dispatch from 5696 after 5614 resets logical fields. A start-control write alone does not define acoustic onset: stopped oscillators can retain a nonzero sample.

## CPU and I/O time

The pinned normal core dispatches one ordinary instruction per cycle at 12,019 cycles/ms. This is emulator accounting, **not physical 486 latency**. Prefix/string paths, interrupts and slice exhaustion need the actual core rules.

The default ISA clock is 25 MHz / 3. The source derives 1,020/660/1,320 ns byte/word/dword I/O delays. At this CPU rate, IN adds 12/7/15 cycles and OUT adds 9/5/11 cycles, respectively, besides instruction dispatch. Delay occurs before the register observer and is suppressed inside emulator callbacks (`last_callback != 0`).

Three branch-free paths were independently disassembled and counted. Each appears 15,302 times:

| Path | Source cycles | Exact instances | Remaining residual |
| --- | ---: | ---: | --- |
| 7037→7048: stop to zero-volume write | 20 | 14,235 | +1 in 1,067 |
| 7048→7060: duplicate volume, eight dummy reads | 117 | 10,407 | +1 in 4,845; +2 in 50 |
| 711A→712A: address high to low | 20 | 14,490 | +1 in 811; +2 in 1 |

Constants were not fitted. The failed `CPU_Cycles-- > 0` test, PIC event slices, negative I/O overrun and delivered IRQ instructions must explain the residuals. Existing GUS records lack those counters: the one/two-cycle differences are consistent with slice effects but are not independently assigned to individual boundaries. PLZ/TUNNEL tracing provides implementation precedent, not substitute audio proof.

## Clock coordinates and the missing GF1 epoch

The transport origin is PIC 3972.608370080706 ms. `SecondRealityNativeClock.js` rounds calls to 44.1 kHz frames, losing up to 11.34 µs. That is too coarse for exact placement on a roughly 25.9 µs GF1 frame. Retain fine CPU coordinates—validated integer cycles for this profile, or a justified rational equivalent—and convert only after native synthesis/resampling. Do not round individual writes. All 925,149 register timestamps lie within one millionth of an integer cycle on the 12,019-cycles/ms coordinate, so this trace supports lossless integer CPU-cycle indices; the output-frame clock discards that precision.

The vendor nominal rate is `617400 / activeVoices`, or 38,587.5 Hz with 16 voices. DOSBox-X rounds to 38,588 Hz. The trace programs 16 voices at PIC 3034.215741742241 ms and again at 3875.448623013562 ms after another reset sequence. Both writes carry CF00; its low five count bits select 16. Neither song enable nor first note establishes GF1 frame zero.

The current observer runs before the handler's ordinary `FillUp`. Its `mixedSamples` is already generated 44.1 kHz output, not a GF1 service counter. `MixerChannel::Mix` requests native samples in batches and retains resampling look-ahead; `SetFreq` preserves/converts fractional state. `audio_block` proves the output accumulator and WAV offset, not native voice-service phase. Existing runtime metadata therefore does not establish an original GF1 epoch.

For DOSBox equivalence, measure native callback counts and mixer phase through reset/rate changes. For the vendor engine, retain an explicit service-epoch policy until hardware evidence establishes reset/voice-slot phase. Emulator rounding and bulk-rendering phase do not prove physical GF1 behavior. The current core also applies writes between whole native frames; per-voice service and asynchronous latching remain unresolved.

## Recommended implementation sequence

1. Connect source logical update intent to the driver, including retained mixed volume and cache-reset events. Generate the remaining initialization/reset commands separately. Preserve the complete value/order comparison; timing data must not determine command values.
2. Build a timing microprogram for released basic blocks: caller/dispatcher, branches, allocation probes, port/index OUTs, data OUTs, dummy INs, the 48-record scan and 32-slot pending scan. Emit `{sourceIp, cycleOffset, voice, register, value}` from those paths. Validate uninterrupted blocks first; do not infer their costs from elapsed captures or audible-note counts.
3. Reproduce the specified execution environment. Keep a fine poll/retrace clock, the retained 16-bit poll accumulator, sequencer instruction costs, PIC slices and interrupt spans. Captured poll/slice anchors would be explicit normal-route calibration inputs, not fully source-only global timing. Avoiding every environment profile would require emulating the relevant CPU, interrupt and peripheral execution; music source alone cannot predict time consumed by the rest of the demo.
4. Resolve the native epoch, replay initialization/upload state, then merge computed CPU writes with rational GF1 service events. CPU units advance at 12,019,000/s and GF1 units at 617,400/s. Use integer quotient/remainder or BigInt comparisons; preserve rate changes and equal-time order. A chosen phase is a declared policy, never a waveform-fitted offset. Extend per-voice service only after latching semantics are verified.
5. Render/checkpoint the complete state: CPU environment, sequencer, driver, global RAM, GF1, resampler and adapter look-ahead. Apply commands while producing native frames. Browser audible timestamps project the resulting transport through device latency; they do not determine source MMIO time. Preserve the silent graphics tail after shutdown.

## Small next capture

A 115-emulated-second observer/control pair reaches both module loads and is enough for initial timing validation. Preserve the binary/source diff, then use the same newly built binary for both runs.

Read-only additions should record:

- At every GUS write: normal instruction count, `CPU_Cycles`, `CPU_CycleLeft`, I/O-delay counter and callback state. Retain the existing pre-write observation.
- Dispatcher entry/return at `5781`/`57A4`, and branch inputs at `6FA7`/`6660` when needed. Existing generic watches can provide these.
- Core-slice events over resident sequencer/driver code, including initialization/upload paths, plus IRQ entry/IRET spans. Account for the failed-loop decrement convention.
- Native frame counts at `GUS_CallBack`, and counter/mixer fractional state immediately after each handler's **existing** FillUp and before mutation. Never add a FillUp in the observer: registers 2–5 and 7–8 do not ordinarily call it.
- Reset/rate changes and initial mixer state, keeping native/output counters distinct. Pre-FillUp oscillator snapshots have not necessarily advanced to the instruction PIC time.

After the prefix passes, compare every generated value, order and computed write cycle for the full route. Retain residuals and uncovered commands. Only then assess native-frame identity, followed separately by resampling/DAC/analog differences.

## Reference-build limits and reproduction

The runtime clock and channel/register trace came from different observer builds. The earlier/newer comparison preserves all 69,091 graphics frames but has 407 small call-time differences (maximum 1.248 µs) and a short PCM discrepancy. It is not an observer control. The newer trace's same-binary on/off control preserves all 69,091 graphics frames and 43,703,011 stereo PCM frames. Keep [previous-build comparison](../../verification/music-channel-previous-build-comparison.json) and [same-binary equivalence](../../verification/music-channel-trace-equivalence.json) distinct.

A new timing trace needs its own fine clock/phase evidence and same-binary control. Combining old rounded runtime ticks, newer register observations and a vendor-rational GF1 engine cannot establish original timestamp or waveform identity.

```sh
python3 tools/verify-gus/analyze-stmik-scheduling.py \
  --emulator-source /tmp/second-reality-verification/dosbox-x-source
```

The analysis requires the pinned trace, reconstructed STMIK source, `ndisasm`, and local DOSBox-X sources. Its report binds the upstream revision, tracked patch hash, and actual local patched CPU/I/O/PIC/GUS/mixer file hashes. These are not presented as pristine upstream files.
