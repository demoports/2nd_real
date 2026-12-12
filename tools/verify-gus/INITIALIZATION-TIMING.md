# Source-counted initialization timing

All **859 initialization register writes in 21 groups** match the independently
observed instruction, I/O and elapsed-cycle counters in the full 991-second
controlled capture. There are 21 explicit first-data-write timing anchors and
838 subsequent write times generated from released code. The 71 observed
normal-core slice boundaries account for every additional elapsed cycle. No
hardware interrupt entry or return occurred between a group's first and last
write; the observed interrupt depth was zero at every anchor.

The [report](../../verification/native-stmik-gus-initialization-timing.json)
binds the entire trace and its same-binary observer/control equivalence proof.
All 925,149 register observations are counted before selecting initialization
by source PC and known loop bounds. The independent
[fixture](../../verification/fixtures/music-gus-initialization-timing.json)
retains per-write assertions, while the local calibration profile retains only
the 21 first-write anchors and 71 slice instruction offsets. Captured register
values and per-write delay tables are not timing-generator inputs.

## Source paths

The released STMIK segment is SHA-256
`294f0bcdd96b9ddc9605178e1d954504f4227a7d27e3efee82e30eb56865d92e`.
The decoder checks every instruction against those bytes. The cost audit
checks the pinned DOSBox-X normal core and ISA I/O implementation: one dispatch
cycle per instruction, plus 12 cycles for byte input, 9 for byte output and 5
for word output under the configured 12,019 cycles/ms and 25 MHz/3 ISA clock.
These are emulator costs, not claims about a physical 486's instruction timing.

| Routine | Groups | Writes/group | First-to-last source instructions | I/O cycles | Source cycles |
| --- | ---: | ---: | ---: | ---: | ---: |
| Successful probe `72E9 → 7313` | 2 | 2 | 32 | 210 | 242 |
| Hardware initialization `6497 → 64F4` | 2 | 67 | 645 | 1,668 | 2,313 |
| Voice clear `651C → 654D` | 9 | 64 | 543 | 1,205 | 1,748 |
| Stereo pan `7294` loop | 6 | 16 | 286 | 405 | 691 |
| Cold 48-record clear `71C0` | 1 | 48 | 2,397 | 1,081 | 3,478 |
| Final reset `6484` | 1 | 1 | 0 | 0 | 0 |

The pan loop includes the extra `BL=BH` instruction at voice 8. The cold scan
visits all 48 records; the decoder verifies their initial hardware voice, ramp
and cache fields are zero. Each takes the unchanged-position and unchanged-
volume paths. Index-port writes, delay-loop input instructions and ordinary
instructions between observed data-port writes are counted too.

For command `j`, with source instruction offset `I[j]`, the timing rule is:

```text
CPU cycle[j] = calibrated first-write CPU cycle
             + source instruction cycles[j] + source I/O cycles[j]
             + count(slice instruction offset < I[j])
```

Offsets are zero at the first data write. A slice boundary at offset zero belongs
after that write and affects the next instruction, hence the strict comparison.
The independent global slice-ID difference matches every predicted slice count.
Before accounting for slices, residuals range from 0 to 10 cycles; afterward all
859 residuals are zero. Observed IRQ records are retained separately and any
within-group interruption currently makes the audit fail rather than silently
absorbing it into a delay.

## Reproduction and scope

```sh
python3 tools/verify-gus/build-initialization-microcode.py \
  --emulator-source /path/to/pinned/instrumented/dosbox-x
python3 tools/verify-gus/compare-initialization-timing.py
node --test tools/verify-gus/initialization-timing.test.mjs
```

The comparator defaults to `.verification/reference/gus-timing-full`; it writes
the compact report, independent assertion fixture and
`.verification/stmik-initialization-timing/profile.json`. The model provides
`stmikInitializationTiming(routine)` and
`normalStmikGusInitializationTimings()` without reading that profile or trace.
Five tests cover all write values/order, counter offsets, slice accounting,
first-write anchoring, the pan midpoint branch and the complete cold scan.

Routine entry preludes, return tails and inter-group delays are outside this
within-group model. No unobserved entry timestamp is invented. Absolute group
anchors and slice placement remain calibration of this pinned emulator
execution, separately from source-generated path costs. This closes the
initialization subset of register timing; it does not establish general hardware
timing or analog GF1 waveform equality. Active and logical-shutdown dispatcher
timing is handled by the separate source microprogram.
