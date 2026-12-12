# Offline DOSBox-X GF1 arithmetic diagnostic

`DosboxXGf1.mjs` models the pinned emulator's native GUS output stage, solely to isolate differences against its capture pipeline. It is **not a hardware oracle, a physical PCM claim, or a production synthesizer replacement**. The production vendor core in `js/audio/GravisUltrasound.js` is unchanged. The diagnostic imports no recorded PCM, captured voice state, register log, or lookup fitted to a recording.

The target is DOSBox-X upstream `9a9f97e98453ffc8fa5f270ad6a30b57c6f0a4fc`, classic GUS, 1 MiB RAM, eight-bit samples, native rendering, default panning, 0 dB master gain and disabled autoamp. Its `gus panning table=default` selects `gus_fixed_table=true`, the source's “accurate (fixed)” table. The model also implements that classic register's active-count mapping for 3–32 voices, including the normal route's 14/16 transitions. Sixteen-bit sample mode, ICS routing, fixed-rate rendering, alternate pan/autoamp settings, ISA/DMA transfer timing and IRQ delivery are outside this model; unsupported register writes and sample mode fail explicitly.

## Interface and timing boundary

```js
import { DosboxXGf1 } from './DosboxXGf1.mjs';

const core = new DosboxXGf1();
core.writeRegister(0x4c, 0);                 // Explicit emulator startup reset.
core.upload(sourceGeneratedSampleBytes, 0); // Caller supplies released-source uploads.
core.selectVoice(2);
core.writeRegister8(0x4c, 1);              // Release reset; DAC remains off.
core.writeRegister8(0x4c, 7);              // Enable output and voice IRQ status.
core.writeRegister8(0x0e, 15);             // 16 voices, 38,588 native frames/second.
core.writeRegister(1, 229, 2);             // Raw 16-bit register word, explicit voice.
const frame = new Int32Array(2);
core.readFrame(frame);                     // Signed16 values stored in this array.
```

`writeRegister(register, word, voice = selectedVoice)` uses the high byte for eight-bit GF1 registers. Its optional voice identifies a target without changing the selected-voice latch, as in the vendor core's interface. A caller processing actual select-port writes must call `selectVoice`. `upload(bytes, address)` copies a byte array; it does not schedule a DMA transfer or clear other RAM. `readFrame(output, offset=0)` emits one native stereo frame and returns `true`; this oscillator has no autonomous EOF. `sampleRate` and the numerator/denominator getters report the current integer emulator service rate. `getVoiceState` and `getState` return detached diagnostic output; there is no restore-from-captured-state API.

The constructor represents zeroed RAM/globals plus constructed voices, before the explicit startup reset. Startup mixer installation at `gusrate=48000` belongs to the surrounding scheduler; the core starts with reset's 14-voice rate of 44,100. No frame should be emitted by an integrator before its declared startup callback. Writes take effect immediately at the supplied boundary. The caller must reproduce each original `FillUp` ordering: most audible writes flush first, start/end address writes do not, and master reset mutates voice/count/reset fields before its existing flush. Do not automatically advance the core to every write timestamp.

This core stops at `GUS_CallBack`'s clipped native sample. Global mixer interpolation, mixer phase and callback frontiers, DC correction, capture gain and the WAV capture gate remain separate. `readFrame` calls can be grouped only across intervals with no intervening register/RAM mutation; the source's voice-major callback and this frame-major loop then have the same independent per-voice arithmetic. IRQ flags are retained as state, but external IRQ delivery/acknowledgement is not emulated.

## Deliberate emulator arithmetic

| Operation | Pinned behavior retained by this diagnostic |
| --- | --- |
| Native service rate | Reset truncates `1000000/(1.619695497×14)` to 44,100; active-count writes round that formula, giving 38,588 for 16. |
| Oscillator step | `frequency >> 1`, including loss of an odd low bit. The Q9 address is advanced once per native frame. |
| Interpolation | Signed8 RAM bytes shifted left 8, then `first + (((next-first)×fraction)>>9)`, including arithmetic rounding for negative differences. Neighbor reads wrap through the 1 MiB voice RAM mask. |
| Held sample | A stopped voice still contributes its addressed sample while DAC output is enabled; stopped controls only suppress address/ramp motion. |
| Wave boundaries | Strict crossing; reverse wraps/masks before comparison, forward compares before mask. One-shot crossings set the endpoint. Loop/reflect/rollover preserve the source's single boundary operation and unsigned arithmetic. |
| Ramps | Q10 volume advances every native frame by `(rate&63) << (10-3×(rate>>6))`; this is a fractional step rather than a delayed integer divider. Equality reaches the boundary. Loop, reflection, clamping and endpoint behavior follow source. |
| Gain | The 4,096-entry integer exponential table starts at 8,192 and repeatedly divides by 1.002709201. It is not the vendor equation. |
| Pan | Source `pantablePDF×2048` subtracts doubled attenuation from Q10 volume; source entry 5 is 72. The vendor-derived core retains its separately established table. |
| Mix and conversion | Per-voice integer products accumulate with signed32 wrap, then arithmetic shift right 14 at AutoAmp 512, then clip each side to signed16. An unrestricted JavaScript sum is incorrect for multivoice overflow. |
| Reset | Clears volume, stops controls, sets pan 7 and clears IRQ flags for all 32 voices; it retains sample RAM, addresses, frequency and ramp limits/rate. It restores 14 voices and clears DAC/IRQ enable on entry/release as source specifies. |

Signed overflow and negative left shifts in this C++ source are not portable language-level hardware specifications. The diagnostic explicitly models the pinned two's-complement target behavior. The probe compiles both a normal optimized build and an explicit `-fwrapv` build and requires their outputs to agree for every vector, including accumulator overflow. Neither result establishes a physical GF1 accumulator width or DAC conversion rule.

## Independent compiled-source fixtures

`build-dosbox-x-gf1-probe.py` requires the exact upstream source SHA-256 `afa8d63a8f2a7f6da04dd0937b902086bf944871d701baf9c8982b804199420e`. It extracts **unchanged** `GFGus`, `GUSChannel`, `GUSReset`, `ExecuteGlobRegister`, `MakeTables` and `GUS_CallBack` code. External logging, DMA/IRQ delivery, scheduling and mixer sink calls are stubbed; all native arithmetic and register/reset mutations execute as C++. The extracted code retains its GPL-2.0-or-later license. The local observer source used for this task is `/tmp/second-reality-verification/dosbox-x-gus-timing/src/hardware/gus.cpp`, SHA-256 `c16057a799763474d882e428642bb9f2a25b7bf783c6a17fadc4027a7c740c9f`; fixtures use its pinned uninstrumented upstream arithmetic, not observer output.

`dosbox-x-gf1-vectors.mjs` supplies synthetic arithmetic commands/RAM plus all 859 initialization writes generated from released STMIK code. The compiled C++ runs alone to produce the expected results; it never imports the JavaScript diagnostic. The fixture deduplicates identical voice records to stay small. It binds the source, generated probe and input-vector hashes, compiler identity and successful default-versus-wrap build comparison.

Reproduce from the local emulator checkout:

```sh
git -C /tmp/second-reality-verification/dosbox-x-gus-timing show \
  9a9f97e98453ffc8fa5f270ad6a30b57c6f0a4fc:src/hardware/gus.cpp \
  > /tmp/second-reality-verification/gus-upstream-pinned.cpp
python3 tools/verify-gus/generate-dosbox-x-gf1-fixtures.py \
  --source /tmp/second-reality-verification/gus-upstream-pinned.cpp
node --test tools/verify-gus/dosbox-x-gf1.test.mjs
```

The 46 tests include 42 compiled-source scenarios, all 65,536 pan/volume combinations, signed32 positive/negative multivoice overflow, clipping, negative interpolation, odd frequencies, partial address writes, retained reset fields, 14/16/32 voice counts, all ramp-rate banks, forced IRQ flags, held samples, equality/crossing/oversized-loop cases and input rejection. These establish the tested arithmetic's equivalence to the pinned code. They do **not** yet establish full-song WAV equality: source command scheduling, upload timing, global mixer phase/filter history and capture gating still need end-to-end comparison.
