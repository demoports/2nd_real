# ALKU source-clock verification

Normal 486 ALKU reproduces **all 5,609 original graphics frames exactly**:
AVI001 frames 0–5598 and AVI002 frames 0–9. Both the process API and the full
renderer driven by the native music epoch pass the complete RGB comparison.
See `verification/alku-full-comparison.json` and
`verification/alku-global-full-comparison.json`. Native horizontal duplication
is expanded by an integer factor; no images are shifted, filtered, or searched
for a better time. Boot text mode is outside this graphics scope.

The timing profile is specific to the normal route, DOSBox-X 2026.12.01 normal
CPU core, 486/fixed 12019, ET4000 and native VGA cadence. Both read-only observer
runs retain exactly the same 6,013 lossless graphics packets as the original
capture through 90 seconds. `verification/alku-profile.json` preserves these
comparisons and the SHA256 hashes of both uncompressed traces. The full trace
is stored losslessly as `events.jsonl.gz` outside Git.

## Source behavior

`js/parts/ALKU.js` still reconstructs the cards and panorama from the original
font and landscape assets. The native profile records 1,614 source operations:
caption preparation, text clearing, XOR insertion columns and scroll commits.
VGA page/panning values are taken at the actual page latch, independently of
later requested values. The final source position is 320 (the earlier terminal
fix documents the release/source difference).

Every one of 1,208 DAC uploads, or 927,744 components, is regenerated from the
source's integer fade recipes. Every component was observed in blanking, so
no intra-scan palette interpolation is needed. The final caption reaches a
busy loop whose 16-bit counter repeatedly restarts the copper fade without
resetting its fractional accumulator. Signed net fade steps preserve that
behavior, including 8-bit wrap before the DAC's 6-bit mask. Captured palette
bytes are used by the generator only to validate arithmetic; production stores
recipe identifiers and amounts, not palette dumps.

The final cleanup changes from 400 to 200 logical rows. Released MAIN:0756 leaves
plane mask 8 selected; its mode1 copies at 07D0/07E7/07FE use 9FFF:C000, which
aliases VGA BFF0 rather than C000. Consequently 16 prefix bytes from plane3
reach address 0. Until the new line-compare value latches at the next vertical,
row 184 displays those bytes. This accounts for the original 16-pixel artifact
in AVI002 frames 5–7. The pixels are recomputed from source plane memory. The
independently observed close-copper DIS call at 84185.71811298777 ms follows the
CRTC09 write at MAIN:0813 within frame 7; the new split first applies to frame 8.

The production profile contains 89,744 packed timing/state bytes plus source
operations and palette recipes. Canonical completed-scan times come from the
canonical base clock trace. Source observer timestamps determine memory
operations, fades and VGA latching. The opt-in `normal486Scanout` constructor
option uses `state.processLocalMs`; absence of that field preserves the legacy
API used by inherited and partial-start paths.

## Reproduce

Use the read-only observer and native reference configuration documented in
`../reference-timing/README.md`. Run the complete normal route through 90
emulated seconds with:

```sh
SR_TRACE_PROCESS=3
SR_TRACE_DAC=1
SR_TRACE_PLANES=1
SR_TRACE_DS_RANGE='0x9e:6'
SR_TRACE_CS_RANGE='0:20'
SR_TRACE_BP_RANGE='-32:48'
SR_TRACE_PHYSICAL_FILTER='0x7a30e='
SR_TRACE_WATCHES='panorama_begin:0x2a3ae,caption_begin:0x2a490,card_draw:0x2b0b9,fade_begin:0x2b113,fade_submit:0x2b17f,scroll_commit:0x2b662,insert_begin:0x2b7d6,insert_pixels:0x2b8ef,insert_column:0x2b9bd,insert_done:0x2b9e4,clear_begin:0x2b9ea,clear_done:0x2bb84,cleanup:0x2a691,copper_page:0x2c888,copper_palette:0x2c8a9,copper_fade:0x2ceb9'
```

The `fade_submit` hook also observes the busy-wait header. The streaming
compactor discards 14,977,992 repeated polls, while preserving all seven
complete 0–63 fade sequences. A supplemental run captures the terminal fade
restarts and the copper's selected delta pointer:

```sh
SR_TRACE_PROCESS=3
SR_TRACE_PHYSICAL_FILTER='0x7a30e=307|308|309|310|311|312|313|314|315|316|317|318|319|320|321'
SR_TRACE_WATCHES='fade_in:0x2a417,fade_out:0x2a441,copper_fade:0x2ceb9,copper_palette:0x2c8a9'
SR_TRACE_CS_RANGE='0x6b5:4'
SR_TRACE_DS_RANGE='0x9e:6'
SR_TRACE_BP_RANGE='-8:16'
```

Unset DAC/plane observers for this supplemental run. Verify both runs' video
packet equivalence before reduction. The released executable is PKLITE then
LZEXE packed; its SHA256 and checked instruction offsets are retained in
`verification/alku-terminal-source.json` and `verification/alku-process-source.json`.
Runtime MAIN is 2A1C, COPPER is 2C80, and DS is 7A27.

From the repository root:

```sh
python3 tools/verify-alku/compact-trace.py \
  --trace .verification/reference/trace-alku/events.jsonl.gz \
  --output .verification/reference/alku-source.json
node tools/verify-alku/build-profile.mjs
node tools/verify-alku/compare-profile.mjs
node tools/verify-alku/compare-profile.mjs --global
python3 tools/verify-alku/capture-process-fixtures.py
node --test tools/verify-alku/process.test.mjs tools/verify-source/alku.test.mjs
```

The 30 retained process fixtures cover each card/fade, panorama page and caption
transitions, terminal fade behavior, and every cleanup phase. They are checked
forward, backward and by cold seeking. Further regressions verify completed
scan holding, process ownership, unsigned fade carry and route/loop scope.
