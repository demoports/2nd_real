# Released STMIK GUS driver prototype

This offline Python prototype independently generates the original driver's register commands from logical sequencer inputs. It is not wired into browser playback. The full comparison matches **924,290 writes**: 924,193 normal writes over 48,799 tracker ticks, followed by 97 shutdown writes. Voice number, register, value, duplicate writes, and source instruction order all match. Another 2,342,208 driver-state fields match the following original tick's RAM. The model produces 15,302 allocations, including 127 extra restarts caused by the released first-allocation cache behavior.

The compact results are [native-stmik-gus-driver.json](../../verification/native-stmik-gus-driver.json), [native-stmik-gus-samples.json](../../verification/native-stmik-gus-samples.json), and [native-stmik-gus-upload-equivalence.json](../../verification/native-stmik-gus-upload-equivalence.json). Original tracker trace/control equivalence is independently recorded in [music-channel-trace-equivalence.json](../../verification/music-channel-trace-equivalence.json).

## Inputs and carried state

Logical inputs are the source dirty flag, physical channel, mixed volume, command position, sample end/loop/base, fixed-point speed, and explicit sequencer cache-reset intent. Note resets come from the released note-handler branch at `491E`; Q resets come from the independently validated retrigger branch. An already-FFFFFFFF cache still receives a semantic reset when appropriate. No captured register command is a generator input.

The prototype initializes and carries hardware voice, prior volume target (`rampMode`), cached position, allocation cursor, busy flags, and pending starts. Observed fields supplied by the comparison cache are assertions only: they cannot reseed or replace model state. The following tick's original pre-sequencer RAM provides the output-state comparison. The original sequencer supplies logical inputs here; this does not assert that IBXM already produces those inputs identically.

The source segment is reconstructed from `MAIN/STMIK.300`, SHA-256 `294f0bcdd96b9ddc9605178e1d954504f4227a7d27e3efee82e30eb56865d92e`. Its complete 29,607 bytes independently match the released executable; see [STMIK.md](../verify-tracker-channels/STMIK.md). Important source paths are:

| Released offset | Behavior |
| --- | --- |
| `5781` | Scan 48 logical records, clear dirty bit, dispatch updates, then flush pending starts. |
| `569A`, `7386` | Initialize voice fields and reset busy flags, pending starts, and cursor for each song. |
| `65DE` | Original 65-word logarithmic volume table. Entry64 is a quiet retirement sentinel; entry0 is `5000`, not zero. |
| `6660` | Program volume/ramp bounds, rate9, duplicate current-volume writes, and duplicate ramp-control writes. |
| `6FA7` | Compare current/cached command position. The voice-FF path bypasses the cache store. |
| `6FDE` | Rotate through 16 hardware voices, skipping busy ones. Test the low word of sample end before allocating. |
| `6818` | Flush queued starts in hardware-voice order, retaining both control writes. |
| `5614` | Reset logical sample fields and dispatch shutdown through the same driver. All 48 records are traversed; unused records still affect the allocator cursor. |

The allocation-pressure path at `67D9` needs hardware stop-status reads. It was never reached by this score; the prototype fails closed if it is needed. Register values and instruction order are verified here. Exact PIC-cycle scheduling of those writes and resulting PCM are separate work.

## Sample RAM provenance and read bounds

The sample tool starts from the hash-bound `REALITY.FC`, without taking captured sample bytes as the reconstruction. `MAIN/STARTEMS.C` reads each sample and applies `checkins`: undo any previous continuation, move the tail, then copy 512 forward-loop bytes (including overlapping copies), or fill the nonloop tail with unsigned128. Released `71EE` uploads `max(lengthLow16,512)+64` bytes in 32-byte allocations beginning at block1. `723C` XORs each byte with128 while copying it to GUS RAM.

All 63 sample addresses and **853,602 source-known bytes** match the independent pre-upload snapshots exactly. Twelve bytes were uninitialized DOS heap input and remain explicitly unknown in the source reconstruction. Their observed values are recorded separately, not passed off as source-derived sample data. They belong to Purple Motion instrument33 at offsets4832..4843.

The read audit includes inclusive END plus its interpolation neighbor, and the initial position plus neighbor for every one of the 15,302 allocations. Instrument33 ends at4320 and every observed start is0. Every loop span exceeds the maximum possible 16-bit GF1 frequency step of64bytes, so normal forward wraps stay within the checked interval. All64 initial starts beyond END also satisfy the one-wrap bound: Purple Motion instrument5 starts at61440 while END is59466. Its initial read is from instrument7's known uploaded bytes at offset1888, before wrapping back. The12 unknown bytes lie outside these normal/start read ranges. This check does not assume that Oxx stays within its selected instrument.

Partial high/low address writes require a separate check: seven intermediate states actually point into those12 unknown bytes. [native-stmik-gus-address-transients.json](../../verification/native-stmik-gus-address-transients.json) records the exact intervals, old/new address, and gains. All seven have stopped address and volume controls, volume0 and zero gains at both endpoint writes. They contribute zero under the vendor mute contract and observed DOSBox gains; reachability is not confused with audible output. Another1,022 partial states leave known upload regions. Those RAM bytes are not claimed reconstructed. Across all61,208 address writes, observed gains are zero. No unknown bytes were replaced to force equality.

The upload snapshot observes DS:SI and CX immediately before the released upload call, plus the instrument header and EBX destination. It does not independently trace each physical DRAM write; that mapping follows the byte-verified `723C` loop.

## Reproduce

From the repository root, with the local original release/source and full trace retained:

```sh
python3 tools/verify-gus/stmik-driver-prototype.py --rebuild
python3 tools/verify-gus/stmik-driver-prototype-samples.py
python3 tools/verify-gus/stmik-driver-prototype-addresses.py
python3 tools/verify-gus/stmik-driver-prototype-control.py
python3 tools/verify-gus/stmik-driver-prototype.test.py
```

The cache is `.verification/stmik-driver-prototype/ticks.jsonl.gz`; its sidecar binds the original full trace, logical snapshot file, and compressed cache hashes. The comparison rejects incomplete coverage and mismatches. `--limit` is explicitly diagnostic and cannot set `exact:true`. To reproduce the small original-vector fixture, add `--fixture-out verification/fixtures/music-gus-driver.json` to the full driver command. Tests cover original register/state targets, carried-state tampering, an incorrect volume input, the source quiet sentinel, low-word empty-sample behavior, unsupported allocation pressure, sample read bounds, and modified assets.

## Upload observer capture

The optional observer requires both `SR_TRACE_GUS_UPLOAD=1` and the instruction watch `SR_TRACE_WATCHES=sample_upload:0x12724`. It verifies `CS:B4F IP:7234` and the released call bytes before dumping DS:SI for CX bytes (at most64064), ES:0 for80bytes, and EBX. Generic memory-range limits remain unchanged. It performs no guest writes or mixer advancement.

The old binary, SHA-256, observer include, patch script, and source diff were preserved under `.verification/reference/gus-upload-observer-build/` before rebuilding. The new executable is `dosbox-x-upload-observer` there. `gus-upload-control/` and `gus-upload-enabled/` contain separate configs, invocation manifests, captures, and exit records. Both runs use the same new binary and a115-emulated-second limit. All8,058 video packets (including293 setup-text packets) and all5,071,411 stereo PCM frames match exactly. This establishes observer equivalence for the new build; it does not relabel that build's PCM as an older reference waveform.
