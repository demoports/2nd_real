#!/usr/bin/env python3
"""Replay global DOSBox mixer control flow without callback-state reseeding."""
import argparse
import collections
import hashlib
import importlib.util
import json
import math
from pathlib import Path
import struct

ROOT = Path(__file__).resolve().parents[2]
HELPER = ROOT / 'tools/reference-timing/analyze-gus-timing-prefix.py'
spec = importlib.util.spec_from_file_location('phase', HELPER)
phase = importlib.util.module_from_spec(spec)
spec.loader.exec_module(phase)
DRIVER = ROOT / 'tools/verify-gus/stmik-driver-prototype.py'
driver_spec = importlib.util.spec_from_file_location('driver', DRIVER)
driver = importlib.util.module_from_spec(driver_spec)
driver_spec.loader.exec_module(driver)
CYCLES = 12019


def f32(v):
    return struct.unpack('<f', struct.pack('<f', v))[0]


class Mixer:
    def __init__(self):
        self.tick = 0
        self.whole = 44
        self.fraction = 0
        self.rendered = 0
        self.output = 0
        self.native = 0
        self.consumed = 0
        self.master_native = 0
        self.callbacks = 0
        self.pending = collections.deque()
        self.active = self.reset = self.base = 0
        self.m = dict(freqN=48000, freqD=44100, freqDOriginal=1, freqFraction=0, slewFraction=0,
            slewN=48000, slewWantedN=0, currentLoaded=False, renderingToN=0, renderingToD=0,
            renderN=0, renderD=0, bufferRead=0, bufferWrite=0, lastSampleWrite=0, enabled=False)
        # Source CPU globals begin CycleLeft=3000/Cycles=0; config changes Max to12019.
        self.write(0x4c, 0, CYCLES - 3000)
        self.m['enabled'] = True

    def snapshot(self):
        return dict(mixer=dict(self.m), mixedSamples=self.output,
            callbackFramesCompleted=self.native, mixerNativeFramesConsumed=self.consumed,
            generatorFramesMasterEnabled=self.master_native, activeChannels=self.active,
            resetRegister=self.reset, baseFrequency=self.base, nativeCallbackId=self.callbacks)

    def rate(self, n):
        self.m['freqN'] = self.m['slewN'] = n

    def native_callback(self, length, cause, cycle):
        self.callbacks += 1
        begin = self.snapshot()
        begin['requestedLength'] = length
        predicted = phase.add_samples_phase(self.m, length)
        self.m['freqFraction'], self.m['slewFraction'], self.m['bufferWrite'], self.m['currentLoaded'], consumed = predicted
        self.m['lastSampleWrite'] = self.rendered
        self.native += length
        self.consumed += consumed
        if self.reset & 1:
            self.master_native += length
        end = self.snapshot()
        end['requestedLength'] = length
        self.pending.append(dict(begin=begin, end=end, cause=cause, cycle=cycle))

    def mix(self, fracs, cause, cycle):
        fracs = min(fracs, self.whole * 1000)
        end_frame = fracs == self.whole * 1000
        whole = fracs // 1000
        if whole <= self.rendered:
            return
        m = self.m
        if whole > m['renderN']:
            if not m['enabled']:
                m['renderN'], m['renderD'] = whole, fracs
            else:
                m['renderingToN'], m['renderingToD'] = whole, fracs
                patience = 2
                while m['bufferWrite'] < whole and patience:
                    todo = ((whole - m['bufferWrite']) * m['freqN'] + m['freqFraction'] + m['freqD'] - 1) // m['freqD']
                    if not m['currentLoaded']:
                        todo += 1
                    self.native_callback(todo, cause, cycle)
                    patience -= 1
                assert m['bufferWrite'] >= whole, 'Unexpected padFill branch needs source extension'
                m['bufferRead'] += min(whole - m['renderN'], min(whole, m['bufferWrite']) - m['bufferRead'])
                m['renderN'], m['renderD'] = whole, fracs
        if end_frame:
            m['renderN'] = m['renderD'] = 0
            if m['bufferWrite'] <= self.whole:
                m['bufferWrite'] = m['bufferRead'] = 0
            else:
                m['bufferWrite'] -= self.whole
                m['bufferRead'] = max(0, m['bufferRead'] - self.whole)
            m['lastSampleWrite'] -= self.whole
        self.output += whole - self.rendered
        self.rendered = whole

    def advance(self, tick):
        while self.tick < tick:
            self.mix(self.whole * 1000, 'timer', (self.tick + 1) * CYCLES)
            self.tick += 1
            self.whole = 44
            self.fraction += 100
            if self.fraction >= 1000:
                self.fraction -= 1000
                self.whole += 1
            self.rendered = 0
            # MIXER_Mix's trailing FillUp has zero fraction for a nominal tick.

    def fillup(self, cycle):
        fraction = max(0.0, f32((cycle - self.tick * CYCLES) / CYCLES))
        self.mix(int(float(fraction) * (self.whole * 1000)), 'register', cycle)

    def write(self, reg, value, cycle):
        if reg in [0, 1, 6, 9, 10, 11, 12, 13, 14]:
            self.fillup(cycle)
        if reg == 14:
            self.active = 1 + ((value >> 8) & 31)
            if self.active < 3:
                self.active += 2
            self.active = min(self.active, 32)
            self.base = int(.5 + 1000000.0 / (1.619695497 * self.active))
            self.rate(self.base)
        elif reg == 76:
            old = self.reset
            self.reset = (value >> 8) & 7
            if not value & 0x100:
                self.active = 14
                self.base = int(f32(f32(1000000) / f32(f32(1.619695497) * f32(14))))
                self.fillup(cycle)
                self.rate(self.base)
            if not self.reset & 1 or not old & 1:
                self.reset &= 1


def differences(expected, observed):
    out = {}
    for key, value in expected.items():
        if key == 'mixer':
            out.update({'mixer.' + k: [v, observed['mixer'][k]] for k, v in value.items() if v != observed['mixer'][k]})
        elif value != observed[key]:
            out[key] = [value, observed[key]]
    return out


def generate_events(model, register_inputs, end_tick):
    """Generate the entire schedule from register inputs and a 1ms clock only."""
    def drain():
        while model.pending:
            item = model.pending.popleft()
            yield 'callbackBegin', item['begin'], item['cause'], item['cycle']
            yield 'callbackEnd', item['end'], item['cause'], item['cycle']
    for tick, cycle, reg, value in register_inputs:
        while model.tick < tick:
            model.advance(model.tick + 1)
            yield from drain()
        model.write(reg, value, cycle)
        yield from drain()
        yield 'handlerExit', model.snapshot(), 'register', cycle
    while model.tick < end_tick:
        model.advance(model.tick + 1)
        yield from drain()


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--capture', type=Path, default=ROOT / '.verification/reference/gus-timing-prefix')
    p.add_argument('--ordering', choices=['instruction-start', 'nominal', 'pic-ticks'], default='instruction-start')
    p.add_argument('--out', type=Path, default=Path('/tmp/second-reality-verification/global-mixer-diagnostic.json'))
    p.add_argument('--emulator-source', type=Path, default=Path('/tmp/second-reality-verification/dosbox-x-gus-timing'))
    a = p.parse_args()
    trace = a.capture / 'enabled/events.jsonl'
    control = json.loads((a.capture / 'equivalence.json').read_text())
    manifest = json.loads((a.capture / 'manifest.json').read_text())
    assert control['passed'] and control['sameExecutable']
    source_image = driver.load_image()
    errors, fields, counts = collections.Counter(), collections.Counter(), collections.Counter()
    timing, causes = collections.Counter(), collections.Counter()
    timing_by_cause = collections.defaultdict(collections.Counter)
    examples = []
    inputs = []
    digest = hashlib.sha256()
    input_digest = hashlib.sha256()
    # Pass one retains register inputs only. No callback state/time seeds the
    # independent generator. Storage is bounded by 925149 small tuples, not PCM.
    with trace.open('rb') as stream:
        for line in stream:
            assert line.endswith(b'\n')
            digest.update(line)
            if b'"event":"gus_timing_state"' not in line or b'"phase":"handler-enter"' not in line:
                continue
            e = json.loads(line)
            cycle = round(e['picMs'] * CYCLES)
            counts['registerInputs'] += 1
            if cycle // CYCLES != e['picTicks']:
                counts['registerAcrossNominalTickBoundary'] += 1
            if a.ordering == 'instruction-start':
                assert e['cs'] == 0xb4f and e['lastCallback'] == 0
                opcode = source_image[e['ip']]
                assert opcode in [0xee, 0xef], (e['ip'], opcode)
                io_delay = 9 if opcode == 0xee else 5
                tick = (cycle - io_delay - 1) // CYCLES
                if tick != e['picTicks']:
                    errors['derivedRegisterPicTick'] += 1
            else:
                tick = cycle // CYCLES if a.ordering == 'nominal' else e['picTicks']
            inputs.append((tick, cycle, e['register'], e['value']))
            input_digest.update(struct.pack('<QQHH', tick, cycle, e['register'], e['value']))
    assert digest.hexdigest() == control['traceSha256']
    model = Mixer()
    end_tick = manifest['emulatedSeconds'] * 1000 - 1
    predicted = generate_events(model, inputs, end_tick)
    audio_total = 0
    targets = {'gus_native_begin': 'callbackBegin', 'gus_native_end': 'callbackEnd'}
    with trace.open('rb') as stream:
        for line in stream:
            if b'"event":"audio_block"' in line:
                e = json.loads(line)
                audio_total = e['mixedSamples'] + e['length']
                continue
            if not (b'"event":"gus_native_' in line or
                    (b'"event":"gus_timing_state"' in line and b'"phase":"handler-exit"' in line)):
                continue
            e = json.loads(line)
            kind = targets.get(e['event'], 'handlerExit')
            try:
                expected_kind, expected, cause, cycle = next(predicted)
            except StopIteration:
                errors['unpredictedObservation'] += 1
                continue
            if kind != expected_kind:
                errors['observationOrder'] += 1
                if len(examples) < 12:
                    examples.append(dict(kind=kind, picMs=e['picMs'], expectedKind=expected_kind))
                continue
            diff = differences(expected, e)
            if diff:
                errors[kind] += 1
                fields.update(diff.keys())
                if len(examples) < 12:
                    examples.append(dict(kind=kind, picMs=e['picMs'], sequence=e['sequence'], differences=diff))
            counts[kind + 'Targets'] += 1
            if kind == 'callbackBegin':
                causes[cause] += 1
                residual = round(e['picMs'] * CYCLES) - cycle
                timing[residual] += 1
                timing_by_cause[cause][residual] += 1
    remaining = sum(1 for _ in predicted)
    if remaining:
        errors['unobservedPredictedEvents'] = remaining
    if model.output != audio_total:
        errors['finalOutputFrontier'] += 1
    if counts['registerInputs'] != counts['handlerExitTargets']:
        errors['incompleteRegisterCoverage'] += 1
    if model.callbacks != counts['callbackBeginTargets'] or model.callbacks != counts['callbackEndTargets']:
        errors['incompleteCallbackCoverage'] += 1
    full_coverage_sha = None
    if manifest['emulatedSeconds'] == 991:
        coverage_path = ROOT / 'verification/native-stmik-gus-timing-full.json'
        coverage = json.loads(coverage_path.read_text())
        assert coverage['passed'] and coverage['complete'] and coverage['traceSha256'] == digest.hexdigest()
        assert counts['registerInputs'] == coverage['counts']['registerWrites'] == 925149
        assert counts['callbackBeginTargets'] == counts['callbackEndTargets'] == coverage['counts']['callbacks'] == 1069818
        full_coverage_sha = phase.sha(coverage_path)
    source_files = ['src/hardware/mixer.cpp', 'src/hardware/pic.cpp', 'src/hardware/gus.cpp',
                    'src/hardware/iohandler.cpp', 'src/cpu/cpu.cpp', 'src/dosbox.cpp']
    report = dict(schema=1, stateExact=not errors, callbackTimestampsExact=all(k == 0 for k in timing),
        ordering=a.ordering, emulatedSeconds=manifest['emulatedSeconds'], counts=dict(counts),
        errors=dict(errors), mismatchFields=dict(fields), examples=examples,
        inputTraceSha256=digest.hexdigest(), registerInputSha256=input_digest.hexdigest(),
        scriptSha256=phase.sha(Path(__file__)), phaseHelperSha256=phase.sha(HELPER),
        sourceSegmentSha256=driver.SOURCE_SHA, emulatorFilesSha256={name:phase.sha(a.emulator_source / name) for name in source_files},
        controlReportSha256=phase.sha(a.capture / 'equivalence.json'),
        fullCoverageReportSha256=full_coverage_sha,
        predicted=dict(callbacks=model.callbacks, nativeFrames=model.native, consumedFrames=model.consumed,
            outputFrames=model.output, observedOutputFrames=audio_total, finalPicTick=model.tick, finalMixer=model.snapshot()),
        callbackCauses=dict(causes), callbackTimestampResidualCycles={key:dict(sorted(value.items())) for key,value in timing_by_cause.items()},
        initialization=dict(cpuCycleMax=CYCLES, cpuCycleLeft=3000, cpuCycles=0, initialPicCycles=CYCLES-3000,
            outputRate=44100, gusConfiguredRate=48000, fixedRateOutput=False, noSound=True),
        inputs=['CPU configuration 12019 cycles/ms, source initial CPU_CycleLeft=3000, mixer44100Hz/nosound, GUS default48000Hz/fixed-rate false.',
            'Register number/value/absolute CPU cycle from independent trace, standing in for future source-generated MMIO commands/timing.',
            'The generator sees only those register tuples and the configured capture deadline. Callback records are assertion targets only.',
            'instruction-start mode derives timer ordering from absolute write cycles minus the source OUT instruction and ISA delay; observed PIC_Ticks is checked, not used.',
            'pic-ticks diagnostic mode instead uses observed per-register PIC_Ticks; nominal mode orders writes by their completed cycle.'],
        limitations=['Nominal timer callback timestamps omit CPU/PIC dispatch lateness; those residuals remain explicit and are never fitted.',
            'Absolute register cycles remain execution-environment inputs. Generating command values and relative driver cycles is a separate audit.',
            'This predicts emulator control/frontier state, not physical GF1 service phase or PCM values.'])
    a.out.write_text(json.dumps(report, indent=2) + '\n')
    print(json.dumps({k:report[k] for k in ['stateExact','callbackTimestampsExact','ordering','counts','errors','predicted']}))
    return 0 if report['stateExact'] else 1


if __name__ == '__main__':
    raise SystemExit(main())
