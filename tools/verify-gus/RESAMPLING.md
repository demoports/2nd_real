# Audio mixing and sample-rate conversion audit

The existing browser audio and the reference WAV pass through different synthesizers **and** different output stages. Matching tracker commands does not make their PCM equal. The new GF1 core should retain its documented fractional clock and expose native frames before any host filtering, gain or clipping. DOSBox-X capture compatibility is a separate, explicitly named target; it does not establish physical-card PCM accuracy.

This audit changes no production behavior. Source locations below describe the audio DSP inspected at repository base `95bd9115f535fdf54db55891b0c9ba37d3b9b340`; concurrent tracker-state corrections do not alter the listed resampling stages. The [hardware audit](../reference-audit/GUS-HARDWARE.md) and [GF1 core contract](README.md) distinguish vendor rules from emulator choices and unresolved physical behavior.

## Existing production path

| Stage | Actual operation | Source location |
| --- | --- | --- |
| Tracker and oscillator | Logical channels use floating sample position, linear sample interpolation and floating amplitude/panning. Native normal playback uses observed tick lengths with pitch scale 1. | `js/audio/IBXM.js`, `resample` around lines 529–565 and `calculateAmplitude` around 1009–1023; `SecondRealityReplay.js`, `createSegmentReplay` around 56–60 |
| Oversampled mix | At canonical 44,100 Hz, every channel renders at **88,200 Hz** into a Float32 sum. It renders an additional 65 canonical frames of look-ahead but advances channel position only by the current tick length. | `IBXM.js`, `mixAudio`, 247–266 |
| Decimation | Per stereo side, `y[n] = x[2n]/4 + x[2n+1]/2 + x[2n+2]/4`. This is a three-tap filter followed by 2:1 decimation. | `IBXM.js`, `downsample`, 293–303 |
| Tick transition | The first 22 output frames of each tick crossfade against the previous tick's look-ahead, with new-state weight `a[j] = j × 2048/44100` while `a < 1`. A 64-frame future tail is retained. This approximately 0.499 ms transition is not a per-voice GF1 volume ramp. | `IBXM.js`, `volumeRamp`, 284–291 |
| Device-rate conversion | Canonical Float32 PCM is linearly interpolated at an integer rational phase. Normal native-clock playback uses source step `44100/Fout`, without the older pacing ratio. At 44,100 Hz and phase zero this stage is an identity; at 48,000 Hz its step is `147/160`. | `js/audio/SecondRealityOutput.js`, 27–45 and 163–188 |
| Browser gain | The worklet connects through a GainNode to the destination. When the output gate is open, gain is `0.2751819353 × 2 = 0.5503638706`. | `js/audio/SecondRealityMusic.js`, 26–29, 178–182, 430–435 |

`SecondRealityMusic.js:127` constructs the AudioContext without requesting a sample rate. Device-rate conversion therefore occurs at the rate actually supplied by the browser. The output adapter caches one canonical look-ahead sample; it does not insert a fitted time offset. It also supplies no additional anti-alias filter for substantial downsampling.

The browser gain constant predates this verification work (initial repository commit `2c374f7`). No source-derived hardware calibration for it was found. It remains unchanged until a replacement gain policy is derived and tested. It scales audible browser output, **not the canonical tracker PCM exported for comparison**: `tools/verify-tracker-channels/export-ibxm.mjs` constructs IBXMReplay directly and checks its full PCM against an uninstrumented control. It never constructs SecondRealityMusic or a GainNode. Likewise, `tools/reference-timing/audit-native-tracker.mjs` compares sequencer states directly. The earlier `tools/reference-audit/render-audio.mjs` alignment helper constructs SecondRealityOutput at 11,025 Hz and averages left/right into mono; it also bypasses the browser gain and is not a full-quality stereo reference export.

Other differences occur before these output stages: IBXM's floating sample phase and linear pan/amplitude do not implement GF1 register quantization, logarithmic pan/volume, rotating physical voices, held accumulator samples, or overlapping hardware ramps. Its prepared loop-end interpolation sample wraps to loop start (`IBXM.js`, `setSampleData`); GF1 reads its RAM neighbor. The released command-generator work owns actual uploads and padding. Logical tracker fixes must therefore be verified separately from replacement of the synthesizer.

## What the DOSBox-X reference WAV contains

The reference configuration has `nosound=true`, mixer rate 44,100 Hz, GUS enabled and 1 MiB sample RAM. Defaults at the pinned revision select native GUS rendering, default panning, master GUS volume 0 dB, no adaptive amplification, and **DC bias correction enabled**. The configured default `gusrate=48000` does not determine the actual voice service rate when `gus fixed render rate=false`. The observed active count is 16, and DOSBox-X chooses **38,588 Hz**, rounded from its clock formula. Vendor nominal timing is `617400/16 = 38587.5 Hz`.

The following line numbers refer to the pinned, uninstrumented DOSBox-X sources, not the locally extended observer build.

1. **Native voice arithmetic and sum.** `gus.cpp:181–205` loads signed eight-bit samples shifted left eight and interpolates with an arithmetic right shift by nine. Each voice multiplies that integer sample by its integer gain and adds to a stereo integer sum. `GUS_CallBack`, 2169–2245, shifts the sum right 14 at the configured unity setting and clips each side to signed 16-bit **before** passing it to `AddSamples_s32`. The maximum table coefficient is 8192, so this stage's maximum single-voice coefficient is `8192/16384 = 1/2` before pan. This is the emulator's scaling choice, not proof of physical DAC scaling; the adjacent source comment explicitly leaves real DAC headroom unresolved. Its pan and volume equations also differ from the vendor-derived core, as documented in the hardware audit.

2. **Native-to-mixer interpolation.** `mixer.cpp:298–313` stores the integer rate ratio `38588/44100`. With default slew and low-pass settings, `runSampleInterpolation`, 535–564, computes `last + trunc_toward_zero((current-last) × phase / 44100)`, advances phase by 38588, and loads another native sample when phase crosses the denominator. Channel volume converts the result to Q13 with multiplier 8192. `AddSamples`, 566–615, initially loads a pair of source samples and retains phase/current/last across calls. This is neither IBXM's 88.2 kHz interpolation-plus-FIR path nor the exact native ratio `7/8`.

3. **Mixer DC correction.** `mixer.cpp:701–717` processes the Q13 stereo sum before capture. For each side, let `W[n]` be the work sample and `D[n]` its stored DC adjustment. It computes:

   ```text
   U[n]   = W[n] + D[n]
   K[n]   = 1, if -30000×8192 < U[n] < 30000×8192; otherwise 64
   D[n+1] = D[n] - ((U[n] × 380 × K[n]) >> 24)
   ```

   Output is `U[n]`, using the old adjustment. Here `380 = floor(2^24/44100)` (`mixer.cpp:1246`). The threshold changes its response, so this is not simply a fixed linear high-pass filter. Its history can change later samples even when the instantaneous voice state agrees. The reference channel has no separately enabled low-pass filter (`MIXER_AddChannel` initialization, 137–166).

4. **Capture conversion.** `mixer.cpp:720–734` applies `recordvol`, initially 1, shifts Q13 back to integer PCM, clips again to signed 16-bit and passes samples to `CAPTURE_AddWave`. SDL playback's `mastervol` is a different path (`MIXER_CallBack`, around 811); it is not the capture gain. `nosound=true` suppresses device output, not emulation or WAV capture. No browser GainNode or physical analog output stage exists in this WAV.

These are distinct nonlinear and quantized operations. A single gain multiplier, pitch multiplier or constant delay cannot undo them.

## Command time is separate from resampling phase

DOSBox-X's GUS writes call `FillUp` for frequency, volume, pan/control and current-address mutations, but not uniformly for every start/end-address write. `mixer.cpp:741–758` converts `PIC_TickIndex()` into the current millisecond's output-frame position; the timer finishes blocks of 44 or 45 output samples (`MIXER_Mix`, 775–798). The GUS callback can produce ahead to supply interpolation pairs. Consequently an instruction timestamp, a pre-write observer snapshot, the first affected native frame and the emitted capture block timestamp are different quantities.

The current GUS observer records incoming writes and pre-state **before** FillUp. Its wave address is not necessarily the address after rendering up to that command's PIC time. In particular, a volume ramp can expose a stopped oscillator's held sample before an oscillator-control start write. First nonzero PCM must not be used to invent a note delay. Preserve command order/timestamps, native phase and output phase independently; derive any adapter look-ahead/latency from its algorithm. A physical within-service register latch phase is still unresolved by the new frame-boundary core.

The same-binary observer-on/off capture is fully identical: [69,091 graphics frames and 43,703,011 stereo PCM frames](../../verification/music-channel-trace-equivalence.json). The [older-build comparison](../../verification/music-channel-previous-build-comparison.json) is retained separately because changing the executable build affected a bounded audio passage. That distinction prevents treating every DOSBox build as one immutable PCM oracle.

## Defensible integration target

Use this explicit pipeline:

```text
released STMIK logic and sample uploads
    → timestamped register commands / declared write-latch policy
    → vendor-derived GF1 core, native Q40 frames at 617400/N Hz
    → one declared host-rate adapter
    → explicit output/headroom gain policy
    → browser/device
```

Keep native Q40 frames available before host filtering, rounding or clipping. For 16 active voices, native source coordinates advance by **7/8 per 44,100 Hz output frame**, or **1029/1280 per 48,000 Hz output frame**. These follow exactly from the nominal clock; they are not waveform fits. With active-count changes, use the core's integer `clockTicks` in units of `1/617400` second and piecewise service intervals. Retain phase across blocks and seeks.

A rational linear adapter is a useful deterministic first target, with a declared endpoint, initial-phase and look-ahead policy. It is not a measured model of the physical card's reconstruction filter. A later band-limited adapter can provide deliberate host anti-aliasing/anti-imaging, especially when downsampling, while remaining explicitly a host policy. Test DC preservation, impulses, constant/ramp signals, rational phase return, block partition invariance and seek restoration against independent equations. Quantify any filter delay from its kernel; never select it by aligning a music recording.

Prefer a single native-to-selected-device conversion for the new path. Retain the canonical 44,100 Hz **transport clock** without requiring a second audio conversion through 44,100 Hz when the device runs at 48,000 Hz. Canonical offline exports can still select a 44,100 Hz adapter. Do not carry IBXM's oversampled three-tap decimator or tick crossfade into the GF1 path: the new core already supplies its native interpolation and per-voice ramps.

Define gain/headroom and final conversion separately from native synthesis. The existing browser multiplier should remain visible in review until a replacement policy is chosen. Neither DOSBox-X's shift/clipping nor that legacy multiplier establishes a physical GUS line-out level. Optional DOSBox-X compatibility exports would need its rate rounding, gain/pan arithmetic, clipping, integer interpolation, initialization and complete DC-filter history. Such exports should be named for the emulator and version, rather than modifying the vendor model to match them.

Physical GF1 intermediate truncation, accumulator overflow/saturation, stereo DAC scaling, register latch phase and analog reconstruction/DC response remain unmeasured. No result here establishes physical PCM equality or justifies reproducing a suspected emulator bug.

## Implemented fractional origin

`Gf1SampleRateAdapter` now accepts a third options argument with `initialPhaseNumerator` and `initialPhaseDenominator` (default `0/1`). The fraction must be in `[0,1)`. Output frame zero interpolates between the provider's first two native frames at that exact coordinate. The provider/scheduler must supply the correct bracketing prehistory and absolute epoch; this API does not choose an epoch or fit a recording.

The adapter reduces the fraction and combines it with the native/output rate using an exact common denominator. It rejects denominators that would make per-frame integer arithmetic inexact. Native phase continues across render blocks and restoration. Version-2 checkpoints bind both the initial phase and its denominator; equivalent rational origins are compatible. Version-1 checkpoints remain accepted only at the default zero origin. The caller must still restore the provider at the saved look-ahead frontier.

The independent direct-coordinate tests cover fractional origins, several output rates, partitioning, EOF interpolation, large restored positions and invalid-state rejection. All previous zero-origin tests pass. This removes an integration limitation without changing the browser's current IBXM path or establishing the still-pending global scheduler epoch.

## Reproducible source provenance

DOSBox-X upstream revision: `9a9f97e98453ffc8fa5f270ad6a30b57c6f0a4fc`. Retrieve exact files with `git show REV:PATH` from the emulator checkout; use these links for source review:

| Pinned source | SHA-256 |
| --- | --- |
| [src/hardware/gus.cpp](https://github.com/joncampbell123/dosbox-x/blob/9a9f97e98453ffc8fa5f270ad6a30b57c6f0a4fc/src/hardware/gus.cpp) | `afa8d63a8f2a7f6da04dd0937b902086bf944871d701baf9c8982b804199420e` |
| [src/hardware/mixer.cpp](https://github.com/joncampbell123/dosbox-x/blob/9a9f97e98453ffc8fa5f270ad6a30b57c6f0a4fc/src/hardware/mixer.cpp) | `a89c6ad3db41b5d69ef2ae744c5095a42d14a7e541c949c069660999f4e1de81` |
| [include/mixer.h](https://github.com/joncampbell123/dosbox-x/blob/9a9f97e98453ffc8fa5f270ad6a30b57c6f0a4fc/include/mixer.h) | `96442279cde0e44c478cadcd25d9448d884fb9250fd6ffd18b70d256ef5f157e` |

Default configuration declarations are in pinned `src/dosbox.cpp`, mixer around 3528–3545 and GUS around 4171–4194. The exact reference file `.verification/reference/trace-music-final/reference.conf` has SHA-256 `3d3b245318c057f22033f3f14766c7a9bcde6ff051418530096aba03623b716b`. Register observations and the original waveform-source audit remain frozen in [gus-waveform-observations.json](../../verification/gus-waveform-observations.json) and [waveform-source-audit.json](../../verification/waveform-source-audit.json). Vendor PDFs, hashes, pages and independently checked emulator differences are bound by [gus-hardware-crosscheck.json](../../verification/gus-hardware-crosscheck.json).
