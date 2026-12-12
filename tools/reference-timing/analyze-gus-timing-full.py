#!/usr/bin/env python3
"""Validate source-counted slice costs and native mixer phase in the full timing capture."""
import argparse
import collections
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def sha(path):
    h = hashlib.sha256()
    with path.open('rb') as f:
        for block in iter(lambda: f.read(1024 * 1024), b''):
            h.update(block)
    return h.hexdigest()


def add_samples_phase(m, length):
    """Recompute AddSamples/loadCurrentSample/runSampleInterpolation control flow.

    No sample values or observed post-state enter this calculation. It models
    one callback, not the entire PIC/mixer scheduler between callbacks.
    """
    f, slew, out = m['freqFraction'], m['slewFraction'], m['bufferWrite']
    rate, slew_rate, den = m['freqN'], m['slewN'], m['freqD']
    loaded, remaining = m['currentLoaded'], length
    if out >= 2048:
        return f, slew, out, loaded, 0
    if not loaded:
        if not remaining:
            return f, slew, out, loaded, 0
        remaining -= 1
        loaded = True
        if not remaining:
            return den, den, out, loaded, 1
        remaining -= 1
        f = slew = 0
    while True:
        if f >= den:
            if remaining == 0:
                break
            remaining -= 1
            f -= den
            slew = f
        if out >= 2048:
            break
        while slew < den:
            f += rate
            slew += slew_rate
            out += 1
            if out >= 2048:
                break
        if out >= 2048:
            break
        while f < den:
            f += rate
            out += 1
            if out >= 2048:
                break
        if out >= 2048:
            break
    return f, slew, out, loaded, length - remaining


def compact(e):
    return {k: e[k] for k in ['event', 'sequence', 'picMs', 'mixedSamples', 'mixerEpochMs', 'phase', 'register', 'value', 'requestedLength',
        'channel', 'activeChannels', 'resetRegister', 'baseFrequency', 'nativeCallbackId',
        'callbackFramesCompleted', 'generatorFramesMasterEnabled', 'mixerNativeFramesConsumed', 'mixer'] if k in e}


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--capture', type=Path, default=ROOT / '.verification/reference/gus-timing-full')
    p.add_argument('--build', type=Path, default=ROOT / '.verification/reference/gus-timing-observer-build')
    p.add_argument('--out', type=Path, default=ROOT / 'verification/native-stmik-gus-timing-full.json')
    a = p.parse_args()
    equivalence = json.loads((a.capture / 'equivalence.json').read_text())
    assert equivalence['passed'] and equivalence['sameExecutable'] and equivalence['fullPcmIdentical']
    assert [e['file'] for e in equivalence['files']] == [f'second_{i:03d}.avi' for i in range(15)]
    graphics_frames = sum(e['controlFrames'] for e in equivalence['files'][1:14])
    assert graphics_frames == 69091, 'Incomplete normal-route graphics coverage'
    audio = equivalence['audio']
    assert audio['commonPrefixIdentical'] and audio['controlSamples'] == audio['traceSamples']
    manifest = json.loads((a.capture / 'manifest.json').read_text())
    assert sha(a.capture / 'manifest.json') == equivalence['manifestSha256']
    assert manifest['emulatedSeconds'] == 991
    for run in manifest['runs'].values():
        assert run['exitCode'] == 0 and run['binarySha256'] == manifest['binarySha256']
    assert sha(a.build / 'capture-runner-full-used.py') == manifest['runnerSha256']
    source_report_path = ROOT / 'verification/native-stmik-gus-scheduling.json'
    source_report = json.loads(source_report_path.read_text())
    driver_report_path = ROOT / 'verification/native-stmik-gus-driver.json'
    driver_report = json.loads(driver_report_path.read_text())
    assert driver_report['exact'] and driver_report['complete']
    pairs = {(int(x['fromIp'], 16), int(x['toIp'], 16)): x for x in source_report['fixedPathChecks']}
    hist = {k: collections.Counter() for k in pairs}
    errors, counts = collections.Counter(), collections.Counter()
    examples = []
    previous = pending = register_enter = None
    trace = a.capture / 'enabled/events.jsonl'
    h = hashlib.sha256()
    total_frames = total_consumed = 0
    initial, controls, first_starts = [], [], []
    after_fillup, rates = collections.Counter(), collections.Counter()
    max_pending_output = 0
    last_pic_ms = 0
    final_reset = None
    for line in trace.open('rb'):
        assert line.endswith(b'\n')
        h.update(line)
        if b'"event":"gus_' not in line and b'"event":"instruction"' not in line:
            continue
        e = json.loads(line)
        event = e['event']
        last_pic_ms = max(last_pic_ms, e['picMs'])
        if event == 'gus_native_begin':
            assert pending is None
            pending = e
            assert e['callbackFramesCompleted'] == total_frames and e['mixerNativeFramesConsumed'] == total_consumed
            m = e['mixer']
            expected_request = ((m['renderingToN'] - m['bufferWrite']) * m['freqN'] + m['freqFraction'] + m['freqD'] - 1) // m['freqD'] + (not m['currentLoaded'])
            if e['requestedLength'] != expected_request:
                errors['callbackRequestFormula'] += 1
            if len(initial) < 2:
                initial.append(compact(e))
        elif event == 'gus_native_end':
            assert pending and e['nativeCallbackId'] == pending['nativeCallbackId'] and e['requestedLength'] == pending['requestedLength']
            predicted = add_samples_phase(pending['mixer'], pending['requestedLength'])
            m = e['mixer']
            actual = (m['freqFraction'], m['slewFraction'], m['bufferWrite'], m['currentLoaded'],
                      e['mixerNativeFramesConsumed'] - pending['mixerNativeFramesConsumed'])
            if predicted != actual:
                errors['callbackPhase'] += 1
                if len(examples) < 5:
                    examples.append(dict(event=event, picMs=e['picMs'], predicted=predicted, actual=actual))
            total_frames += e['requestedLength']
            total_consumed += predicted[-1]
            assert total_frames == e['callbackFramesCompleted']
            counts['callbacks'] += 1
            counts['nativeFramesNotConsumed'] += e['requestedLength'] - actual[-1]
            rates[e['baseFrequency']] += 1
            max_pending_output = max(max_pending_output, m['bufferWrite'] - m['bufferRead'])
            pending = None
        elif event == 'gus_timing_state':
            phase = e['phase']
            if phase == 'handler-enter':
                assert register_enter is None
                register_enter = e
                counts['registerWrites'] += 1
                if e['cs'] == 0xb4f and e['ip'] == 0x6484 and e['register'] == 0x4c:
                    assert final_reset is None and e['value'] == 0
                    final_reset = compact(e)
                if previous and previous['cs'] == e['cs'] == 0xb4f and previous['channel'] == e['channel']:
                    key = previous['ip'], e['ip']
                    if key in pairs:
                        source = pairs[key]
                        elapsed_raw = (e['picMs'] - previous['picMs']) * 12019
                        elapsed = round(elapsed_raw)
                        instructions = e['normalInstructions'] - previous['normalInstructions']
                        io = e['cpuIoDelayRemoved'] - previous['cpuIoDelayRemoved']
                        slices = e['sliceId'] - previous['sliceId']
                        expected_instructions = len(source['instructions'])
                        expected_io = source['predictedCycles'] - expected_instructions
                        ok = (abs(elapsed_raw - elapsed) < .001 and
                              previous['cpuCycleMax'] == e['cpuCycleMax'] == 12019 and
                              instructions == expected_instructions and io == expected_io and
                              elapsed == source['predictedCycles'] + slices and
                              previous['lastCallback'] == e['lastCallback'] == 0 and
                              previous['observedIrqDepth'] == e['observedIrqDepth'] == 1)
                        hist[key][(elapsed - source['predictedCycles'], slices)] += 1
                        if not ok:
                            errors['fixedPath'] += 1
                previous = e
            elif phase == 'after-existing-fillup':
                assert register_enter
                after_fillup[e['callbackFramesCompleted'] - register_enter['callbackFramesCompleted']] += 1
            elif phase == 'no-fillup-before-mutation':
                assert register_enter
                if e['callbackFramesCompleted'] != register_enter['callbackFramesCompleted']:
                    errors['unexpectedSynthesisWithoutFillup'] += 1
            elif phase == 'handler-exit':
                assert register_enter and (e['register'], e['value']) == (register_enter['register'], register_enter['value'])
                register_enter = None
            if e['register'] in [14, 76] and phase in ['handler-enter', 'handler-exit', 'reset-before-existing-fillup', 'reset-after-existing-fillup']:
                controls.append(compact(e))
            if phase == 'handler-exit' and e['cs'] == 0xb4f and e['register'] == 0 and e['value'] & 0x300 == 0 and e['picMs'] > 3900 and len(first_starts) < 3:
                first_starts.append(compact(e))
        elif event == 'instruction' and e['cs'] == 0xb4f:
            if e['label'] == 'driver_enter' and e['ip'] == 0x5781:
                counts['dispatcherEntries'] += 1
            if e['label'] == 'tick_call' and e['ip'] == 0x51b1:
                raw = bytes.fromhex(e['csBytes'])
                counts['activeSequencerCalls'] += bool(raw[0x939 - e['csBytesOffset']])
    assert pending is None and register_enter is None
    assert h.hexdigest() == equivalence['traceSha256']
    assert counts['activeSequencerCalls'] == source_report['counts']['activeCalls'] == 48799
    assert counts['registerWrites'] == source_report['counts']['allObservedRegisterWrites'] == 925149
    assert all(sum(v.values()) == driver_report['allocations'] == 15302 for v in hist.values())
    assert counts['callbacks'] >= 990000 and last_pic_ms >= 990900
    assert final_reset is not None and final_reset['picMs'] > 990000
    assert total_frames == total_consumed and counts['nativeFramesNotConsumed'] == 0
    report = dict(schema=1, passed=not errors, complete=True,
        coverage=dict(emulatedSeconds=manifest['emulatedSeconds'], graphicsFrames=graphics_frames,
            lastPicMs=last_pic_ms, finalReset=final_reset, expectedCalls=48799, expectedRegisterWrites=925149, expectedPathInstances=15302),
        driverCoverageReportSha256=sha(driver_report_path), counts=dict(counts), errors=dict(errors), examples=examples,
        traceSha256=h.hexdigest(), binarySha256=equivalence['binarySha256'],
        scriptSha256=sha(Path(__file__)), sourceSchedulingReportSha256=sha(source_report_path),
        buildProvenance=json.loads((a.build / 'build-provenance.json').read_text()),
        control=dict(reportSha256=sha(a.capture / 'equivalence.json'), manifestSha256=sha(a.capture / 'manifest.json'),
            runnerUsedSha256=manifest['runnerSha256'], fullPcmIdentical=True, observerHeader=equivalence['traceHeader'],
            totalVideoFrames=equivalence['totalVideoFrames'], audio=audio),
        fixedPaths=[dict(fromIp=hex(k[0]), toIp=hex(k[1]), observations=sum(v.values()),
                        sourceCycles=pairs[k]['predictedCycles'], residuals=[dict(extraCycles=extra, extraSlices=slices, count=n) for (extra,slices),n in sorted(v.items())]) for k,v in hist.items()],
        mixer=dict(callbackFramesCompleted=total_frames, nativeFramesConsumed=total_consumed,
            callbackRates=dict(sorted(rates.items())), maximumGeneratedOutputFramesAheadOfRead=max_pending_output,
            initialCallbacks=initial, countResetTransitions=controls, firstStartControlWrites=first_starts,
            existingFillupNativeFramesHistogram=dict(sorted(after_fillup.items()))),
        scope=['All callback request and within-callback fractional updates are independently recomputed from source control flow.',
            'Fixed-path elapsed cycles equal source instruction plus I/O costs plus observed normal-core slice boundaries; no residual is fitted.',
            'Between-callback PIC/mixer scheduling is still observed input. No autonomous global GF1 service epoch or physical hardware phase is claimed.',
            'The emulator native generator uses 38588 Hz after the count write; the vendor core uses rational 617400/16. They remain distinct targets.'])
    a.out.write_text(json.dumps(report, indent=2) + '\n')
    print(json.dumps(dict(passed=report['passed'], counts=report['counts'], errors=report['errors'], nativeFrames=total_frames)))
    raise SystemExit(0 if report['passed'] else 1)


if __name__ == '__main__':
    main()
