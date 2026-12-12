"""Capture coordinates from the independently validated DOSBox mixer clock."""
import importlib.util
import json
from pathlib import Path

_spec = importlib.util.spec_from_file_location('reference_timing_analyze', Path(__file__).with_name('analyze.py'))
_analyze = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_analyze)


def load_clock(report_path, wav_path):
    report = json.loads(Path(report_path).read_text())
    wave = next(entry for entry in report['audio'] if entry['file'] == Path(wav_path).name)
    assert report['mixerAccumulatorResidualHistogram'] == {'0': wave['blocks']}
    return report, wave


def wave_sample(pic_ms, wave):
    return _analyze.wave_sample(pic_ms, wave)


def sample_boundary(sample, wave):
    """Invert generated-count boundaries; index n occupies cell [n,n+1)."""
    guess = (sample + wave['mixerSampleOffset']) * 1000 / wave['rate']
    low, high = guess - 2, guess + 2
    assert wave_sample(low, wave) < sample <= wave_sample(high, wave)
    for _ in range(64):
        middle = (low + high) / 2
        if wave_sample(middle, wave) >= sample:
            high = middle
        else:
            low = middle
    return high


def clock_metadata(report, wave):
    return dict(traceSha256=report['traceSha256'],
                mixerInitializationPicMs=wave['mixerInitializationPicMs'],
                mixerSampleOffset=wave['mixerSampleOffset'],
                sampleRate=wave['rate'], validatedAudioBlocks=wave['blocks'],
                accumulatorErrors=0,
                method='MIXER_Mix millisecond integer carry plus float PIC_TickIndex truncation, minus the observed mixer-to-WAV sample offset; inverse sample cells use generated-count boundaries n and n+1.')
