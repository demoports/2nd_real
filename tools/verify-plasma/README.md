# Plasma scanout evidence

`fixtures/scanout-phase.json` records three consecutive native-rate frames of
the released demo under DOSBox-X 2026.12.01, 486, fixed 12019 cycles. The
640-pixel capture is an exact horizontal doubling of 320 source pixels.
The fixture preserves a raw RGB scanline, full-frame RGB hashes, first visible
scanline, and duplicate-pixel phase. It does not fit animation time.

Rebuild it from the preserved capture:

```sh
node tools/verify-plasma/capture-phase.mjs \
  --capture .verification/reference/capture/second_007.avi \
  --first-frame 2324 --count 3 \
  --output tools/verify-plasma/fixtures/scanout-phase.json
node --test tools/verify-source/plasma.test.mjs
```

The evidence distinguishes the current line compare from the previous
interrupt's pel pan. `DIS/DISINT.ASM` assigns callback 1 before retrace and
callback 2 during retrace. `COPPER.ASM` installs `copper1` in slot 1 to upload
`cop_scrl`; `copper2` later calls `pompota`, which sets the current line compare
and queues the next `cop_scrl`. Native frames 2324/2326 begin at row 61 with
pixel groups aligned at x=0; frame 2325 begins at row 62 with groups at x=2.

`verification/plasma-pan-phase.json` records the comparison at an unchanged
animation time before and after fixing that latch order. Remaining pixel
differences require the original program's asynchronous four-pass drawing
schedule; the fixture does not claim complete plasma equivalence.
