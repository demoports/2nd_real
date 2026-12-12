# Second Reality

[Play the demo](https://demoports.github.io/2nd_real/)

A JavaScript port of Future Crew’s 1993 MS-DOS demo. Canvas2D displays the
original indexed graphics, and an AudioWorklet synthesizes the music as the
demo runs. The default playback target is a **486DX-33 with a Gravis UltraSound**.

## Running the demo

Choose **START** for the full demo. The opening begins with music over a black
screen. The first title appears about 16 seconds in.

| Key | Action |
| --- | --- |
| Space | Pause or resume |
| ← / → | Seek five seconds backward or forward |
| F | Toggle fullscreen |
| Esc | Leave fullscreen, then stop and return to the launcher |
| Print Screen | Save the current frame as a PNG |

Switching to another tab pauses the demo. Press Space to resume when you return.

The **PART** links select the DOS loader’s entry points. The same options work
in the URL, for example [start at the mountain scroller](https://demoports.github.io/2nd_real/?start=3).

| Parameter | Values |
| --- | --- |
| `start` | `1` full demo (default), `2` title, `3` mountain scroller, `4` city, `5` closing picture, `U` hidden starfield |
| `machine` | `486dx33` (default), `386dx33`, `ideal` |
| `looping` | `0` full ending (default), `1` repeat without the final scroll, `2` finite Gravis mode |

Partial starts reproduce the loader’s song and VGA resets. The hidden starfield
runs until stopped. Alternate starts, machine profiles and looping modes use
IBXM for S3M playback.

GitHub Pages serves the root of `main` directly. To run locally, start a static
server from the repository root and open [localhost:8000](http://localhost:8000/).

```sh
python3 -m http.server 8000
```

## How the port works

The effects were translated from Future Crew’s C, Pascal and assembly sources.
They draw into indexed video memory using the original fixed-point arithmetic,
page flips, palette changes and scanline timing. The player reconstructs each
completed VGA scan at 320×200, 320×400 or 640×400 and displays it at 4:3.
Where the surviving artwork differs from the release, the port uses the
released version, including seven credit cards and the closing scroll font.

The default route uses the two S3M modules in `REALITY.FC`, including the
loader’s tempo change for Skaven’s music. The port’s STMIK sequencer and
driver generate timed register writes for the Gravis UltraSound GF1 chip.
The timing model combines instruction costs with measured loader, interrupt
and CPU scheduling boundaries.

To start quickly, the worker loads about 766 KiB of compressed commands and
seek checkpoints. It reconstructs the card’s sample memory from the original
score. A seek restores the nearest checkpoint and synthesizes the remaining
fraction of a second. Browsers without gzip decompression support generate the
same commands and checkpoints at startup.

The renderer reads the audible music position on each display refresh. Both
music and graphics use the first song start as time zero, including the
original loading gaps and ending fade. A slower display can skip VGA frames
without changing which scene belongs at a given time.

## Reference and verification

The reference was the released `SECOND.EXE` running in **DOSBox-X 2026.12.01**
(`5ca87b1`). These settings provide a reproducible approximation of a 486DX-33.

| Component | Reference settings |
| --- | --- |
| CPU | 486, normal core, fixed 12,019 cycles/ms |
| Memory | 16 MiB system RAM |
| Video | Tseng ET4000, native VGA refresh (about 70.086 Hz), frame skip off |
| Audio | Gravis UltraSound with 1 MiB RAM, Sound Blaster disabled, 44.1 kHz mixer |

### Graphics

We captured lossless video and logged the emulated timer at the completion
of each graphics scan. We also traced loader dispatches, page changes and
palette writes, then checked that enabling the trace preserved the video.
For each recorded time we rendered the port at the same elapsed music time
and compared every RGB channel. The only size conversion duplicated each
column of a 320×400 raster when the capture stored it at 640×400.

The default, non-looping 486 run matched **69,091 of 69,091 graphics frame
times with zero differing pixels**. The comparison starts after DOS setup and
includes the last partial graphics scan during the return to text mode.

One part needs a different reference. In the full DOS run, an uninitialized
index in the mini vector balls effect overwrites its own code and cuts the
effect short. The original `SECOND 3` run completes it correctly. We used the
last completed frame from that working run at each of the 2,600 affected
times, holding the final frame until the water scene appeared. We also
compared all **2,586** frames at the working run’s own timestamps. Every one
matched.

### Music and synchronization

Across 48,799 sequencer ticks, the port reproduced all **925,149 GF1 register
writes** in order, with identical voice, register, value and emulated CPU
cycle. The browser uses that schedule to synthesize audio. All **43,488,678
stereo frames** at 44.1 kHz matched an uninterrupted run of the port’s GF1
synthesizer byte for byte, including playback restored from all 988 checkpoints.

A separate check reproduced the DOSBox-X recording sample for sample using
its mixer arithmetic and output processing. The browser models the GF1’s
voice clock and interpolates its output to the device rate. Physical card
timing, analog output and display latency were outside the comparison.

## Credits and sources

*Second Reality* was created by Future Crew. Code by Psi, Trug and Wildfire,
graphics by Marvel and Pixel, music by Purple Motion and Skaven, and additional
design by Abyss and Gore.

The port draws on the [original source snapshot](https://github.com/mtuomi/SecondReality/tree/5ac51c69f590535c0b937c77a6d2e18654b453ea)
and the Assembly ’93 release ([disk 1](https://files.scene.org/get/parties/1993/assembly93/demo/2ndreal1.zip),
[disk 2](https://files.scene.org/get/parties/1993/assembly93/demo/2ndreal2.zip)).
The [public-domain dedication](https://github.com/mtuomi/SecondReality/blob/5ac51c69f590535c0b937c77a6d2e18654b453ea/UNLICENSE)
covers the source snapshot. Martin Cameron’s IBXM decoder is distributed under
[its original license](js/audio/IBXM.LICENSE.txt).

This port was made with Codex 5.6 Sol Ultra.
