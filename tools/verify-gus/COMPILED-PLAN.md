# Reproducible compiled source plan

Normal non-looping 486 startup loads `data/audio/normal486-gus-plan.bin.gz`
instead of executing all 48,799 source tracker ticks and driver calls again.
This artifact is compiled from the existing authenticated source program. It
contains commands and source-derived timing, not a recording of original
register writes, RAM, voices, or rendered PCM. The slow generator remains the
independent rebuild and regression path.

The shipped plan is **507,900 bytes** as gzip and 6,586,370 bytes decoded. It
contains all 925,149 writes plus three upload markers. Sample data and known-byte
masks are not duplicated: the loader reconstructs the four cumulative RAM
versions from the existing `REALITY.FC`, using `extractSecondRealityPack`,
`prepareSecondRealityModule` and `prepareStmikGusSamples` in song order 0, 1, 0.
The separately generated [checkpoint asset](WORKER.md) handles complete seek
frontiers and does not belong to this command format.

## Authentication and ownership

`loadCompiledNormal486GusPlan(pack, {signal, url?})` returns the same opaque,
privately owned plan as `prepareNormal486GusPlan(pack)`. The public byte-input
variant, `decodeCompiledNormal486GusPlan(bytes, pack, {signal})`, accepts a gzip
asset or its exact already-expanded payload for offline/testing use.

The loader checks the exact release score length and SHA-256 before using it.
The shared asset reader checks the decoded asset size and SHA-256. After RAM
reconstruction, `importGusSourcePlan` structurally validates every record and
checks the complete canonical plan digest against an independent code pin:

`7507758dae1603520b8fd527910b3d22744c854f1da2c5c4620841aa9d651209`

Editing an artifact plus its generated manifest cannot silently select another
plan. Inputs are copied before asynchronous authentication; imports and exports
cannot mutate private plan storage. AbortSignal reaches fetch and is checked
at authentication/reconstruction boundaries. Missing, corrupt or incompatible
assets reject initialization. There is no silent multi-second source-generation
fallback in browser playback.

The asset reader accepts raw gzip bytes and already-decoded HTTP responses,
covering static servers that differ in their `Content-Encoding` handling. Raw
gzip uses `DecompressionStream('gzip')`. On a browser without that capability
the worker selects eager source generation before requesting these assets.

## Format and reproducible rebuild

Version 1 has an eight-byte `GUSPLAN1` magic followed by three little-endian
uint32 lengths: JSON header bytes, event count and delta-section bytes. The JSON
contains the exported source plan's version, ID and metadata. Event times use
canonical unsigned base-128 deltas in **CPU cycles**, reconstructing the same
integer `cycle * 441` common-timebase values. Three little-endian uint16 columns
hold voice/register target, word value and released instruction IP. No host
typed-array endianness is assumed in the file.

The parser checks lengths before allocation, safe integer cycle bounds,
canonical/complete varints and exact section exhaustion. Full plan import adds
register, upload-order, RAM-mask and metadata validation. The gzip wrapper has
zero timestamp and an explicit platform-independent OS byte; the checked-in
manifest records both decoded and canonical compressed fingerprints.

```sh
# Generate only from the score, source sequencer/driver and verified timing.
node tools/verify-gus/build-compiled-plan.mjs
# Regenerate in memory; fail if the artifact or manifest is stale.
node tools/verify-gus/build-compiled-plan.mjs --check
node --test tools/verify-gus/compiled-plan.test.mjs
```

The check and test both execute the current slow source generator and compare
its plan ID to the independent pin. The test compares all event columns, every
RAM byte and mask, encoded payload, initial checkpoint and following output. It
also covers input isolation, missing/corrupt assets, cancellation, raw/gzip
responses and malformed codec records. The separate full startup-cache audit
compares all checkpoints and the entire PCM route with fresh source synthesis.

## Measured cost and limits

On the development host, source plan generation took approximately 3.76 seconds;
UI metadata generation 36 ms; source RAM reconstruction 3.5 ms. Loading the
compiled gzip, authenticating score and payload, reconstructing RAM, and checking
the complete plan took approximately **124 ms** in a fresh Node measurement.
Those figures exclude network transfer and browser scheduling; see the live
startup report for end-to-end measurements. This changes preparation cost only:
service epoch, write-latch policy, interpolation, gain, audio clocks and PCM are
unchanged. It creates no new claim of physical-card waveform accuracy.
