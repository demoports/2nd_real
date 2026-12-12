# Reference and audio audits

These scripts inspect exact asset provenance and locate captured audio on the
port's timeline. They do not certify pixel perfection. The frame comparison
tools live in `../verify/`.

The asset audit remains current. The audio-alignment workflow below describes
the initial fixed-rate diagnostic. Normal non-looping 486 playback now uses
the [observed native clock](../reference-timing/NATIVE-MUSIC.md), with the
original mixer sample accumulator for PCM evidence. Its frame verification
uses [recorded guest times](../verify/native-README.md), without fitted offsets.

The recorded audit used the original source revision
`5ac51c69f590535c0b937c77a6d2e18654b453ea` from
<https://github.com/mtuomi/SecondReality>, the two released `2ndreal1.zip` and
`2ndreal2.zip` archives, and Deark revision
`e294a6e8348bd93f9a9305bb5f67d0042db4b791` from
<https://github.com/jsummers/deark>. Build Deark with `make`; the asset audit
requires its PKLITE and LZEXE unpackers. Python 3, Node, and FFmpeg are also
required. The audio alignment additionally requires NumPy.

Run from the repository root. The current checkout keeps downloaded references
under the ignored `.verification/reference/` directory; substitute paths if
your references are elsewhere:

```sh
python3 tools/reference-audit/audit-assets.py \
  --source .verification/reference/original-source \
  --release1 /path/to/2ndreal1.zip \
  --release2 /path/to/2ndreal2.zip \
  --deark /path/to/deark/deark \
  --output verification/asset-audit.json

node tools/reference-audit/render-audio.mjs \
  /tmp/port-audio.f32 /tmp/audio-layout.json

python3 tools/reference-audit/align-audio.py \
  --port-audio /tmp/port-audio.f32 \
  --layout /tmp/audio-layout.json \
  --wav .verification/reference/capture/second_000.wav \
  --avi-dir .verification/reference/capture \
  --reference-label 'DOSBox-X native VGA cadence, 486, fixed12019, ET4000, GUS' \
  --output verification/audio-alignment-native.json
```

Only use finalized captures: DOSBox writes WAV/AVI lengths when closing the
files. `render-audio.mjs` emits native-endian float32 on this little-endian host;
the alignment reader expects little-endian float32 mono at 11025 Hz.

The asset audit checks every port file with an original-source counterpart,
the release soundtrack, seven embedded credit cards, the released end font,
the released cube spline and sine tables,
and all 41 FLI display-frame index arrays against FFmpeg. The trailing FLI loop
delta is recorded separately. The original `PACK.C` container algorithm extracts
released members without executing DOS code. Executable differences are recorded
separately: released U2E matches after PKLITE decompression; released U2A is a
different build. Disassembly of the released build calls `vid_setpal(cp)`, which
waits for vertical retrace. The snapshot instead uses the direct `outp` loop at
`VISU/C/U2A.C:244–246`; it writes the same palette without that wait. This is a
setup-timing difference. The exit status reports asset checks, not executable
equivalence.

The alignment model is:

```text
capture WAV seconds = slope × port canonical seconds + intercept
port canonical seconds = port output seconds / (28799 / 28600)
```

There is one fitted model per loader song. Use a stream's `audioStart` to relate
its local AVI timestamp to WAV time. That offset comes from a unique, exact
4096-byte PCM match; summing AVI durations loses time at video-mode switches.
`audioStart: null` means that no non-silent unique match was found. Initial
setup and final text screens are outside the port's visual timeline.

Each model retains its anchors, correlation coefficients, and timing residuals.
GUS PCM differs from the port's IBXM output, and the original advances tracker
ticks on copper polls while the port uses a rational average clock. A fitted
audio match therefore has uncertainty of roughly one to three VGA frames in
this run. It must not be treated as an exact tracker-state oracle or used to
quietly forgive image differences. The `forced70` evidence is an auxiliary
experiment; native VGA cadence is the primary reference.
