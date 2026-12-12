# Tracker channel-state audit

The frozen pre-fix original/port comparison covers 48,799 active ticks and 390,392 channel states. All 35,840 packed row tokens, 18,403 semantic note targets, 128 key-offs and 15,015 checked sample-start offsets agree at the corresponding song and tick. This establishes the symbolic note sequence and scheduling; it does **not** establish identical sounding output. The audit found a concrete shared-effect-memory incompatibility that changes audible pitch slides, alongside volume, tuning and GUS rendering differences. The durable result is [`verification/native-tracker-channels.json`](../../verification/native-tracker-channels.json).

The current corrected replay additionally matches every explicit pitch field and all previously corrected logical fields across all 390,392 states. The fresh production result is [the complete modulation report](../../verification/native-modulation-fix.json). This establishes sequencer state equality; hardware voice updates and acoustic output are separate stages. The original pre-fix evidence remains preserved.

`export-ibxm.mjs` exports the normal 486 route at each independently traced sequencer call. It separates raw S3M row inputs, note/sample trigger events and resulting per-channel state. A row containing a note with portamento is a pitch target and does not necessarily restart a sample. A delayed note can restart a sample on a later tick. Those distinctions remain explicit in the output.

```sh
node tools/verify-tracker-channels/export-ibxm.mjs \
  .verification/tracker-channels/ibxm \
  .verification/reference/native-clock-calibration.json

python3 tools/verify-tracker-channels/audit-stmik-source.py

python3 tools/verify-tracker-channels/compare-original.py \
  --trace .verification/reference/trace-music-channels/events.jsonl \
  --port .verification/tracker-channels/ibxm \
  --out .verification/tracker-channels/compare-original

python3 tools/verify-tracker-channels/analyze-differences.py

python3 tools/verify-tracker-channels/summarize.py
```

The tool reads production `IBXM.js`, adds observation methods to an in-memory copy, and imports that copy through a data URL. It never writes production code. Every injection requires a unique source site, and both source hashes are retained. Original clocks and module bytes are inputs; no PCM alignment or fitted correction is applied.

The complete port export contains 48,799 ticks, 390,392 channel states and 76,200 independently decoded row/channel cells, including absent cells. Of those cells, 35,840 contain packed row tokens. Two controls run alongside it: uninterrupted observed mixing must produce exactly the same float samples as uninstrumented production mixing, and every exported fast-forward state must equal the uninterrupted observed mixer's state. Both controls pass for all 43,381,003 active sample frames. These controls establish faithful observation of the port, not agreement with the original STMIK player.

The original-side capture has its own control: the same emulator binary with observation enabled and disabled produces identical 69,091 graphics frames and 43,703,011 stereo PCM frames. See [the capture provenance](../../verification/music-channel-capture-provenance.json), [the control comparison](../../verification/music-channel-trace-equivalence.json), and [the released STMIK source/layout evidence](STMIK.md). Comparison against an older emulator build is retained separately; small instruction-time changes between builds are not hidden as tolerance or PCM alignment.

## Files and schema

`modules.json` records exact S3M C2 sample rates, instrument lengths/loops/volumes, physical channel mapping, the port's tuning conversion and default panning. `summary.json` retains coverage and hashes. `song-0.jsonl.gz`, `song-1.jsonl.gz` and `song-2.jsonl.gz` contain one line per active tick:

- `nativeCallStartMs` / `nativeCallEndMs`: original PIC bounds, not estimated audible output times.
- `canonicalStartSample` / `canonicalLengthSamples`: the existing 44.1 kHz native schedule.
- `order`, `row`, `tickRemaining`, `speed`, `tempo`, `globalVolume`: current port sequencer state.
- `rawInputs`: independently decoded S3M fields only when a row is read. `null` means the field was absent; note 255 is empty, 254 is key-off; other notes encode octave and semitone. Channel indices follow `modules.json`.
- `events`: row read, instrument selection, sample-offset command, note target (with portamento flag), sample start, key-off and retrigger. Instrument selection alone is not labeled a note start.
- `channels`: post-tick instrument/sample identity, base/target period, playback frequency, volume, panning, mixer gain/pan, sample position/offset, loop bounds and remembered effects. Native exports also include `sourceCurrentPeriod`, `sourceFrequencyHz`, `sourceSpeed` and `sourceC2Rate`.

Each export declares its units. Older frozen exports use generic IBXM floating periods. In native mode, `period` is the integer base and `sourceCurrentPeriod` includes modulation; `vibratoAdd` is the combined current-minus-base diagnostic, including arpeggio and held offsets. `frequencyHz` is playback rate and is zero when source speed is zero, even if the stored `sourceFrequencyHz` remains nonzero. `volume` is before global/module gain, while `mixedAmplitude` is after it. `keyOn` is logical envelope state: a one-shot sample may already have reached its end even if this flag remains true. `samplePosition` and offsets count source samples, not bytes. Sample bit depth remains explicit in metadata.

The original comparison retains strict numeric differences before classifying their causes. Pending `SDx` note/instrument values and inactive channels are separated from sounding state. The GUS hardware voice number is dynamically allocated and is not the tracker channel number; its advancing oscillator position is not STMIK's restart-command position.

The released player shares generic effect memory between pitch-down `E` and pitch-up `F`. For the captured `E02`, `E00`, `F00` sequence at PM order 88, row 2, logical channel 6, it slides by eight period units per later tick. The pre-fix port's independent up/down memories reuse an older `F25`, producing 148 units per tick. The native GUS voice is running at this point, so this is an audible compatibility bug, not just a different internal representation. `G` tone-portamento memory is separately scoped; [the source evidence](STMIK.md) explains the asymmetric sharing and the related D/K/L volume-slide memory. This audit makes no production change.

Even where notes and effects agree, source volume clamping, integer period calculations, GUS frequency quantization, stereo gain, volume ramps and sample interpolation can change the waveform. See [GUS observations](../../verification/gus-waveform-observations.json) and [waveform source evidence](../../verification/waveform-source-audit.json). Instruction/register timestamps, output sample indices and audible device time are kept distinct. Matching the sequencer schedule must not be reported as sample-identical music or identical acoustic note onset.

## Effect-memory compatibility follow-up

The pre-fix report and fixtures above remain unchanged. The production replay now opts into released STMIK generic effect memory through `SECOND_REALITY_TRACKER_OPTIONS`; the general IBXM default retains its previous behavior. The exporter imports that same production configuration, records it, and refuses to overwrite a nonempty evidence folder. `--legacy` disables the option for an explicit control run.

```sh
node --test tools/verify-tracker-channels/effect-memory.test.mjs
node tools/verify-tracker-channels/export-ibxm.mjs \
  .verification/tracker-channels-effect-memory-final/ibxm \
  .verification/reference/native-clock-calibration.json
python3 tools/verify-tracker-channels/compare-original.py \
  --trace .verification/reference/trace-music-channels/events.jsonl \
  --port .verification/tracker-channels-effect-memory-final/ibxm \
  --out .verification/tracker-channels-effect-memory-final/compare-original
python3 tools/verify-tracker-channels/analyze-differences.py \
  --original .verification/tracker-channels-effect-memory-final/compare-original \
  --port .verification/tracker-channels-effect-memory-final/ibxm \
  --out .verification/tracker-channels-effect-memory-final/classification.json
python3 tools/verify-tracker-channels/summarize-fix.py
```

The regression tests replay the complete preceding song history, then compare each observed source pitch and volume change across the two captured episodes. They isolate effect memory from the separate integer-tuning and volume-ceiling differences. The follow-up report is [`verification/native-effect-memory-fix.json`](../../verification/native-effect-memory-fix.json). Its generation requires complete coverage, unchanged source capture, zero raw-command/semantic-event mismatches, and all targeted source-observed memory behaviors. It retains the sixty retirement-origin state differences, including those retained after source processing resumes; it never rewrites the frozen pre-fix result.

## Volume-ceiling follow-up

The next isolated correction uses the original logical channel range 0–63 for Second Reality. General IBXM playback retains its existing range. `build-volume-ceiling-fixture.py` extracts three original cases: explicit volume 64, an instrument default of 64, and an upward slide that saturates at 63. The existing fifteen-step effect-memory volume fixture now checks absolute source values as well as changes.

```sh
python3 tools/verify-tracker-channels/build-volume-ceiling-fixture.py
node --test tools/verify-tracker-channels/volume-ceiling.test.mjs tools/verify-tracker-channels/effect-memory.test.mjs
```

Use the same export, original comparison and classification commands with `.verification/tracker-channels-volume-ceiling/` as their output root. Then run `python3 tools/verify-tracker-channels/summarize-volume-fix.py`. It compares against the preserved effect-memory audit and writes [`verification/native-volume-ceiling-fix.json`](../../verification/native-volume-ceiling-fix.json). Full raw differences remain reported; correcting the ceiling does not establish complete waveform identity.

## Combined-effect tick timing

The released K/L dispatch entries return immediately at tick zero. `build-k-timing-fixture.py` captures K01, K00, K02 and later held-volume cases from the original trace. `k-timing.test.mjs` replays their preceding histories and compares exact volumes. L is not used by either song, so a separate synthetic row exercises its source-proven dispatch rule and verifies the generic player's behavior remains unchanged.

```sh
python3 tools/verify-tracker-channels/build-k-timing-fixture.py
node --test tools/verify-tracker-channels/k-timing.test.mjs
```

Run the export/comparison/classification workflow under `.verification/tracker-channels-k-timing/`, then `python3 tools/verify-tracker-channels/summarize-k-fix.py`. The resulting [`verification/native-k-timing-fix.json`](../../verification/native-k-timing-fix.json) requires zero remaining numerical volume discrepancies after separating explicitly retained key-off and dormant-state representations. It preserves all raw mismatch counts and the earlier reports.

## Complete pitch and modulation verification

The [released pitch rules](PITCH.md) and [retirement/carry rules](RETIREMENT.md) now drive the compatibility implementation. Both native song handoffs preserve volume, silence counter, stored frequency and C2 rate. Their values are derived by executing the preceding song, prepared before live audio rendering, and reused for direct seeks. Captured channel values are never playback inputs.

```sh
python3 tools/verify-tracker-channels/build-retained-state-fixture.py
node --test tools/verify-tracker-channels/modulation.test.mjs \
  tools/verify-tracker-channels/keyoff.test.mjs \
  tools/verify-tracker-channels/retained-state.test.mjs
node tools/verify-tracker-channels/export-ibxm.mjs \
  .verification/tracker-channels-modulation/ibxm \
  .verification/reference/native-clock-calibration.json
python3 tools/verify-tracker-channels/compare-original.py \
  --trace .verification/reference/trace-music-channels/events.jsonl \
  --port .verification/tracker-channels-modulation/ibxm \
  --out .verification/tracker-channels-modulation/compare-original
python3 tools/verify-tracker-channels/analyze-differences.py \
  --original .verification/tracker-channels-modulation/compare-original \
  --port .verification/tracker-channels-modulation/ibxm \
  --out .verification/tracker-channels-modulation/classification.json
python3 tools/verify-tracker-channels/summarize-modulation-fix.py
```

The exporter refuses a nonempty destination; preserve existing evidence before reproducing a run. The summary requires complete coverage and source hashes, all 43,381,003 port PCM frames to pass observer equivalence, and every current/base/target period, stored Hz, fixed-point speed, C2 rate, vibrato phase, H/G memory and effective playback Hz comparison to pass. Every preceding raw-input/event and logical-state invariant must remain exact. It also reads the exported records to verify all 1,998 retained-frequency states have zero speed/playback and no available sample.

Raw diagnostics remain visible. Comparing source current period to port base produces 8,276 differences; comparing stored source Hz to stopped playback produces 1,998. The explicitly corresponding fields all match. Pending SD input caches still differ from applied instrument/note state (16 and 1,271 records); semantic events match. The 165 source Q resets correspond to 160 explicit port retriggers plus five simultaneous new-note starts.

The older tick-schedule trace and newer controlled channel trace retain 407 instruction-time differences of at most about 1.25 microseconds, with ten rounded sample positions differing by one sample. No alignment fit is applied. Instruction execution, GUS register updates and acoustic onset remain distinct; sequencer equality does not establish hardware waveform equality.
