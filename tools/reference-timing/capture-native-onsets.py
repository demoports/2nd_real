#!/usr/bin/env python3
"""Save original PCM attacks and independently bounded capture-clock evidence."""
import argparse
import bisect
import gzip
import hashlib
import json
from pathlib import Path
import struct
import wave
from native_audio_clock import load_clock, wave_sample, sample_boundary, clock_metadata

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--wav', type=Path, required=True)
parser.add_argument('--trace', type=Path, default=Path('.verification/reference/trace-enabled/events.jsonl'))
parser.add_argument('--execution-report', type=Path, default=Path('verification/reference-execution-timing.json'))
parser.add_argument('--calibration', type=Path, default=Path('.verification/reference/native-clock-calibration.json'))
parser.add_argument('--equivalence', type=Path, default=Path('verification/reference-trace-equivalence.json'))
parser.add_argument('--output-dir', type=Path, default=Path('tools/verify-source/fixtures'))
args = parser.parse_args()
report, clock = load_clock(args.execution_report, args.wav)
calibration = json.loads(args.calibration.read_text())
equivalence = json.loads(args.equivalence.read_text())['audio']
assert equivalence['commonPrefixIdentical']
frames = []
with wave.open(str(args.wav)) as wav:
    assert (wav.getframerate(), wav.getnchannels(), wav.getsampwidth()) == (44100, 2, 2)
    assert wav.getnframes() == clock['samples'] == equivalence['traceSamples']
    pcm_hash = hashlib.sha256()
    remaining = equivalence['commonSamples']
    while remaining:
        pcm = wav.readframes(min(remaining, 65536))
        assert pcm
        pcm_hash.update(pcm)
        remaining -= len(pcm) // 4
    assert pcm_hash.hexdigest() == equivalence['tracePrefixSha256'] == equivalence['controlPrefixSha256']
    for index, song in enumerate(calibration['songs']):
        start = wave_sample(song['start']['picMs'], clock)
        wav.setpos(start)
        pcm = wav.readframes(15435)
        assert len(pcm) == 61740
        samples = list(struct.iter_unpack('<hh', pcm))
        onset = next(i for i in range(1, len(samples)) if any(abs(samples[i][c] - samples[i - 1][c]) > 1 for c in range(2)))
        onset_sample = start + onset
        interval = [sample_boundary(onset_sample, clock), sample_boundary(onset_sample + 1, clock)]
        ticks = song['ticks']
        tick = bisect.bisect_right([entry['startMs'] for entry in ticks], interval[0]) - 1
        assert tick >= 0 and interval[1] < ticks[tick + 1]['startMs']
        name = f'native-audio-onset-{index}.s16.gz'
        (args.output_dir / name).write_bytes(gzip.compress(pcm, mtime=0))
        frames.append(dict(songIndex=index, wavStartSample=start,
            nativeActivitySample=onset_sample, nativeActivityPicMsRange=interval,
            sampleCellWidthMs=interval[1] - interval[0],
            sourceTick=dict(index=tick, **ticks[tick], nextStartMs=ticks[tick + 1]['startMs']),
            sourceCallToDetectedAttackMsRange=[interval[0] - ticks[tick]['startMs'], interval[1] - ticks[tick]['startMs']],
            sourceReturnToDetectedAttackMsRange=[interval[0] - ticks[tick]['endMs'], interval[1] - ticks[tick]['endMs']],
            file=name, pcmSha256=hashlib.sha256(pcm).hexdigest()))

# Bind each attack to the exact original audio callback that emitted its sample.
# Revalidate every block and the trace hash; no port signal enters this mapping.
digest = hashlib.sha256()
blocks = 0
sample = 0
with args.trace.open('rb') as stream:
    for line in stream:
        digest.update(line)
        if b'"event":"audio_block"' not in line:
            continue
        event = json.loads(line)
        assert event['sample'] == sample
        assert event['mixedSamples'] - event['sample'] == clock['mixerSampleOffset']
        assert event['sample'] + event['length'] == wave_sample(event['picMs'], clock)
        assert event['rate'] == clock['rate'] and event['mixerEpochMs'] == clock['mixerInitializationPicMs']
        for entry in frames:
            if event['sample'] <= entry['nativeActivitySample'] < event['sample'] + event['length']:
                assert 'audioBlock' not in entry
                entry['audioBlock'] = {key: event[key] for key in ['picMs', 'sample', 'length', 'mixedSamples']}
        sample += event['length']
        blocks += 1
assert digest.hexdigest() == report['traceSha256']
assert blocks == clock['blocks'] and sample == clock['samples']
assert all('audioBlock' in entry for entry in frames)
manifest = dict(schema=2,
    scope='Original trace/control-equivalent GUS PCM, paired with the same run’s validated audio_block counter. Search each complete snippet for the first adjacent-sample change greater than one PCM16 unit; no port-derived search window or fitted offset.',
    sampleRate=44100, channels=2, capture=str(args.wav),
    captureSha256=hashlib.file_digest(open(args.wav, 'rb'), 'sha256').hexdigest(),
    pcmControlPrefixSha256=pcm_hash.hexdigest(), clock=clock_metadata(report, clock),
    sequencerTraceSha256=calibration['provenance']['traceSha256'],
    uncertainty='Each native threshold crossing occupies the stated original mixer sample cell. This bounds capture time, not the acoustic onset or waveform mismatch. Tracker computation and subsequent GUS register updates are separate; the call interval alone does not bound hardware or detected waveform onset.',
    frames=frames)
(args.output_dir / 'native-audio-onsets.json').write_text(json.dumps(manifest, indent=2) + '\n')
print(json.dumps(frames, indent=2))
