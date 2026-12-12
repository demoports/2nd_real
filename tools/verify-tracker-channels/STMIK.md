# Original STMIK channel evidence

`audit-stmik-source.py` reconstructs every byte of the original `MAIN/STMIK.300` OMF module and compares it with the same segment in the unpacked released loader. All 29,607 bytes match. The parser validates every record checksum, rejects relocations and overlapping data, and requires complete coverage.

The report in `verification/native-stmik-channel-source.json` includes object, header, loader and segment hashes; public symbol offsets; the complete 96-byte channel layout derived from `STMIK.H`; and checked instruction bytes for the behavioral claims below. The report establishes original-player facts, not agreement with IBXM.

```sh
python3 tools/verify-tracker-channels/audit-stmik-source.py
python3 tools/verify-tracker-channels/test_stmik_source.py
```

The default source is `.verification/reference/original-source/MAIN`; `--source-dir` overrides it. `--released-loader` selects the unpacked original MZ executable. The module begins at load-image offset `0x32B0`; the tool adds the MZ header size. The loader must come from the independently verified original release, not a new source build. The tests include corrupted OMF, overlapping data, a changed struct width and a one-byte release mutation; those must not produce a success report.

## Capture and joins

The exact capture recipe and emulator provenance are retained in `verification/music-channel-capture-provenance.json`. `verification/music-channel-trace-equivalence.json` compares capture with the observer enabled and disabled in the same emulator binary: all 69,091 graphics frames and 43,703,011 stereo PCM frames match. Comparison with an older emulator build is a separate result and must not be substituted for this control.

The original channel capture uses:

```sh
SR_TRACE_WATCHES='play_enabled:0xda90,stop_done:0xdace,shutup_done:0xdaf6,tick_call:0x106a1,tick_done:0x106a4,row_note:0xfc23,note_apply:0xfd00,soundoff_enter:0xd7ca,soundoff_return:0xd813'
SR_TRACE_CS_RANGE='0x8c0:2784'
SR_TRACE_DS_RANGE='0x1fa0:112'
SR_TRACE_GUS=1
```

These are independent DOSBox-X observer parameters, not browser playback settings. There is no process or physical-value filter: STMIK remains resident across the demo's process changes. Validate `CS=0xB4F` and the expected instruction pointer as well as each watch label. Earlier unrelated code can occupy the same physical address before STMIK loads.

The CS window includes globals and all 16 PCM channel records, beginning at `0xDA0` with a 96-byte stride. Both songs map their eight logical channels to native slots `0, 8, 1, 9, 2, 10, 3, 11`. The DS window includes the channel-pointer table, tick-in-row and speed; interpret it only when DS equals CS.

`row_note` at `4733` observes fields before volume clamping. For the ordinary packed-row decoder, AH still contains the note/instrument, volume and effect presence bits `20h`, `40h`, `80h`. `note_apply` at `4810` occurs after the `SDx` note-delay gate, including deferred application on later ticks. A note target is distinct from a sample restart: `Gxx` portamento can change the target while retaining the existing oscillator.

`tick_done` at `51B4` observes resulting logical state before the GUS driver commits it. The next `tick_call` snapshot therefore contains the preceding commit's hardware-voice allocation. Filter stopped/unpaired returns explicitly; the original shutdown path can visit the return address without an active song tick.

`compare-original.py` joins these observations to the port export by song, tick and native channel setting. It compares raw inputs, semantic targets, key-offs and effects separately from resulting period, frequency and volume. Its report, rather than this source map, determines which port behavior agrees. See [the channel-audit workflow](README.md).

## Fields that must not be conflated

| Field | Offset | Meaning in this released player |
| --- | ---: | --- |
| `channelnum` | `03` | Native tracker channel setting |
| GUS allocation | `04` | Current hardware voice; `FF` means unallocated |
| `aspd` | `12` | Integer current period |
| `avol` | `1A` | Logical volume, 0–63 |
| `addherz` | `1C` | Integer sample playback Hz before hardware quantization |
| `ac2spd` | `22` | Instrument C2 sample rate |
| `atrigcnt` | `2E` | Byte counter shared by retrigger and some S effects |
| `note` through `info` | `32`–`36` | Decoded row fields, later modified by the player |
| `lastins`, `lastnote` | `37`, `38` | Retained decoded values; can precede delayed application |
| `m_vol` | `41` | Volume after the native master multiplier |
| `m_pos` | `44` | Restart/offset command, not advancing GUS sample position |
| `m_speed` | `50` | Fixed-point sample rate used to program GUS |
| Cached position | `5C` | Previous restart command used by the GUS driver |

Source volume 63 versus IBXM volume 64 must remain an actual difference. So must integer source periods versus floating port periods. Pending `lastins`/`lastnote` at an `SDx` row must not be labeled an already sounding instrument or note. Advancing GUS oscillator position comes from hardware state, not `m_pos`.

## Verified source behavior

The row handler clamps explicit volume 64 to 63, and instrument selection clamps default volume to 63. Note periods use integer `floor(rawPeriod * 8363 / C2Speed)` with saturation. Frequency conversion truncates `0xDA7600 / period` before the GUS driver applies another fixed-point conversion. The GUS observer separately records the register value and actual oscillator increment; a matching symbolic note does not imply identical tuning.

Effect parameters also have source-specific memory. The common tick-zero code at `3CB3`–`3CBD` stores every nonzero parameter in `alastnfo`, byte `+39`. Pitch-up `F00` reads that byte at `3E1A`; pitch-down `E00` reads the same byte at `3E59`. Thus `E02`, `E00`, `F00` continues with an effective `F02`, subtracting eight period units per ordinary later tick. The current port has independent `portaUpParam` and `portaDownParam` memories and can instead reuse an older `F25`, subtracting 148. The complete channel comparison observes this audible compatibility error at PM order 88, row 2, logical channel 6. It is distinct from interpolation or GUS output quantization.

Tone portamento `G` uses separate `alasteff2` memory at `+2C` (`3F94`–`3FA4`); combined slide `L` also uses that remembered speed. A nonzero `G` row still updates generic `+39` in the common path, so memory sharing is asymmetric: a later `E00`/`F00` can inherit that generic value, while `G00` reads its dedicated speed. This is not one symmetric E/F/G cache.

Volume-slide `D`, combined vibrato/slide `K`, and combined portamento/slide `L` use the common handler at `3F08` and also reuse `+39` for parameter zero. A nonzero low nibble subtracts volume; otherwise the high nibble adds volume, clamped to 0–63. Fine `xF`/`Fx` with the other nibble positive apply only at tick zero; `0F`/`F0` use an ordinary amount of 15. `D` dispatches at tick zero and later ticks. `K`/`L` dispatch on later ticks and then apply retained vibrato/tone portamento. Pending and dormant channel states still need separate classification before calling any numerical difference audible.

The `Qxy` retrigger handler is `41EC` in both tick-zero and later-tick dispatch tables. It reuses remembered parameters for `Q00`. A positive low nibble no greater than the pre-tick `atrigcnt` enters the reset branch at `420A`, clears `m_pos`, marks the cached position `FFFFFFFF`, and resets the counter before incrementing it to 1. These conditions and resulting values are visible in before/after snapshots. The channel must be enabled for processing (`achannelused`, byte at `+01`, is nonzero). A direct supplemental branch watch, if needed, is physical `0xF6FA`.

The first allocation has an additional source behavior: a note marks the cached position `FFFFFFFF`, but the unallocated-voice branch at `6FAE` skips the cache store at `6FC7`. The next update sees the mismatch and reallocates the voice once more. Hardware register observations can establish its resulting start times independently. It must not be described as a new tracker note or silently removed from the comparison.

PIC instruction times, hardware register-write times, mixer sample positions and audible output times are different observations. Register traces are captured before the unchanged `FillUp` call and mutation. A stopped GUS oscillator can still output its held sample while volume changes. Hardware start time alone therefore does not establish the first changed PCM sample. The separate GUS and PCM audits retain these limits.
