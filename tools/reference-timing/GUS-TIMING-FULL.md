# Full-route GUS timing observer validation

The [full report](../../verification/native-stmik-gus-timing-full.json) covers the complete normal route through final sound shutdown and return to DOS. It uses the already validated timing-observer executable from the [prefix audit](GUS-TIMING.md); no new emulator build or production clock change was made.

The 991-emulated-second observer-off/on pair has identical compressed video packets and AVI audio in all 15 files: 69,445 total video frames, including all 69,091 demo graphics frames. The complete, equal-length stereo PCM streams contain 43,703,011 frames and are byte-identical. The manifest binds the identical executable, arguments and observer flags. The exact runner used is preserved as `.verification/reference/gus-timing-observer-build/capture-runner-full-used.py`.

The trace contains all 48,799 active sequencer calls, 925,149 register writes and 68,987 dispatcher entries. It includes the final master-reset write at PIC 990085.6865795823 ms and continues through PIC 990999.0000832016 ms. The reducer requires the expected full call/write counts, all graphics files, every fixed-path instance and terminal reset; the earlier prefix capture is rejected as full coverage.

Each source-counted path occurs 15,302 times. Every interval satisfies both independent equalities:

```text
elapsed cycles = source instruction cost + source I/O cost + slice-ID change
elapsed cycles = observed instruction-count change + observed I/O debit
               + slice-ID change
```

| Released path | Source cycles | No intervening slice | One slice | Two slices | Unexplained residuals |
| --- | ---: | ---: | ---: | ---: | ---: |
| 7037→7048 | 20 | 14,235 | 1,067 | 0 | 0 |
| 7048→7060 | 117 | 10,407 | 4,845 | 50 | 0 |
| 711A→712A | 20 | 14,490 | 811 | 1 | 0 |

All 1,069,818 native callback requests and within-callback fractional/buffer transitions match the source control-flow model. All 38,262,430 generated native frames are consumed by the mixer. These counts are distinct from output samples and audible onset: interpolation retains look-ahead. The trace includes 1,065,867 callbacks at the emulator's 38,588 Hz rate and 3,951 at 44,100 Hz around initialization/reset.

The [observer documentation](GUS-TIMING.md) explains the passive hook phases and original reset ordering. Initial mixer history, rate transitions, final reset state and generated/consumed counters are retained. Between-callback PIC/mixer scheduling is still observed input, and the three fixed paths do not by themselves prove every dispatcher branch. This report does not claim an autonomous production scheduler, physical 486 timing, or a physical GF1 service epoch. The vendor core's rational 617400/16 rate remains separate from this emulator's rounded rate.

The 7,254,328,277-byte trace and media remain under `.verification/reference/gus-timing-full/`. A disk guard checked capacity every ten seconds and would stop the capture group below 1 GiB; its minimum observed free space was 2,730,344,448 bytes. No older capture, executable, build tree or frozen report was deleted or overwritten.

```sh
python3 tools/reference-timing/analyze-gus-timing-full.py
```

The report binds the full trace, manifest, strict runner snapshot, build provenance, reducer and independent original driver/scheduling coverage reports. Raw times remain validation targets; they are not copied into production scheduling offsets.
