# Global mixer scheduling audit

The [full global report](../../verification/native-stmik-gus-global-mixer.json) reproduces every callback and register-boundary mixer state in the 991-second normal-route trace from source initialization. Callback state is never copied into the model. The inputs remain register values and absolute commit cycles from the independently validated trace; generating those inputs from production commands and the execution environment is a separate step.

Pass one retains only register tuples. A separate generator then runs the 1 ms mixer clock, initialization, register-triggered `FillUp`, rate/reset operations and buffer consumption. Pass two compares its output with the original observations. The generator cannot see callback sizes, timestamps, pre-state or post-state. Source CPU globals start with `CPU_CycleLeft=3000`, `CPU_Cycles=0`; configuring `CPU_CycleMax=12019` gives the initial PIC coordinate `(12019−3000)/12019` ms. The constructor's disabled-channel `FillUp` renders 33 output frames without generating native samples, then reset selects 44,100 Hz and the GUS channel is enabled.

All 925,149 handler-exit states and all 1,069,818 callback entry/exit pairs match exactly. The model generates and consumes 38,262,430 native frames and produces 43,703,055 global output frames. No callback phase, counter or buffer index is reseeded from the trace. These counts cover the complete route and final reset, bound to the [full observer coverage report](../../verification/native-stmik-gus-timing-full.json).

## Timer ordering and its remaining time uncertainty

Ordering a register by its completed timestamp alone is insufficient: 643 writes finish across a nominal millisecond boundary. The CPU cannot service the timer inside the `OUT` instruction. The source opcode identifies the byte/word ISA delay (9/5 cycles), so the correct tick is independently derived as:

```text
PIC tick at OUT = floor((absolute commit cycle − I/O delay − 1 dispatch cycle) / 12019)
```

This matches every observed register `PIC_Ticks` value. Those observed ticks are assertions only in the default `instruction-start` mode. Diagnostic `nominal` and `pic-ticks` modes retain the earlier alternatives explicitly; only the latter uses observed tick context.

The model predicts 986,409 timer-triggered and 83,409 register-triggered native callbacks. Every register-triggered callback has the input register's exact timestamp. The timer callbacks occur 0–13 CPU cycles after their nominal millisecond boundary in the trace. Their state/frontier is exact, but these absolute timer dispatch times are **not** independently generated. The residuals remain in the report and are not fitted into a delay. They describe this normal-core execution environment, not physical 486 or GF1 timing.

## Exact WAV capture gate

The [capture-gate report](../../verification/native-stmik-gus-capture-gate.json) checks all 1,209,657 `audio_block` records against source bookkeeping and the complete WAV length. `CAPTURE_AddWave` opens the file lazily with `length=used=0`; its observer records `length/4+used` before copying the current stereo block. `MIXER_MixData` increments the global sample counter after the capture call.

The first WAV block begins at global mixer frame 44 and WAV frame 0. Every subsequent block retains that exact difference and is contiguous. The WAV contains precisely global frames `[44, 43703055)`, or 43,703,011 stereo frames. The crop is derived from capture counters, not waveform alignment, and does not become a playback offset. The exact capture-flag toggle instruction is not observed; its sample boundary is unambiguous.

The configured time limit throws at PIC tick 991000 before that tick's mixer handler. Tick 990999 is the last completed mixer update. Capture teardown writes the remaining buffered stereo frames without padding. No additional output frames are missing at the end.

## Offline waveform integration

The native generator, host interpolation/mixer, and capture gate are separate stages. An offline adapter must preserve these source operations:

- Native batch generation and `AddSamples_s32`, with the rate active at that point.
- Partial output consumption and `EndFrame(samples)` at millisecond boundaries. `consumeOutput(count)` alone cannot represent dropped buffered output.
- Register mutation after the existing `FillUp` for ordinary voice/count writes, no `FillUp` for registers 2–5 and 7–8, and the original reset-4C mutations **before** its conditional `FillUp`.
- The final capture crop after producing the global output stream.

At startup, the first native batch produces 44 interpolated outputs, but only 11 are consumed after the earlier 33 disabled-channel outputs. `EndFrame(44)` discards the remaining buffered outputs. This buffer behavior and the separate 44-frame WAV gate must not be replaced with a guessed phase offset.

No production clock, renderer, audio replay or PCM stream was changed by this audit. The model addresses DOSBox's rounded native rates and mixer control flow. Vendor-rational GF1 service, hardware timing, and the actual waveform arithmetic remain separate validation targets.

```sh
python3 tools/verify-gus/global-mixer.test.py
python3 tools/verify-gus/analyze-global-mixer.py \
  --capture .verification/reference/gus-timing-full \
  --out verification/native-stmik-gus-global-mixer.json
python3 tools/verify-gus/audit-mixer-capture-gate.py
```
