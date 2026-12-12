# Closing-picture verification

The global production renderer matches all603 native END frames exactly:
7 at320×200 and596 at640×400, totaling153,024,000 RGB pixels. It preserves the
inherited white city page, native mode switch, picture fade-in, musical hold,
and fade to black. Process dispatch is PIC541546.8062234794ms and the next
process starts at PIC550148.0284549464ms. There is no fitted timing offset.

The generator validates99,960 DAC components against END.C's integer palette
formulas and the independently decoded picture palette. Two765-component
white uploads precede129 fade-in and64 fade-out uploads of510 components.
Each fade upload occurs during blanking. The582 wait returns independently
identify the129 fade-in iterations,355 intervening hold waits and64 fade-out
iterations. The remaining34 waits cover setup. The first fade-out upload is
at order26,row49. Only170 RGB entries change in each fade; U2E leaves every
other entry white, including255. All picture indices are at most71.

The profile stores603 completed scan timestamps, source palette-pass IDs,
raster heights and observed completed rows (7839 packed bytes). It contains
no pixels or audio. Initial indexed memory comes from U2E's independently
validated terminal state; the400-line mode scans its actual four-plane
backing memory until picture preparation completes. The interrupted200-line
scan has white pixels on both sides of the mode change.

Native epochs are bound by capture/frame identity to the canonical trace;
VGA epochs must match the detailed trace. All4491 checked compressed-video
packets in the observer prefix match the original. Fourteen independent
fixtures exercise the full global music clock in forward/reverse seek order.
Normal non-looping486 playback enables this schedule. Other machines and
standalone starts retain their existing behavior.

Run the normal route through551 emulated seconds using the pinned observer
configuration with `SR_TRACE_PROCESS=21 SR_TRACE_DAC=1`, verify packet
equivalence, then:

```sh
node tools/verify-end/build-profile.mjs
node tools/verify-end/compare-native.mjs
node tools/verify-end/compare-native.mjs --production --fixtures
node --test tools/verify-source/end.test.mjs
```

The first comparison uses the source picture and integer palette formulas
directly; the second uses the production graph at exact native timestamps.
The durable report is `verification/end-process-comparison.json`.
