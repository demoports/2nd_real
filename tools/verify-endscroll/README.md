# Native closing scroll and DOS exit

The normal 486 profile matches all **23,042 graphics frames** from the ENDSCRL dispatch through the final BIOS mode transition: six inherited CRED frames in `second_012.avi`, then all 23,036 frames in `second_013.avi`. The schedule comes from 11,483 source page latches, including the 401-row EGA ring wrap. It stores source scroll positions and presentation phases; it contains no reference pixels.

`verification/endscroll-profile.json` records the generated schedule and trace hashes. `verification/endscroll-comparison.json` records the full comparison: **23,042 exact frames, zero differing pixels**. `compare-native.mjs` uses the global production renderer at canonical trace times, exact RGB equality, and a failing exit status for any difference. The fixture test additionally checks 22 captured frames in both time directions, startup, ring wrap, exit, and the final transport position.

## Reproduce

Run from the repository root with Python 3, Node.js, FFmpeg, the preserved original captures, and the observer traces described in [reference-timing](../reference-timing/README.md):

```sh
python3 tools/verify-endscroll/build-states.py
node tools/verify-endscroll/build-profile.mjs
node tools/verify-endscroll/compare-native.mjs
node --test tools/verify-source/endscroll-native.test.mjs
```

The independent exit audit reads the emulator source as well as the trace and capture. Its default source location is `.verification/reference/dosbox-x-source`; use `--emulator` if the source checkout lives elsewhere:

```sh
python3 tools/verify-endscroll/audit-dos-exit.py --emulator /path/to/dosbox-x-source
```

`--root`, `--trace`, `--capture`, `--emulator`, and `--output` are supported. Relative paths resolve against `--root`; its default is the repository containing the script. `--capture` accepts the capture directory or `second_013.avi`. The default output is `verification/dos-exit-audit.json`. The script records complete SHA-256 hashes for the trace, AVI, decoded and derived RGB, and all eight inspected emulator source files. It asserts both preceding frames are black and compares all 256,000 pixels of the final graphics frame.

## Deriving the final frame

The last graphics frame is `second_013.avi:23035`, captured at PIC **990110.4228305183 ms**. The BIOS has begun changing to text mode, but the renderer is still completing the previous 640×400 graphics scan. The following derivation uses source code and observed VGA state before comparing the resulting image:

1. The BIOS text clear writes little-endian word `0x0720`: space character byte `0x20` and text attribute byte `0x07`. Text odd/even addressing writes these to VGA planes 0 and 1. The clear selects those two planes; the other graphics planes remain clear in the final scroll region.
2. The previous planar graphics decoder reads each byte most-significant bit first. Plane 0 has weight 1, plane 1 has weight 2. For `0x20` and `0x07`, this yields the repeating eight-pixel index sequence **`[0, 0, 1, 0, 0, 2, 2, 2]`**. Text word addressing selects address shift 1, so the old graphics decoder advances by eight linear bytes per group and continues sampling the cleared addresses.
3. The BIOS DAC writes, observed at PIC **990109.4227473168 ms**, assign VGA6 colors `0=(0,0,0)`, `1=(0,0,42)`, and `2=(0,42,0)`. The emulator expands each channel with `(v << 2) | (v >> 4)`, so 42 becomes 170.
4. Memory addressing and the DAC change immediately. Drawing setup is deferred by 1 ms. At that callback, the emulator ends the current render with exactly **28 rows** completed. This also follows independently from the trace clock:

   ```text
   floor(1 + (picMs - verticalMs - horizontalTotalMs / 4) / singlelineDelayMs)
   = 28
   ```

   Here `verticalMs=990109.529113681`, `horizontalTotalMs=0.031777425825`, and `singlelineDelayMs=0.031777556986`. The 640×400 single-scanline renderer starts at `htotal/4`.

5. The capture submits the full source cache. Rows 28–399 retain the preceding completed black frame. Both preceding frames, 23033 and 23034, are independently checked to be entirely black. Filling only the first 28 rows with the derived pattern reproduces **every pixel** of frame 23035.

The derived and reference RGB SHA-256 are both `f4937de0d23944ae74fc38d9aedba1889e70931e525eca6de2bfee43bc459dd5`. The observer run preserves every compressed packet of all 23,036 graphics frames, as recorded by `verification/endscroll-trace-equivalence.json`.

## Emulator source references

These line numbers refer to the instrumented DOSBox-X source files whose hashes appear in `verification/dos-exit-audit.json`, based on source revision `9a9f97e98453ffc8fa5f270ad6a30b57c6f0a4fc`. The release-tag versus binary-version metadata distinction is documented in [reference-timing](../reference-timing/README.md). The observers are read-only and their capture equivalence is checked separately.

| File relative to emulator source | Lines | Relevant behavior |
| --- | --- | --- |
| `src/ints/int10_modes.cpp` | 927–934 | Text-mode clear writes `0x0720` |
| `src/ints/int10_modes.cpp` | 1682–1687, 2010–2030 | Planes 0/1, odd/even addressing, word-addressed mode control |
| `src/ints/int10_memory.cpp` | 59–96 | Font loading temporarily selects plane 2 and restores text addressing |
| `src/hardware/vga_memory.cpp` | 330–382, 602–608 | Odd/even plane selection and little-endian word writes |
| `src/hardware/vga_crtc.cpp` | 47–54 | Text word addressing selects address shift 1 |
| `src/hardware/vga_draw.cpp` | 1171–1190, 1244–1249 | Planar color decoding and address advance |
| `src/hardware/vga.cpp` | 1577–1590 | High-bit-first expansion table |
| `src/hardware/vga_dac.cpp` | 65–82 | VGA6-to-RGB8 bit replication |
| `src/hardware/vga.cpp` | 300–304, 376–385 | Immediate memory-mode change and delayed drawing setup |
| `src/hardware/vga_draw.cpp` | 4094–4112, 4246–4249, 7013–7021 | Scanline progression and sample-clock formula |
| `src/hardware/vga_draw.cpp` | 8321–8328 | Resize completes the partial render before resetting its row count |
| `src/gui/render.cpp` | 491–507 | Full source-cache capture retains the unrendered suffix |

The old display start is still `0x5000` in this frame. The requested start `0` has not latched yet. Font-plane loading occurs outside the old graphics scan region. The subsequent `second_014.avi` is the 720×400 DOS text display and lies outside the demo graphics profile.

This is a result for the calibrated normal route, DOSBox-X normal core, 486/fixed12019, ET4000, and native VGA timing. It does not establish identical mode-transition behavior on every physical VGA card or emulator. The colored lines come from the BIOS transition, not authored ENDSCRL content. Replacing the whole frame with black, treating the requested CRTC address as already latched, using a fixed 70 Hz clock, or expanding DAC values by multiplication alone would each lose observed behavior.

## Silent transport tail

The native replay ends at **43,488,678 samples at 44.1 kHz**, retaining the final graphics scan. This extends the previous transport duration by 1,091 already-silent samples, approximately 24.739 ms. Source voice shutdown remains at PIC **990085.5264997088 ms**, sample **43,487,580**; the sound-off return remains at PIC **990085.6889924287 ms**.

All 48,799 musical ticks and their packed data remain unchanged (`ae1a303ebbab11be22059516f0be1fb6786351412e28b7b0b07ae4655df9243f`). The fixture test verifies the tick boundary, the unchanged voice-shutdown boundary, and exact zero PCM from the sound-off return through and beyond the new transport end. The duration extension changes presentation lifetime without changing active PCM or musical timing.
