# Proposed GF1 playback checkpoints

This is an integration design, not an implemented whole-playback restore API or a source/PCM equivalence result. GF1 core snapshots and rational adapter snapshots are implemented individually. It covers the normal `486dx33`, nonlooping route first. References: [SEQUENCER.md](SEQUENCER.md), [DRIVER.md](DRIVER.md), [INITIALIZATION.md](INITIALIZATION.md), [RESAMPLING.md](RESAMPLING.md), and [SCHEDULING.md](SCHEDULING.md).

Start with a complete checkpoint every **44,100 canonical frames (one second)**, plus lifecycle boundaries. Build the index once in a worker and retain it across seeks. Restore the latest checkpoint at or before a target, then run at most one second through the actual scheduler, GF1 and adapter into reusable discard buffers. Neither index construction nor seek catch-up belongs in an AudioWorklet message handler or audio callback.

The current route is 43,488,678 canonical frames: 986.137823 seconds from song enable, or about 38.05 million nominal 16-voice GF1 frames. A one-second grid needs 988 checkpoints including initial/final points, before adding lifecycle checkpoints. The aim is one preparation pass per compatible index, not a complete hardware replay for every seek.

## Existing seek contract and clock domains

`SecondRealityReplay.seekFrames()` uses integral 44.1 kHz frames, clamps finite routes to EOF, and chooses the following segment at an exact segment boundary. `seek(time)` uses the shared frame-rounding helper. The current IBXM seek reconstructs its preceding mixer tail and drains a sub-tick remainder. That oscillator shortcut cannot reconstruct GF1 allocation, ramps, transient address writes or RAM history.

`SecondRealityOutput` preserves the fractional coordinate `sourceFrame + phase/sourceStepDenominator`. Its `seek(time)` retains device-rate subframes; `seekFrames()` requests zero phase. It seeks the canonical provider to the integral frame and clears its own interpolation cache while retaining the requested fraction. Pause and visibility commands also rewind through this path. Keep these semantics and the main-thread distinction between rendered and audible position.

A GF1 canonical provider behind the existing `SecondRealityOutput` would let that outer adapter retain its seek contract; its GF1 adapter would output at 44.1 kHz. This is an integration option, not a claim that two interpolation stages are the final waveform model. A direct GF1-to-device path must support the same public rational coordinate and arbitrary initial origin. Rounding a canonical seek to a device sample would change the existing behavior.

| Coordinate | Meaning | Checkpoint role |
| --- | --- | --- |
| Canonical next frame | Next 44.1 kHz sample to return | Index/search key |
| Provider frontier | Native frames already consumed, including look-ahead | Hardware/scheduler restore position |
| Source machine time | Fine CPU cycles, PIC/event/IRQ state | Next-write and service-event continuation |
| GF1 service epoch | Origin, period and phase of hardware voice service | Converts machine time to hardware phase |
| Device source phase | Fractional public output position | Outer resampler state |

Public canonical zero is `referenceEpochPicMs=3972.608370080706`, the first song enable. It is **not** GF1 service frame zero, the first tracker tick, or the capture mixer's epoch (approximately 0.750395 ms in the new prefix). Preserve the measured mapping among those epochs; do not use that approximate mixer value as a production constant. The timing investigation is measuring this relationship separately.

The provider must establish the sample pair bracketing canonical zero, its declared fractional native coordinate, and any required prehistory. Store exact integer/rational units and model identifiers, not an audio-fit offset or rounded milliseconds. The rational adapter accepts `initialPhaseNumerator/initialPhaseDenominator` between its first two provider frames and binds the reduced origin in its version-2 checkpoint. The scheduler must still establish their absolute epoch. Do not reset GF1, service phase or resampler phase merely because a new song begins.

## Minimum complete state

All layers must belong to one atomic provider frontier. Reference immutable assets/plans by version and hash; copy mutable values or use immutable copy-on-write pages.

| Layer | Required state | Present gap |
| --- | --- | --- |
| Lifecycle | Route/profile, song/module, lifecycle phase, canonical position, endpoint, next lifecycle action; mute remains an output policy | Current `state` is a UI summary, not a restore record |
| Sequencer | Order/row, next row/order break, tick/speed/tempo, schedule index, global volume, exclusive refresh bound, pattern loop/delay and play counts; every mutable channel selection, pending note/delay, effect memory, pitch/phase, retirement and driver-shadow field | IBXM has no full snapshot/restore; five retained handoff fields are insufficient |
| Driver | Cursor, busy flags, all 16 voice/ramp/cache records; pending deferred starts if inside a commit; observable statistics | Version-1 `saveState()/restoreState()` supports completed calls; scheduler must retain returned command queue |
| Pending writes | Generated commands not yet applied, command cursor, deadline/order, source instruction/program continuation | `commit()` returns a complete batch and advances driver state before hardware applies it |
| GF1 | All 32 voice records, active count, selected-voice latch, reset control, service epoch/counter, `clockTicks`, last mixed output where observable | Version-1 detached core snapshots exist; absolute service epoch belongs to scheduler |
| RAM | Exact 1 MiB contents or immutable version/page references and upload progress | Module identity alone does not identify RAM history |
| Adapter/provider | Full adapter state, provider frontier/EOF and corresponding scheduler/GF1 state | Adapter restore exists; provider restore is external |

A GF1 voice includes `control`, `frequency`, `start`, `end`, `position`, `volume`, `rampStart`, `rampEnd`, `rampRate`, `rampControl`, `rampCounter`, `pan`, `waveIRQ`, and `rampIRQ`. Save stopped and inactive voices too: stopped oscillators can contribute a held sample, and later allocations can expose retained fields. Divider/IRQ state cannot be inferred from visible volume or position.

`GravisUltrasound.getState()` copies all these fields, global counters and the full 1 MiB RAM. `getState({includeRAM:false})` emits explicit `ram:null`; restoring that snapshot requires `restoreState(state, {ram: image})` with an exact-size byte array from the same checkpoint. Both paths copy the image and validate all fields before changing live state. Structured cloning preserves the byte array; plain JSON serialization does not. Core snapshots are valid at completed native-frame or register-write boundaries, and do not serialize a partially serviced frame. Continuation tests cover all command boundaries, changing rates, reset, IRQ acknowledgement, inactive voices, partial addresses and slower ramp dividers. They establish internal determinism, not original or physical-card PCM equality.

For a strictly command-only sequencer, legacy IBXM oscillator indices, PCM-only envelopes, `mixBuf`, `rampBuf`, `mixIdx` and `mixLen` can be omitted **only if** that restored instance cannot resume the legacy PCM mixer. Save every field that affects future commands, including instrument/sample identities as stable indices. Supporting both modes in one checkpoint also requires the mixer state.

One alternative is to generate an immutable command/timing plan once, entirely from source execution. A checkpoint could then save a plan ID and next-event cursor instead of live sequencer/CPU state. This is valid only after the timing model resolves the complete plan independently. Captured register values cannot become the plan; a per-tick duration cannot substitute for individual write times. Status-dependent allocation, IRQ and upload branches must be resolved or retained in live state. The current values/order generator alone is not this plan.

## Scheduler continuation and atomicity

An end-of-`readFrame()` boundary does not imply that the source CPU is between tracker calls. A frame may finish inside a driver routine or IRQ. The future scheduler must expose a complete snapshot containing, as applicable:

- Source program/instruction location, registers, flags, stack/return continuations, mutable memory it reads, driver call phase and partial emitted batch.
- CPU slice/cycle credits, removed IO delay, fractional ISA/PIC clock accumulators, next event/callback deadline and deterministic ordering of simultaneous events.
- Pending/masked/enabled/in-service interrupts, nesting/return state, timer/mixer counters and event-queue cursor. Equal elapsed cycles do not imply equal pending interrupts or slice credits.
- Next GF1 service phase; if writes can interrupt a native frame, the current voice cursor and partial mix sums. The existing core processes a complete frame atomically.
- Upload source/destination, byte cursor, DMA/bus phase and pending events when timed uploads are implemented.

Alternatively, expose a proven quiescent barrier with no suspended routine, pending batch or partial hardware service, provided barriers are dense enough for the seek bound. `StmikGusDriver.commit()` returning is not such a barrier: its writes may still be scheduled in the future. Keep the driver's generated state separate from already-applied GF1 state.

The current synchronous driver has no pending starts after `commit()` or `shutdown()` returns. A restore API restricted to those points can require that invariant instead of serializing its private queue. Scheduler-owned returned commands/cursor still need saving. If generation becomes resumable, expand/version the state before accepting old checkpoints.

`StmikGusDriver.saveState()` implements this completed-call restriction, with sixteen explicitly empty pending-start entries. Restoration validates and copies allocator, channel and statistics fields before mutation. A failed call cannot be checkpointed or continued until reset or restoration. `getState()` retains its original inspection shape for source comparisons. Restoring after each of the 48,799 generated ticks and three shutdowns reproduces the uninterrupted commands and state. A fresh original-source comparison, `verification/native-stmik-gus-sequencer-checkpoints.json`, confirms all 924,290 writes remain exact after this API addition.

## Look-ahead and source lifecycle

After 17 adapter outputs at 44.1 kHz, the current state is `sourceFrame=14`, phase `7/8`, `pairIndex=14`, `inputFrames=16`. The provider has already advanced through native frame 15. Restoring GF1 to frame 14 while retaining the cached pair would replay consumed frames. At 48 kHz after 17 outputs, the values are source frame 13, phase `853/1280`, pair index 12, and 14 consumed inputs. The next interpolation coordinate is not the provider frontier.

Save provider and adapter after the same completed output call. Restore the provider/scheduler first, then the entire adapter record: cached pair, pair index, consumed inputs, EOF, output count and phase. Preserve final-real-frame-to-zero interpolation and permanent zero extension. Do not fetch an extra input to construct a checkpoint.

`checkpoint-pipeline.test.mjs` checks this contract with a synthetic frame-boundary command scheduler, the GF1 core and a fractional-origin adapter together. Thirty checkpoints across 44.1/48/96 kHz reproduce uninterrupted future PCM and complete state, including the EOF interpolation. This validates the shared consumed-input frontier; the original ISA/PIC scheduler is still a separate integration requirement.

Run the source lifecycle across gaps: `zstopsong` stops sequencing, not hardware; `zshutup` generates its own writes; module uploads replace only declared RAM ranges; source song initialization resets allocation state but preserves established channel handoff fields. `zsoundon` and final `zsoundoff` have the separate writes in [INITIALIZATION.md](INITIALIZATION.md). A UI segment selection restores history instead of constructing a fresh card for that song.

The legacy replay's unconditional zero-fill of inactive tracker spans cannot be copied into GF1 execution. Ramps, held samples, queued writes and uploads can continue there. Skip an interval only after proving equivalent state advancement. Muting must not freeze the provider. The old PCM loop-folding proof also does not establish a repeating GF1/IRQ/RAM state.

The fixed adapter accepts only `617400/16`; GF1 reset sets the current core to 14 active voices before setup and at final reset. Handle the prefix and reset/zero tail explicitly, or extend the rate/epoch model. Exposing a changing denominator fails the adapter's guard; relabeling existing samples as fixed-rate would be incorrect. Public completion remains the final graphics endpoint, separate from the final tracker call, global reset and audible device completion.

## Index, RAM versions and seek procedure

Prepare samples and deterministic lifecycle state in a worker. Render the complete provider once, discarding PCM, and publish only completed immutable checkpoints. Add explicit points around uploads, song start/shutdown and final reset. Backward seeks use a separate restored instance and do not disturb an ongoing index builder.

A background builder cannot promise a bounded far seek before reaching that target. Either complete preparation before advertising fast seek, or retain progress and queue/cancel the request until the index reaches it. Never use a full synchronous worklet replay as fallback. Persistent local storage is optional; bind any cached index to source/module hashes, preparation policy, scheduler/GF1/resampler versions and checkpoint schema. Reject partial or incompatible records.

Avoid 1 MiB of RAM per checkpoint. Keep immutable versions after each complete upload phase. The third song's reuse of module 0 is a separate RAM history: bytes outside its uploads retain prior contents. Initial RAM plus three completed song-load images costs about 4 MiB before deduplication. During uploads, use the prior image plus source-derived patches/cursor, or copy-on-write pages such as 4 KiB pages. Reconstruction becomes bounded memory copying, not audio replay. Hardware reset does not erase RAM. Preserve the existing unknown-byte policy; captured heap bytes are not checkpoint inputs.

| Item | Planning allowance |
| --- | ---: |
| Packed GF1 state | About 1.1 KiB: 32 voice records aligned to 32 bytes plus globals |
| Driver state excluding queued writes | Under 0.3 KiB with typed fields |
| Full checkpoint | Target 16 KiB; actual scheduler serialization must be measured |
| 988 records at 16 KiB | About 15.4 MiB |
| Conservative 64 KiB records | About 61.8 MiB |
| Four steady RAM images | 4 MiB, plus partial-upload patches |

The 16 KiB estimate is a budget, not a verified upper bound. Do not omit play counts, source-memory pages, IRQ state or pending commands to meet it. Share immutable assets/plans/pages rather than duplicating them. A two-second grid has 495 records but doubles worst-case catch-up. PCM need not be cached.

Seek flow:

1. Normalize canonical frame and outer phase with the existing helpers; clamp to EOF. Retain the request generation so later seek/pause/reset commands can supersede it.
2. Find the latest compatible checkpoint at or before the integral target. Atomically restore RAM, sequencer/driver, scheduler/provider, GF1, adapter and lifecycle in a worker-owned instance.
3. Render/discard the exact canonical difference through the real provider with reusable buffers. Do not skip zero output, replay a tick past its finite schedule, or fetch the next output merely to save state.
4. Send the prepared state and generation to the worklet. Validate everything before mutating live state; install at a render-block boundary, clear the outer cache, set its public frame/phase, then acknowledge. Preload immutable RAM/assets and change version references where possible instead of cloning megabytes inside a callback.
5. Preserve existing arm/play and audible timestamp projection. A stale worker reply cannot move the clock or reopen the gate. Handle the terminal interpolation and silent graphics tail without inventing a tracker tick.

Pause-driven rewinds also need this asynchronous prepare/install path: the current worklet calls `seek()` synchronously in its `pause` handler. Tens of milliseconds of GF1 catch-up would stall that thread even if its output has just been gated. A full outer-output snapshot is another option, but must include cache samples, stream/cache coordinates and the canonical provider already advanced for look-ahead. Re-seeking the canonical provider to the public integral coordinate and refilling the outer cache is simpler for ordinary seeks.

## Local sizing experiment

Measured on 2026-12-12, Node v25.5.0, Darwin arm64, Apple M4. Synthetic RAM bytes were `(index*37)&255`; 16 looping voices used differing frequencies, pan 2/13 and active rate-9 looping ramps. Trials rendered two native seconds, with two warmups and seven measured repetitions. No source scheduler, IRQ, upload or tracker cost was included.

| Path | Median for two seconds | Range | Linear 990-second estimate |
| --- | ---: | ---: | ---: |
| Current GF1 core | 41.26 ms | 37.53–43.87 ms | 20.42 s |
| Core plus 44.1 kHz adapter | 42.31 ms | 38.62–46.30 ms | 20.94 s |

This supports an initial one-second grid: approximately 21 ms of core/adapter catch-up on this machine, before scheduler and memory costs. It is not a browser deadline test, complete-demo benchmark, or hardware-model validation. The full pass belongs in a cancellable worker. Current GF1 JSON state was 6,218 bytes for this workload; typed packing can remove repeated field names without reducing numerical precision.

Reproduce the workload by configuring all 16 voices with start `0`, end high/low `01FF/FE00`, frequency `229+42*voice`, volume `5000`, ramp start/end `50/F0`, ramp rate `9`, looping wave/ramp control `8`, and pan `2`/`13`; enable reset-control `7`. Time `renderFrames(77175)` into a reused buffer. For the adapter variant, expose `renderFrameFixed()/GF1_MIX_ONE` as a fixed `617400/16` provider and time 88,200 adapter outputs at 44.1 kHz. Initialize outside the timed region. No waveform from this synthetic workload is an accuracy fixture.

## Gates before enabling checkpoints

- Add versioned save/restore and deep-copy tests for every layer; reject malformed/truncated/incompatible state before live mutation.
- Compare uninterrupted integrated rendering with restore/catch-up at random canonical targets and source boundaries. Compare future PCM and complete future state at several device rates/block sizes. This proves internal determinism, not original-source equivalence by itself.
- Cover first-note second-commit restarts, Q, SD, retirement, the last-slot fade quirk, high/low address transitions, ramps, partial uploads, pending IRQs and CPU-slice boundaries.
- Cover frame zero, each side of a checkpoint, song gaps, last active tick, final reset/interpolation tail/graphics EOF, rewind, cancelled seeks, fractional pause/resume, device-rate changes, and mute/unmute without state freezing.
- Independently validate scheduler/service-epoch mappings and every supported continuation. Two restore paths can share the same timing error.
- Measure preparation duration, serialized size, worst-case catch-up, install cost and worklet deadlines in real browsers. Tune checkpoint spacing from those results; do not conceal phase or scheduling errors with fitted audio delays.
