# Praxis source-clock verification

All 365 frames owned by normal-route PAM.EXE match the reference exactly:
native AVI002 frames1482–1846, 23,360,000 RGB pixels, zero differences.
See `verification/pam-process-comparison.json`. Coverage includes the inherited
U2A page during palette preparation/music polling, clearing, all40 animation
pages, their independently timed white washes, and the final hold.

The release differs from surviving OUTTAA.C: it retains the prior graphics
mode and explicitly clears VRAM. Its unpacked code is the authority. The
generator validates45 loop iterations,40 completed page updates and34,560
DAC component writes. All45 complete palette uploads occur in blanking and
equal palettes calculated from the FLI asset and original wash table. Frame
selection uses observed page latches and VGA completion times, without image
fits, stored reference pixels, or approximate audio alignment.

`PraxisEffect` accepts `normal486Scanout` and `render(screen, localTime,
{processLocalMs})`, measured from loader dispatch105241.35809967552ms. Other
profiles and retrace-based callers keep their existing behavior.

Reproduce with the read-only observer from `../reference-timing/README.md`:

```sh
SR_TRACE_PROCESS=5
SR_TRACE_DAC=1
SR_TRACE_IRQ=1
SR_TRACE_BP_RANGE='-12:20'
SR_TRACE_WATCHES='pam_gate_passed:0x2a205,pam_init_done:0x2a23a,pam_clear_done:0x2a26a,pam_iteration:0x2a292,pam_page_done:0x2a2ca,pam_palette_queued:0x2a2f7,pam_palette_enter:0x2a78e,pam_exit:0x2a30e'
```

Run the normal route through112emulated seconds. The released image loads at
physical0x292c0. Deark PKLITE decompression yields a512-byte MZ header;
the module provenance binds both packed and unpacked executable hashes.

```sh
node tools/verify-pam/build-profile.mjs
node tools/verify-pam/diagnose.mjs
node tools/verify-pam/diagnose.mjs --production
node --test tools/verify-source/pam.test.mjs
```

Both independent source-page reconstruction and production rendering must
match every captured frame. The checked-in native fixtures additionally
exercise loading boundaries, palette/page ordering, and backward seeks.
