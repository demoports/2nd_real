# Native credits verification

The normal 486 path reproduces all 7,794 CRED.EXE frames with zero differing RGB pixels: 21 inherited 640×400 black scans and 7,773 active 320×200 scans. The runtime profile contains original process clocks, card identities, scanout start addresses, display pitches and split reset rows. It contains no captured pixels or image-derived alignment.

`CREDITS/MAIN.C` writes the full 32-row FONA text through `tw_putpixel` with a 320-pixel memory pitch. `CREDITS/TWEAK.ASM` configures a 640-pixel display pitch. The 160×100 picture starts at memory address 128400, then advances 640 bytes per source row. Reconstructing this memory and following the observed VGA scanout preserves horizontal panning, wraparound text and the actual split behavior. Only the normal 486 renderer with explicit `state.processLocalMs` uses this profile; authored rendering, partial routes and other machines retain their existing pacing.

## The nine double-split frames

`tw_setsplit` writes CRTC register 18h before overflow register 07h. During nine exits, the low-byte update temporarily changes the line comparison to 2 before bit 8 restores it to 258. DOSBox-X samples this value per line, and its cached split can still be 1 after the register itself has become 258. The read-only `vga_split` observer records actual address resets at output rows 1 and 129 in frames 715, 1087, 2564, 3303, 4047, 5526, 6638, 7008 and 7747 of `second_012.avi`. A single split calculated from the final register value misses those frames.

The reducer consumes actual `vga_scanout` and `vga_split` callbacks. It validates the VGA starting address against the latched start/panning, the 640-byte row pitch, ordered 768-component palette uploads and the released 362-wait card loop. All 7,794 completed frame timestamps exactly equal the canonical reference trace. Observer-on capture has 8,505 compressed video packets identical to the uninstrumented reference, covering both complete credits streams and the following scroll prefix.

All source palette components addressed by reconstructed VRAM agree with the port's asset palette. Several released picture allocations contain unrelated bytes beyond their retained palette length; the original uploads those bytes into unused DAC slots. The audit records these unused-component differences separately. The RGB comparison still checks every pixel without masking or tolerance.

## Reproduction

Run from the repository root with the pinned reference artifacts in `.verification/reference/`. The DOSBox-X trace configuration is the native normal-route configuration plus `SR_TRACE_RASTER=1`, `SR_TRACE_DAC=1` and `SR_TRACE_PROCESS=22`; the observer installer is in `tools/reference-timing/`.

```sh
node tools/verify-credits-native/build-profile.mjs \
  .verification/reference/trace-credits-raster/events.jsonl \
  .verification/reference/trace-enabled/events.jsonl \
  js/runtime/CREDITS_TIMING.js \
  .verification/comparison-credits-native/profile.json

node tools/verify-credits-native/compare-native.mjs \
  .verification/comparison-credits-native/profile.json \
  .verification/reference/capture \
  .verification/comparison-credits-production

node tools/verify-credits-native/build-fixtures.mjs \
  .verification/comparison-credits-native/profile.json \
  .verification/reference/capture \
  tools/verify-source/fixtures

node --test tools/verify-source/credits-native.test.mjs \
  tools/verify-source/endscroll-native.test.mjs

node tools/verify/native-compare.mjs --file second_011.avi --out .verification/native/credits-global-011
node tools/verify/native-compare.mjs --file second_012.avi --out .verification/native/credits-global-012
```

The 35 independent RGB fixtures include each double split and both adjacent frames, loading, the mode change, entrance, hold, card change and terminal page. Tests render them forward and backward locally and through the global native clock, and verify explicit clock opt-in and final-page inheritance. The full global runs compare 617/617 and 7,779/7,779 frames exactly, including the neighboring closing picture and scroll startup; their production and harness fingerprints remain unchanged. The durable report is `verification/credits-normal-486-comparison.json`.

`build-states.py` and `diagnose.mjs` retain the earlier final-register diagnostic. That model intentionally lacks actual split callbacks and reproduces the nine failures above; it is not the runtime profile or a passing verification path.
