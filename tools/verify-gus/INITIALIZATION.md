# STMIK GUS initialization writes

`js/audio/StmikGusInitialization.js` generates the register values and order from the released STMIK routines. The independent comparison matches **all 859 initialization and reset writes in 21 calls**. Combined with the separate active-tick/driver audit's 924,193 writes and 97 logical-shutdown writes, these cover all 925,149 observed register writes. The initialization helper is standalone; it is not yet called by audible playback.

The source is the byte-identical reconstructed `MAIN/STMIK.300` segment, SHA-256 `294f0bcdd96b9ddc9605178e1d954504f4227a7d27e3efee82e30eb56865d92e`. The fixture records signatures for the routines and their caller paths. [DRIVER.md](DRIVER.md) covers active note programming, [SAMPLES.md](SAMPLES.md) covers sample upload, and [SCHEDULING.md](SCHEDULING.md) describes the separate write-time investigation.

| Source routine | Source-generated operation | Normal-route calls | Writes |
| --- | --- | ---: | ---: |
| `72C8` | Successful cold-card probe writes reset `0`, then `1` | 2 | 4 |
| `6486` | Reset control `1`, then `7`; active-voice control `CF`; stop wave and ramp for all 32 voices | 2 | 134 |
| `64FC` | For voices 0–15: wave control `3`, volume `0`, pan `7`, ramp control `3` | 9 | 576 |
| `65D0 → 726E` | Stereo pan `2` for voices 0–7 and `13` for voices 8–15 | 6 | 96 |
| First `5614 → 5781 → 6FA7` | Frequency `0` written to voice 0 for each of the 48 initially zeroed channel records | 1 | 48 |
| `6470` | Final reset control `0` | 1 | 1 |

Eight-bit register values occupy the high byte of each generated 16-bit word, matching the existing driver and GF1 core. Duplicate writes are retained. The global-register voice annotation is the existing selected-voice latch, not an instruction to select a new voice. The hardware initialization helper therefore requires that latch as an argument. The probe helper specifically covers successful probing before the first voice selection, when the latch is zero.

The unusual 48 startup frequency writes follow from the released data: all 48 records initially have `hardwareVoice=0`, `rampMode=0`, and `cachedPosition=0`. The first `zshutup` calls `5614`, which clears command position and speed but does not initialize the hardware voice to `FF`. The unchanged-position branch reaches `71C0` for every record. Only the later `569A` stores `FF` into the voice and ramp fields. These writes must run once at cold startup; treating them as an ordinary song reset would change the driver history.

`stmik-initialization-route.mjs` spells out the normal loader call path independently of the fixture. `MAIN/U2.ASM` calls `zinit`, the initial `restartmus`/`zshutup`, module initialization, `zsoundon`, and three `zplaysong` calls. `zsoundon` refreshes the stereo setting twice before hardware initialization and once afterward. Each module initialization and song start reaches `56BC → 569A → 7386 → 64FC`. Final `zsoundoff` runs logical shutdown separately, then clears the 16 voices and asserts reset. The route contains no captured times or register values.

Reproduce the independent targets and comparison from the repo root:

```sh
python3 tools/verify-gus/capture-stmik-initialization-fixtures.py
node --test tools/verify-gus/stmik-gus-initialization.test.mjs
node tools/verify-gus/compare-stmik-initialization.mjs
```

The capture reducer verifies the complete original trace hash, the 925,149-write inventory, and the source segment hash. It extracts only independent register targets and observed routine times into `verification/fixtures/music-gus-initialization.json`; production never imports this file. The generator is compared against those targets in `verification/native-stmik-gus-initialization.json`. Tests also check all 32 stopped voice engines, the separate 16-voice volume clear, the initial 48-record state, stereo/mono branching, fresh result objects, invalid inputs, and failure on missing or changed reference data.

This is register-value/order coverage. It does not model failed hardware detection, register-index readbacks, RAM detection writes, uploads, analog mixer ports, ISA delays, interrupts, or GF1 service phase. Observed PIC timestamps are preserved for provenance and are not generator inputs. The combined write count does not establish waveform equality or physical-card output equality.
