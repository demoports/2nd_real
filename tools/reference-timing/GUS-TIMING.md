# Optional GUS timing observer

This extension is separate from the frozen `sr_trace.inc` observer. It adds host-side counters and snapshots; it does not write guest state, advance the mixer, or change existing reset/register operations. Build and capture equivalence must pass before its output can be used as evidence.

Preview the exact patch without modifying the source checkout:

```sh
python3 tools/reference-timing/apply-gus-timing.py EMULATOR_SOURCE \
  --check --diff-out /tmp/gus-timing-observer.patch
```

Apply to a separate worktree already containing the base observer:

```sh
python3 tools/reference-timing/apply-gus-timing.py EMULATOR_WORKTREE
```

The patcher validates every anchor before writing, is idempotent, and checks that the GUS source has the same number of `FillUp` calls. It changes `hardware.cpp`, `core_normal.cpp`, `gus.cpp`, and `mixer.cpp`, then installs its own header/include. It does not edit `sr_trace.inc`, `sr_trace.h`, or `apply-trace.py`.

## Events and coordinates

Enable with `SR_TRACE_GUS_TIMING=1` and `SR_TRACE_FILE=/absolute/path/events.jsonl`. Other values leave the new observer off. `SR_TRACE_GUS_TIMING_RANGE` defaults to the released resident segment's physical interval `0xb4f0:0x12897`; the end is exclusive. This range filters slice records only. All native callback/state events remain visible, including initialization before the resident is loaded.

| Event | Observation point |
| --- | --- |
| `gus_timing_slice` | Positive normal-core entry before the first loop condition; the global slice ID also counts unlogged entries outside the resident interval. |
| `gus_timing_state` / `handler-enter` | Before the register handler and its ordinary `FillUp`; retains original register/value even if the handler changes those globals. |
| `after-existing-fillup` | After one of the nine existing voice/count-register `FillUp` calls, before mutation. |
| `no-fillup-before-mutation` | Registers 2–5 and 7–8, which do not call `FillUp`. |
| `handler-exit` | After the original register handler returns from its selected branch. |
| `reset-enter`, `reset-before-existing-fillup`, `reset-after-existing-fillup`, `reset-exit` | The original 4C reset ordering. Reset mutates channel state and the active count before its conditional `FillUp`; these snapshots do not move it. The constructor's reset is included. |
| `mixer-installed` | After the existing mixer channel allocation, before constructor reset. |
| `gus_native_begin`, `gus_native_end` | Before native callback generation and immediately after its original `AddSamples_s32`, respectively. |

Each event carries PIC time, the already-generated output sample count, normal instruction count, `CPU_Cycles`, `CPU_CycleLeft`, `CPU_CycleMax`, removed I/O cycles, `last_callback`, PIC millisecond, slice ID, CS:IP, and `observedIrqDepth`. That depth covers only IRQs selected by the base observer. This capture must enable `SR_TRACE_IRQ=1` with no base process or physical filter; the header records the actual settings. The new slice-range filter is separate and does not filter IRQs. Tracker/dispatcher identity comes from the ordinary instruction watches joined by event sequence, not an assumed fixed delay.

The counters describe different operations:

- `requestedLength` is the mixer request to a native callback.
- `callbackFramesCompleted` sums callback lengths after synthesis/`AddSamples`; it is not proof every sample was consumed.
- `generatorFramesMasterEnabled` sums those lengths when the GF1 master-reset bit allowed the generator to run. It is not a count of audible samples or proof every oscillator advanced; DAC/control bits still govern that.
- `mixerNativeFramesConsumed` increments independently only when this GUS channel actually loads one S32 stereo frame in `loadCurrentSample`.
- `mixedSamples` remains the base observer's output-rate frame count. It is neither native service phase nor acoustic onset.

The mixer snapshot retains fractional frequency, slew, render-target, buffer indices, and `currentLoaded`. Consumption includes interpolation look-ahead. A consumed native sample need not already have contributed to output. The callback can run inside the handler's existing `FillUp`; its events share that write's PIC time but represent buffered synthesis. The observer does not introduce a physical per-voice service epoch.

## First controlled run

Use a separate lightweight worktree at the frozen upstream revision, apply the saved baseline tracked patch and copy its two base observer files, then apply this extension. Preserve the original checkout and upload-observer executable. Do not copy existing media/build trees.

Run the same new executable twice for 115 emulated seconds with the pinned native normal-route config. Record all of the following in a new build/capture manifest:

- original and new executable SHA-256; source revision; baseline tracked patch hash; exact extension diff and installed header/include hashes;
- configure arguments/compiler version and build log;
- both command argument arrays and complete `SR_TRACE_*` environment maps, with identical emulation settings and only capture destinations/observer flags differing;
- config and output hashes; packet/PCM equivalence report; an explicit `sameExecutable: true` assertion checked from actual hashes.

Strip inherited `SR_TRACE_*` variables from the control environment. The enabled environment should include:

```text
SR_TRACE_GUS_TIMING=1
SR_TRACE_GUS=1
SR_TRACE_IRQ=1
SR_TRACE_GUS_TIMING_RANGE=0xb4f0:0x12897
SR_TRACE_CS_RANGE=0x930:0x20
SR_TRACE_WATCHES=tick_call:0x106a1,tick_done:0x106a4,driver_enter:0x10c71,driver_done:0x10c94,channel_enter:0x12497,volume_enter:0x11b50
```

`SR_TRACE_FILE` must point into the new enabled capture directory. The ordinary watch records must be checked for the expected CS:IP, because physical addresses can alias earlier DOS programs. No process filter is used: initialization and both loads must remain covered.

Compare all captured video packets and the complete equal-length PCM between the two new runs. `run-gus-timing-capture.py` records the actual binary, arguments, flags and output hashes and fails if WAV lengths differ. Keep previous-build differences separate; this new binary is not automatically identical to older frozen PCM. Then validate source-counted fixed paths with observed slice/I/O counters, callback requested/consumed accounting, and fractional state through reset/rate changes. Preserve every residual and do not fit it into a runtime delay.

## Validated 115-second prefix

The [prefix report](../../verification/native-stmik-gus-timing-prefix.json) binds the new executable, capture manifest, exact runner used, and source/build patch. The first runner checked the common PCM prefix; the reducer additionally requires equal full lengths. Its exact original script is preserved locally as `gus-timing-observer-build/capture-runner-used.py`; the manifest remains unchanged. Future runs enforce full PCM equality directly.

The observer-off/on runs contain identical 8,058 video packets and identical complete 5,071,411-frame stereo PCM streams. The new trace has 47,996 register writes, 7,710 dispatcher entries and 5,275 active sequencer calls. This is a prefix control, not a new full-route timing proof.

For each of the three previously disassembled fixed paths, all 315 prefix instances satisfy:

```text
elapsed CPU cycles = source instruction cycles + source I/O delay cycles
                   + intervening normal-core slice entries
```

The 20-cycle stop→volume path has 18 extra single slices; the 117-cycle duplicate-volume path has 109 single and two double slices; the 20-cycle address-high→low path has 22 single slices. Normal instruction and I/O-delay counters independently match 6+14, 16+101, and 6+14 cycles. IRQ depth remains one and `last_callback` zero at each endpoint. No timing correction was fitted.

All 120,605 callback requests and their fractional/buffer post-states match a source-derived control-flow model. The callback generated and the mixer actually loaded 4,454,308 native frames, with no discarded frames in this prefix. `currentLoaded` and queued output still retain look-ahead; generated/loaded is not the same as already audible.

Initialization is significant. The GUS mixer is installed at PIC 0.750395207588 ms. Its first callback, at 1.000083201597 ms, requests 45 frames while the card is in reset. At the first 16-voice write (3034.215741742241 ms), the handler's existing `FillUp` advances the native count from 133,806 to 133,810 before changing 44,100 to 38,588 Hz. The second 16-voice write at 3875.448623013562 ms retains count 166,271 and fractional state; song enable is not a reset of that history.

This reconstructs within-callback phase and exposes the initial buffer/rate history. The PIC/mixer schedule between callbacks remains observed input. The next implementation must reproduce that schedule from the chosen environment or declare its calibration. The vendor core's 38,587.5 Hz clock and physical per-voice service phase remain separate from this emulator's bulk 38,588 Hz generator.

```sh
python3 tools/reference-timing/analyze-gus-timing-prefix.py
```
