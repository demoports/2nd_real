# Complete source-generated GUS timing

`js/audio/SecondRealityTimedGusProgram.js` composes the independently verified active/shutdown and initialization timing components. All925,149 register commands now carry exact original integer CPU-cycle coordinates. The existing component factories, measured profiles and successful reports remain unchanged.

```js
import { createCompleteNormal486StmikGusProgram } from './js/audio/SecondRealityTimedGusProgram.js';

const program = await createCompleteNormal486StmikGusProgram(realityFcBytes, {
  program: 'normal', pacing: '486dx33', looping: false,
});
for (const group of program) {
  if (!group.timing.supported) {
    // RAM/lifecycle groups have no register commands or invented timestamps.
    continue;
  }
  for (const command of group.commands) {
    // Schedule command.cpuCycle, preserving the original device/mixer epoch.
    // PIC milliseconds = command.cpuCycle / 12019.
  }
}
```

Both profiles and the copied release pack are authenticated before the synchronous iterator is returned. The source program generates every register value from the released score and player logic. Active/shutdown times use source instruction costs plus measured dispatcher entries/slice boundaries; initialization times use source costs plus21 measured first-data-write anchors and71 slice boundaries. No captured command stream, per-write delay table, fixed audio shift or PCM is an input.

The output retains the source group fields and command tuple format. Active/shutdown timing exposes dispatcher entry/end cycles; initialization exposes `firstWriteCpuCycle` and `lastWriteCpuCycle`, with `anchorKind:'first-data-write'`. An initialization last data-write is not represented as the routine return time. The wrapper enforces strictly increasing write cycles across all groups and songs.

`createCompleteNormal486StmikGusTiming(bytes, options)` returns a stateful attacher with `apply`, `getProgress`, and `finish`. Unlike the component attachers, it checks the entire normal source route, including every initialization group, start/stop label, allocation-pointer reset, upload phase and final completion label. It rejects duplicates, omissions, wrong active tick order, register commands in untimed groups and unsupported RAM-clear semantics. `finish()` requires48,837 groups:48,823 timed groups and14 untimed groups. These include48,799 active ticks (5,376 with zero writes), three shutdowns,21 initialization routines, three RAM uploads and11 lifecycle labels.

RAM groups remain explicit aggregates with `timing.supported=false`, `uploadTiming:'aggregate-per-module'`, and `clearsOtherRam:false`. The upload policy is retained separately because `timing` now describes coverage. This factory assigns neither byte-write timing nor a routine endpoint to uploads. A consumer choosing the established muted-upload policy may place them after the preceding clear routine's final data write, under its separate all-voices-muted/stopped proof. The wrapper never clears hardware RAM implicitly. Lifecycle events also remain untimed and have no register commands.

## Validation

```sh
node --test tools/verify-gus/complete-gus-timing.test.mjs
node tools/verify-gus/export-complete-gus-timing.mjs
python3 tools/verify-gus/compare-complete-gus-timing.py
```

The exporter verifies frozen active-code fingerprints and binds all composed runtime files plus both profiles. New predictions and export metadata live under `.verification/stmik-complete-timing/`; older successful artifacts are not regenerated.

`verification/native-stmik-gus-complete-timing.json` compares all925,149 original register events in exact global order, checking voice, register, value, source IP and absolute integer CPU cycle. Every cycle residual is zero across924,193 active,97 shutdown and859 initialization writes. The full925,149-event trace hash, prediction hash, both profiles, live code hashes and frozen endpoint-proof hash are recorded. Observed tuples/times are assertion targets only.

Focused tests cover score/scope authentication, rejected prefix mutations without cursor advancement, every loading/lifecycle boundary, required final completion, source-byte ownership, complete counts and strict global write ordering. This standalone composition does not change current browser playback or establish physical-card PCM equality. For component provenance and boundaries, see `TIMING486.md` and the initialization timing audit documentation.
