#!/usr/bin/env python3
"""Save unfiltered native PCM around the three independently observed play calls."""
import argparse
import gzip
import hashlib
import json
from pathlib import Path
import struct
import wave

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--wav', type=Path, required=True)
parser.add_argument('--audit', type=Path, default=Path('verification/native-music-ticks.json'))
parser.add_argument('--output-dir', type=Path, default=Path('tools/verify-source/fixtures'))
args = parser.parse_args()
metadata = json.loads(args.audit.read_text())
# Independently observed DOSBox mixer sample-zero epoch in the native trace.
epoch = .750395207588
frames = []
with wave.open(str(args.wav)) as wav:
    assert (wav.getframerate(), wav.getnchannels(), wav.getsampwidth()) == (44100, 2, 2)
    for index, song in enumerate(metadata['songs']):
        start = round((song['playEnabledMs'] - epoch) * 44.1)
        wav.setpos(start)
        pcm = wav.readframes(15435)
        assert len(pcm) == 61740
        samples = list(struct.iter_unpack('<hh', pcm))
        onset = next(i for i in range(1, len(samples)) if any(abs(samples[i][c] - samples[i - 1][c]) > 1 for c in range(2)))
        name = f'native-audio-onset-{index}.s16.gz'
        (args.output_dir / name).write_bytes(gzip.compress(pcm, mtime=0))
        frames.append(dict(songIndex=index, wavStartSample=start,
            nativeActivitySample=start + onset, file=name, pcmSha256=hashlib.sha256(pcm).hexdigest()))
manifest = dict(scope='Independent native GUS PCM snippets, unfiltered. Search each complete snippet for its first adjacent-sample change greater than one PCM16 unit; gradual DC residue remains below that threshold. No port-derived search window or playback offset is used.',
    sampleRate=44100, channels=2, mixerEpochPicMs=epoch,
    capture=args.wav.name, captureSha256=hashlib.file_digest(open(args.wav, 'rb'), 'sha256').hexdigest(), frames=frames)
(args.output_dir / 'native-audio-onsets.json').write_text(json.dumps(manifest, indent=2) + '\n')
print(json.dumps(frames, indent=2))
