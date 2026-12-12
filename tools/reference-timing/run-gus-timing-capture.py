#!/usr/bin/env python3
"""Capture a same-executable observer-off/on GUS timing control pair."""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import subprocess

HERE = Path(__file__).resolve().parent
FLAGS = {
    'SR_TRACE_GUS_TIMING': '1',
    'SR_TRACE_GUS': '1',
    'SR_TRACE_IRQ': '1',
    'SR_TRACE_GUS_TIMING_RANGE': '0xb4f0:0x12897',
    'SR_TRACE_CS_RANGE': '0x930:0x20',
    'SR_TRACE_WATCHES': 'tick_call:0x106a1,tick_done:0x106a4,driver_enter:0x10c71,driver_done:0x10c94,channel_enter:0x12497,volume_enter:0x11b50',
}


def sha(path):
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        for data in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(data)
    return digest.hexdigest()


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--binary', required=True, type=Path)
    p.add_argument('--base-config', required=True, type=Path)
    p.add_argument('--out-root', required=True, type=Path)
    p.add_argument('--seconds', type=int, default=115)
    a = p.parse_args()
    binary = a.binary.resolve()
    target = a.out_root.resolve()
    target.mkdir(parents=True, exist_ok=False)  # Never overwrite a pinned capture.
    config = a.base_config.read_text()
    assert len(re.findall(r'^captures=.*$', config, re.M)) == 1
    spec = importlib.util.spec_from_file_location('captures', HERE / 'verify-captures.py')
    captures = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(captures)
    env = {k: v for k, v in os.environ.items() if not k.startswith('SR_TRACE_')}
    env.update(SDL_VIDEODRIVER='dummy', SDL_AUDIODRIVER='dummy')
    manifest = dict(schema=1, sameExecutable=True, binary=str(binary), binarySha256=sha(binary),
        baseConfigSha256=sha(a.base_config), runnerSha256=sha(Path(__file__)), emulatedSeconds=a.seconds,
        observerFlags=dict(FLAGS), scope='New-build observer off/on comparison only; no equality with older PCM assumed.', runs={})
    processes = []
    logs = []
    for name in ['control', 'enabled']:
        directory = target / name
        directory.mkdir()
        cfg = directory / 'reference.conf'
        cfg.write_text(re.sub(r'^captures=.*$', 'captures=' + str(directory), config, flags=re.M))
        run_env = dict(env)
        if name == 'enabled':
            run_env.update(FLAGS)
            run_env['SR_TRACE_FILE'] = str(directory / 'events.jsonl')
        command = [str(binary), '-conf', str(cfg), '-fastlaunch', '-nomenu', '-nogui', '-time-limit', str(a.seconds)]
        manifest['runs'][name] = dict(command=command, configSha256=sha(cfg), binarySha256=sha(binary),
            traceEnvironment={k: v for k, v in run_env.items() if k.startswith('SR_TRACE_')},
            sdlEnvironment={k: run_env[k] for k in ['SDL_VIDEODRIVER', 'SDL_AUDIODRIVER']})
        log = (directory / 'run.log').open('w')
        logs.append(log)
        processes.append((name, subprocess.Popen(command, cwd=target, env=run_env, stdout=log, stderr=subprocess.STDOUT)))
    (target / 'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')
    failures = []
    for name, process in processes:
        code = process.wait()
        manifest['runs'][name]['exitCode'] = code
        if code:
            failures.append([name, code])
    for log in logs:
        log.close()
    manifest['binaryAfterSha256'] = sha(binary)
    manifest['sameExecutable'] = all(run['binarySha256'] == manifest['binarySha256'] == manifest['binaryAfterSha256'] for run in manifest['runs'].values())
    (target / 'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')
    assert not failures, failures
    assert manifest['sameExecutable']
    control = target / 'control'
    enabled = target / 'enabled'
    names = sorted(p.name for p in control.glob('*.avi'))
    assert names and names == sorted(p.name for p in enabled.glob('*.avi'))
    entries = []
    for name in names:
        left, right = captures.packets(control / name), captures.packets(enabled / name)
        entries.append(dict(file=name, controlFrames=len(left['video']), observedFrames=len(right['video']),
            videoIdentical=left['video'] == right['video'], aviAudioIdentical=left['audio'] == right['audio'],
            controlSha256=sha(control / name), enabledSha256=sha(enabled / name)))
    wavs = sorted(p.name for p in control.glob('*.wav'))
    assert len(wavs) == 1 and wavs == sorted(p.name for p in enabled.glob('*.wav'))
    audio = captures.compare_audio(control / wavs[0], enabled / wavs[0])
    header = None
    trace = enabled / 'events.jsonl'
    with trace.open() as stream:
        for line in stream:
            if '"event":"gus_timing_header"' in line:
                header = json.loads(line)
                break
    assert header and header['baseIrqEnabled'] and header['baseProcessFilter'] == 0 and header['basePhysicalFilterAllowedCount'] == 0
    full_pcm_identical = audio['commonPrefixIdentical'] and audio['controlSamples'] == audio['traceSamples']
    passed = all(e['videoIdentical'] and e['aviAudioIdentical'] for e in entries) and full_pcm_identical
    report = dict(schema=1, passed=passed, sameExecutable=True, binarySha256=manifest['binarySha256'],
        manifestSha256=sha(target / 'manifest.json'), traceSha256=sha(trace), traceHeader=header,
        files=entries, audio=audio, fullPcmIdentical=full_pcm_identical,
        totalVideoFrames=sum(e['controlFrames'] for e in entries),
        scope='All captured video packets, AVI audio, and complete equal-length WAV PCM. Different tail lengths fail.')
    (target / 'equivalence.json').write_text(json.dumps(report, indent=2) + '\n')
    print(json.dumps({k: report[k] for k in ['passed', 'sameExecutable', 'totalVideoFrames']}) + f' commonPCM={audio["commonSamples"]}')
    raise SystemExit(0 if passed else 1)


if __name__ == '__main__':
    main()
