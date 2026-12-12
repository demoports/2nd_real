# Released active-driver timing microprogram

`stmik-driver-timing.mjs` traverses explicit basic blocks of the released STMIK driver from `5781` up to, but not including, `57A4`. Its inputs are the production sequencer's sixteen logical records and a copied `StmikGusDriver.getState()`. It generates register values, instruction counts and instruction-relative cycle offsets. Captured write times, commands and channel snapshots are never inputs to this generator.

This is a bounded execution model for the selected DOSBox-X normal core, not a physical 486 latency table or a complete emulator. The timing model is separate from the existing production driver; no production file or previous proof was changed.

## Source and execution costs

`build-driver-microcode.py` reconstructs the source segment from `MAIN/STMIK.300` and verifies SHA-256 `294f0bcdd96b9ddc9605178e1d954504f4227a7d27e3efee82e30eb56865d92e`. It disassembles five actual code ranges independently, avoiding the volume table that misaligns a naive whole-segment linear disassembly. The generated table contains 1,249 instructions, their original bytes, addresses, operations and costs. It records the disassembler version, source-range hashes, builder hash, emulator revision and actual local patched source hashes. The source device-2 table entry at2A73 selects6270; the checked installation code2AE5–2AF7 stores that offset and CS into the far pointer2A6A. Function-table entry `632B + 2*10` independently resolves to `6818`.

In the timing capture checkout, `src/cpu/core_normal.cpp:175` decrements `CPU_Cycles` once before each instruction, and line194 increments the instruction counter. Operand/segment prefixes restart opcode decoding without another dispatch (`prefix_none.h:65`, `:348`, `:1335`). None of these bounded blocks executes a string operation, SS load, callback, privileged instruction or another special cycle adjustment. Calls, returns, taken and untaken branches each cost one dispatch in this model.

`src/dosbox.cpp:287` initializes the ISA bus to `25,000,000/3` Hz, and line1909 selects `std8.3` by default. `src/hardware/iohandler.cpp:568–586` derives byte/word delays by flooring 8.5/5.5 ISA transfer clocks: 1,020/660ns. With `CPU_CycleMax=12019`, source lines410–424 give:

```text
IN extra cycles  = floor(12019 * delayNs / 1,000,000)       = 12 or 7
OUT extra cycles = floor(12019 * delayNs * 3 / 4,000,000)   = 9 or 5
instruction cost = 1 + applicable I/O extra cycles
```

These costs assume `last_callback == 0`, as independently checked at every compared register write. Every channel-select and register-index OUT is counted, including writes that do not change audio state. Each duplicate-write delay includes its eight `IN AL,DX` operations from port0300; their values are saved over and never influence a driver branch. Source extra cycles are calculated from these equations, not inferred from elapsed capture intervals.

## Basic-block and branch specification

Addresses below are source-segment instruction offsets. Each explicit `block(start,last)` includes its last instruction and must end at any control transfer; crossing an unmodeled internal branch/call/return is rejected.

| Path | Branch and execution contract |
| --- | --- |
| `5781–5788` | Set DS=CS, SI=0DA0 and CX=48. |
| `578B–578F` | Test source dirty bit for each of 48 records. Clean records take the branch to579C. |
| `5791–5797`, `579A–579B` | Clear dirty, save CX/SI, call2BE7; restore them after the call. |
| `579C–579F` | Add96 to SI and execute LOOP, including the final untaken loop. The unused higher 32 records are clean in active playback. Shutdown marks all 48 dirty, and their allocations really traverse the busy map. |
| `2BE7–2BF2`, `6270–6277` | Enabled-driver check; set function 10; far call the installed6270 entry; shift/check BX and call the source table's6818 target. `627C` performs RETF and `2BF7` returns to the scan. |
| `6818–681A` | Nonzero SI enters6FA7 for a channel; zero SI runs deferred starts. |
| `6FA7–6FAE` | VoiceFF branches directly to allocation, intentionally bypassing cached-position store. |
| `6FB0–6FC3` | Select current hardware voice, compare the full32-bit cache and command position. Equality enters the existing-voice update71A9. |
| `6FC7–6FD8` | Store new command position, call6660 to ramp old voice toward sentinel64, then mark old voice free. |
| `6FDE–7007` | Load rotating cursor; increment, wrap at16, probe busy byte. Busy probes execute LOOP. The first free candidate is stored as cursor, then the low word of sampleEnd is tested. Exhausting 16 busy voices would call hardware-status routine67D9; the prototype rejects this unexercised path. |
| `7009–7014` | Empty sample: free candidate, set voiceFF, jump to71CC. |
| `7017–70CA` | Allocate, stop, zero volume twice, set source pan, stop again, write END; test one-shot loop sentinel. |
| `70CC`, `70CF–7180` | One-shot clears loop address before global-base addition; otherwise retain loop. Write loop, current position twice, speed; test full sampleEnd. Active allocations already guarantee nonzero low word, so the zero-end branch cannot be taken. |
| `7182–718C` | Queue control0 for one-shot or8 for looping. |
| `718C–71A7` | Choose initial ramp target2 only for logical volume1, otherwise1; call6660 with requested mixed volume; jump to common return. |
| `71A9–71CB` | Existing voice: write frequency, preserve target volume, call6660 with carried ramp target, restore AX. |
| `71CC–71CD` | Restore DI and return. |
| `6660–6664` | Equal old/new logical ramp targets return immediately. |
| `6665–6682` | Store target; look up both source volume-table words. Equal words branch to673D; lower old word branches to6709; greater falls through6686. |
| `6686–6708` | Downward ramp writes bounds/rate/current twice/control twice, with both dummy-read delays. |
| `6709–673C`, `673D–678B` | Upward path writes bounds/rate, then current twice and control twice. Equal table words skip bounds/rate. |
| `57A1`, `2BF8–2C05`, `6270–6277` | After all 48 records, call final function 10 with SI=0 through the same far dispatcher. |
| `681E–6825` | Select register0 once even when nothing is pending. |
| `6826 + 60*v` through `6861 + 60*v` | For every voice v=0..31, perform both source byte loads and sentinel test. Pending voices clear the byte, select voice, write control twice with eight dummy reads between. Other voices skip the body. |
| `6FA6`, `627C`, `2C0A` | Return from deferred scan, far wrapper and caller, stopping before57A4. |

## Clock convention and independent results

`cycleOffset` counts uninterrupted source cycles from immediately before5781's dispatch through the data OUT's existing I/O delay. `instructionOffset` counts dispatched instructions, and `ioCycleOffset` counts only added I/O cycles. The generic entry watch occurs after5781's one-cycle decrement but before its instruction-counter increment. Therefore `entryWatchCycleOffset = cycleOffset - 1`. The57A4 endpoint watch has already charged its own next dispatch; that cancels the entry displacement, so its expected elapsed cycles equal the microprogram's total.

The full production-input replay matches all 924,290 original writes, including 97 shutdown writes. Its carried allocator/channel state matches 3,172,130 fields against the production driver; all 48,799 active ticks, including 5,376 with no audio-register writes, are counted. The paths execute 32,039,592 normal instructions and 34,676,756 additional I/O cycles across active calls and shutdown. These are uninterrupted source costs, not a prediction of absolute playback time.

The independent 115s timing capture checks 47,304 writes and 5,275 complete active dispatcher invocations. Every predicted instruction-count offset and I/O-cycle offset matches. Raw elapsed-cycle residuals range0–33 at writes and0–34 at endpoints. Independently counting logged normal-core slice entries removes every residual: the failed `while(CPU_Cycles-- > 0)` condition charges one extra cycle. No IRQ entered a compared commit. Slice observations are validation data only; they do not become microprogram inputs or a fitted delay.

The separate full-route reducer checks all 924,193 active register writes and all 48,799 active dispatcher endpoints against the controlled 991s capture (trace SHA-256 `bec18b0ff0df8bcf713154a6226dd389abb1298d83e3cdb4d9d3fad58d03e26a`). Every instruction and I/O offset matches, and every elapsed residual equals the observed slice count; no IRQ enters these commits. That historical report excludes the additional 97 shutdown writes, which now have a separate source-selected timing proof below. The model starts at driver entry, excluding sequencer execution, caller overhead before5781, initialization/upload routines, post57A4 callbacks, and global frame-service epoch. It does not synthesize PIC event slices or IRQ execution. Allocation-pressure polling, disabled-driver initialization, and other unobserved source branches are outside its timing contract. No DAC waveform or physical hardware timing equality is claimed.

## Independent shutdown selection

`compare-driver-timing-shutdown.py` identifies invocations from instruction watches alone. Source5614 clears all48 records,564D marks each dirty, and5685 advances by96 bytes. The dispatcher5781 then visits channel6FA7 with `DS=CS` and `SI=0DA0+96*slot` for slots0–47. Exactly eight such full scans occur among68,987 dispatcher calls: three before active music, two after intro, two after PM, and one after finale. The first full scan after each final active song tick is the source shutdown; later scans initialize the next module. Register values, write counts, and timestamps are not selection criteria.

The first two shutdowns run inside IRQ8: source5692 executes `STI`, then calls4AA0 before its explicit dispatcher call5696. An interrupt delivers the already-dirty records first. The trace's enclosing IRQ resumes at4A26 for intro and4AAE for PM. Selecting only the foreground5696 caller would miss these shutdowns. The finale executes in the foreground. No additional IRQ enters any selected dispatcher span.

The new `verification/native-stmik-gus-driver-timing-shutdown.json` preserves all eight scans and selects indices3,5,7. All42+40+15 register writes and three endpoints match the unchanged historical predictions, including instruction counts and I/O delays. The endpoint elapsed residuals12,13,8 cycles are exactly the independently logged normal-core slice entries; removing those observed slice costs leaves zero residual at every write and endpoint. The report hashes the full trace, original prediction stream, reconstructed source segment, checked selector opcodes, and comparator. It neither changes the historical active/prefix reports nor supplies observed timing to the generator.

## Reproduce

```sh
python3 tools/verify-gus/build-driver-microcode.py --emulator-source /path/to/pinned/dosbox-x-gus-timing
node tools/verify-gus/compare-driver-microprogram.mjs
python3 tools/verify-gus/compare-driver-timing-prefix.py --fixture tools/verify-gus/driver-timing-fixture.json
python3 tools/verify-gus/compare-driver-timing-full.py
python3 tools/verify-gus/compare-driver-timing-shutdown.py
python3 tools/verify-gus/driver-shutdown-selector.test.py
node --test tools/verify-gus/driver-timing.test.mjs
```

Generated predictions and reports default to `.verification/stmik-driver-timing/`. The first-two-commit test fixture contains independent trace counters; runtime code does not import it. The prior driver, channel and scheduling reports remain frozen.

The independently regenerated reports are preserved as `verification/native-stmik-gus-driver-microprogram.json`, `native-stmik-gus-driver-timing-prefix.json` and `native-stmik-gus-driver-timing-full.json`. They bind the generator, production inputs and predictions by SHA-256; the timing reports bind those predictions to each capture and comparison tool.
