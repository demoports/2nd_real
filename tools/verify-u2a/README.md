# U2A source-clock verification

The normal 486 intro ship matches **all 1,472 native frames exactly**, both
through its process API and through the full renderer's music clock. Coverage
is AVI002 frames 10–1481, including the entire inherited ALKU hold, palette
installation, queued ship animation and the cleanup into PAM. The comparison
uses unscaled 320×200 RGB and no alignment search. Reports are
`verification/u2a-full-comparison.json` and
`verification/u2a-global-full-comparison.json`.

The calibration is specific to DOSBox-X 2026.12.01, normal CPU core,
486/fixed12019, ET4000, native VGA timing, and the normal nonlooping route.
The read-only instruction/DAC observer retains all 7,275 captured lossless
video packets unchanged against the original reference. Its equivalence and
uncompressed trace SHA256 are preserved in `verification/u2a-profile.json`.

## Source behavior

The actual process dispatch occurs at 84227.06190198852 ms. U2A waits until
Skaven order 11, row 47 before initializing the renderer: the observed gate
releases at 97629.67043847241 ms. The complete preceding ALKU 320×200 page and
palette therefore remain visible for this long loader wait. The old
music-relative presentation clock started the ship too early when used as a
process clock.

The released main function calls `vid_setpal`, which waits for retrace before
uploading its 768 components. The surviving C source instead calls `outp` in a
loop. The release's entire upload was observed in blanking, and every component
matches the production source palette exactly. `verification/u2a-source.json`
records the changed instructions and a separate renderer binding: all 41,408
bytes of the assembler renderer match the source build after zeroing the 41
MZ segment-relocation words. The relocation offsets themselves also match.
This does not claim that the two complete executables are identical.

The observer records 116 completed drawings and queues, 113 copper selections,
and 113 actual VGA page changes. The packed schedule chooses source snapshots
using the queue stores and the later VGA latch, retaining repeated/held frames.
The last selected page is snapshot 504; later queued snapshots 508, 513 and 518
are never displayed. Every selected page is fully drawn before selection.

Cleanup removes the copper callback and copies the background into all four
physical pages. Its first copy modifies the currently visible page. All 96,000
source row entries are validated, including the 800 visible cleanup rows.
The row entry and following row entry bracket every complete write block on
the same side of the actual VGA sample, with no ambiguous row. In native frame
1472, the four planes therefore change starting at rows **6, 32, 56 and 80**.
Those cutoffs are derived from source/VGA observations; no pixels are stored
or used to choose them. The next captured frame contains the complete new
background.

Production stores 17,664 bytes of source snapshot/phase/timestamp records.
Completed-scan timestamps come from the canonical base clock trace; actual
queue/write states come from the packet-equivalent observer run. The
`normal486Scanout` constructor option consumes `state.processLocalMs` and is
limited by the registry to the normal nonlooping 486 route. Calls without that
field retain the old API, including PAM's direct terminal-background seek.

## Reproduce

Use the read-only emulator observer and native configuration documented in
`../reference-timing/README.md`. Run the full normal route through 108 emulated
seconds with these observer settings, and no inherited CS-range setting:

```sh
SR_TRACE_PROCESS=4
SR_TRACE_DAC=1
SR_TRACE_PLANES=1
SR_TRACE_DS_RANGE='0x86:20'
SR_TRACE_BP_RANGE='-64:80'
SR_TRACE_PHYSICAL_FILTER='0x4fac6='
SR_TRACE_WATCHES='animation_gate:0x29d5a,draw_begin:0x29e8a,draw_end:0x2a121,queue_page:0x2a189,copper_select:0x295d4,copper_done:0x29605,cleanup_begin:0x2a616,cleanup_end:0x2a6a7,bg_row0:0x2c294,bg_row1:0x2c3b0,bg_row2:0x2c4cc,bg_row3:0x2c5e8,bg_done:0x2c6f3'
```

Normal runtime MAIN is 292C, its DS is 4FA3, and the assembler renderer is
2B33. DS:0096 is the source snapshot counter; the physical filter records that
word without restricting events. Background hooks record one row per plane,
not each pixel. Verify video packet equivalence before reducing the trace.

The release U2A member is bound to SECOND.EXE by `verification/asset-audit.json`.
Unpack it with Deark's `pklite` then `exepack` modules. The surviving
MAIN/DATA/U2A.EXE needs only the `exepack` step. The audit accepts the fully decompressed
MZ files and verifies their exact hashes before comparing renderer bytes.

```sh
python3 tools/verify-u2a/audit-release.py \
  --released /path/to/released-fully-unpacked.exe \
  --source /path/to/source-fully-unpacked.exe
python3 tools/verify-u2a/reduce-trace.py
python3 tools/verify-u2a/build-profile.py
node tools/verify-u2a/compare-profile.mjs
node tools/verify-u2a/compare-profile.mjs --global
python3 tools/verify-u2a/capture-fixtures.py
node --test tools/verify-u2a/process.test.mjs \
  tools/verify-source/pam.test.mjs \
  tools/verify-source/visu-clipping.test.mjs \
  tools/verify-source/visu-gouraud.test.mjs
```

The 27 independent RGB fixtures are tested forward, backward, after reset,
and by cold seeking. Further tests cover the global music epoch, completed
scan holding, process ownership, partial/looping scope, renderer reuse and
PAM inheritance. Existing U2E geometry regressions still pass unchanged.
