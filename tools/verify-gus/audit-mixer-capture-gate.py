#!/usr/bin/env python3
"""Derive WAV capture gating from source counters, never waveform alignment."""
import argparse
import hashlib
import json
from pathlib import Path
import wave

ROOT = Path(__file__).resolve().parents[2]


def sha(path):
    h = hashlib.sha256()
    with path.open('rb') as f:
        for data in iter(lambda: f.read(1024 * 1024), b''):
            h.update(data)
    return h.hexdigest()


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--capture', type=Path, default=ROOT / '.verification/reference/gus-timing-full')
    p.add_argument('--emulator-source', type=Path, default=Path('/tmp/second-reality-verification/dosbox-x-gus-timing'))
    p.add_argument('--out', type=Path, default=ROOT / 'verification/native-stmik-gus-capture-gate.json')
    a = p.parse_args()
    trace = a.capture / 'enabled/events.jsonl'
    control = json.loads((a.capture / 'equivalence.json').read_text())
    schedule_path = ROOT / 'verification/native-stmik-gus-global-mixer.json'
    schedule = json.loads(schedule_path.read_text())
    assert control['passed'] and control['fullPcmIdentical'] and schedule['stateExact']
    assert control['traceSha256'] == schedule['inputTraceSha256']
    digest = hashlib.sha256()
    first = last = None
    next_sample = blocks = 0
    start_offset = None
    before_capture = []
    for line in trace.open('rb'):
        assert line.endswith(b'\n')
        digest.update(line)
        if first is None and b'"event":"gus_native_end"' in line:
            before_capture.append(json.loads(line))
        if b'"event":"audio_block"' not in line:
            continue
        e = json.loads(line)
        if first is None:
            first = e
            assert e['sample'] == 0
            start_offset = e['mixedSamples']
        assert e['file'] == first['file'] and e['rate'] == 44100
        assert e['sample'] == next_sample
        assert e['mixedSamples'] - e['sample'] == start_offset
        next_sample += e['length']
        blocks += 1
        last = e
    assert digest.hexdigest() == control['traceSha256']
    wav_path = a.capture / 'enabled' / Path(first['file']).name
    with wave.open(str(wav_path)) as wav:
        assert (wav.getnchannels(), wav.getsampwidth(), wav.getframerate()) == (2, 2, 44100)
        assert wav.getnframes() == next_sample == control['audio']['traceSamples']
    mixer_end = last['mixedSamples'] + last['length']
    assert mixer_end == schedule['predicted']['outputFrames']
    previous_native_batch = max((e for e in before_capture if e['mixedSamples'] < start_offset), key=lambda e:e['sequence'])
    source_files = ['src/hardware/hardware.cpp', 'src/hardware/mixer.cpp', 'src/hardware/pic.cpp', 'src/shell/shell_cmds.cpp']
    report = dict(schema=1, exact=True, audioBlocks=blocks, waveFrames=next_sample,
        mixerFrameInterval=dict(startInclusive=start_offset, endExclusive=mixer_end),
        formula='mixerFrame = waveFrame + startInclusive; comparison crop only, no runtime offset',
        firstBlock=first, lastBlock=last,
        captureEnablePicMsBounds=dict(afterLastUncapturedNativeBatch=previous_native_batch['picMs'],
            beforeOrAtFirstCapturedBlock=first['picMs']),
        stop='The 991000ms time-limit check precedes TIMER_AddTick handlers; the last completed mixer tick is990999. Capture teardown flushes buffered frames without padding.',
        traceSha256=digest.hexdigest(), wavSha256=sha(wav_path), controlReportSha256=sha(a.capture / 'equivalence.json'),
        scheduleReportSha256=sha(schedule_path), scriptSha256=sha(Path(__file__)),
        emulatorFilesSha256={name:sha(a.emulator_source / name) for name in source_files},
        sourceSemantics=['DX-CAPTURE /A enables CAPTURE_WAVE before launching the guest program.',
            'CAPTURE_AddWave opens the WAV lazily with length/used zero; SRTraceAudio reports length/4+used before copying the current block.',
            'MIXER_MixData calls CAPTURE_AddWave before incrementing mixer_sample_counter by that block length.',
            'CAPTURE_WaveEvent teardown writes exactly used stereo frames, with no leading alignment or trailing padding.'],
        limitations=['The exact flag-toggle instruction time is not observed; its sample frontier and per-block mapping are exact.',
            'The derived crop applies to this capture, not to acoustic device latency or physical GF1 phase.'])
    a.out.write_text(json.dumps(report, indent=2) + '\n')
    print(json.dumps({k:report[k] for k in ['exact','audioBlocks','waveFrames','mixerFrameInterval']}))


if __name__ == '__main__':
    main()
