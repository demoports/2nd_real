# GF1 digital voice core

`js/audio/GravisUltrasound.js` is a standalone register-driven synthesizer foundation. It is not connected to the existing replay. Its tests establish agreement with explicit vendor equations and the declared digital model, **not bit-exact agreement with physical GUS audio or DOSBox PCM**.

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

The nominal service clock is the rational `617400 / activeVoices`. `sampleRateNumerator` and `sampleRateDenominator` preserve it; no integer-Hz rounding occurs. `clockTicks` accumulates integer units of `1/617400` second, including active-voice count changes. The supported count is the SDK range 14–32. Register writes take effect **between native frames**. Per-voice service phase and asynchronous register latching require a future timing scheduler; this core does not approximate them using fitted note delays.

## Digital arithmetic

The [Gravis SDK](https://www.infania.net/misc1/GUS/docs/UltraSound%20Lowlevel%20ToolKit%20v2.22%20%2821%20December%201994%29.pdf), §§1.2, 2.6.2, 2.22 and 3.7, supplies the nominal clock, register widths, frequency bit rule, volume representation and ramp update intervals. A stopped oscillator retains its accumulator sample; stopping freezes position movement rather than muting the signal path. Explicit zero volume and hard-pan endpoints mute.

The [AMD InterWave guide](https://github.com/dosbox-staging/dosbox-staging/files/4768207/InterWave.IC.Am78C201.Programmers.Guide.v2.SDK.1996.pdf), GUS-compatible path, supplies the pan offsets and piecewise volume multiplier. Table 7-5 defines strict address crossing (`next > END` or `next < START`). Tables 7-5/7-6 hold the previous address/volume when a non-looping step crosses its boundary. Looping applies one wrap or reflection per service; equal-to-boundary positions are retained. The neighboring RAM byte is used for interpolation at a loop end, because END-to-START interpolation belongs to InterWave enhanced mode.

Each sample is interpolated as a signed eight-bit value with nine fractional bits. Each pan-adjusted volume coefficient is an exact integer with 24 fractional bits. Their products and the sum of all 32 voices fit within JavaScript's exact integer range. `renderFrameFixed()` exposes the left/right numerators with denominator `2**40`, normalized to a full-scale eight-bit sample. `renderFrames` divides by the same power of two and returns unclipped interleaved floating values. Values can exceed ±1 when voices sum. There is no automatic gain control, voice-count normalization, clipping, exponential volume approximation, or tick crossfade.

Rate 9, the only ramp-rate value observed in the demo, adds or subtracts nine volume units per native frame. For example, starting at 2303 with end 2544 holds 2537 after the first crossing, rather than inventing an exact-target clamp. Slower GF1 SDK banks use whole increments at periods 8, 64 or 512. The core resets that divider when its rate register is written; its initial phase is an explicit deterministic policy pending physical measurement. InterWave's enhanced fractional-ramp behavior is not substituted for the GF1 SDK rule.

## Limits before replay integration

The core deliberately retains exact equation products. Actual GF1 intermediate truncation, accumulator width, overflow/saturation, and stereo DAC scaling remain unmeasured. Consequently its normalized output is not a claim about a card's line-out voltage, physical 16-bit DAC codes, or DOSBox-X capture amplitude. Zero-volume/hard-pan endpoint behavior follows the SDK contract; its lowest-level digital encoding still needs measurement.

Also unresolved are the original GF1 versus InterWave implementation differences, interpolation behavior at increments above one, slower-ramp divider phase, reset/write latching within a service, stopped-voice IRQ retriggering, and analog reconstruction/DC response. An oversized looping ramp that would exceed the 12-bit range is rejected; the SDK warns about behavior near the rails, so the core does not invent a saturating clamp. A register write during a rendered frame cannot currently affect just the later voices in that frame. These limitations must be resolved or bounded before a complete waveform-accuracy claim.

Host sample-rate conversion belongs after this core and must preserve the native fractional clock. The original tracker should generate commands from released STMIK logic, including sample uploads, voice allocation, overlapping ramps and extra restarts. Do not feed prerecorded commands or PCM into production to manufacture equality. See [the hardware cross-check](../reference-audit/GUS-HARDWARE.md) for emulator disagreements and a physical-card test protocol.
