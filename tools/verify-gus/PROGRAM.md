# Source-generated complete command program

`js/audio/SecondRealityGusProgram.js` exports `createNormal486StmikGusProgram(packBytes, options)`. It accepts the original `REALITY.FC` bytes and returns a single-use synchronous iterator. The optional scope is strictly `{ program: 'normal', pacing: '486dx33', looping: false }`; other profiles and extra options fail. It imports production modules only and works without Node APIs, reference files or captured commands.

The iterator owns its IBXM sequencers, prepared sample metadata and STMIK driver. Each song carries the preceding sequencer's source-retained fields directly from its final tick. Hardware allocation/cache/ramp state remains driver-owned. Driver initialization resets that logical state at the released module/play calls. It never implicitly resets a GF1 or clears sample RAM.

Every yielded object contains `kind` and `commands`. Register commands use the existing `{ voice, register, value, sourceIp }` format:

| Kind | Other fields and purpose |
| --- | --- |
| `initialization` | `initializationIndex`, `routine`, `caller`; all21 source probe/setup/clear/pan/reset invocations. |
| `active` | `song`, `tick`, copied `logical`, `driverStateBefore`, `driverStateAfter`; includes all zero-write ticks. |
| `shutdown` | `song`, final `tick`, `caller`, copied final `logical` and before/after driver state. The shutdown routine derives its clear intent internally. |
| `ram-upload` | `song`, `moduleIndex`, copied `uploads`, known/unknown counts and explicit unknown-byte policy. Each upload has a global RAM address, signed bytes and known mask. |
| `lifecycle` | `label`, `song`, `caller`; explicit stop/start sequencing, sample allocation-pointer reset and completion, even when no registers change. |

The source pack is copied before the iterator is returned. Yielded commands, logical records, driver snapshots and upload arrays are detached from generator-owned state. Consumers can inspect or edit a group without changing later generation. The iterator itself has no seek/restore interface; a future scheduler checkpoint must also preserve its sequencer/program continuation.

## Source order

`MAIN/U2.ASM:348–397` executes `zstopsong`, `zshutup`, then the music loader and optional `zplaysong`. Its loader services100/101/102 are at lines222–266. `MAIN/STARTEMS.C:303–312` resets the GUS allocation pointer; lines353–365 initialize the module; the instrument loop at367–415 uploads samples afterward. The complete order is therefore:

```text
initialization0..3
stop sequencing; initialization4 (cold48-record clear)
allocator reset; initialization5 (module0); upload intro samples
initialization6..12 (sound-on/play); start sequencing; intro ticks
stop sequencing; logical shutdown
allocator reset; initialization13 (module1); upload PM samples
initialization14..15 (play); start sequencing; PM ticks
stop sequencing; logical shutdown
allocator reset; initialization16 (module0); upload intro samples again
initialization17..18 (play); start sequencing; finale ticks
logical shutdown; stop sequencing; initialization19..20 (clear/reset)
```

The finale's stop order is deliberately different: released22F6 calls5614 before22F9 clears the playing byte. Module transitions stop at25D8 before25F6 calls5614. The no-write allocator-reset label corresponds to loadinstrument(-1)/71D8 and means allocation block1, not a RAM clear. The source register routine/caller identities are documented independently in `stmik-initialization-route.mjs` and the frozen initialization proof.

## Timing and upload limits

The existing native486 tick/master-volume schedule determines tracker semantics and finite song lengths. The program assigns no absolute timestamp, per-write delay or GF1 service epoch. Source driver cycle offsets and initialization timing must be attached by a separate scheduler. Do not place all commands in a tick at one timestamp and call the result original PCM.

Sample uploads are aggregate per-module ranges. They preserve global addresses, the real oversized Oxx starts, and RAM outside declared ranges. They do not simulate byte-upload timing, DRAM probe writes, readbacks or analog mixer setup. The source's12 unknown heap bytes retain the existing explicit signed-zero policy. No captured unknown byte is imported. The three source loads produce85 uploads and1,184,196 known bytes; the intro samples are loaded again for the finale.

## Independent verification

```sh
node --test tools/verify-gus/gus-program.test.mjs
node tools/verify-gus/compare-gus-program.mjs
```

The comparator streams all925,149 register events from the controlled full trace as assertion targets. It compares voice, register, value and source IP in global order, with no time/value matching to choose a group. It separately checks every generated upload's known-byte digest/address/length against the independent sample fixture. The production generator receives only release bytes and its existing tracker schedule.

`verification/native-stmik-gus-program.json` records48,799 active ticks,21 initialization groups,3 shutdowns,3 upload phases,11 lifecycle labels and48,837 groups overall. All924,193 active +97 shutdown +859 initialization writes match. The report binds the full trace, release pack, code, source call-order files and sample fixture by SHA-256. Focused tests also check original first-two-tick writes, all initialization fixtures, source lifecycle order, termination, unsupported scope and consumer mutation isolation. This standalone module leaves current audible playback unchanged; register equality does not establish PCM or physical-card output equality.
