# Browser-safe initialization timing

`createNormal486StmikInitializationTiming(pack, options)` in
`js/audio/StmikGusInitializationTiming486.js` authenticates `REALITY.FC` and the
compact execution profile with Web Crypto, then returns a synchronous
`apply(group)`, `getProgress()`, `finish()` interface. It accepts the normal,
486dx33, nonloop scope. `apply` attaches `cpuCycle` to initialization commands;
other recognized program groups are returned unchanged so an independent
active/shutdown timing attacher can retain its own results.

The complete source-generated program comparison matches all **859
initialization command tuples and absolute CPU cycles** against the independent
original observations. It leaves the other 924,290 command writes unchanged.
The [runtime report](../../verification/native-stmik-gus-initialization-runtime.json)
binds the implementation, score and independent assertion fixture. Seven
focused tests cover the source traversal, every initialization write, score
and profile authentication, malformed calibration, atomic rejection, detached
results, and preservation of other groups.

```js
const initializationTiming = await createNormal486StmikInitializationTiming(pack);
for (const group of sourceProgram) {
  const timed = initializationTiming.apply(group);
  // Only initialization groups gain times here. Other timing is separate.
}
initializationTiming.finish(); // requires all 21 groups / 859 writes
```

## Source model and calibration

`StmikGusInitializationTiming.js` is generated from the frozen independently
audited instruction traversal. Its browser-safe microcode contains released
instructions and source costs, not observed register values or timestamps. It
reuses the active-driver source microcode for the 48-record cold clear and
checks the two source fingerprints agree. The 167 additional decoded
instructions cover the initialization routines. The underlying
[audit](INITIALIZATION-TIMING.md) checks every instruction/I/O offset and slice
cost against the complete controlled trace.

`StmikGusInitializationTiming486Profile.js` contains only 21 first-data-write
anchors and 71 source-instruction slice offsets, plus provenance. There is no
captured per-write delay or value table. The other 838 write times follow from
the released instruction paths. `apply` also regenerates the register values
from `StmikGusInitialization.js`, validates the caller's tuple order, and retains
the source selected-voice latch across groups.

The profile decoder validates count, routine order, source fingerprints,
integer bounds, sorted slice offsets, nonoverlapping groups and complete
coverage. Rejected calls do not advance the cursor. Returned command objects
are detached from retained state, and `finish()` rejects partial execution.
The public decoder allows independent corruption tests; the production factory
uses only the bundled authenticated profile.

## Boundaries

Timing metadata exposes `firstWriteCpuCycle` and `lastWriteCpuCycle`. It does
**not** expose a routine-entry or routine-return time. Return tails and
inter-group delays were outside the frozen within-group audit and are not
invented here. An aggregate sample-upload policy may explicitly place uploads
after the final clear-register write; it must not relabel that point as an
observed routine completion. RAM upload scheduling remains outside this helper.

Absolute anchors and CPU slice placement calibrate one pinned DOSBox-X normal
core execution. They do not establish physical 486 timing, GF1 voice service
phase, a hardware reset epoch or an analog waveform. This helper is standalone;
it does not change audible playback, the browser audio graph or the UI.

Reproduce the browser files and compare the full generated source program:

```sh
python3 tools/verify-gus/build-runtime-initialization-timing.py
node --test tools/verify-gus/initialization-runtime.test.mjs
node tools/verify-gus/compare-initialization-runtime.mjs
```

The builder requires the previously reproduced local initialization profile
and rejects changed source traversals, microcode, score-value generator or audit
provenance. `--output-directory` supports independent regeneration without
overwriting the checked files.
