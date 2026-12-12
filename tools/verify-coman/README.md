# Normal 486 COMAN page timing

All 2,021 native 320×200 frames match exactly: `second_008.avi` frames
4669–6689, including the ten inherited scans while JPLOGO loads. This compares
129,344,000 RGB pixels with zero tolerance. The terrain arithmetic is unchanged.

The normal route now uses the released program's actual controls and completed
hidden-page schedule. `ComanEffect` enables this with
`{ pacing: '486dx33', normal486Scanout: true }`; `render` receives
`{ processLocalMs }` as its third argument. Ideal, 386 and partial-start routes
retain their existing source schedules. Normal playback holds the completed
page between native flips.

## Independent source validation

The reference is the released `MAIN/DATA/3DSINFLD.EXE`, decompressed with
PKLITE then EXEPACK. The decoded image SHA-256 is
`fc53904eb9fff51032b4c843e6edb8f81bd8ee25acd831a4e1da2db093d86055`.
`released.json` preserves the relevant original instructions and sine table.
The runtime load segment is `2d9f`.

The reducer independently executes the scalar portion of `COMAN/MAIN.C` and
checks all 532,800 arguments passed to 106,560 original ray columns. This
includes every camera position, ray direction and destination address for all
666 geometry iterations. It checks the source's accumulated frame counter,
repeat count, rise value, rotations and final music-row gate. The 669 observed
wait returns include three setup waits and 666 copy waits returning three
retraces each. No image is an input to this validation.

Each completed copy is assigned to its actual VGA page. Before a frame can
select that page, the generator requires its copy-exit timestamp to precede
the frame's vertical epoch. Thus no unfinished copy is treated as a completed
page. Every observed frame is bound by capture identity to the shared
`trace-enabled` native clock; all 2,021 timestamps already equal that clock.

The 10,406-byte production data contains only source rise values, displayed
geometry identities and completed-frame cycles. It stores no reference image
pixels. Rendering still reconstructs source scalar history for a seek and
casts at most one terrain page per render. The same source renderer passes
the fixtures in forward and reverse order.

The observer capture preserves all 6,690 compressed video packets in stream
008 and the first 30 packets of stream009 byte for byte, independently proving
that the additional memory observations did not change the reference images.

## Reproduction

Use the pinned normal-route DOSBox-X 486 normal core, fixed12019 cycles/ms,
ET4000 and native VGA rate. Add these read-only observer options, and capture
through PIC474 seconds:

```sh
SR_TRACE_PROCESS=17
SR_TRACE_BP_RANGE='-48:80'
SR_TRACE_DAC=1
SR_TRACE_WATCHES='control:0x2da78,column:0x32055,copy_enter:0x32092,copy_exit:0x32279'
```

The control watch is after `dis_musplus` and before its result is stored.
The column and copy-entry watches follow their respective BP setup; copy exit
precedes the register-pop epilogue. No guest code is changed.

```sh
node tools/verify-coman/reduce-trace.mjs .verification/reference/trace-coman/events.jsonl .verification/reference/coman-timing.json
node tools/verify-coman/build-profile.mjs .verification/reference/coman-timing.json .verification/reference/trace-enabled/events.jsonl js/runtime/COMAN_TIMING.js .verification/reference/coman-profile.json
node tools/verify-coman/compare-native.mjs .verification/reference/coman-profile.json .verification/reference/capture/second_008.avi .verification/comparison-coman-native
node tools/verify/native-compare.mjs --file second_008.avi --out .verification/native/coman-global-008
node --test tools/verify-source/coman-native.test.mjs tools/verify-source/presentation.test.mjs tools/verify-source/jplogo-scanout.test.mjs
```

The source-only comparison selects the 2,021 COMAN frames and checks complete
decoder coverage. The global comparison also verifies the preceding adopted
healthy DOTS and WATER scenes, using the native-PIC harness's explicit reference
policy. Full frame metrics remain under `.verification`; the durable report is
[`../../verification/coman-normal-486-comparison.json`](../../verification/coman-normal-486-comparison.json).
