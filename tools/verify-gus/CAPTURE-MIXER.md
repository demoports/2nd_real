# Offline DOSBox-X capture mixer

`DosboxXCaptureMixer.mjs` models the selected DOSBox-X capture DSP path after
the GUS has generated clipped signed-16-domain stereo native samples. It is a
diagnostic component, separate from the vendor GF1 model and from the source
register/mixer scheduler. It loads no captured PCM, observed mixer state or
fitted alignment.

The independent oracle compiles unchanged methods from upstream revision
`9a9f97e98453ffc8fa5f270ad6a30b57c6f0a4fc`, whose `src/hardware/mixer.cpp`
SHA-256 is
`a89c6ad3db41b5d69ef2ae744c5095a42d14a7e541c949c069660999f4e1de81`.
The builder reads that Git object rather than the instrumented working tree and
rejects a source hash mismatch. The fixture records the builder, compiled
harness, and individual unchanged method hashes.

```sh
python3 tools/verify-gus/build-dosbox-mixer-fixture.py \
  --emulator-source /path/to/dosbox-x-checkout
node --test tools/verify-gus/dosbox-capture-mixer.test.mjs
```

The compiler source and executable live in an automatically removed temporary
directory. Regeneration needs a C++17 compiler and the pinned Git object; tests
use the small committed fixture and do not require an emulator or compiler.

## What is compiled

The harness extracts `MIXER_CLIP`, `updateSlew`, `SetFreq`, `EndFrame`, `Mix`,
`loadCurrentSample`, `padFillSampleInterpolation`, `finishSampleInterpolation`,
`runSampleInterpolation`, `AddSamples`, and the complete `MIXER_MixData` function.
The latter includes the actual DC adjustment and capture-conversion blocks;
their hashes are also recorded individually. These methods are not translated
or rewritten in the oracle.

Configuration is output 44,100 Hz, native integer rates 48,000/44,100/38,588 Hz,
channel gain 8,192 in Q13, capture volume 1, DC adjustment enabled, and no stereo
swap, lowpass or slew limiting. Native input is stereo `int32_t` restricted to
the clipped S16 range. Unselected lowpass and multitrack calls abort. An unexpected
native refill also aborts: each synthetic operation sequence supplies its input
explicitly. The capture sink stores the source-converted PCM instead of opening
a WAV. The harness keeps the source buffer and read cursor; every fixture stays
below the source's 2,048-frame early-return capacity.

After every operation the fixture records all fields exposed by the JavaScript
DSP's `getState()`, including the entire Q13 buffer, read index, interpolation
phase, sample history and DC accumulators. Source-only rendering counters are
retained separately. The native frame counter is the supplied input count,
which is valid here because buffer-capacity assertions exclude dropped input.

## Coverage and limits

Nine synthetic scenarios produce 127 state/PCM checkpoints and 12 passing
tests. They cover singleton and empty input, negative interpolation, extrema,
rate changes with a retained fractional phase, partial reads, interval discard,
strict DC thresholds at ±30,000, clipping after sign reversal, and continued DC
output after silent input. Deterministic random batches cover all three rates.

The startup case reproduces the independently derived buffer boundary: 33
disabled output frames, 45 zero native frames yielding 44 buffered output
frames, consumption of 11, then `EndFrame(44)`. The remaining 33 buffered frames
are discarded by the source. Clearing only consumed samples would fail this
case. `consumeSilence` advances capture/DC state without advancing the native
buffer cursor; `endFrame` drops the complete interval from that buffer.

All 127 checkpoints match the compiled methods exactly. This establishes the
selected DSP arithmetic and buffer behavior for these fixtures. It does not
establish the full original soundtrack's PCM identity, a native hardware
waveform, register timing, GUS sample generation, or scheduling correctness.
Those require the separate source-derived command, GF1 and mixer-control
models and their independent comparisons.
