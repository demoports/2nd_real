# STMIK GUS sample preparation

`js/audio/StmikGusSamples.js` implements the released loader's sample preparation and global RAM allocation. It is a standalone component; browser replay integration and write scheduling remain separate.

```js
const prepared = prepareStmikGusSamples(s3mBytes);
uploadStmikGusSamples(gf1, prepared);
const instrument = prepared.instruments[instrumentNumber]; // one-based
```

The input can be an unsigned mono8 S3M before or after pattern decoding. Preparation does not mutate its input. Unsupported formats, truncated payloads, degenerate loops, RAM overflow, and unknown bytes within the normal playback/END-neighbor range fail explicitly.

Each instrument retains its raw header, raw C2 rate, raw volume, raw length/loop metadata, and original file paragraph. Prepared metadata includes `length`, `loopStart`, `loopEnd`, `loop`, `volume` (the loader's header byte, before tracker clamping), `c2Speed` (the source word), and the driver inputs `sampleBase`, `sampleEnd`, `sampleLoop`. `sampleBase` is the GUS block index; an emulated DOS segment is unnecessary because the driver uses its low word for hardware addresses. Names are byte-preserving text metadata and do not affect synthesis.

Each upload exposes `address`, signed `bytes` stored as Uint8Array two's-complement values, `knownMask`, and explicit `unknownRanges`. Header offsets14..15 remain the original file paragraph, not fabricated relocated DOS sample segments. Every other prepared header byte is independently checked against the original upload observer.

## Source behavior

Preparation follows `MAIN/STARTEMS.C` `xloadins`, `checkins`, and `loads3mems`, together with released STMIK `48AB/48BE`, `71D8/71EE/723C`:

- Read only the declared sample payload; allocated heap beyond it starts unknown.
- Undo any prior loop continuation, shift the tail, then copy512 loop bytes **forward**. Overlapping short loops therefore repeat newly written values.
- For nonloops, append512 unsigned128 bytes; the hardware end is length+32.
- Apply the released short-loop do/while, including END exactly500.
- Upload `max(lengthLow16,512)+64` bytes, XOR128, beginning at32-byte block1. Reserve rounded blocks but leave alignment gaps untouched.
- Reset the allocator for each module without clearing RAM. `uploadStmikGusSamples` writes only upload ranges, preserving earlier module tails and all other RAM.

The driver keeps global RAM addresses. In particular, Oxx offsets are not clamped to the selected sample; the original score sometimes begins inside another instrument's allocation before looping back.

## Unknown-byte policy

Production imports no captured unknown bytes. `STMIK_GUS_UNKNOWN_BYTE_POLICY` explicitly fills unknown heap bytes with unsigned128 before upload, hence signed0 in GUS RAM. Known masks and ranges retain the distinction; this is not a claim to reconstruct those heap values.

For the two original modules, exactly12 uploaded bytes are unknown: Purple Motion instrument33 offsets4832..4843. All12 intentionally differ from the independent captured heap values. The frozen [sample read audit](../../verification/native-stmik-gus-samples.json) checks inclusive END/interpolation neighbors and every one of15,302 source allocation starts, including64 starts beyond END. The [partial-register audit](../../verification/native-stmik-gus-address-transients.json) records seven transient high/low address states that reach these bytes while both address/volume controls are stopped, volume is0, and both gains are0. The deterministic fill cannot contribute in those verified intervals. This justification applies to the original score; a different command stream needs its own read-bound audit. Other RAM outside uploads is preserved, not normalized.

## Independent verification

[The JavaScript comparison report](../../verification/native-stmik-gus-js-samples.json) checks all63 uploads against the original snapshots:853,602 known bytes and4,914 non-DOS-pointer header bytes match exactly. The126 relocated guest-pointer bytes are explicitly excluded. The12 deterministic fill differences are reported separately.

```sh
python3 tools/verify-gus/capture-stmik-sample-fixtures.py
node tools/verify-gus/compare-stmik-samples.mjs
node --test tools/verify-gus/stmik-gus-samples.test.mjs
```

`music-gus-samples.json` contains original known-byte hashes and observed headers, bound to the source report and upload trace. It omits captured unknown-byte values. The full comparison streams the original snapshot bytes and compares each known byte directly; production never reads these fixtures. Focused tests also cover input immutability, overlapping short loops, END500, nonloop padding, raw metadata, explicit fill, preserving global RAM across uploads, and failure before invalid RAM writes.
