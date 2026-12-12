# TUNNEL process and scanout verification

The normal 486 route matches all 1,069 frames owned by TUNNEL, native
`second_004.avi` frames 2554–3622: 68,416,000 RGB pixels, zero differences.
The first eight frames are black during loading. The next 1,061 frames use the
independently validated source-store scanout model. See
`verification/tunnel-process-comparison.json`.

`TunnelEffect.render(screen, localTime, { processLocalMs })` and
`presentationFrame(localTime, { processLocalMs })` use time since the observed
loader dispatch at PIC 158009.30252100842 ms. The most recently completed VGA
scan remains visible until the next completion. Ownership ends at the TECHNO
dispatch, PIC 173285.2897079624 ms. The first drawing page is identified from
the source trace, rather than an image fit. The optional process clock applies
only with `normal486Scanout` and `486dx33`; existing retrace-based callers and
other profiles retain their behavior. Completed VRAM remains separate from
the scanout used for presentation.

Reproduce after collecting the read-only traces described in
`../reference-timing/README.md`:

```sh
node tools/verify-source/build-tunnel-process.mjs
node --test tools/verify-source/tunnel.test.mjs
node tools/verify-source/compare-tunnel-scanout.mjs \
  .verification/reference/capture/second_004.avi \
  verification/tunnel-process-comparison.json
```

The generator consumes the original frame observations and compact source
trace. Its output contains scan completion times and provenance, never captured
pixels. Tests cover independently captured frames, backward seeks, blank
loading frames, completion boundaries, and route/profile isolation. The
comparison decodes every native frame with no shifts, scaling, or tolerance.
