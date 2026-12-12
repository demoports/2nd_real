# Independent startup cache audit

`audit-startup-cache.mjs` checks the actual worker preparation backend against
fresh source synthesis. Its oracle does not load either startup asset. It
generates the complete source command plan, synthesizes one uninterrupted
route, and saves provider states at frame zero, every 44,100 canonical frames,
and EOF. That produces 988 states and 43,488,678 stereo frames. The full
Float64 little-endian PCM digest must also equal the earlier frozen
`native-gus-vendor-provider.json` result.

The second pass loads the compiled command plan and checkpoint asset through
the production worker backend and its real authentication/decoding path. The
audit replaces only HTTP delivery with repository file reads. It requires both
assets to be fetched, so an accidental eager fallback cannot pass unnoticed.
Every loaded checkpoint must equal its independently synthesized state. Starting
from each loaded checkpoint, the audit then renders the entire next interval
and checks the resulting state against the next oracle checkpoint. Concatenating
these intervals must reproduce the full earlier PCM digest exactly. Ten
additional arbitrary seeks check the existing historical 257-frame continuation
digests and the less-than-44,100-frame catch-up bound. Display metadata is also
compared against a separate source sequencer pass.

The [result](../../verification/native-gus-startup-cache.json) records 988 exact
loaded states, 988 exact continuation states, and the complete matching PCM
digest:

```
2e44cc0dadaa024a49188edd1deff7622b629abd147317e843de1190c67400f6
```

Three fresh Node processes measure the actual cached backend's startup and
initial seek. The report includes per-asset size/hash, current source and
generator fingerprints, the source oracle and historical report hashes, and
the existing eager preparation baseline. These are local-file measurements;
they are not cold OS-cache or browser network measurements. The separate
`native-gus-fast-browser-startup.json` report measures the browser transport.

Run a fresh audit from the repository root:

```sh
node tools/verify-gus/audit-startup-cache.mjs
```

The source oracle is retained under `.verification/gus-startup-cache/` to
support an isolated loader rerun:

```sh
node tools/verify-gus/audit-startup-cache.mjs --reuse-oracle
```

Reuse validates the score, source model, historical PCM target, saved states,
and their hashes. `--oracle-only` generates just that oracle; `--output` and
`--directory` select alternate report and local evidence paths. Failed
assertions exit unsuccessfully and cannot create a successful replacement
report. Production audio files must remain unchanged throughout the cache pass.

No historical report is rewritten. This proves that caching preserves the
declared vendor GF1 renderer; it does not establish physical-card PCM identity.
The assets contain no PCM stream. Each checkpoint necessarily retains its two
consumed native stereo samples along with the voice, event, and service state,
so interpolation resumes at the same consumed frontier.
