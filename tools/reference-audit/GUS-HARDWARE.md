# GUS hardware cross-check

The captured DOSBox-X WAV is reproducible, but its mixer is not a hardware oracle. This audit identifies digital rules supported by vendor documentation, source-player behavior, and emulator disagreements. It does not claim a physical-card measurement or a second complete emulator run. Existing waveform and frame reports remain unchanged.

Run from the repository root:

```sh
python3 tools/reference-audit/gus-hardware-crosscheck.py
python3 tools/reference-audit/gus-hardware-crosscheck.py --offline
```

The first command caches eleven pinned sources under `.verification/gus-hardware-sources`; the second requires that cache. Both verify every source hash and regenerate `verification/gus-hardware-crosscheck.json`. `--cache`, `--root`, and `--output` allow other locations. No external Python packages are required. The numerical probes evaluate the source formulas; they are not captured emulator audio.

## Vendor basis

The [Gravis SDK 2.22](https://www.infania.net/misc1/GUS/docs/UltraSound%20Lowlevel%20ToolKit%20v2.22%20%2821%20December%201994%29.pdf) establishes the following: frequency bit 0 is unused (§2.6.2.2); the nominal rate follows the active-voice count (§1.2); volume uses exponent/mantissa fields; ramps have programmable steps and update divisors (§2.22); a nonzero-volume voice contributes its accumulator sample (§3.7). Its exact 14-voice/44100 Hz premise implies `617400 / voices`, hence **38587.5 Hz** for this demo's 16 voices. The SDK's integer lookup value 38587 is a software divisor, not proof that the physical clock is integer-valued. These are nominal rates, not a measurement of crystal tolerance.

The [AMD InterWave programmer's guide](https://github.com/dosbox-staging/dosbox-staging/files/4768207/InterWave.IC.Am78C201.Programmers.Guide.v2.SDK.1996.pdf) explicitly describes GUS-compatible PAN operation (chapter 3, §7-5). Table 7-7 supplies pan offsets. Equations 7-2/7-3 subtract each offset once; equation 7-7 gives the implemented multiplier:

```text
Vleft = V - panOffset[p]
Vright = V - panOffset[15-p]
gain(V) = (256 + (V & 255)) / 2**(24 - (V >> 8))
```

Negative volume sums mute. This is a piecewise approximation, not an exponential lookup. Relevant pages were visually inspected: PDF page 113 (printed 7-15), pages 117–118 (7-19–7-20). InterWave compatibility is strong supporting evidence for GF1 behavior; exact original-GF1 multiplier truncation still needs measurement. The equation probes do not establish the zero-volume or hard-pan mute special cases. Do not substitute enhanced-mode 10-bit frequency precision or 32-voice/44100 Hz operation.

## Disagreements that matter

All source links and line anchors are pinned and hashed in the JSON report.

| Rule | DOSBox-X | DOSBox Staging | 86Box |
| --- | --- | --- | --- |
| Frequency increment | `register >> 1` | `ceil(register / 2)` | `register >> 1` |
| 16-voice source rate | 38588 Hz | 38587 Hz | 38587 Hz |
| Pan law | Twice the documented offset | Sine/cosine position law | Linear amplitude |
| Volume curve | Exponential integer table | Exponential float table | Exponential table |
| Stopped voice | Renders held sample | Suppresses when wave and volume share a stop bit | Suppresses whenever wave stopped |

The frequency-bit discrepancy is directly testable. Register 228 and 229 should produce the same pitch. Staging's pinned implementation instead changes 8591.637 Hz to 8667.002 Hz. DOSBox-X gets the bit rule right; its rounded source clock adds about 12.958 ppm. [Staging source](https://github.com/dosbox-staging/dosbox-staging/blob/f8b5258a3b1448a530751648c9330fdd4cc4a504/src/hardware/audio/gus.cpp#L287), [86Box source](https://github.com/86Box/86Box/blob/aeb310adf072cb5f960673d65d65448582b565c2/src/sound/snd_gus.c#L2664).

DOSBox-X uses `RAMP_FRACT=10` but scales its pan offsets by 2048. The effective attenuation is doubled. Its table also contains 72 at position 5 where the vendor table has 75. These are independent of the demo's note logic. At volume 4095 and the observed pan 2, relative left/right gains are:

| Model | Left | Right |
| --- | ---: | ---: |
| Vendor implemented multiplier/table | 0.949119 | 0.386497 |
| DOSBox-X | 0.868652 | 0.133545 |
| Staging | 0.974928 | 0.222521 |
| 86Box | 0.866667 | 0.133333 |

These normalize each model to its own unpanned gain; they are not fitted recording levels. The report also evaluates observed volumes and pan 13. [DOSBox-X source](https://github.com/joncampbell123/dosbox-x/blob/9a9f97e98453ffc8fa5f270ad6a30b57c6f0a4fc/src/hardware/gus.cpp#L2274).

The 86Box 8-bit interpolation branch weights adjacent values by `511-fraction` and `fraction`, then divides by 512 at 8-bit scale. Equal samples `[64,64]` become 63; the other two implementations preserve 64. This makes 86Box unsuitable as an unquestioned waveform reference too. [86Box source](https://github.com/86Box/86Box/blob/aeb310adf072cb5f960673d65d65448582b565c2/src/sound/snd_gus.c#L2577).

All observed STMIK ramp-rate writes are 9: nine logarithmic volume units per voice service. The first observed 27-service ramp lasts 0.699708 ms at the nominal clock. This supports real hardware ramps, not IBXM's tick crossfade. Exact slower-ramp-bank stepping is outside this trace's coverage.

DOSBox-X's held-sample behavior agrees with the SDK volume description and its author's reported real-card experiment. The [DOSLIB test](https://github.com/joncampbell123/doslib/blob/1e0237ea41642b31fb3a04e0b66850d2c450d86c/hw/ultrasnd/test.c#L645) can move the accumulator while leaving a stopped voice stopped. We have not rerun that experiment on a physical card. A voice-control start is consequently not a sufficient definition of audible onset.

## Original player versus chip

The **127 additional starts** in the frozen normal-route audit come from released STMIK instructions, not spontaneous emulator behavior. Its first-allocation branch skips the cached-position store; a later update sees the sentinel and reallocates. Source and release binding is recorded in `verification/native-stmik-channel-source.json`; per-start evidence is in `verification/gus-waveform-observations.json`. The count is relative to the prior IBXM export and this route. A hardware model should reproduce the original command sequence, including overlapping ramped voices, rather than insert 127 special-case events.

## Verification before claiming hardware waveform accuracy

Use a separate register-driven synthesizer with the documented nominal clock, 9-bit position fraction, exponent/mantissa multiplier, pan offsets and ramps. Keep emulator-output compatibility separate. Keep card reconstruction filters and host rate conversion separate from the chip's digital output. The DOSBox-X capture's integer resampler and DC correction are not GF1 requirements; Staging's fitted 8 kHz output filter is not a digital register rule either.

For a physical GUS Classic/MAX, record model/revision, oscillator and capture-clock calibration, output-mixer settings, and channel gain. Run isolated tests before comparing music:

1. Compare frequency registers 228/229/230 at 14 and 16 voices. Measure rate and read accumulator progress; this distinguishes odd-bit handling from rounded clocks.
2. Play one low-level periodic sample at all 16 pans and several volumes. Compare left/right ratios and the volume curve, keeping ample headroom. This distinguishes the four models without fitting the demo.
3. Alternate a stopped voice's accumulator between positive and negative samples with nonzero volume. Check emitted steps and repeat with volume zero. AC-coupled outputs cannot establish held DC from a steady flat recording alone.
4. Use rate 9 ramps with readback and an isolated tone. Separately test the slower ramp banks, exact loop-end equality, fractional start positions, and increments above one.
5. Replay the original register commands after those rules pass. Align once using an explicit test marker and measured clocks. Do not adjust each note's phase, pan, gain, or time to minimize a waveform error.

Analog output cannot be expected to equal an emulator's 16-bit PCM byte for byte. Report digital-model checks separately from analog noise, channel response, clipping and clock tolerance. No physical-card result is available in this audit.
