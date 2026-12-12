# BEG title process verification

All 280 native title frames match through the production global music clock:
38 frames at 320×200 and 242 at 640×400, totaling 64,384,000 RGB pixels with
zero differences. This includes process6 and the retained title during
process7's song load. BEG dispatches at PIC110448.19177968217ms and GLENZ at
PIC114443.27647890839ms. No alignment offset is fitted.

The read-only DAC observer validates all 66,300 component writes against the
source image palette and BEG's integer fade formula. There are32 initial
waits followed by129 fade waits, with passes0–128. The initial upload writes
768 components; each fade writes508 because setpalarea doubles its count
rather than multiplying by3. Only169 whole RGB entries commit. All title
pixels use indices below80. Every fade upload occurs in blanking.

AVI002 frame1884 stops at22 logical rows, as reported by the observer's
linesDone field. The remaining178 rows retain the preceding scan's PAM
palette. Production preserves this interrupted scan, then switches to the
400-line title on AVI003 frame0. White DAC entries make intermediate image
preparation invisible. Independent source reconstruction and production both
match all280 frames, including the transition.

The profile stores only completed-frame times, fade-pass numbers, raster
heights and the interrupted-scan row. It is3640 packed bytes with no captured
pixels or audio. Lookup times come from the canonical trace-enabled capture
by frame identity; VGA epochs must match the detailed trace. The observer
preserves all2166 checked compressed-video frames in the relevant prefix.

Enable with `new BegLogoEffect(asset, inheritedPamPalette, { pacing:
'486dx33', normal486Scanout: true })` and explicit `state.processLocalMs`.
Normal non-looping playback enables this path. Other machines and settled
partial starts retain their existing behavior. Thirteen native fixtures test
global forward/reverse seeks, fades, mode change and song-loading hold.

Run the normal route through115 emulated seconds with the pinned DOSBox-X486
configuration and `SR_TRACE_PROCESS=6 SR_TRACE_DAC=1`. Observer instructions
are in `../reference-timing/README.md`. Verify capture equivalence first.

```sh
node tools/verify-beg/build-profile.mjs
node tools/verify-beg/compare-native.mjs
node tools/verify-beg/compare-native.mjs --production --fixtures
node --test tools/verify-source/beg.test.mjs
```

The generator reads guest events and source assets only. The independent
comparison reconstructs the title and palette formula directly. Production
comparison runs the effect graph at canonical timestamps, with only integer
horizontal duplication to match the640×400 capture. The durable report is
`verification/beg-process-comparison.json`.
