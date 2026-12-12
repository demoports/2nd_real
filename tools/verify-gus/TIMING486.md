# Source-counted normal486 driver timing

The standalone runtime times all924,290 active/shutdown register writes and48,802 dispatcher endpoints exactly against the controlled original capture. Existing replay, clocks, visuals and browser audio remain unchanged. The859 initialization writes deliberately remain untimed here; initialization timing is a separate component.

## API

```js
import { createTimedNormal486StmikGusProgram } from './js/audio/StmikGusTiming486.js';
const program = await createTimedNormal486StmikGusProgram(realityFcBytes, {
  program: 'normal', pacing: '486dx33', looping: false,
});
for (const group of program) {
  if (!group.timing.supported) continue; // Requires a separate timing model.
  // group.commands[].cpuCycle: absolute original CPU-cycle coordinate.
  // PIC milliseconds = cpuCycle / 12019. Preserve the device's original epoch.
}
```

Authentication uses Web Crypto SHA-256 once; iteration is synchronous afterward. The pack is copied before authentication. Source-program groups retain their detached ownership and explicit lifecycle/upload semantics.

`createNormal486StmikGusTiming(bytes, options)` returns an attacher with `apply(group)`, `getProgress()` and `finish()`. It checks canonical song/tick/kind order. `finish()` requires all48,799 active calls and three shutdowns, including5,376 zero-write active calls. Failed calls do not advance its cursor. It does not claim timing coverage for unsupported groups.

Timed commands add source `instructionOffset`, `ioCycleOffset`, `entryWatchCycleOffset`, integer `cpuCycle`, and `precedingCpuSlices`. Group timing includes `entryCpuCycle`, `endpointCpuCycle`, source instruction/I/O/total costs and slice count. Unsupported initialization/upload/lifecycle groups have `timing.supported=false`, a reason, and no generated timestamp. There is no tick-timestamp fallback. Startup execution remains in the absolute coordinate; song transitions do not reset the device epoch.

## Source path and cycle convention

`StmikGusTiming.js` ports the independently validated basic-block traversal to browser-only code. `StmikGusTimingMicrocode.js` contains the released instruction table. Both regenerate from frozen historical files after checking their hashes. The port preserves the48-record scan, rotating allocator, volume branches, dummy INs and32 deferred-start checks. Unsupported hardware-status allocation polling throws. No Node APIs, reference snapshots, captured registers or captured write times are imported.

The pinned normal core charges one cycle per instruction plus documented I/O delays. The entry watch follows5781's cycle decrement but precedes its instruction-counter increment. The output watch follows the OUT and its I/O delay. Hence source write offset from entry is `cycleOffset-1`; the57A4 endpoint's own next dispatch cancels the entry displacement.

Each measured record stores entry CPU cycle and source instruction counters at positive normal-core slice entries. For slice offset `s` and source write instruction offset `N`:

```text
writeCycle = entryCycle + sourceEntryWatchOffset + count(s < N)
endpointCycle = entryCycle + sourceTotalCycles + count(s <= totalInstructions)
```

A slice before a write's successor has the same completed-instruction counter as that write and must not affect it. The endpoint includes a slice before its own watch. Each slice accounts for the failed `while(CPU_Cycles-- > 0)` check. No IRQ enters a calibrated dispatcher span. The first two shutdowns already execute inside IRQ8 when their entry is observed; preceding caller work lies outside this bounded model.

The profile interns source-generated conditional-branch bitstrings. Fixed direct targets plus conditional outcomes identify the complete traversed path. Runtime compares this identity, instruction/I/O totals, generated commands and resulting driver state. A regression rejects real different paths whose aggregate instruction/I/O costs happen to match. These bits derive from source execution on production score/state, not observed commands or intervals.

## Format and integrity

The profile is859,834 raw bytes encoded as base64:48,802 records,179,871 slices and6,253 distinct paths. No decompression dependency or Window-only `atob` is required. Binary layout:

1. Magic `SRGT`, version1 and canonical unsigned-varint dictionary count.
2. Per dictionary entry: varint branch bit count, then outcome bits (least significant first).
3. Varint record count. Each chronological record: delta entry CPU cycle, instructions, I/O cycles, branch index, slice count and delta slice-instruction offsets, all varints.

There is no per-write timestamp/delay table, register tuple, PCM, captured voice state or fitted offset. The decoder checks canonical base64/varints, safe integers, dictionary uniqueness/padding, exact counts, slice bounds, trailing bytes and call overlap. Decoded records and slice arrays are immutable.

The factory authenticates the exact score and packed profile using SHA-256 and checks source-segment/table fingerprints. Metadata binds live source files, trace, exporter and builder by hash. Imported module text cannot be portably authenticated without deployment-specific fetching: code-byte enforcement therefore belongs to reproducible builder/exporter/comparator/CI checks. Those tools reject changed source files against metadata. Runtime independently rejects changed order and executed branch/cost/command/state behavior. These guarantees must not be confused with self-authentication of loaded JavaScript.

The profile is specific to normal486/nonloop playback of this exact score on the pinned DOSBox-X normal core. It is neither an arbitrary CPU/PIC scheduler nor physical486 timing evidence. Worker preparation may materialize source-generated events; live generator/CPU-continuation serialization is outside this API.

## Reproduce

```sh
python3 tools/verify-gus/build-runtime-driver-timing.py
python3 tools/verify-gus/build-gus-timing-profile.py
node --test tools/verify-gus/runtime-gus-timing.test.mjs
node tools/verify-gus/export-runtime-gus-timing.mjs
python3 tools/verify-gus/compare-runtime-gus-timing.py
```

The port builder needs Python and frozen checked-in traversal/table files, without a compiler, absolute workspace path or particular disassembler. Independent historical table rebuilding remains documented in `MICROPROGRAM.md`. Profile generation additionally needs Node on PATH (override `--node`), the release pack and preserved trace (override `--trace`). Output paths can be overridden for byte comparisons. No emulator rebuild/capture is necessary; historical reports/predictions remain unchanged.

`verification/native-stmik-gus-timing-profile.json` preserves the earlier temporary boundary assessment. Active calls are selected by tick/dispatcher instruction watches; shutdowns by the first full48-slot scan after each final song tick. It retains all eight scans, selected indices3/5/7 and first-two IRQ context. All924,290 strict write-boundary and48,802 inclusive endpoint checks pass.

`verification/native-stmik-gus-runtime-timing.json` independently compares newly generated runtime output against source-selected original calls. Every absolute write cycle, entry/end cycle, instruction and I/O offset has zero residual; all register tuples match. The entire925,149-register trace is counted, with initialization859 explicitly excluded from timing coverage. New predictions live under `.verification/stmik-runtime-timing/`. This timing proof itself claims neither PCM nor physical-card output equality.
