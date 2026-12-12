# Second Reality (Canvas2D port)

A source-based browser port of Future Crew's *Second Reality* (1993). It uses
exact runtime data from the public-domain source snapshot and released assets;
it is neither a video capture nor an emulator wrapper.

The port is plain JavaScript with Canvas2D indexed framebuffers and AudioWorklet
audio. Normal 486 playback uses a source-driven GF1 synthesizer; other routes
use the S3M replay. It has no build step, WebAssembly, or WebGL dependency.

## Controls

- `Space` — pause or resume
- `Esc` — stop and return to the launcher
- `Left` / `Right` — seek five seconds
- `F` — enter or leave fullscreen
- `Print Screen` — save the current frame as a PNG

Browsers use the first `Esc` press to leave fullscreen; press it again to stop
the demo. Hiding the page pauses audio and visuals. Return to the page and
press `Space` to resume; playback never restarts without a user gesture.

The default route loads a compact copy of the sound-card commands and seek
checkpoints generated from the released score by this port. A worker verifies
them against the release fingerprints. START and seeking anywhere in the demo
are available as soon as those data and the visual assets are ready. The GF1
synthesizer generates audio during playback.

## Programs and options

The launcher represents the release's text setup step. Choosing **START** begins
the selected route directly, without a separate visual START sequence.

The **PART 1 2 3 4 5 U** links expose the entry points accepted by the
released loader. They are also available through the `start` query parameter:

| Value | Program |
| --- | --- |
| `1` | Complete demo (default) |
| `2`–`5` | Released partial starts, including their song and VGA resets |
| `U` | Hidden DDSTARS program |

Other loader and presentation options are exposed as query parameters:

| Parameter | Values | Meaning |
| --- | --- | --- |
| `machine` | `486dx33`, `386dx33`, `ideal` | DOS pacing profile; `486dx33` is the default |
| `looping` | `0`, `1`, `2` | Finish with ENDSCRL; loop without it; or use the finite `/gravis` mode |

`START U` runs DDSTARS until the demo is stopped. The DOS loader used Escape to
return from that program; the browser reserves `Esc` for its consistent stop
action.

## Fidelity and timing

Visual state is derived from the audible soundtrack position. Delayed, skipped,
or repeated browser callbacks therefore cannot change the frame for a given
audio time, and seeking reconstructs the same indexed state as uninterrupted
playback.

Normal, non-looping 486 playback follows independently traced CPU, VGA and
tracker events. It reproduces the completed scans, including partial source
writes and palette/register changes during scanout. Presentation samples the
audible device clock on every display refresh; the monitor's refresh rate
determines which native VGA frames it can show.

Effects stay indexed until presentation. Palette fades, color cycling, VGA
banks, delta animation, and mapping streams therefore retain their source
behavior. Each part keeps its native 320×200, 320×400, or 640×400 raster; CSS
displays the VGA image in a 4:3 stage. Canvas2D presents the reconstructed native
scan as one complete browser frame.

The player authenticates `MAIN/DATA/REALITY.FC`, extracts its embedded S3M
modules, applies the released Skaven tempo patch, and follows the distinct song
routes used by complete, partial, and hidden starts. The normal `486dx33` route
with `looping=0` loads all 925,149 source-generated STMIK voice/reset writes with
independently verified CPU-cycle timing, then renders them through the vendor
GF1 core. It retains one native second per playback second, including loading
silences and the final fade. Other routes, machines and looping modes retain
IBXM playback and their pacing profiles.

The [vendor provider](tools/verify-gus/VENDOR-PROVIDER.md) declares its service
epoch and write-latch policy explicitly; physical-card phase and DAC output
remain unmeasured. The existing application gain is unchanged. A separate
[offline DOSBox-X diagnostic](tools/verify-gus/WAVEFORM.md) reproduces every
sample of the reference WAV, including emulator-specific arithmetic and output
processing. That diagnostic is not the browser synthesizer. Device-rate
conversion, prepared seeks and audible-clock projection are covered by the
[browser transport checks](verification/native-gus-fast-browser-startup.json).

## Repository layout

- `index.html` — launcher and browser entry point
- `js/SECONDREALITY.js` — launcher, controls, and audio-clocked renderer
- `js/TIMELINE.js` — scene routes, loader starts, and tracker-derived cues
- `js/audio/` — source tracker/GF1 synthesis, worker preparation, legacy S3M replay, and AudioWorklet transport
- `js/runtime/` — asset decoders, pacing profiles, and Canvas2D presentation
- `js/parts/` — deterministic effect implementations
- `data/` — exact runtime assets used by the port

## Verification

The [fidelity audit](verification/README.md) records release/source checks,
the 486DX-33 emulator reference, known differences, and reproducible commands.
The normal, non-looping 486 comparison of the integrated browser build records **69,091/69,091 graphical
frame times with zero differing RGB pixels**, using the selected healthy
mini-balls run in place of the original's memory corruption. All **2,586**
healthy mini-balls frames also pass at their own capture times. See the
[current comparison report](verification/native-gus-browser-frames.json) and
[integration validation](verification/native-gus-integration-validation.json).
The earlier [frozen comparison](verification/native-final-001.json) remains
unchanged with its original production fingerprint.

This verifies the pinned DOSBox-X 486 reference. Other machines, partial starts,
physical monitor latency and exact GUS audio waveforms are outside that claim.
Music and visuals share the original sequencer and loader clock.

Run the regressions with:

```sh
node --test tools/verify-source/*.test.mjs tools/verify-alku/process.test.mjs tools/verify-u2a/process.test.mjs tools/verify/native-*.test.mjs
node --test tools/verify-tracker-channels/*.test.mjs tools/verify-gus/*.test.mjs
```

The audio suite includes one-time full-route preparation tests and takes longer
than the small arithmetic tests. See the [worker guide](tools/verify-gus/WORKER.md)
for the real-browser transport check and full preparation audit.

The [native frame comparison tools](tools/verify/native-README.md) compare every
captured frame with zero pixel tolerance. Large local captures and per-frame
metrics live in the ignored `.verification/` directory.

## Credits, provenance, and licenses

*Second Reality* was created by Future Crew: code by Psi, Trug, and Wildfire;
graphics by Marvel and Pixel; music by Purple Motion and Skaven; and additional
design by Abyss and Gore.

The runtime assets come from
[`mtuomi/SecondReality`](https://github.com/mtuomi/SecondReality), whose
[public-domain dedication](https://github.com/mtuomi/SecondReality/blob/master/UNLICENSE)
applies to that source snapshot. The IBXM
decoder's copyright and license notice is retained in
[`js/audio/IBXM.LICENSE.txt`](js/audio/IBXM.LICENSE.txt). These notices apply to
the components they accompany.

This port was made with Codex 5.6 Sol Ultra.
