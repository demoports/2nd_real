# Asynchronous GUS preparation and seek protocol

The standalone worker builds the authenticated normal486 source plan, source
display metadata, and the complete canonical one-second checkpoint index. It
retains that index across seeks. The main-thread client sends preparation and
seek requests; it does not render PCM, construct checkpoints or catch up an audio
engine. Existing `SecondRealityMusic`, `SecondRealityWorklet` and
`SecondRealityOutput` are not changed by these files.

```js
const client = new SecondRealityGusWorkerClient({ onProgress, onError });
const prepared = await client.prepare(pack, { generation, signal });
// Later: forward prepared.assets/replayMetadata/state to an explicit install
// interface. Existing worklet commands are not changed by this component.
const seek = await client.seekFrames(canonicalFrame, { generation: nextGeneration, signal });
// Install seek.state only if its generation still matches the transport.
client.dispose();
```

`prepare` snapshots the caller's score before transferring its own copy. A
separate explicit preparation replaces the previous session and builds a new
index. Ordinary seek, pause rewind and resume preparation reuse the existing
index; they never regenerate the complete soundtrack. `seekFrames` accepts an
integer canonical 44.1 kHz frame in the finite route. Device-rate fractional
position remains an outer transport concern and must not be rounded away when
the prepared state is installed.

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

`SecondRealityGusCheckpoints.js` saves the complete provider snapshot at frame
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

```sh
node --test tools/verify-gus/worker-protocol.test.mjs \
  tools/verify-gus/worker-checkpoints.test.mjs
node tools/verify-gus/audit-worker-preparation.mjs
```

Fifteen focused tests cover actual-provider continuation at checkpoint edges,
EOF and rewinds, complete future-state/PCM equality, cancellation, stale and
equal-generation requests, buffer transfer/alias ownership, worker failure,
malformed requests, disposal and the ready-response cancellation race.

The [full-route backend audit](../../verification/native-gus-worker-preparation.json)
builds all 988 checkpoints and restores ten real-route targets from transferred
assets. It verifies the catch-up bound, provider structural restoration and
unchanged code throughout the run. Transferable plan/RAM assets occupy
21,340,736 bytes. The recorded Node run takes about 25 seconds including cooperative
yields; this is not a browser audio deadline measurement. An existing 20-second
audio-load timeout cannot be assumed sufficient for this new preparation pass.

Plan generation currently includes a synchronous phase (roughly four seconds
on the development host). A client cancellation rejects immediately, but that
worker phase observes cancellation at its next yield; `dispose()` can terminate
it immediately. The longer checkpoint pass is cooperative. Browser timing,
worklet installation cost, transport integration and audible gain remain
separate checks. The provider uses its declared vendor service convention;
these tests do not claim original or physical-card PCM identity.
