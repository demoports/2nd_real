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

`native-audio-onsets.json` and the three compressed PCM16 fixtures come from
the original trace-enabled GUS WAV. Its complete 44,694,953-sample PCM prefix
is identical to the trace-disabled control. The fixture generator revalidates
all 1,232,153 `audio_block` counters and their integer mixer accumulator with
zero errors. WAV sample coordinates subtract the observed 44-sample capture
offset; mixer initialization at PIC 0.750395 ms is not WAV sample zero.

The original detector searches each complete snippet for the first
adjacent-sample change greater than one PCM16 unit. The replay detector finds
its first nonzero float sample. No port-derived search window is used. Inverting
the original sample accumulator bounds each captured crossing to a 22.7 µs
sample cell. The original-minus-replay differences are **0.255–0.278 ms**,
**0.402–0.425 ms** and **0.287–0.309 ms**, respectively, as recorded in
`verification/native-audio-onsets.json`.

All three replay attacks occur within the corresponding original sequencer
call, allowing only half a 44.1 kHz sample for tick quantization. Each original
threshold crossing lies within that same source tick, but after the call has
returned. The channel/register audit shows that original GUS updates can
follow sequencer return. The maximum measured call duration of 0.273 ms alone
therefore does not bound these waveform detector differences. The sample-cell intervals bound capture coordinates,
not acoustic onset or per-voice interpolation and envelope behavior.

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
End-of-playback waits for that same audible device timestamp, including the
final silent graphics tail. It cannot complete early merely because reported
latency underestimates actual buffering, or while a device timestamp is frozen.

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
  --wav .verification/reference/trace-enabled/second_000.wav
node tools/reference-timing/audit-native-onsets.mjs
node --test tools/verify-source/native-clock.test.mjs
```

The optional whole-song PCM diagnostic requires NumPy and FFmpeg. Render with
`tools/reference-audit/render-audio.mjs`, then pass its float32 audio/layout and
the paired trace-enabled WAV to `audit-native-pcm.py`. Each expected comparison
window uses the validated mixer accumulator, with its expected WAV sample
stored in the report. Its output records both input hashes and every window;
no correlation-derived correction enters runtime.

## Channel and hardware audit

The original order/row check above does not establish channel-state equality.
The baseline audit in `../verify-tracker-channels/`, frozen at revision
`9efe77a`, observes every active call:
48,799 ticks, 390,392 channel states and all 35,840 packed row tokens. Row
inputs, semantic note targets and delayed-note ticks agree. Playback-state
equality fails: STMIK and IBXM differ in effect memory, volume limits and
pitch calculation. In particular, STMIK reuses a shared last-nonzero effect
parameter for E/F pitch slides and D/K/L volume slides; the port can reuse the
wrong speed on F00 after E02 while a sample is audible. The compact
result is `verification/native-tracker-channels.json`.

`verification/gus-waveform-observations.json` records the additional hardware
differences: 16 voices at 38,588 Hz, different panning, overlapping volume
ramps, 127 extra sample restarts, and register writes after sequencer return.
Stopped GUS
voices can output held sample values, so a start-control write cannot by
itself define audible onset. The full new trace/control pair has identical
graphics and PCM; the comparison against the prior build retains its small
execution-time differences and short PCM discrepancy explicitly. Runtime
clock data and production playback were unchanged by that baseline audit.

The subsequent shared-memory fix is recorded separately in
`verification/native-effect-memory-fix.json`. Production now selects STMIK
compatibility through `SECOND_REALITY_TRACKER_OPTIONS`, independently of its
clock/profile. It preserves raw S3M parameter bytes, including effect-zero
rows, and resolves E/F and D/K/L zero parameters from their shared memory.
The full comparison retains 60 memory-state differences caused by missing
source silence retirement, including 48 after reactivation. It does not claim
all active channel state is identical. Pitch rounding, volume limits and GUS rendering
remain separate work; this correction does not claim waveform identity.

The volume-limit follow-up in `verification/native-volume-ceiling-fix.json`
now clamps STMIK channel volume to 63 at assignment and after arithmetic.
Its full-song check eliminates every direct ceiling mismatch and leaves
key-off/dormant state conventions plus K-command timing differences. Generic
IBXM retains its volume limit of 64. Source-derived fixtures verify explicit
volume, instrument defaults and saturation before later slide operations.

`verification/native-k-timing-fix.json` records the separate K/L correction:
the native tick-zero dispatch is a return, so combined volume slides begin
on later ticks even when standalone D slides are fast. All 625 numerical
volume differences remaining after the ceiling fix are resolved; retained
key-off/dormant values and GUS output remain separate checks.
