# Second Reality (Canvas2D port)

A source-based browser port of Future Crew's *Second Reality* (1993). It uses
exact runtime data from the public-domain source snapshot and released assets;
it is neither a video capture nor an emulator wrapper.

The port is plain JavaScript with Canvas2D indexed framebuffers and an
AudioWorklet S3M player. It has no build step, WebAssembly, or WebGL dependency.

## Controls

- `Space` — pause or resume
- `Esc` — stop and return to the launcher
- `Left` / `Right` — seek five seconds
- `F` — enter or leave fullscreen
- `Print Screen` — save the current frame as a PNG

Browsers use the first `Esc` press to leave fullscreen; press it again to stop
the demo. Hiding the page pauses audio and visuals. Return to the page and
press `Space` to resume; playback never restarts without a user gesture.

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

Machine profiles reproduce the completed pages that a DOS CPU exposes between
VGA retraces. COMAN holds each completed terrain page until the next source
page becomes visible. Presentation samples the audio clock on every display
refresh, preserving authored 70 Hz page changes when the display allows them.

Effects stay indexed until presentation. Palette fades, color cycling, VGA
banks, delta animation, and mapping streams therefore retain their source
behavior. Each part keeps its native 320×200, 320×400, or 640×400 raster; CSS
displays the VGA image in a 4:3 stage. Canvas2D presents complete pages, so
mid-scanline tearing is outside the browser renderer's model.

The player authenticates `MAIN/DATA/REALITY.FC`, extracts its embedded S3M
modules, applies the released Skaven tempo patch, and follows the distinct song
routes used by complete, partial, and hidden starts. The 486 profile applies the
exact GUS soundtrack-rate ratio measured from the reference machine, while the
replay itself retains its canonical 44.1 kHz clock. Output resampling remains
deterministic at other device rates.

## Repository layout

- `index.html` — launcher and browser entry point
- `js/SECONDREALITY.js` — launcher, controls, and audio-clocked renderer
- `js/TIMELINE.js` — scene routes, loader starts, and tracker-derived cues
- `js/audio/` — S3M decoding, replay, and AudioWorklet transport
- `js/runtime/` — asset decoders, pacing profiles, and Canvas2D presentation
- `js/parts/` — deterministic effect implementations
- `data/` — exact runtime assets used by the port

## Verification

The [fidelity audit](verification/README.md) records release/source checks,
the 486DX-33 emulator reference, known differences, and reproducible commands.
The port is not yet certified pixel-perfect: the full native-rate comparison
still fails strict RGB equality despite the corrections documented there.

Run the focused regressions with `node --test tools/verify-source/*.test.mjs`.
The [frame comparison tools](tools/verify/README.md) compare every captured frame
with zero pixel tolerance. Large local captures live in the ignored
`.verification/` directory.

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
