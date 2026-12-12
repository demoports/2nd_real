# Complete native-clock comparison

This harness renders the normal fixed-486 route at every original captured
frame's independently recorded completion time. It uses the production global
timeline and renderer. There are no audio fits, offset searches, nearest-image
matches, pixel tolerances, or skipped graphical frames.

The pinned normal capture contains 69,091 graphical frames in
`second_001.avi` through `second_013.avi`. DOS text setup/exit streams are
listed explicitly outside the graphical scope. The input raster is preserved.
A 320×400 production raster may duplicate each pixel horizontally to match the
emulator's 640×400 capture; no vertical scaling or interpolation is accepted.

## Reference policy for healthy DOTS

The released normal route has an uninitialized particle cursor that corrupts
resident code. The user selected the healthy original START3 execution as the
reference for this scene. All 2,600 affected normal capture epochs remain in
the primary comparison, but their reference pixels come from the independently
captured healthy execution. The reference is the last completed healthy frame
at the transplanted process clock:

```text
mappedPicMs = normal MINVBALL dispatch
            + healthy captured-frame PIC time
            - healthy MINVBALL dispatch
portTime = (mappedPicMs - native music epoch PIC time) / 1000
```

This reproduces the selected process's actual completed-frame availability.
Its final black frame is held until WATER's independently traced first visible
scan. Every replaced reference is identified in `frames.jsonl` by source
capture and frame number. The report separates unchanged normal-reference
samples from the selected healthy-reference samples.

An additional sweep renders all 2,586 healthy original frame completion epochs
through the same normal global timeline. It ensures no healthy original frame
can disappear between the normal capture's scan clocks. Primary and
supplemental totals are reported separately. The lookup's 1e-7 ms allowance
only accommodates floating-point clock arithmetic; pixel comparison is exact.

## Run

The preserved captures and observer traces live under `.verification/reference`.
Build the manifest and lossless healthy RGB cache once:

```sh
node tools/verify/native-manifest.mjs
node --test tools/verify/native-reference.test.mjs
node --test tools/verify/native-aggregate.test.mjs
```

The manifest validates all frame dimensions, counts, timestamps and source
hashes. It records the original loader dispatches and every native frame epoch.
The healthy RGB cache is approximately 496 MB and remains under `.verification`.
Its complete SHA-256 is checked before use.

Run every stream with two workers, using a new output directory:

```sh
node tools/verify/native-run.mjs --out .verification/native/final-001 --workers 2
```

To investigate a complete individual stream or the supplemental healthy route:

```sh
node tools/verify/native-compare.mjs --file second_009.avi --out .verification/native/probe-009
node tools/verify/native-compare.mjs --healthy --out .verification/native/probe-healthy
```

The individual comparator never truncates a requested stream. It verifies
decoded frame counts and complete RGB frame boundaries. Unexpected dimensions,
nonmonotonic input timestamps, extra decoded frames, early EOF and partial RGB
buffers cannot pass. The tests exercise timing-boundary selection, normalization
restrictions, variable raster rejection and decoder coverage failures.

Every frame's metrics are retained in each stream's `frames.jsonl`. Each scene
gets at most two mismatch examples per stream: the worst frame and the mismatch
nearest its midpoint, with reference, production and difference images.
Dimension failures retain the two native images without inventing a difference
raster. Run status is in `run.json`; per-stream logs remain beside it.

The aggregate report requires all thirteen normal streams and the complete
healthy sweep, identical reference manifests, and one unchanged production
fingerprint. It includes staged, unstaged and untracked production changes.
The comparison harness files are also hashed before and after each stream;
every stream must use the same unchanged comparator, reference decoder, shared
renderer adapter, aggregator, and runner code. Aggregation also checks these
fingerprints against the currently executing tools and records `currentHarness`.
Each summary is bound to its expected stream ID and exact per-stream requested
and completed frame counts. Duplicate IDs, missing reports, incomplete jobs,
and any missing or repeated healthy frame index fail coverage even if the
combined totals happen to match. Every job must also report exact pixels for
the aggregate to pass. Invalid coverage retains its metrics and lists the
reasons in `coverage.validationErrors`; a completed pixel mismatch retains
complete coverage while failing exactness. Regression tests include a duplicate
report set that preserves both headline frame totals while omitting five streams.
An in-progress diagnostic run can retain useful mismatch metrics while code is
being edited, but cannot produce an overall certified pass. A final pass
requires complete coverage and every RGB pixel equal under one frozen code
state. Re-aggregate existing complete results with:

```sh
node tools/verify/native-aggregate.mjs --out .verification/native/final-001
```
