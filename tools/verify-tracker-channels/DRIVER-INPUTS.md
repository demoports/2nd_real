# Source-derived STMIK driver-input contract

The future sequencer-to-GUS connection must preserve **update intent and retained fields**, not infer updates by comparing values. `derive-stmik-driver-inputs.py` checks this distinction against all 48,799 original sequencer calls. It does not modify IBXM or claim that the production sequencer is already connected to the [standalone driver](../verify-gus/DRIVER.md).

```sh
python3 tools/verify-tracker-channels/driver-inputs.test.py
python3 tools/verify-tracker-channels/derive-stmik-driver-inputs.py
# --trace --snapshots --source --context-cache --output override default paths.
# --rebuild-context reparses the original trace instead of using its pinned cache.
```

The [durable report](../../verification/native-stmik-driver-inputs.json) records zero mismatches across 780,784 dirty flags, 780,784 cache-reset fields, and **780,784 mixed-volume entry plus 780,784 exit values**. It retains all 38 counterexamples to the rejected unconditional-volume-product rule. Source image, trace, logical snapshots, context cache, helper and reducer hashes are bound in the report, along with 15 source-byte excerpts and their hashes.

## Dirty is a source operation

The packed-token entry at `0x474a` replaces the entire `channelUsed` byte with 1. It can clear a dirty bit already set by an external update. SDx skips immediate application at `0x475d`; its later nonzero-tick application enters `0x475e`, which sets the byte to 0x81. The reducer derives that origin from the note-apply event's SDx command and tick phase, not its intermediate dirty bit. All 35,840 note-apply entries validate the predicate, including 319 deferred SD entries. Valid instrument, note or explicit-volume handling can mark dirty. Period conversion (`0x582b`) and mixed-volume conversion (`0x5925`) also mark it dirty.

Effect dispatch at `0x3cc5`/`0x3d52` marks **every nonzero command** dirty before invoking its handler, including no-op handlers. On tick zero with no effect, the source compares base period against current period and calls conversion if they differ (`0x3d0c–0x3d1f`). This is a specific source branch, not a general before/after-value heuristic. Silent retirement clears the entire used byte, including dirty.

There are 139,428 dirty post-tick states. In **60,066**, the inspected logical outputs—period, volume, speed, mixed volume, command position, sample end, loop and base—are unchanged. A generator that marks dirty only when those values change would omit real frequency/volume updates and alter later allocator behavior.

## Cache reset is an event

Valid new notes reset `cachedPosition` to `0xffffffff` at `0x4922`, except Gxx portamento with an existing base period. The due Q retrigger branch at `0x4213` also resets it. An event remains significant if the cache already equals `0xffffffff`; comparing old and new cache values loses that intent.

Across this route there are 15,015 note reset intents and 165 Q intents. Five coincide, producing **15,175 combined reset states**. Apply the reset event before the driver processes that commit. Do not replace the driver's carried cache with the sequencer's guessed sample position: first allocation intentionally skips its cache store and causes the independently verified extra restarts on later dirty commits.

## Mixed volume is retained until conversion is called

Routine `0x5925` marks dirty, multiplies the current logical volume byte by the master word at `0x0913`, and stores AH of the low product word into `mixedVolume` at channel offset `0x41`:

```text
mixedVolume = ((logicalVolume × masterMultiplier) >> 8) & 255
```

This assignment occurs **only when that routine is called**. Otherwise retain the previous mixed volume, including across changes in the master multiplier. Initialization explicitly zeros the retained field. In the observed route, local conversion occurs in 76,759 channel states; 17,893 of those have no logical volume change. The other 704,025 states retain mixed volume during the tick.

The checked call predicates are:

| Source path | Conversion condition |
| --- | --- |
| Valid PCM instrument, `0x486d` | Applying its clamped default volume. |
| Key-off, `0x4900` | FE after valid instrument selection; sets logical volume zero. |
| Explicit volume, `0x4964` | Volume-column value differs from FF. A plain note without instrument/volume does not itself refresh mixed volume. |
| D/K/L, `0x3f40`/`0x3f62` | The volume-slide branch executes, even if the resulting volume is unchanged. K/L have no tick-zero handler. Fine xF/Fx slides skip nonzero ticks, except 0F/F0 which are ordinary slides. |
| Q, `0x4243` | Nonzero low-nibble interval is due against the pre-handler retrigger counter. |
| I, `0x4166`/`0x4184` | Tremor countdown reaches its toggle path. |
| R, `0x4144` | Nonzero-tick tremolo with a nonzero original volume. |
| External refresh, `0x55fb` | An active slot is within the refresh loop's exclusive bound. |

The full route exercises instrument, explicit-volume, D/K/L, key-off and Q conversions. I/R predicates are supported by the released code and small branch tests, not by an observed execution in this trace. V changes the master multiplier without calling the global refresh routine; it is likewise not exercised in this route.

## The global refresh skips the last slot in this route

The bound at `0x08a5` starts at 1. Packed-token processing (`0x473e–0x4749`) updates it only when `physicalChannel > bound`, storing `physicalChannel + 1`. Equality leaves it unchanged. Consequently token order matters: the demo's first-row slots 8 and 10 raise the bound to 9 and 11; slot 11 equals that bound and does not extend it. Simply calculating `maxChannel + 1` would erase this behavior.

Normal effect dispatch uses `bound + 1`, processing slots 0 through 11. The global refresh at `0x55e6` uses `bound` without increment, processing only slots 0 through 10 and only when their used byte is nonzero. The reducer derives this bound from original packed-token order; it does not hardcode slot 11 as an exception.

There are 43 observed intervals with external master/divisor changes and 301 modeled active-slot volume refreshes. During the finale fade, slot 11 retains its mixed volume until a local conversion handler executes. At tick 24219 its logical volume is 57 and master is 248: eager multiplication predicts 55, while the source correctly retains 57. At tick 24223 logical volume 10 and master 228 would predict 8, but the retained value is 9. At tick 24261, master 4 would predict zero, yet the retained value is 3. All **38** discrepant states, with actual/retained/eager values and the derived bound, remain under `examples.naiveProductFailures` in the report. They are expected counterexamples, not tolerances or excluded states.

## Proposed integration boundary

The sequencer should retain physical-slot state and invoke source-equivalent operations as the corresponding source branches execute:

1. Packed token arrival replaces active/dirty state; retirement clears it. Effect dispatch and conversion routines explicitly set dirty, even for no-op arithmetic.
2. Note and Q restart handlers emit a `resetPositionCache` intent. Accumulate it through the current commit even if its value would not change the cache.
3. Maintain `mixedVolume` separately from logical/base volume. A `0x5925`-equivalent operation updates it and sets dirty. External master changes invoke the source refresh loop with the source-derived bound; they do not multiply every channel's output automatically.
4. Submit all 16 physical slots to `StmikGusDriver.commit()` with `dirty`, `resetPositionCache`, retained `mixedVolume`, and source position/end/loop/base/speed fields. Keep hardware voice, ramp target and cached position private to the driver. Consume the commit intents according to source ordering.

The field named `frequencyHz` in the observer is not authoritative playback state. At zero period, `0x5876–0x588e` writes speed zero without clearing the stored Hz low word. There are 1,998 observed zero-period states with stale nonzero Hz, and all have speed zero. Pass the source integer `speed` field to the driver; do not reconstruct it from stale Hz or silently replace every observed Hz with zero. Source sample cutting can also zero speed independently of period. Pitch arithmetic and its retained fields are a separate audit.

This reducer starts mixed-volume retention from source initialization and carries its own prediction between ticks; it never reseeds it from the observed mixed-volume target. However, it uses observed logical volumes, valid instrument selection, note-apply events, raw effect state, retirement/active state and external master/divisor values. External refresh intervals are inferred from those observed global changes; exact instruction timings and same-value external refresh calls are not synthesized. These are original-side relation checks and a source contract, not a complete sequencer implementation or proof of production tracker-to-driver equality.
