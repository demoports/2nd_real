# Complete offline DOSBox-X waveform reproduction

The [source-timed waveform report](../../verification/native-stmik-gus-source-timed-waveform.json) reproduces **all 43,703,011 stereo frames** of the pinned normal-route WAV byte for byte. Both PCM streams have SHA-256 `232f7a39af0552f3c7a6d5ad943474cd16b667abbcd753ae341ecfb12010a442`. There are no differing samples, no excluded audio intervals and no fitted delay or gain.

This is an **offline emulator diagnostic**, not production playback and not a physical GF1 claim. Register values/order, sample RAM and instruction-relative write times come from the released-source implementations. Absolute dispatcher entries, initialization first-write anchors and CPU slice placement remain explicit execution-environment calibration from the same-binary trace. The source command program also retains its documented native tracker/master-volume schedule. Removing every timing calibration requires a separately verified global scheduler; matching this WAV does not justify copying emulator arithmetic into the vendor core.

The earlier [per-write-calibrated result](../../verification/native-stmik-gus-waveform.json) and `render-dosbox-program.mjs` remain frozen as a baseline. The new composer replaces those timestamp inputs with the complete authenticated source timing program. It still produces the same full PCM digest.

## Inputs and assertion targets

`prepare-dosbox-program-calibration.py` verifies the full trace's pinned SHA-256 and same-binary control evidence, then keeps a 16-byte row per register. In the new composer, every field is an assertion target: the absolute CPU cycle and voice/register/value/source-IP tuple are checked against the next **generated** command. None is supplied to the voice engine or scheduler. The OUT instruction's I/O delay comes from the released runtime microcode; the original cache's separately hash-bound source mapping is another assertion.

`createCompleteNormal486StmikGusProgram` generates and times all 925,149 writes: 924,193 active, 859 initialization and 97 shutdown. Its 48,799 active ticks include zero-write ticks. It supplies all 85 uploads, with 1,184,196 known sample bytes and 12 explicitly unknown heap bytes. No captured register log generates commands; no observed voice/mixer state, captured RAM or PCM feeds synthesis. The expected WAV is read by a separate comparison sink after output generation.

The [active/shutdown model](TIMING486.md) uses 48,802 dispatcher entry anchors and 179,871 independently logged instruction slice boundaries. The [initialization model](INITIALIZATION-RUNTIME.md) uses 21 first-data-write anchors and 71 slice boundaries. Released instruction costs and exact source paths produce every remaining write offset. The full comparison independently checks all generated absolute cycles before applying them. These measured execution profiles are distinct from a per-write timestamp table and remain specific to this score and pinned emulator configuration.

The compact assertion cache has SHA-256 `cb34bc77d0607919307cd4d74e5016539e9827a8cb96ab1fdf3dc5a35dd495f6`. This digest and the released-code I/O-delay mapping digest are pinned by the renderer, preventing cache-plus-metadata edits from silently creating another accepted reference. The original trace SHA-256 is `bec18b0ff0df8bcf713154a6226dd389abb1298d83e3cdb4d9d3fad58d03e26a`.

## Source scheduling and DSP

`DosboxXProgramScheduler.mjs` ports the checked [global mixer control model](GLOBAL-MIXER.md), starting at source CPU initialization (`CPU_CycleLeft=3000`, configured maximum 12019). The disabled startup flush emits 33 silent outputs. The first native callback renders 45 native samples, produces 44 buffered mixer samples, consumes 11, then discards the rest at `EndFrame(44)`. This behavior is preserved rather than replaced with an alignment offset.

Ordinary flushing registers render before mutation. Start/end and ramp-limit writes do not add a flush. Reset 4C mutates voices, active count and reset flags **before** its conditional flush, which still uses the old mixer rate; the rate changes afterward. An OUT crossing a nominal millisecond stays before the timer until the instruction completes. Source instruction/ISA delay derives this ordering from the generated cycle without importing observed timer state.

The [offline native core](DOSBOX-X-GF1.md) implements the pinned emulator's integer interpolation, exponential gain, doubled pan attenuation, fractional ramps, held samples, signed32 wrap, shift and native clipping. `DosboxXCaptureMixer` applies source interpolation, retained phase, Q13 gain, DC adjustment and capture clipping. Song boundaries reset neither stage's phase nor DC history. Final master reset stops the voices while the mixer/filter tail continues to the capture endpoint.

The complete schedule generates 1,069,818 callbacks, 38,262,430 native frames and 43,703,055 global output frames. The callback split is 986,409 timer and 83,409 register callbacks. The sink compares global frames **[44, 43,703,055)**, the independently established [capture gate](../../verification/native-stmik-gus-capture-gate.json), against WAV frames [0, 43,703,011). This crop is capture bookkeeping, not an acoustic or playback offset.

## RAM timing approximation and safety

The program supplies aggregate module uploads, not individual byte-write times. The diagnostic applies each group after the preceding module-clear register group. At each upload it asserts that **all 32 voices have stopped wave engines, stopped ramps and zero left/right gains**. These conditions remain stable between commands, so moving data inside that muted interval cannot affect a native sample.

RAM persists between songs, with only declared ranges overwritten. The 12 unknown heap bytes use the explicit signed-zero policy, not captured values or preserved old RAM. Initial card-discovery scratch writes are omitted. Every audible voice/native-frame read checks both interpolation addresses against a mask of source-known uploaded bytes. Across **278,425,286 audible voice frames**, none reached unknown or never-uploaded RAM. Therefore the omitted scratch writes and 12 placeholders cannot influence this comparison. Muted reads do not count as audible evidence.

The approximation stays labeled despite exact independent PCM equality. Its proof applies to this route and schedule, not arbitrary future sample mutation.

## Reproduction and checks

```sh
python3 tools/verify-gus/prepare-dosbox-program-calibration.py
node tools/verify-gus/render-source-timed-dosbox-program.mjs \
  --seconds 8 --out .verification/dosbox-program/prefix-8s.json
node tools/verify-gus/render-source-timed-dosbox-program.mjs \
  --out verification/native-stmik-gus-source-timed-waveform.json
node --test tools/verify-gus/program-scheduler.test.mjs
```

Default trace/WAV inputs are under `.verification/reference/gus-timing-full/enabled/`; the compact assertion cache is under `.verification/dosbox-program/`. The report binds generator, timing implementations/profiles, core, DSP, scheduler, composer, pack and reference hashes. Prefix runs are explicitly incomplete. Full mode requires every command, lifecycle group, upload, native callback and output frame, and checks the complete expected PCM digest. The composer returns a failing exit status for any mismatch or incomplete requested full run.

Six focused scheduler tests guard startup/discard behavior, 44/45 output cadence, OUT/timer ordering, ordinary versus reset flush state, non-flushing writes and invalid cycle rejection. Independent compiled C++ native-core and mixer DSP probes cover arithmetic. Full WAV comparison complements those tests, without replacing them.
