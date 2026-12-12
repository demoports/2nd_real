# Production tracker-to-driver boundary

`IBXMReplay` can now produce source-derived input records for `StmikGusDriver` while retaining the existing PCM mixer. This interface does not render through the GF1 core and does not calculate register-write timestamps. Tick timing comes from the existing independent native sequencer-call schedule; no audio alignment fit is introduced.

```js
const bytes = prepareSecondRealityModule(rawModule);
const module = new IBXMModule(new Int8Array(bytes));
const replay = new IBXMReplay(module, 44100, {
  stmikCompatibility: true,
  ...native486SongSchedule(songIndex),
  stmikGusSamples: prepareStmikGusSamples(bytes),
  stmikInitialChannels: previousSongRetainedState,
});
replay.setSequencePos(startOrder); // Executes the first tick.
driver.commit(replay.getStmikDriverInputs());
const previousTickFrames = replay.advanceStmikTick();
driver.commit(replay.getStmikDriverInputs());
```

The metadata option is explicit and requires STMIK/S3M mode with unique physical slots 0–15. Replay copies and freezes the three driver metadata fields per instrument. `SecondRealityReplay` prepares and associates this metadata when it creates modules; direct `IBXMModule` callers can supply it explicitly. Generic IBXM playback does not enable this interface.

`getStmikDriverInputs()` returns sixteen fresh physical-slot records containing `physicalChannel`, `dirty`, `resetPositionCache`, `mixedVolume`, `commandPosition`, `sampleEnd`, `sampleLoop`, `sampleBase`, and `speed`. Repeated reads do not consume intent. The next tick clears the prior dirty/reset flags and runs the source handlers. The snapshot never reads hardware voice allocation, ramp state, or the driver's position cache. `sampleBase` is the GUS 32-byte block, corresponding to the original field's low word; its high word is a DOS sample-memory segment. Offsets remain global source addresses, including real Oxx starts beyond an instrument's nominal end.

`advanceStmikTick()` returns the duration of the current tick and advances only the sequencer. It does not advance the legacy PCM oscillator. Once this method has succeeded, mixing is rejected until `setSequencePos()` resets the replay; after PCM has been mixed, sequencer-only stepping likewise requires reset. On a finite schedule, attempting to advance from the final tick throws before mutating state or playback mode. The caller processes the final snapshot and then performs the source shutdown; it does not invent another tick. Seeking uses the existing mixer seek path; reset and replay the sequencer for a command-only seek.

`getStmikRetainedState()` includes the source `sampleLoop` word alongside volume, silence counter, stored frequency and C2 rate. The original song initializer clears sample end/base/position but leaves the loop word unchanged. Both handoffs are derived by executing the prior song. The S3M parser retains the source loop-start/sentinel separately from IBXM's adjusted sample loop, so `native486StmikInitialChannels()` also works for direct module constructors without upload metadata. A new original-only fixture verifies all 32 physical-slot handoff words; the older four-field retained-state report stays frozen.

Dirty and mixed volume follow source calls, not comparisons of output values. Packed tokens replace dirty state; every nonzero effect marks dirty; note/Q handlers emit cache reset intent; silence retirement clears the dirty byte. The source mixed-volume conversion updates its retained field only when called. External master changes use the packed-token-derived exclusive refresh bound, reproducing the 38 finale states that retain the last slot's prior mixed volume. The existing [source contract](../verify-tracker-channels/DRIVER-INPUTS.md) records the instruction predicates and counterexamples.

## Verification and limits

```sh
python3 tools/verify-tracker-channels/build-driver-input-fixture.py
node --test tools/verify-tracker-channels/*.test.mjs
node tools/verify-gus/compare-stmik-sequencer.mjs
git show 3beec4f:js/audio/IBXM.js > /tmp/IBXM-before-driver-inputs.mjs
node tools/verify-tracker-channels/verify-driver-inputs-pcm.mjs /tmp/IBXM-before-driver-inputs.mjs
```

The [full normal-route report](../../verification/native-stmik-gus-sequencer.json) checks all 48,799 ticks and all 7,027,056 driver-input fields. Feeding only those production records into the production driver reproduces all 924,290 original register writes, including shutdown, and all 2,342,208 carried driver fields. Original snapshots and commands are comparison targets, never generator inputs. The [PCM noninterference report](../../verification/stmik-driver-inputs-pcm.json) compares all 43,381,003 active stereo frames bit for bit against the pinned pre-change mixer; enabling the extra shadow state changes none of them.

These command-state guarantees cover Second Reality's validated score and normal route. They do not establish arbitrary S3M compatibility: notably I tremor and R tremolo do not yet implement source mixed-volume conversion in this command interface, and V/global-volume effects are outside the native external-fade path verified here. I/R/V are absent from the score. L's source slide handling has branch tests but no observed execution in this route. Duplicate packed tokens for one physical channel are represented by the existing parser's final cell; the released score does not require general duplicate-token execution. Unsupported formats, sample-loading modes, and physical-slot layouts remain outside the prepared metadata contract. No physical DAC waveform or DOSBox PCM equality is claimed.
