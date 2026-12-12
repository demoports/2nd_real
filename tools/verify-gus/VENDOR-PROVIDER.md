# Isolated vendor GF1 provider

`SecondRealityGusPlan.js` packs the complete released-source program produced by
`createCompleteNormal486StmikGusProgram`. Its 925,149 register values, ordering and
CPU-cycle timestamps are generated from source and the declared normal-486
execution calibration. Captured register values, voice state, RAM or PCM are
never provider inputs. The complete timing proof is separate:
[`native-stmik-gus-complete-timing.json`](../../verification/native-stmik-gus-complete-timing.json).

`SecondRealityGusProvider.js` services the production `GravisUltrasound` vendor
core. This remains separate from the pinned-emulator diagnostic in
[`WAVEFORM.md`](WAVEFORM.md). Its output is **not claimed to equal physical GUS
PCM**. The hardware service phase, subframe write latching and analog/DAC
reconstruction remain unmeasured. No emulator gain, rate rounding, clipping,
DC filter or capture crop enters this provider.

## Declared clock and reconstruction

The reproducible policy is `cycle-zero-whole-frame-before-service-v1`:

* Native service starts at machine CPU cycle zero, initially reset/muted with
  14 active voices. All writes at or before a service boundary apply in source
  order before that whole native frame. A write between boundaries waits for
  the next service. The following interval uses the active count at that
  boundary. Reset changes device state but never resets the service epoch.
* CPU frequency is 12,019,000 Hz. The common integer timebase is 1/441 CPU cycle;
  one 617,400-Hz GF1 voice slot is 8,585 units. A 14-voice interval is 120,190
  units and a 16-voice interval is 137,360 units. Phase continues across all
  songs, voice-count changes and hardware resets.
* Public canonical frame zero is CPU cycle **47,746,780**, the first song-enable
  epoch. Its samples use prehistory from machine cycle zero. Canonical frames
  are 120,190 time units apart (44,100 Hz); the finite route contains
  **43,488,678 frames**, matching the existing public transport duration.
* Linear interpolation uses the two native frame timestamps surrounding each
  public sample, including differing intervals at 14/16 changes. The future
  frame is already consumed. There is no assumption that the fixed-16 adapter
  can represent the bootstrap/final-14 periods. This is a reconstruction policy,
  not evidence of a physical card's analog output.
* The vendor core's exact Q40 sums are divided by `2^40` at output. Application
  gain remains outside this provider. Float32 conversion and any device-rate
  conversion belong to the later output integration.

## RAM ownership and upload placement

The private plan owns packed typed event arrays plus four cumulative 1-MiB RAM
versions and known-byte masks. Module uploads overlay source bytes; allocator
reset does not clear old memory. The twelve source-uninitialized heap bytes
retain the source generator's explicit unknown placeholders.

Each aggregate module upload is placed immediately after the preceding clear
group's **last data OUT**, at that write's CPU timestamp and after it in source
order. This is an explicit aggregate-upload approximation, not a measured upload
time or routine-return endpoint. The provider checks **all 32 voices** have
stopped oscillators, stopped ramps and zero gains on both sides before replacing
RAM. It then checks both sample bytes used by every audible voice at every
native service, including held samples on stopped voices. An unknown audible
read or failed upload assertion makes the provider unusable until a valid state
is restored; it cannot continue from a partial failure silently.

## APIs and complete checkpoints

```js
const plan = await prepareNormal486GusPlan(realityFcBytes);
const provider = new SecondRealityGusProvider(plan);
provider.prepare(); // worker prehistory; no public output consumed
const count = provider.renderFrames(frameCount, interleavedFloatArray, scalarOffset);
const checkpoint = provider.saveState();
provider.restoreState(checkpoint);
```

`readFrame()` returns `{left,right}` or `null` at finite EOF. `renderFrames`
returns the number of real frames, zero extends a short finite tail, and does
not advance past EOF. `prepare()` is idempotent. The first read can also prime
prehistory, but integration must do this in preparation, not an audio callback.

Version-1 detached checkpoints bind the plan ID, policy, next public position,
event cursor, RAM version, next service time, complete GF1 state and **both
already consumed interpolation frames**. Restoration validates every field
before changing live state. It reconstructs RAM only from the private plan;
checkpoints contain `core.ram:null`. No internal instruction continuation is
supported. Saving/restoring only the GF1 or only the output position would be
incorrect; see [`CHECKPOINTS.md`](CHECKPOINTS.md) for the broader boundary design.
The worker's separate checkpoint index owns cooperative preparation and bounded
seek catch-up; this provider does not synthesize a hidden seek replay.

`exportGusSourcePlan` returns detached arrays. Async `importGusSourcePlan(record,
expectedId)` copies before awaiting, structurally validates and checks the
content digest against a separately retained trusted ID. A caller cannot mutate
private arrays via source inputs, exports, returned events or RAM copies.

`importTrustedGusSourcePlan` is an explicitly different synchronous path for a
private message from the authenticated preparation worker to AudioWorklet,
which has no WebCrypto. It copies and structurally validates, but **does not
authenticate contents cryptographically**. It must not be used on an untrusted
record or with an ID supplied by an untrusted record itself. No hashing or
construction belongs in the audio processing callback.

## Full-route measurement and regression

Run from the repository root:

```sh
node --test tools/verify-gus/vendor-provider.test.mjs
node tools/verify-gus/audit-vendor-provider.mjs
```

The full audit writes
[`native-gus-vendor-provider.json`](../../verification/native-gus-vendor-provider.json).
It renders all 43,488,678 public stereo frames, consumes every generated write
and upload, and verifies no unknown audible RAM bytes across 279,683,701 audible
voice services. Fourteen restored windows around both song handoffs and EOF
match uninterrupted output and complete state. EOF reads leave state unchanged.
Synthetic tests independently exercise exact-boundary ordering, variable native
intervals, fractional prehistory, RAM guards, block invariance, mutation isolation
and atomic rejection of malformed checkpoints.

| Float64 canonical output | Peak | RMS | Scalar samples with absolute value above 1 |
| --- | ---: | ---: | ---: |
| Before application gain | 1.7817500415 | 0.2592923390 | 87,900 |
| After existing gain 0.5503638706 | 0.9806108493 | 0.1427051353 | 0 |

These are measurements, not gain fitting. The existing gain is unchanged and
leaves this declared-policy output below unity. Float64 stream SHA-256 is
`2e44cc0dadaa024a49188edd1deff7622b629abd147317e843de1190c67400f6`.
The private plan's typed payload is 21,340,736 bytes; the 988 one-second/final
checkpoints total approximately 6.9 MB as JSON and include no RAM copies. Local
full audit took roughly 28 seconds after a 3.7-second plan build; these are
machine-specific preparation measurements, not real-time callback guarantees.

The files above are an isolated provider/plan. Browser pause, device buffering,
seek publication, generation cancellation and non-44.1-kHz output still require
the separate worker/replay/output integration tests.
