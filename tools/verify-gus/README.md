# GF1 digital voice core

`js/audio/GravisUltrasound.js` is the register-driven synthesizer used by normal,
non-looping `486dx33` browser playback. The [source plan/provider](VENDOR-PROVIDER.md),
[worker](WORKER.md) and prepared replay connect it to AudioWorklet. Other routes,
machine profiles and looping modes keep IBXM. Core tests establish agreement
with explicit vendor equations and the declared digital model, **not bit-exact
agreement with physical GUS audio or DOSBox PCM**.

```sh
python3 tools/verify-gus/generate-fixtures.py
node --test tools/verify-gus/gravis-ultrasound.test.mjs
```

The fixture generator independently evaluates integer equations in Python. It never imports the JavaScript core or reads recorded audio. `verification/fixtures/gf1-registers.json` binds the vendor-source hashes from the hardware cross-check and contains volume, all-pan-position, interpolation, pitch, address-boundary and ramp cases.

## Interface and clock

```js
import { GravisUltrasound } from './js/audio/GravisUltrasound.js';

const gus = new GravisUltrasound({ activeVoices: 16 });
gus.loadRAM(0, new Int8Array([0, 64, 0, -64, 0]));
gus.selectVoice(0);
gus.writeRegister(0x04, 0);             // End address, high word.
gus.writeRegister(0x05, 4 * 512);       // End address, low word; phase has 9 bits.
gus.writeRegister(0x01, 228);          // 228 and 229 have the same increment.
gus.writeRegister(0x09, 0xfff0);        // Current logarithmic volume.
gus.writeRegister8(0x0c, 2);           // Left-biased pan.
gus.writeRegister8(0x00, 8);           // Forward looping voice.
gus.writeRegister8(0x4c, 3);           // Out of reset, DAC enabled.
const stereo = gus.renderFrames(1000); // Interleaved Float64, at 38587.5 Hz.
```

`writeRegister(register, word, voice?)` accepts the 16-bit data-port word. Eight-bit registers use its **high byte**. `writeRegister8` shifts an explicitly eight-bit value. The optional voice argument avoids changing the selected voice. `readRegister` supports voice read aliases such as `0x80`, and acknowledges pending voice flags through `0x8f`. This is a voice engine, not a complete ISA interface: DMA, timers, MIDI, and analog mixer registers are not accepted.

RAM is 1 MiB of signed eight-bit sample bytes. Uploads are bounds checked. Sample reads wrap on the 20-bit RAM bus. Start/end addresses retain four fractional bits; current position retains nine. Sixteen-bit playback and PCM rollover are rejected explicitly because they are outside this demo's observed path and require additional verification.

The nominal service clock is the rational `617400 / activeVoices`. `sampleRateNumerator` and `sampleRateDenominator` preserve it; no integer-Hz rounding occurs. `clockTicks` accumulates integer units of `1/617400` second, including active-voice count changes. The supported count is the SDK range 14–32. Register writes take effect **between native frames**. The live provider declares cycle zero as its service epoch and applies writes at or before each whole-frame boundary before that service. It preserves phase through the route's 14/16-voice changes. Actual per-voice phase and asynchronous hardware latching remain unmeasured; no fitted note delay is used.

## Digital arithmetic

The [Gravis SDK](https://www.infania.net/misc1/GUS/docs/UltraSound%20Lowlevel%20ToolKit%20v2.22%20%2821%20December%201994%29.pdf), §§1.2, 2.6.2, 2.22 and 3.7, supplies the nominal clock, register widths, frequency bit rule, volume representation and ramp update intervals. A stopped oscillator retains its accumulator sample; stopping freezes position movement rather than muting the signal path. Explicit zero volume and hard-pan endpoints mute.

The [AMD InterWave guide](https://github.com/dosbox-staging/dosbox-staging/files/4768207/InterWave.IC.Am78C201.Programmers.Guide.v2.SDK.1996.pdf), GUS-compatible path, supplies the pan offsets and piecewise volume multiplier. Table 7-5 defines strict address crossing (`next > END` or `next < START`). Tables 7-5/7-6 hold the previous address/volume when a non-looping step crosses its boundary. Looping applies one wrap or reflection per service; equal-to-boundary positions are retained. The neighboring RAM byte is used for interpolation at a loop end, because END-to-START interpolation belongs to InterWave enhanced mode.

Each sample is interpolated as a signed eight-bit value with nine fractional bits. Each pan-adjusted volume coefficient is an exact integer with 24 fractional bits. Their products and the sum of all 32 voices fit within JavaScript's exact integer range. `renderFrameFixed()` exposes the left/right numerators with denominator `2**40`, normalized to a full-scale eight-bit sample. `renderFrames` divides by the same power of two and returns unclipped interleaved floating values. Values can exceed ±1 when voices sum. There is no automatic gain control, voice-count normalization, clipping, exponential volume approximation, or tick crossfade.

Rate 9, the only ramp-rate value observed in the demo, adds or subtracts nine volume units per native frame. For example, starting at 2303 with end 2544 holds 2537 after the first crossing, rather than inventing an exact-target clamp. Slower GF1 SDK banks use whole increments at periods 8, 64 or 512. The core resets that divider when its rate register is written; its initial phase is an explicit deterministic policy pending physical measurement. InterWave's enhanced fractional-ramp behavior is not substituted for the GF1 SDK rule.

## Physical accuracy limits

The core deliberately retains exact equation products. Actual GF1 intermediate truncation, accumulator width, overflow/saturation, and stereo DAC scaling remain unmeasured. Consequently its normalized output is not a claim about a card's line-out voltage, physical 16-bit DAC codes, or DOSBox-X capture amplitude. Zero-volume/hard-pan endpoint behavior follows the SDK contract; its lowest-level digital encoding still needs measurement.

Also unresolved are the original GF1 versus InterWave implementation differences, interpolation behavior at increments above one, slower-ramp divider phase, reset/write latching within a service, stopped-voice IRQ retriggering, and analog reconstruction/DC response. An oversized looping ramp that would exceed the 12-bit range is rejected; the SDK warns about behavior near the rails, so the core does not invent a saturating clamp. A register write during a rendered frame cannot currently affect just the later voices in that frame. These limitations must be resolved or bounded before a complete waveform-accuracy claim.

The live source program generates sample uploads, voice allocation, overlapping ramps and extra restarts from released STMIK logic. Its provider preserves native timestamps, reconstructs canonical 44.1 kHz output, and passes that output through the existing device-rate adapter. No captured commands or PCM feed production synthesis. See [the hardware cross-check](../reference-audit/GUS-HARDWARE.md) for emulator disagreements and a physical-card test protocol.

## Standalone rational output adapter

`js/audio/Gf1SampleRateAdapter.js` supplies a separate linear stereo adapter. It is not integrated into playback. It accepts a fixed `617400/16` Hz source and an integer output rate from 8,000 through 384,000 Hz. The reduced source-coordinate steps are exactly `7/8` at 44,100 Hz and `1029/1280` at 48,000 Hz. Integer quotient/remainder phase persists across arbitrary render blocks. No gain, clipping, DC correction, anti-alias filter or music-derived delay is applied; see [the resampling audit](RESAMPLING.md) for the limits of this host conversion policy.

```js
import { Gf1SampleRateAdapter } from './js/audio/Gf1SampleRateAdapter.js';

const source = {
  get sampleRateNumerator() { return gus.sampleRateNumerator; },
  get sampleRateDenominator() { return gus.sampleRateDenominator; },
  readFrame() {
    // Apply scheduled register commands here, before this native frame.
    const { left, right, denominator } = gus.renderFrameFixed();
    return { left: left / denominator, right: right / denominator };
  },
};
const adapter = new Gf1SampleRateAdapter(source, 48000);
const stereo = adapter.renderFrames(128); // Interleaved Float64Array.
```

The provider's rate metadata must describe its actual live clock. A change before or during a pull throws rather than inventing a rate-change/latch policy. A provider may instead implement `next()` with ordinary iterator results whose values are `{ left, right }`; attach the same rate metadata to a generator. Samples must be finite normalized floating values and may exceed ±1. Cached frames are copied, so a provider may reuse its frame object.

Output frame zero equals source frame zero. Every nonempty render obtains the native pair bracketing its output coordinates, including one frame of look-ahead even at an integer coordinate. Zero-length renders do not pull input. The provider must advance its command scheduler while producing those native frames, not according to the number of host output frames already delivered. The source clock can therefore be ahead of the presented output. The adapter does not resolve asynchronous, within-service hardware register latching.

`readFrame()` returns `null` at permanent end of input; an iterator returns `done: true`. End behavior is zero extension: interpolate the final real frame toward zero over the following native interval, then render silence. No further provider calls occur after end is reported. `inputEnded` means the end has been read, while `ended` means the next output coordinate is beyond that final interval. Rendering after end still returns the requested number of zero frames and advances the output clock. A live GF1 provider should continue producing its stopped/held or silent frames; it should not report EOF merely because the tracker has stopped issuing notes.

`renderFrames(count, output?, offset=0)` accepts Float64Array or Float32Array output; `offset` is measured in stereo frames. Float32 conversion occurs only when that destination type is requested. Surrounding buffer samples remain untouched. No output-rate mutator is provided.

`getState()` returns a detached, JSON-compatible checkpoint of output position, rational phase, cached pair, native input count and end state. Save **the provider, GF1 and command scheduler at the same instant**, after any look-ahead pulls. Before `restoreState(checkpoint)`, restore those provider states to that checkpoint. Adapter restoration neither rewinds nor verifies an arbitrary generator. Seeking requires such a combined checkpoint plus deterministic preroll; restoring adapter phase alone is insufficient. Invalid checkpoint structure/phase/cache is rejected before changing adapter state. Provider errors can leave a partially rendered block or consumed input: restore a previously valid combined checkpoint, or recreate both objects before retrying.

```sh
node --test tools/verify-gus/rational-adapter.test.mjs
```

The tests independently evaluate direct-coordinate constant, ramp and impulse equations; establish both rational phase periods; compare arbitrary block partitions bit for bit; exercise callback/generator input, EOF and explicit Float32 conversion; restore checkpoints with provider state and preroll; and reject rate changes and inconsistent state. They do not compare captured music or establish physical-card reconstruction response.

## Source command generation

The [production sequencer boundary](SEQUENCER.md) generates all 7,027,056 checked logical driver-input fields from the music modules and source handlers. The [register driver](DRIVER.md) reproduces 924,193 active-tick writes and 97 shutdown writes. The separate [initialization routines](INITIALIZATION.md) reproduce another 859 writes, covering all 925,149 observed voice/reset writes in the normal route. [Sample preparation](SAMPLES.md) reconstructs all 853,602 known upload bytes and declares the twelve unknown heap bytes explicitly.

The [complete source timing factory](../../js/audio/SecondRealityTimedGusProgram.js)
generates all 925,149 writes with exact CPU-cycle agreement against the pinned
execution trace. Dispatcher-entry anchors and CPU slice placement remain
explicit execution-environment calibration. The program supplies three module
upload groups; the provider applies them after the preceding clear's final data
OUT only after verifying all 32 voices are stopped with zero gains.

The live [vendor audit](../../verification/native-gus-vendor-provider.json)
covers all 43,488,678 public stereo frames and finds no unknown audible RAM reads.
With the unchanged application gain `0.5503638706`, peak output is `0.9806108493`
and no sample exceeds unity. This is a measurement, not a fitted gain change.
The separate [DOSBox-X waveform diagnostic](WAVEFORM.md) reproduces all
43,703,011 captured stereo PCM frames exactly. It implements the emulator's
different arithmetic/mixer stages and does not replace the vendor browser core.

Run the current audio regressions with:

```sh
node --test tools/verify-tracker-channels/*.test.mjs tools/verify-gus/*.test.mjs
```

The [browser transport report](../../verification/native-gus-browser-transport.json)
checks worker preparation, live AudioWorklet playback and transport at a 48 kHz
device rate. Physical latch phase, analog output and audio/display latency are
outside those tests; see [instruction scheduling](SCHEDULING.md) and
[output reconstruction](RESAMPLING.md).
