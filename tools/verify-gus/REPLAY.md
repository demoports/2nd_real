# Prepared canonical GUS replay

`js/audio/SecondRealityGusReplay.js` adapts the vendor GF1 provider to the
canonical replay interface used by `SecondRealityOutput`. It supports only the
complete authenticated normal route, `486dx33`, looping disabled (`0`), and
44,100 canonical stereo frames per second. Duration is exactly **43,488,678**
frames, including the existing silent transport tail. This facade adds no gain,
filter, clipping, command timing, or seek catch-up.

```js
const replayMetadata = await createSecondRealityGusReplayMetadata(pack);
// Worker prepares the source plan and its complete checkpoint index.
const replay = new SecondRealityGusReplay(plan, {
  metadata: replayMetadata,
  preparedState: { planId: plan.id, frame: 0, state: preparedInitialState },
});
const output = SecondRealityOutput.fromReplay(replay, audioContext.sampleRate);

// Await a worker response for the exact canonical integer frame first.
replay.installPreparedState(workerSeekResult);
output.setSourcePosition(workerSeekResult.frame, deviceFractionalPhase);
```

Construction and installation accept the worker envelope `{planId, frame,
state}`; extra worker generation/request/checkpoint fields are harmless. The
provider must already have both interpolation frames, including its consumed
look-ahead. The facade restores into a new provider and validates everything
before replacing the live one. All incoming state is copied. It neither calls
`prepare()` nor renders discarded audio. An unprepared frame-zero provider is
rejected, avoiding hidden prehistory work in an audio callback.

`seekFrames(frame)` only acknowledges the provider's already installed matching
integer frame. A different frame, a fractional frame, or a value outside the
finite route throws without changing state. `seek(seconds)` and
`selectSegment(id, localSeconds)` use the existing canonical rounding rule but
still require that matching installed position. The output adapter keeps its
device-rate fractional phase separately; its cache must be cleared after
installing a seek result. Its `setSourcePosition` path performs that step.

The first installed prepared frame-zero state is retained for `reset()`. A
facade constructed at a nonzero frame can receive a separate frame-zero
`initialState` envelope; otherwise reset explicitly throws until a prepared
frame-zero state has been installed. `savePreparedState()` returns a detached
envelope including native look-ahead. It does not expose internal mutable state.

`render(left, right, count)` requires stereo `Float32Array` buffers and returns
the requested number of output frames, bounded by both buffers. Muting zeros
the outputs while the provider continues to advance. At EOF, position remains
exactly at the canonical endpoint and rendering zero extends without consuming
more commands or native frames. Normal route metadata, segment fields, `state`,
`ended`, and reset behavior match the existing replay interface. Hidden exits,
other programs, looping routes and other CPU profiles are unsupported.

## Source-generated UI metadata

`SecondRealityGusReplayMetadata.js` performs a separate worker-only sequencer
pass over the SHA-256-checked release pack. It does not modify the frozen GUS
source program or its fingerprint bindings. It returns a detached schema-1 DTO
with module metadata, the existing three-segment native layout, and source
order/row arrays for all **48,799** actual ticks. No captured row values or PCM
are inputs, and none of this DTO controls audio synthesis or command timing.

The legacy IBXM replay buffers the current tick and then advances its sequencer
before returning audio. Thus its public order/row changes on the first consumed
frame of a tick, and remains at that next state through the buffered remainder.
The facade preserves that display convention. One final display-only sequencer
step per song produces the state shown in the trailing silence; the retained
state passed to the next song is captured **before** that extra step. These
display steps never enter the source driver or its finite command schedule.

The facade validates and copies a trusted worker metadata DTO. Its schema,
release identity, exact fixed layout, tick counts, array types, and order/row
bounds are checked. This structural validation does not authenticate arbitrary
external row values; the trusted worker is responsible for running the
source-derived builder. Plan authentication and provider checkpoint validation
remain separate.

## Verification

```sh
node --test tools/verify-gus/gus-replay.test.mjs
```

The tests compare module/layout metadata and every source tick boundary plus
its first consumed frame against uninterrupted `SecondRealityReplay`:
**97,617 positions**, including song changes, silent gaps, and EOF. They also
check split-block provider equality, mute advancement, copied checkpoint
continuation, reset, invalid-install atomicity, rejected seeks, existing output
adapter fractional interpolation, and a complete provider run through canonical
EOF with unchanged terminal state after zero extension. These are interface and
vendor-provider consistency checks, not claims of physical GF1 PCM equality.
