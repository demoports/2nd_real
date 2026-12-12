# Asynchronous GUS preparation and seek protocol

The worker loads an authenticated copy of the normal 486 source plan and
its seek checkpoints, and prepares the tracker display metadata. It
retains the index across seeks. The main-thread client sends preparation and
seek requests; it does not render PCM, construct checkpoints or catch up an audio
engine. `SecondRealityMusic` uses it for `normal` / `486dx33` / `looping=0`,
then installs the prepared vendor replay in `SecondRealityWorklet` through
`SecondRealityOutput`. Other routes keep the existing IBXM path.

```js
const client = new SecondRealityGusWorkerClient({ onProgress, onError });
const prepared = await client.prepare(pack, { generation, signal });
// Music forwards prepared.assets/replayMetadata/state in load.gusPrepared.
const seek = await client.seekFrames(canonicalFrame, { generation: nextGeneration, signal });
// Install seek.state only if its generation still matches the transport.
client.dispose();
```

`prepare` snapshots the caller's score before transferring its own copy. A
separate explicit preparation replaces the previous session. Ordinary seek,
pause rewind and resume preparation reuse the existing
index; they never regenerate the complete soundtrack. `seekFrames` accepts an
integer canonical 44.1 kHz frame in the finite route. Device-rate fractional
position remains an outer transport concern and must not be rounded away when
the prepared state is installed.

## Browser transport

`load.gusPrepared` carries `{planId, assets, replayMetadata, frame:0, state}`.
The worklet copies and structurally validates the trusted worker plan, restores
the complete prepared facade, and creates the existing device-rate output
adapter. It performs no source generation, prehistory rendering or full-route
seek catch-up during installation.

For seek/select/pause, Music preserves the exact coordinate
`{sourceFrame, phase}` with denominator equal to the device rate on this 1:1
route. It asks the worker for the integer canonical frame, then sends
`installPrepared` with the prepared envelope, coordinate, operation, explicit
playing intent, generation and request ID. Validation completes before state is
replaced. Seek/select retain a pending scheduled start; pause clears it. Explicit
playing intent survives an old render reaching EOF during worker preparation.

Pause closes the main-thread gain immediately and sends `hold` to stop rendering
without waiting for worker restoration. `hold` has no acknowledgement; the
completed prepared pause supplies the final position. Stale generations cannot
install old state or reopen the gate. Reset restores the retained frame-zero
checkpoint; returning to the launcher reuses the index and context. Disposal or
fatal errors close the gate and release the worker. Ordinary pause suspends the
context after restoration; visibility pause keeps it available for a later
gesture-driven resume.

The launcher displays preparation progress before enabling START. Native
preparation has a 120-second timeout; legacy loading retains 20 seconds and
transport commands retain a five-second guard. The earlier browser run took
about 30 seconds because each session synthesized the entire route before START.

## Messages and ownership

Messages use protocol version 1 and carry both `generation` and `requestId`.
The client can allocate generations or accept the surrounding transport's
explicit generation. Equal generations still use distinct request IDs; a newer
request supersedes the old one. Both endpoints reject stale replies/progress.

| Request | Result |
| --- | --- |
| `prepare` with owned score bytes | `prepared`: plan ID, duration, index metadata, transferable `assets`, detached `replayMetadata`, frame 0 and its complete provider `state` |
| `seek` with plan ID and canonical frame | `sought`: plan ID, frame, preceding checkpoint frame, catch-up count and complete provider `state` |
| `cancel` | Abort pending work; retain a previously accepted index for further seeks. Cancelling preparation also releases an unused completed index whose ready reply was still in flight. |
| `dispose` | Abort work and release the retained index; the client terminates the dedicated worker immediately. |

Request failures carry an error name/message; cancellation rejects the client
promise with `AbortError`. Fatal worker errors and malformed current replies
terminate the endpoint and notify `onError(error)` once, including failures
while idle. The equivalent `error` event has `detail: { error, generation }`.
Notification happens after disposal; any pending request also rejects with the
same failure. Intentional cancellation/disposal does not emit a fatal error.
Invalid or already-aborted new requests do not supersede an otherwise valid
pending request.

The worker retains its private immutable plan/RAM versions. Outgoing data is
detached before transfer, so sending assets cannot detach the worker's retained
arrays. `secondRealityGusTransferables(record)` returns a unique transfer list
for aliases and cyclic records; it excludes shared buffers. Main-thread assets
may be forwarded to a worklet with ownership transfer, after which their main-
thread buffers are detached while worker-side seeking remains available.
Consumers must treat authenticated assets as read-only.

Web Crypto authentication runs in the worker. A worklet has no Web Crypto and
must use the provider's separately named `importTrustedGusSourcePlan` only for
the trusted, authenticated-worker message path, with its separately retained
expected plan ID and full structural validation. That path is not a general
hash bypass for untrusted input. No full-plan hashing or seek catch-up belongs
in an audio render callback.

## Index and consumed frontier

During asset generation, `SecondRealityGusCheckpoints.js` saves the complete provider snapshot at frame
0, every 44,100 canonical frames, and the final frame. The normal route has
43,488,678 canonical frames and 988 checkpoints. It renders in reusable
8,192-frame stereo discard buffers and yields at every checkpoint boundary.
Progress reports the phase, completed canonical frame, total and checkpoint
count. No rendered PCM history is retained.

A seek binary-searches the latest checkpoint at or before its target, creates
an isolated provider, restores that complete snapshot, then discards fewer
than 44,100 frames. Catch-up yields between 8,192-frame chunks and checks its
abort signal. Separate request-owned providers prevent an old asynchronous
seek from mutating a newer one. Snapshot RAM references the immutable plan
version instead of copying 1 MiB into every checkpoint.

The state is opaque to the protocol. In particular, `left`, `right`, native
service time, pending-event cursor and GF1 state retain the consumed look-ahead
frontier. The worker never derives hardware position from public canonical
position or rewinds the hardware while keeping an already-consumed sample pair.
Pause-driven rewinds use this same asynchronous preparation path; the worklet
only validates and installs a completed state at a safe boundary.

## Verification and limits

The release assets live under `data/audio/`. The [compiled command asset](COMPILED-PLAN.md) contains the
register writes and their CPU-cycle timing. The worker reconstructs sample RAM
from `REALITY.FC` and verifies the full plan fingerprint. The checkpoint asset
contains the GF1 state at each seek point, including voice positions, ramps and
the interpolation samples needed to continue exactly from that point. Together
the compressed assets occupy 784,346 bytes.

The [browser startup measurement](../../verification/native-gus-fast-browser-startup.json)
on localhost fell from 29.75 seconds to 0.35 seconds at 48 kHz, with all six
playback and seek checks passing. This measures audio readiness. Network
transfer and visual asset loading also affect when the launcher enables START.
The [full audio comparison](STARTUP-CACHE.md) checks every seek state and all
43,488,678 stereo frames against an uninterrupted source render.

To regenerate the assets after changing the score processing or GF1 model,
run these commands without `--check`. With `--check`, they verify that the
committed files match fresh source generation.

```sh
node tools/verify-gus/build-compiled-plan.mjs --check
node tools/verify-gus/build-checkpoint-asset.mjs --check
node tools/verify-gus/audit-startup-cache.mjs
```

```sh
node --test tools/verify-gus/worker-protocol.test.mjs \
  tools/verify-gus/worker-checkpoints.test.mjs \
  tools/verify-gus/gus-worklet.test.mjs \
  tools/verify-gus/gus-music-transport.test.mjs
node tools/verify-gus/audit-worker-preparation.mjs
```

Focused tests cover actual-provider continuation at checkpoint edges,
EOF and rewinds, complete future-state/PCM equality, cancellation, stale and
equal-generation requests, buffer transfer/alias ownership, worker failure,
malformed requests, disposal and the ready-response cancellation race. The
worklet suite imports the actual processor without WebCrypto or `structuredClone`
and checks fractional pause/resume, prepared windows at 44.1/48/96 kHz, scheduled
starts, EOF recovery, mono advancement and legacy controls. Transport tests use
controlled browser endpoints to exercise initialization/control races and
fail-closed behavior without substituting those mocks for synthesis tests.

The earlier [full-route backend audit](../../verification/native-gus-worker-preparation.json)
builds all 988 checkpoints and restores ten real-route targets from transferred
assets. It verifies the catch-up bound, provider structural restoration and
unchanged code throughout the run. Transferable plan/RAM assets occupy
21,340,736 bytes. The recorded Node run takes about 25 seconds including cooperative
yields; this is not a browser audio deadline measurement.

Browsers without gzip stream support can still generate the plan and
checkpoints locally using the original preparation path. Corrupt assets
produce an error. An asset from another release cannot silently supply
commands or seek states.

The [baseline browser report](../../verification/native-gus-browser-transport.json)
records six passing checks using the original preparation path, transport and worklet
at a 48 kHz device rate: running clock, pause/resume, fractional cross-song seeks,
seek/pause cancellation, reset reuse, and single EOF completion followed by
restart/disposal. The audio graph renders with the destination muted; this is
not a listening or physical-latency measurement. To reproduce, serve the
repository on localhost or HTTPS, open
`tools/verify-gus/browser-transport.html`, and use its Prepare and Run buttons.
The page displays the complete result and fails on any failed assertion.

The provider uses its declared vendor service convention. The unchanged
application gain and full-route output bounds are measured in
[VENDOR-PROVIDER.md](VENDOR-PROVIDER.md). These tests do not claim original or
physical-card PCM identity; the exact emulator PCM diagnostic remains separate.
