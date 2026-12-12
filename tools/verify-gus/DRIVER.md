# Released STMIK GUS register generator

`js/audio/StmikGusDriver.js` is a standalone port of the independently verified Python prototype. It generates register **values and order** from logical channel commands. It is not connected to IBXM, replay, the browser or a PCM provider. It computes no instruction timestamps, ISA delays or GF1 write-latch phase.

```js
import { StmikGusDriver } from './js/audio/StmikGusDriver.js';
const driver = new StmikGusDriver();
const result = driver.commit(logicalSlots); // Exactly 16 physical slots.
// Each command: { voice, register, value, sourceIp }.
// A future scheduler must assign independently justified times.
```

Each slot supplies:

| Field | Contract |
| --- | --- |
| `dirty` | Explicit boolean corresponding to source `channelUsed & 128`. |
| `resetPositionCache` | Explicit sequencer note/retrigger intent; sets cache to `0xffffffff`, even if already set or the slot is not dirty. |
| `physicalChannel` | Integer 0–15. Source pan is 2 below 8, otherwise 13. Other table entries are unsupported. |
| `mixedVolume` | Retained source post-sequencer target, integer 0–63. The driver does not recompute it from logical/master volume. Quiet sentinel 64 is driver-owned. |
| `commandPosition` | Unsigned 32-bit sample position, before adding the global GUS RAM base. |
| `sampleEnd`, `sampleLoop` | Unsigned 32-bit endpoints. END's low word zero means empty; LOOP's low word `0xffff` selects one-shot playback. |
| `speed` | Unsigned 32-bit speed; frequency is its right shift by six, truncated to a 16-bit word. |
| `sampleBase` | Unsigned 32-bit source field; its low word supplies the allocated 32-byte RAM block index. |

Slots are in original physical order. Compact logical S3M channels map to `[0,8,1,9,2,10,3,11]`; other slots still matter when dirty. All records are copied and validated before mutation. Input `hardwareVoice`, `rampMode` and `cachedPosition` are rejected: these are private carried state. Input records remain unchanged; the caller supplies fresh dirty/reset intent per commit.

`commit()` returns ordered commands and detached resulting channel state. `value` is the raw 16-bit data-port word; eight-bit registers use its high byte. `sourceIp` identifies the released instruction, not elapsed time. Voice-selection writes and intervening instructions are outside this interface.

The allocator rotates through 16 voices and skips busy voices. Restarting a voice begins its quiet ramp, releases its allocation flag, then allocates a replacement; it does not synchronously mute the old voice. Duplicate volume/address/control writes remain intact. New starts are deferred until all slots have been processed, then emitted twice in ascending hardware-voice order. First allocation bypasses the cached-position store, producing the original's extra restarts without captured-command input.

Addresses use `base = (sampleBase & 0xffff) << 14`, then `(base + (position << 9)) mod 2^32`. No per-instrument clamping or loop normalization occurs. There are 64 real Oxx starts beyond nominal END: PM instrument 5 starts at 61440 versus END 59466, initially reading the next allocation. Upload preparation, known bytes and intermediate partial-address reads remain separate; see the [sample audit](../../verification/native-stmik-gus-samples.json).

`shutdown()` clears and commits all **48** source records. The first 16 retain state; the remaining 32 empty records still traverse allocation and skip busy voices. They cannot be a cursor no-op. A same-position active voice receives zero frequency and source volume target zero; shutdown is not an invented immediate mute. `reset()` initializes cursor zero, no busy voices and channel state `(255,255,0)`, without generating device-reset commands. Audit counters accumulate across resets.

`getChannels()`, `getStatistics()` and `getState()` return detached inspection values. State restoration is not implemented; reconstruct by reset and deterministic logical-command replay. Future checkpoints must include sequencer, driver, GF1, scheduler and resampler together.

Allocation-pressure hardware-status polling is explicitly unsupported. If all 16 voices remain busy when another allocation is required, the driver throws. This never occurs in the complete comparison. Errors may follow earlier internal changes within a commit/shutdown; reset and reconstruct before reuse. Unseen workloads and initialization I/O are outside the verified scope.

## Validation and provenance

```sh
node --test tools/verify-gus/stmik-gus-driver.test.mjs
node tools/verify-gus/compare-stmik-driver.mjs
# Optional positional paths: CACHE.jsonl.gz OUTPUT.json
```

The comparator streams `.verification/stmik-driver-prototype/ticks.jsonl.gz`, extracted by the Python prototype from original post-sequencer observations and independent GUS writes. It checks the compressed cache hash and frozen trace/logical identities first. Only whitelisted logical values and explicit note/Q reset intent enter the driver. Hardware state and register observations are comparison targets. Missing, extra, reordered or different writes fail; incomplete coverage fails while preserving a diagnostic report.

[native-stmik-gus-js-driver.json](../../verification/native-stmik-gus-js-driver.json) records **48,799 commits, 924,193 normal writes, 97 shutdown writes and 2,342,208 subsequent state fields, all exact**. It binds driver, comparator, prototype, fixture and input hashes. Counters are 15,302 allocations, 4,252 empty allocations and 127 deferred cache restarts. Post-shutdown allocator states are source-derived values, not separately observed hardware snapshots.

The [small fixture](../../verification/fixtures/music-gus-driver.json) contains all 65 source volume words and 159 original writes from the first two ticks, plus subsequent original state. Focused tests cover those targets, deferred order across allocator wrap, extra restarts, oversized/global addresses and unsigned masks, empty allocation, full shutdown traversal, explicit pressure failure and invalid input rejection.

The reconstructed `MAIN/STMIK.300` segment is byte-identical to the release: SHA-256 `294f0bcdd96b9ddc9605178e1d954504f4227a7d27e3efee82e30eb56865d92e`. Its 130-byte volume table starts at `0x65de`, SHA-256 `4fcb5c391b718b2ffd4ac659a9a81b4f72d28da1a05b1e04e10b9210a036c2e4`. Routines: volume `0x6660`, dirty commit/deferred starts `0x6818`, channel update `0x6fa7`, reset `0x5614/0x569a/0x7386`, shutdown clearing `0x5625–0x5660`. See the [source audit](../../verification/native-stmik-channel-source.json), [prototype report](../../verification/native-stmik-gus-driver.json) and [hardware audit](../reference-audit/GUS-HARDWARE.md).

Exactness here establishes register generation given original logical inputs. It does not yet establish production sequencer integration, command timing, sample upload, frame-latch behavior, resampled audio or physical GUS PCM equality.
