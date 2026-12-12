# Native normal-route music and visual clock

The finite `normal` / `486dx33` route uses one native second per playback second.
Its origin is the first released `_zplaysong` enable at PIC
3972.608370080706 ms. Scene dispatches, completed VGA scans, sequencer calls,
loader gaps, and the terminal volume fade share that clock. Other entry points,
looping modes and machine profiles retain their existing timing; their loader
paths were not observed by this calibration.

`SecondRealityNativeClock.js` stores only observed tick times, volume changes,
and loader dispatch metadata. It contains no image or PCM payload and applies
no media-alignment fit. Its 48,799 tick calls are rounded to the nearest 44.1 kHz
sample (maximum quantization error 11.34 microseconds). Source polling validates
68,977 accumulator additions and tick-counter transitions with zero errors.
The independent tracker audit compares every private next-row/order cursor to
the S3M replay, including seven explicitly checked bootstrap cursor states.

Released STMIK selects the starting pattern in `_zplaysong` but reads its first
notes on the first overflow sequencer call. The three song enables are at PIC
3972.608370080706, 114393.40668940844 and 485891.014477078 ms. Their retained
poll accumulators are respectively 0, 59752 and 38132. Each song therefore has
its own observed silent lead. The two loader gaps and final `_zsoundoff` are
also observed boundaries, rather than fabricated zero-length transitions.
The final MAIN fade writes module volume 63 through 0; each subsequent
sequencer call consumes the current value. Volume zero is written after the
last call, before the final voice shutdown.

Voice shutdown occurs at PIC 990085.5264997088 ms and returns at
990085.6889924287 ms. The last graphics scan completes later, at
990110.4228305183 ms, while BIOS returns to text mode. The finite transport
therefore lasts 43,488,678 samples: the first sample boundary at or after that
scan. This adds a silent visual tail; tick starts, lengths, volumes and actual
voice shutdown are unchanged. The independently verified exit trace and
source derivation are recorded in `verification/endscroll-profile.json` and
`tools/verify-endscroll/README.md`.

## Audio evidence and limits

`native-audio-onsets.json` and the three compressed PCM16 fixtures come directly
from the original lossless GUS WAV. The detector searches each complete snippet
for the first adjacent-sample change greater than one PCM16 unit. It uses no
port-derived search window. Relative to that captured first attack, the replay
is early by 1.44, 114.81 and 1.44 microseconds. Individual original GUS voices
are updated within a sequencer call, whose longest measured span is 0.273 ms;
the JavaScript mixer processes a tick at its captured call boundary.

This is sample-clock/sequence alignment, not waveform identity. GUS and IBXM
have different interpolation, volume quantization and envelopes. Original GUS
output also retains a small decaying DC residue during silent loader gaps;
the replay emits digital silence. `verification/native-pcm-clock.json` retains
all 95 fixed-clock full-song comparison windows for both spectral envelopes
and spectral flux. Broad sustained notes have ambiguous correlation maxima,
including outliers of tens of milliseconds. These diagnostics neither move
the clock nor establish exact per-voice waveform correspondence.

The browser uses its AudioContext output timestamp to project the audible
sample position to the requested display presentation time. With that API,
output latency is already included and must not be subtracted twice. Browsers
without it use reported base/device latency. Device and physical display delay
remain platform-dependent; the offline capture does not measure them.

## Visual routing

Every normal scene receives `processLocalMs` from the same music epoch and its
actual released dispatch. A completed-scan renderer retains its last captured
scan between source observations. The repaired healthy DOTS sequence replaces
the original corrupt MINVBALL run: PLZ remains visible through the three
inherited scans, then DOTS starts 545086 / 12019 ms after the normal MINVBALL
dispatch. Healthy DOTS continues until WATER's first nonblack completed scan at
PIC 415204.8379232881 ms. WATER still receives elapsed time from its actual
383640.23288127134 ms dispatch.

The global regression renders independent PAM, GLENZ, TUNNEL, TECHNO, PLZ and
U2E fixtures at absolute native times, forward and backward. It also checks
44.1/48 kHz transport, device timestamp projection, all-song uninterrupted PCM
against late seek/fade/end windows, and the three captured audio onsets.

## Reproduction

The final read-only trace includes `play_enabled`, `stop_done`, `shutup_done`,
`poll_begin`, `poll_done`, `tick_call`, `tick_done`, MAIN's 64 `fade_step`
writes and four `soundoff_*` boundaries. It preserves all 69,091 original
lossless graphics packets, as embedded in `verification/native-music-ticks.json`.
The observer build and capture configuration are documented in `README.md`.

```sh
python3 tools/reference-timing/build-native-clock.py \
  --trace .verification/reference/trace-music-final/events.jsonl \
  --out .verification/reference/native-clock-calibration.json \
  --audit verification/native-music-ticks.json --require-shutdown \
  --equivalence .verification/reference/trace-music-final/equivalence.json
node tools/reference-timing/build-native-runtime.mjs
node tools/reference-timing/audit-native-tracker.mjs
python3 tools/reference-timing/capture-native-onsets.py \
  --wav .verification/reference/capture/second_000.wav
node --test tools/verify-source/native-clock.test.mjs
```

The optional whole-song PCM diagnostic requires NumPy and FFmpeg. Render with
`tools/reference-audit/render-audio.mjs`, then pass its float32 audio/layout and
the original WAV to `audit-native-pcm.py`. Its output records both input hashes
and every comparison window; no correlation-derived correction enters runtime.
