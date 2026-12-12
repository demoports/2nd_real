# Released silent-channel retirement

`derive-stmik-retirement.py` checks the source state machine against every original tick-zero channel snapshot. It reads tick phase from the resident player's captured DS memory; it does not infer phase from IBXM. The complete capture has 152,400 such states, 391 retirements, 412 row reactivations and 63 reactivations whose zero counter wraps to 255. All transition and retirement-write checks pass.

```sh
python3 tools/verify-tracker-channels/derive-stmik-retirement.py
```

The report is `verification/native-stmik-retirement.json`. The independent expectations in `verification/fixtures/music-silent-retirement.json` include the retirement rows responsible for the residual E10/DF2 memory differences, next-call hardware allocation, and complete selected episodes through reactivation. The entire released STMIK image is bound to the source OMF hash before checking these rules.

At `4733` each decoded packed-row token sets `achannelused` (`+01`) to 1, including effect-only or otherwise empty tokens. It does so before the SDx delay gate. Deferred note entry `475E` sets it to `81h`. A row without a token does not automatically reactivate an inactive channel.

The tick-zero handler skips channels with `achannelused=0`. For other channels, the silence optimization at `3C77` is enabled by bit 8 of the global flags. That bit is enabled in all three captured songs. Its predicate uses current volume zero and row fields note=`FF`, instrument=0, volume=`FF`. If all are true, byte `a0volcut` (`+31`) decrements modulo 256. Otherwise it resets to 3. It is a count of eligible row starts, not tracker ticks or elapsed time.

When that decrement reaches zero, `3C9C` clears the entire 32-bit sample end, writes `FFFF` to the low word of the restart position, and clears the complete channel-used byte. It then skips generic effect-memory updates and effect execution. This is why E10 and DF2 on those particular rows do not replace the prior parameter. A later packed token can reactivate the channel with counter zero; an otherwise empty zero-volume token then decrements zero to 255. Preserve the byte wrap.

The initializer at `5614` resets many fields and sets channel-used to `80h`, after which the driver flush clears the dirty bit. It does **not** reset current volume (`+1A`) or the silence counter (`+31`). Both may retain values between songs; the report records their actual starting values. That does not imply a sounding sample: sample end, current/base period and other playback fields are reset separately.

Retirement clears bit `80h` as well as the used bit. The hardware-update loop at `578B` only processes dirty channels. Therefore retirement does not immediately emit a GUS stop or ramp. The captured hardware voice remains allocated in the next call. A later effect-only token can mark it dirty again; the GUS driver then notices the changed restart position, ramps the old allocation down, and refuses a new allocation because sample end is zero (`6FA7`–`7014`). Hardware observations confirm this delayed cleanup. The original voices can still loop at the driver's minimum hardware volume before cleanup; logical volume zero is not a proof of mathematically zero hardware output.

The finale example retires at tick 3888, retaining F3 rather than accepting F2. Tick 3894 is an effect-only D00 reactivation, with volume and sample end still zero; its counter wraps to 255. The next call has no current hardware allocation. A later fresh instrument/note restores sample playback. Tick 3942 explicitly supplies DF3 and overwrites the memory. These cases distinguish enabled effect processing, valid sample playback and actual hardware output.

An implementation also needs the native volume ceiling of 63 when deciding when volume reaches zero. A port ceiling of 64 can retire a channel a tick or row later. Avoid implementing logical retirement as an immediate oscillator cut: that would contradict the independently observed hardware sequence.

## Key-off and activation inputs

`verification/fixtures/music-keyoff.json` retains all 128 observed FE inputs. The 22 inputs made before any instrument has been selected return early at `48CE`: they do not clear current volume, and even an explicit volume field is ignored. This accounts for retained startup volumes in otherwise inactive channels. The other 106 inputs set current volume to zero and sample end to zero. They set the restart-position low word to 1 and its fraction to zero, and mark the channel dirty through the volume-update routine. The jump from `490C` to `4954` also stores `FFFF` into both base and target period. Current period is initially retained, then the no-effect tick-zero handler restores it from base `FFFF`; an Axx row retains current period instead. Original volume is retained unless an explicit volume field overwrites it at the end of the note handler. All 106 effective cuts in these songs finish at volume zero.

Native note/volume handlers require a valid previously selected instrument. Retirement and effective key-off clear the logical sample end; a later effect-only row can reactivate effect processing without restoring a valid sample. Preserve the distinction between channel-used and sample availability.

The S3M parser must retain packed-token presence separately from normalized note fields. An explicit token containing only empty note/instrument values can activate a channel; an absent cell with the same normalized zeros cannot. The source fixture includes empty-token reactivation and counter wrap cases.

## First production correction: key-off volume and sample validity

The native compatibility path clears volume and sample availability on an effective cut, then honors an explicit volume field. An instrument selection restores sample availability; a note or volume command alone cannot do so. Before the first instrument selection, an explicit volume field is ignored. General IBXM behavior is unchanged.

`node --test tools/verify-tracker-channels/keyoff.test.mjs` replays all 128 original cut inputs, checks all 106 effective cut volumes and all 128 availability/selection states, and exercises explicit-volume ordering, restoration and generic behavior separately. Dormant volume retained across songs, retirement itself, and the cut's `FFFF` base/target period representation remain outside this first correction. They require their own state handling; this test does not label floating IBXM periods as matching the native integer representation.

## Silent-channel processing correction

The next compatibility correction retains packed-token presence in the S3M pattern, tracks active processing and the unsigned silence counter, and skips memory/effect execution when the third eligible row retires a channel. Explicit empty tokens can resume processing and wrap the counter to 255. The sample remains unavailable until an instrument restores it. Retirement does not reset sample position or change its frequency.

`node --test tools/verify-tracker-channels/retirement.test.mjs` checks original retirement/reenabling episodes through their later instrument restoration, plus synthetic token-presence, modulo-counter, oscillator-continuity and generic-player controls. The observer exports `stmikChannelActive`, `stmikSilentRows`, `stmikInstrumentSelected` and `stmikSampleAvailable` independently of hardware allocation. Cross-song retained volume/counters remain a separate correction; processing a later song from a fresh zero state cannot claim those dormant fields match the original.

## Retained fields between native songs

The subsequent correction derives the next song's initial volume/counter records by executing the preceding song. `native486StmikInitialChannels` uses the production tracker and native tick schedule, stops at the last observed tick, and caches those records. It does not mix that last tick: IBXM's mixer advances its sequencer afterward, which would read an unobserved following tick. The constructor copies the retained input; seek/reset reconstruct the same song from that immutable starting state. The source initializer resets other channel fields normally.

This derivation is enabled only for the complete normal 486 route with looping disabled. Both handoffs are prepared during construction, before live rendering; audio transitions and direct seeks reuse the cache. No preceding PCM needs to play. The audit exporter calls the same production helper for its fast, continuously mixed and uninstrumented control instances; it records the helper source hash alongside the IBXM source hash.

`build-retained-state-fixture.py` independently extracts all three original initial/final states. The later pitch-state correction extends retained records with the source frequency register and C2-rate low word; both handoffs match for all 16 resident slots (128 field comparisons). `node --test tools/verify-tracker-channels/retained-state.test.mjs` checks those expected values, direct seeks and sequential transitions, input/snapshot isolation, route scope and invalid-state rejection. The fixture is verification input only.

The retained frequency register does not imply active playback. Native initialization clears current/base/target period, sample availability and fixed-point speed. The observer exposes stored `sourceFrequencyHz` separately from playback `frequencyHz`, which remains zero when source speed is zero. This preserves the original's 1,998 stale frequency/C2 records without starting an oscillator.
