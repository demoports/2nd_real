# Frame verification

These tools run the production effect graph and asset decoders in Node, then
compare its native presented RGB raster with lossless emulator captures. They
need Node 22 or newer and `ffmpeg`/`ffprobe` on `PATH`; no npm packages or browser
are required. Run commands from the repository root.

For the complete normal 486 verification, use the
[native-clock harness](native-README.md):

```sh
node tools/verify/native-manifest.mjs
node tools/verify/native-run.mjs --out .verification/native/final-001 --workers 2
```

It uses recorded guest times, verifies all graphical frame epochs and the
explicit healthy mini-balls substitution, and rejects changing code or missing
streams. The fixed audio-alignment tools below remain historical diagnostics;
their fitted offsets are not used by normal non-looping 486 playback.

```sh
node tools/verify/self-test.mjs
node tools/verify/render.mjs --time 40 --raw --out /tmp/port-frame
node tools/verify/render.mjs --scenes --out /tmp/port-scenes
node tools/verify/compare.mjs --reference /tmp/original.png --candidate /tmp/port-frame/frame-000000.png --common-raster --out /tmp/diff
node tools/verify/compare-capture.mjs --manifest verification/frame-alignment-native.json --out /tmp/capture-diff --jobs 3
```

The batch command requires the lossless reference files at the paths recorded
in the manifest. Its fixed mappings and limitations are in
`verification/frame-alignment-native.json`, backed by
`verification/audio-alignment-native.json`. Determine new mappings from each
new capture's audio and retain the evidence with the report.
`--offset` means the port time corresponding to video PTS zero. The mapping is
`portTime = offset + videoPTS * scaleTime`. Video PTS uses the stream's rational
time base. Song restarts can require separate mappings; summing AVI durations
can lose gaps at video-mode changes. Uncertainty in alignment is not proof of a
rendering defect or a pixel-perfect match.

`render.mjs` accepts `--time`, comma-separated `--times`, or inclusive
`--start --end --fps`. `--program` accepts `1`, `2`, `3`, `4`, `5`, or `U`;
`--machine` defaults to `486dx33`, with `386dx33` and `ideal` also supported.
PNG and a manifest are always written. `--raw` additionally writes RGB8,
RGB6, indexed pixels, and the source arithmetic palette (six-bit DAC values
shifted left two bits). Mid-raster palette events are recorded in the manifest.

By default the tools include the production presentation override. `--page`
selects underlying completed pages instead;
this diagnostic setting is recorded and must not be represented as verification
of the displayed browser output.

Comparisons have zero tolerance. They count changed pixels/channels and report
MAE, RMSE, maximum channel error, and the bounding box of changed pixels. They
do not resize by default. Explicit `--expand-port` permits only integral pixel
and scanline duplication to match an emulator's physical scanout dimensions;
it does not filter, crop, interpolate, reduce colors, or ignore pixels.
`--common-raster` instead permits integer expansion on either side to the larger
width and height. This handles captures that omit physical pixel/scanline
doubling while the port retains it. The reference and port expansion factors
are both recorded; no pixels are discarded. Non-integral ratios still fail.

The video comparator streams every decoded frame, records each result in
`frames.jsonl`, and writes `summary.json` plus the worst reference/port/absolute
difference image and nearest scene-midpoint image for each scene.
`compare-capture.mjs` applies a stored manifest, records gaps/overlaps in frame
coverage across song splits, and checks that all segments used the same
production revision. `--start-frame` and `--frames` explicitly
limit a run. Dimension mismatches fail. Exit status is zero only if all selected
frames are exact. Frame manifests and video reports record the Git revision
and the hash of uncommitted production changes.
Mixed-resolution videos are rejected rather than silently rescaled by ffmpeg;
use separate lossless files for each mode. Missing requested frames, partial
decoded frames, and invalid timestamps fail. Reports enumerate skipped frames.

The self-test validates pixel metrics, integer expansion, lossless PNG
roundtrip, equivalence with production Canvas color conversion, reverse seeks
at 19 scene checkpoints, and an eight-frame synthetic lossless video. It
validates the harness and internal determinism, not fidelity to the DOS demo.

`align-frame.mjs` searches a bounded time window for one reference image and
saves its best match. This is a diagnostic for distinguishing timing from
raster defects; independently optimized matches must not be used as an
all-frame verification score or silently replace the fixed manifest mappings.
