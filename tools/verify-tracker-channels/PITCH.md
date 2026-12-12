# Released integer pitch rules

`derive-stmik-pitch.py` validates numeric formulas against independently captured original channel inputs and outputs. The complete capture passes 385,946 frequency conversions, 18,403 note targets, 8,437 later-tick E/F current/base transitions, 15,561 later-tick G current/base transitions, 3,549 vibrato periods and phases, and 2,932 arpeggio periods. It does not use port state as an expected result or fit PCM.

```sh
python3 tools/verify-tracker-channels/derive-stmik-pitch.py
```

The report is `verification/native-stmik-pitch.json`; original snapshot expectations are in `verification/fixtures/music-integer-pitch.json`. The source module hash is checked before extracting its period and waveform tables. Tick phase and random state come from captured resident-player memory through `stmik-source-context.py`.

## Note and frequency conversion

The twelve raw periods at `0A24` are:

```text
27392 25856 24384 23040 21696 20480
19328 18240 17216 16256 15360 14512
```

For a normal note, shift its semitone's raw period right by the octave, then compute `min(32767, floor(rawPeriod * 8363 / instrumentC2Rate))`. The released player reads the low 16 bits of the S3M instrument C2 rate directly. Converting that rate into rounded relative-note/fine-tune fields first loses information. All 18,403 observed targets match the direct formula.

The effective period is clamped between the native minimum and maximum before conversion. In all three captured songs those bounds are 64 and 32767. The frequency is `floor(14317056 / effectivePeriod)`. The numerator is **14317056**, not `8363 * 1712` (14317456), and division truncates rather than rounding. Nonzero observed periods all satisfy this conversion. A zero-period record can retain an earlier frequency value while the playback speed is cleared; such dormant state is excluded from the conversion check.

That last case is counted separately, not discarded from state comparison: among the eight logical channels there are 4,446 zero-period snapshots, including 1,998 retaining nonzero frequency. Every retained-frequency case has speed zero, sample end zero and no selected instrument. These are reset-song register values, not an active oscillator. The report preserves counts and examples; the full original/port audit must continue to report raw frequency-field differences until the separate retained-field representation is implemented.

All songs have flags `8`, so Amiga-limit bit `16` is off. With that bit off, the bounds affect conversion without overwriting the stored current/base period. The code at `582B` additionally writes the bounds back into those fields when bit 16 is on; that mode is not exercised by these songs.

GUS programming is a later stage: native fixed-point speed is `floor(frequency * 65536 / 38587)`, followed by the frequency-register shift. The observed emulator GUS base frequency is 38588. Do not collapse these distinct rounding stages into a fitted playback-rate multiplier.

## Current, base and target periods

The source keeps three separate words: current effective period `aspd` at `+12`, target `asldspd` at `+20`, and base/original period `aorgspd` at `+24`. They are not interchangeable with IBXM's base period plus a temporary modulation offset.

New ordinary notes initialize all three. Tone portamento retains current period while updating its target. E/F slides modify both current and base periods. G steps current toward target and stores the resulting current value as the base. Vibrato and arpeggio replace current period without changing the base. Tick-zero no-effect and standalone-D handlers restore current from base; K/L tick-zero handlers return without applying their effects. Thus a vibrato offset can persist until a later source operation explicitly replaces it. Resetting a temporary port modulation field on every row is not always equivalent.

The released E/F instructions add/subtract 16-bit words, including unsigned wrap; the ordinary later-tick step is four times the effective parameter. Parameters at least `E0` do not slide on later ticks. Fine forms run at tick zero (`E1`–`EF` use the low nibble, `F1`–`FF` use four times it); `E0`/`F0` do not change the words. With the captured flags, frequency bounds do not saturate these stored words. G uses its own remembered speed, compares current and target as unsigned words, and limits a step that crosses its target. If current already equals target, it returns without rewriting the base. The independently observed later-tick transitions all follow these rules.

Tick-zero G and H also dispatch to `RET`; their parameter memory is handled by the later-tick routines. The common tick-zero handler marks the vibrato phase for reset for other nonzero commands except D, H, K and R. A no-effect row and D restore current from base without setting this phase marker. An ordinary fresh note clears the low phase byte. These distinctions matter when a later H/K resumes a prior phase.

## Vibrato and arpeggio

For the captured tracker version, the H/K vibrato offset is `(signedWaveSample * depth) >> 5`, using an arithmetic right shift. Add it to the base period and store the 16-bit result as current period. H and K do not execute this modulation at tick zero. On later ticks, read the waveform at the **current** phase, compute the period, then advance phase by twice the speed and mask to `0x7E`. The source phase indexes a table of 16-bit words, hence the factor of two.

The checked source sine table contains 64 signed values. The other extracted tables and reset/no-reset entry points are preserved in the report, but extraction alone is not proof that an unobserved waveform path was exercised. A resettable waveform sees phase bit `0x80` as a request to start at zero; a no-reset entry masks that bit. The random entry uses the captured random state to change the following table position. The 3,549 observed period/phase transitions all match these rules.

H has its own remembered parameter at `+2B`: a completely zero parameter reuses it; a zero high nibble reuses the previous speed. A nonzero high nibble with low nibble zero sets depth zero in this release, though that case does not occur in the captured songs. The normal update uses an arithmetic shift of 5; tracker-version byte `1` selects 4 instead, which is also not exercised here.

Arpeggio uses the original note at `+38` and native tick-in-row modulo three: base note, high-nibble semitone offset, low-nibble offset. It recomputes the integer table/C2-rate period at each step. Applying a floating equal-tempered frequency ratio to a previously rounded base period is not equivalent. All 2,932 observed arpeggio outputs match the integer reconstruction.

## First production correction: integer tuning and frequency division

The compatibility path retains the instrument's raw C2-rate low word, uses the released period table and two truncating divisions, and preserves frequency bounds separately from stored note periods. General IBXM tuning remains unchanged. `integer-tuning.test.mjs` replays diverse original note targets through their preceding song history, checks unmodulated fresh-note frequencies, and exercises divisor bounds and the generic control.

This first correction leaves the previous port's vibrato/arpeggio timing and current/base-period representation in place. It also leaves the cut's `FFFF` period semantics and the original dormant frequency register separate from playback frequency. The source-only checks above prove the rules needed for those subsequent changes; they are not a claim that the first patch already implements them.

## Native period and modulation state

The subsequent correction keeps current, base and target period separately. It follows the source's tick-zero restore/return rules, word-wrapping E/F slides, G target stepping, H/K phase order and memory, and integer J note reconstruction. A cut now sets base and target to `FFFF` while current follows the applicable effect dispatch. Only raw G with an existing base suppresses a note restart; an L row with a note starts it before later combined effects.

The native frequency routine preserves its stored frequency when current period becomes zero and clears fixed-point speed. Source frequency and C2 rate are carried across songs through the same eagerly prepared, source-derived state cache as volume/counter. The exporter records `sourceCurrentPeriod`, `sourceFrequencyHz`, `sourceSpeed` and `sourceC2Rate`; playback `frequencyHz` is zero whenever speed is zero. Legacy `period` is the native base, and `vibratoAdd` is the combined current-minus-base diagnostic, including arpeggio and held offsets. These fields must not be mistaken for identical generic-IBXM units.

`modulation.test.mjs` replays original E/F/G/H/K/J transitions and frequency fixtures, and separately checks phase-before-increment, held modulation, speed-one H memory, period wrapping, and G/L note-start rules. The key-off test now checks the current/base/target, frequency and speed for all 128 source cuts, including ignored pre-instrument cuts. `retained-state.test.mjs` checks both complete four-field handoffs. Hardware frequency-register quantization, voice allocation, ramps and sample filtering remain separate from these sequencer semantics.
