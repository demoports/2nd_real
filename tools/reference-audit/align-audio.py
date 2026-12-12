#!/usr/bin/env python3
"""Diagnostic audio alignment; this is not an exact tracker-state oracle.

Requires numpy and ffmpeg. Inputs: 11025 Hz mono float32 port audio from
render-audio.mjs, its layout JSON, and a DOSBox WAV. Optional AVI PCM matching
locates each mode-split capture in the WAV without summing video durations.
"""
import argparse
import json
from pathlib import Path
import subprocess
import wave

import numpy as np

RATE, HOP, FFT = 11025, 55, 512
FEATURE_RATE = RATE / HOP


def features(audio):
    windows = np.lib.stride_tricks.sliding_window_view(audio, FFT)[::HOP]
    output = np.empty((len(windows), 24), dtype=np.float32)
    bands = np.rint(np.geomspace(2, 240, 25)).astype(int)
    taper = np.hanning(FFT)
    for start in range(0, len(windows), 1000):
        spectrum = abs(np.fft.rfft(windows[start:start + 1000] * taper, axis=1))
        output[start:start + 1000] = np.stack([
            np.log1p(spectrum[:, lo:max(lo + 1, hi)].mean(axis=1) * 200)
            for lo, hi in zip(bands[:-1], bands[1:])], axis=1)
    return (output - output.mean(axis=0)) / np.maximum(output.std(axis=0), .001)


def correlate(template, search):
    count = len(template)
    size = 1 << (len(search) + count - 2).bit_length()
    values = np.fft.irfft(np.fft.rfft(search, size, axis=0)
                         * np.fft.rfft(template[::-1], size, axis=0), size, axis=0)
    values = values[count - 1:len(search)].sum(axis=1)
    energy = np.r_[0, np.cumsum((search.astype(float) ** 2).sum(axis=1))]
    denominator = np.sqrt((energy[count:] - energy[:-count]) * (template * template).sum())
    values /= np.maximum(denominator, .0001)
    index = values.argmax()
    delta = 0
    if 0 < index < len(values) - 1:
        curvature = values[index - 1] - 2 * values[index] + values[index + 1]
        if curvature:
            delta = .5 * (values[index - 1] - values[index + 1]) / curvature
    return float(index + delta), float(values[index])


def fit(points, rejection=.25):
    x = np.array([point['portOutputTime'] for point in points])
    y = np.array([point['captureTime'] for point in points])
    keep = np.ones(len(x), dtype=bool)
    for _ in range(5):
        slope, intercept = np.polyfit(x[keep], y[keep], 1)
        residuals = y - (slope * x + intercept)
        keep = abs(residuals) < rejection
        if keep.sum() < 3:
            raise ValueError('Too few consistent audio anchors')
    return float(slope), float(intercept), residuals, keep


def avi_offsets(directory, wav):
    with wave.open(str(wav)) as stream:
        rate, channels = stream.getframerate(), stream.getnchannels()
        if stream.getsampwidth() != 2:
            raise ValueError('AVI matching expects PCM16 WAV')
        pcm = stream.readframes(stream.getnframes())
    results = []
    for file in sorted(directory.glob('*.avi')):
        info = json.loads(subprocess.check_output([
            'ffprobe', '-v', 'error', '-show_streams', '-of', 'json', str(file)]))
        video = next(s for s in info['streams'] if s['codec_type'] == 'video')
        raw = subprocess.check_output(['ffmpeg', '-v', 'error', '-i', str(file),
                                       '-map', '0:a', '-t', '1', '-f', 's16le', '-'])
        start = next((i for i in range(0, len(raw) - 4096, 1024)
                      if len(set(raw[i:i + 4096])) > 16), None)
        position = pcm.find(raw[start:start + 4096]) if start is not None else -1
        results.append({
            'file': file.name, 'fps': video['r_frame_rate'],
            'frames': int(video['nb_frames']), 'duration': float(video['duration']),
            'width': video['width'], 'height': video['height'],
            'audioStart': (position - start) / (rate * channels * 2) if position >= 0 else None,
            'audioMatchUnique': pcm.find(raw[start:start + 4096], position + 1) == -1
            if position >= 0 else False,
        })
    return results


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--port-audio', type=Path, required=True)
    parser.add_argument('--layout', type=Path, required=True)
    parser.add_argument('--wav', type=Path, required=True)
    parser.add_argument('--avi-dir', type=Path)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--reference-label', required=True)
    parser.add_argument('--search-radius', type=float, default=15)
    args = parser.parse_args()
    layout = json.loads(args.layout.read_text())
    if layout['rate'] != RATE:
        raise ValueError('Port audio must be 11025 Hz mono float32')
    port_audio = np.fromfile(args.port_audio, dtype='<f4')
    capture_audio = np.frombuffer(subprocess.check_output([
        'ffmpeg', '-v', 'error', '-i', str(args.wav), '-ac', '1', '-ar', str(RATE),
        '-f', 'f32le', '-']), dtype='<f4')
    port, capture = features(port_audio), features(capture_audio)
    models, points = [], []
    for segment in layout['segments']:
        low = max(35, segment['startTime'] * layout['scale'] + 10)
        high = min(segment['endTime'] * layout['scale'] - 8,
                   len(capture_audio) / RATE - 20, len(port_audio) / RATE - 20)
        if high - low < 20:
            continue
        coarse = []
        for center in np.arange(low, high, 10):
            start = center - 5
            first = max(0, round((start - args.search_radius) * FEATURE_RATE))
            last = min(len(capture), round((start + 10 + args.search_radius) * FEATURE_RATE))
            template = port[round(start * FEATURE_RATE):round((start + 10) * FEATURE_RATE)]
            index, coefficient = correlate(template, capture[first:last])
            coarse.append({'portOutputTime': float(center),
                           'captureTime': (first + index) / FEATURE_RATE + 5,
                           'correlation': coefficient})
        slope, intercept, _, _ = fit(coarse)
        fine = []
        for center in np.arange(low, high, 5):
            length, start = 6, center - 3
            predicted = slope * start + intercept
            first = max(0, round((predicted - .15) * FEATURE_RATE))
            last = min(len(capture), round((predicted + slope * length + .15) * FEATURE_RATE))
            source = (np.arange(round(length * slope * FEATURE_RATE)) / (slope * FEATURE_RATE) + start) * FEATURE_RATE
            indices = source.astype(int)
            phase = (source - indices)[:, None]
            template = port[indices] * (1 - phase) + port[indices + 1] * phase
            index, coefficient = correlate(template, capture[first:last])
            fine.append({'region': segment['id'], 'portOutputTime': float(center),
                         'captureTime': (first + index) / FEATURE_RATE + slope * length / 2,
                         'correlation': coefficient})
        slope, intercept, residuals, keep = fit(fine)
        models.append({
            'region': segment['id'], 'canonicalStart': segment['startTime'],
            'canonicalEnd': segment['endTime'],
            'canonicalToCaptureSlope': slope * layout['scale'], 'captureIntercept': intercept,
            'points': len(fine), 'retainedPoints': int(keep.sum()),
            'rmsResidualSeconds': float(np.sqrt(np.mean(residuals[keep] ** 2))),
            'maxResidualSeconds': float(max(abs(residuals[keep]))),
            'correlationMin': min(point['correlation'] for point in fine),
            'correlationMedian': float(np.median([point['correlation'] for point in fine])),
        })
        points.extend(fine)
    result = {
        'referenceLabel': args.reference_label, 'referenceWav': args.wav.name,
        'portPacing': '486dx33', 'portCanonicalToOutputScale': layout['scale'],
        'mapping': 'captureSeconds = canonicalToCaptureSlope * portCanonicalSeconds + captureIntercept',
        'method': '24 log spectral bands, 512-sample FFT, 55-sample hop at 11025 Hz; coarse 10s windows then affine-warped 6s windows; independent fit per loader song.',
        'limitations': [
            'Diagnostic correspondence only, not proof of exact tracker state or pixel perfection.',
            'GUS and IBXM PCM differ; original copper polling quantizes note timing while the port uses an average rational tick clock.',
            'Audio/video capture phase and within-song timing uncertainty remain; mode changes must use measured audio offsets.',
        ],
        'models': models, 'points': points,
        'streams': avi_offsets(args.avi_dir, args.wav) if args.avi_dir else [],
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, indent=2) + '\n')
    print(json.dumps({'models': models, 'output': str(args.output)}, indent=2))


if __name__ == '__main__':
    main()
