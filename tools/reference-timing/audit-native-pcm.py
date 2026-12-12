#!/usr/bin/env python3
"""Compare captured GUS envelopes to replay at the fixed native clock (no fit).

Requires numpy and ffmpeg. The diagnostic retains every six-second window and
reports both spectral-envelope and positive spectral-flux correspondence. These
metrics locate gross transport errors; different resamplers and note envelopes
prevent treating their maxima as exact voice onset measurements.
"""
import argparse
import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess
import numpy as np

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--port-audio', type=Path, required=True)
parser.add_argument('--layout', type=Path, required=True)
parser.add_argument('--wav', type=Path, required=True)
parser.add_argument('--output', type=Path, required=True)
args = parser.parse_args()
spec = importlib.util.spec_from_file_location('align', Path(__file__).parent.parent / 'reference-audit/align-audio.py')
audio = importlib.util.module_from_spec(spec)
spec.loader.exec_module(audio)
layout = json.loads(args.layout.read_text())
assert layout['rate'] == audio.RATE and layout['scale'] == 1
port = np.fromfile(args.port_audio, dtype='<f4')
assert np.isfinite(port).all()
native = np.frombuffer(subprocess.check_output(['ffmpeg', '-v', 'error', '-i', str(args.wav), '-ac', '1', '-ar', str(audio.RATE), '-f', 'f32le', '-']), dtype='<f4')
origin, mixer_epoch = 3.972608370080706, .000750395207588
wav_offset = origin - mixer_epoch
port_features, native_features = audio.features(port), audio.features(native)
flux = lambda values: np.maximum(0, values - np.vstack([values[:2], values[:-2]]))
results = []
for name, pf, nf in [('spectral-envelope', port_features, native_features), ('spectral-flux', flux(port_features), flux(native_features))]:
    anchors = []
    for segment in layout['segments']:
        for center in np.arange(segment['startTime'] + 8, segment['endTime'] - 8, 10):
            start = center - 3
            first = round((start + wav_offset - .075) * audio.FEATURE_RATE)
            last = round((start + wav_offset + 6 + .075) * audio.FEATURE_RATE)
            template = pf[round(start * audio.FEATURE_RATE):round((start + 6) * audio.FEATURE_RATE)]
            index, correlation = audio.correlate(template, nf[first:last])
            observed = (first + index) / audio.FEATURE_RATE
            expected = round(start * audio.FEATURE_RATE) / audio.FEATURE_RATE + wav_offset
            anchors.append(dict(song=segment['id'], canonicalCenterSeconds=float(center),
                fixedClockResidualMs=(observed - expected) * 1000, correlation=correlation))
    summary = []
    for segment in layout['segments']:
        selected = [entry for entry in anchors if entry['song'] == segment['id']]
        residuals = np.array([entry['fixedClockResidualMs'] for entry in selected])
        summary.append(dict(song=segment['id'], windows=len(selected),
            medianResidualMs=float(np.median(residuals)), minimumResidualMs=float(residuals.min()),
            maximumResidualMs=float(residuals.max()), minimumCorrelation=min(entry['correlation'] for entry in selected)))
    results.append(dict(method=name, summary=summary, anchors=anchors))
result = dict(schema=1, fixedWavOffsetSeconds=wav_offset,
    referenceEpochPicMs=origin * 1000, mixerEpochPicMs=mixer_epoch * 1000,
    portAudioSha256=hashlib.file_digest(open(args.port_audio, 'rb'), 'sha256').hexdigest(),
    nativeWavSha256=hashlib.file_digest(open(args.wav, 'rb'), 'sha256').hexdigest(),
    portOutputRate=audio.RATE, portOutputFrames=len(port), allSamplesFinite=True,
    method='Every six-second window at ten-second spacing; 24 spectral bands, 512-sample FFT, 55-sample hop. Search limited to ±75ms around the observed 1:1 clock. No windows discarded and no correction applied to playback.',
    limitations=['GUS and IBXM differ in sample interpolation, channel envelopes, volume quantization and small DC residue during loader gaps.',
        'Broad sustained notes have ambiguous envelope maxima. Correlation offsets are diagnostics, not exact source tick errors.',
        'The 44.1kHz PCM onset fixtures separately test exact first attacks of all three songs.',
        'Browser device timestamps compensate output buffering; physical display/audio latency is device-dependent and is not measured by this offline audit.'],
    results=results)
args.output.write_text(json.dumps(result, indent=2) + '\n')
print(json.dumps([dict(method=result['method'], summary=result['summary']) for result in results], indent=2))
