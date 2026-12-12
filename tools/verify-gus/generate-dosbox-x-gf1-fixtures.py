#!/usr/bin/env python3
"""Generate small expected arithmetic fixtures from compiled pinned source."""
import argparse
import hashlib
import importlib.util
import json
import pathlib
import subprocess
import tempfile

HERE = pathlib.Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('probe', HERE / 'build-dosbox-x-gf1-probe.py')
probe = importlib.util.module_from_spec(spec)
spec.loader.exec_module(probe)


def protocol(operations):
    lines = []
    for op in operations:
        if op[0] == 'u':
            lines.append('U ' + ' '.join(map(str, [op[1], len(op[2]), *op[2]])))
        else:
            lines.append(' '.join(map(str, [op[0].upper(), *op[1:]])))
    return '\n'.join(lines) + '\n'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', required=True)
    parser.add_argument('--output', default=str(HERE / 'dosbox-x-gf1-fixtures.json'))
    args = parser.parse_args()
    vectors = subprocess.check_output(['node', str(HERE / 'dosbox-x-gf1-vectors.mjs')])
    cases = json.loads(vectors)
    with tempfile.TemporaryDirectory(prefix='dosbox-gf1-probe-') as directory:
        executable = pathlib.Path(directory) / 'probe'
        provenance = probe.build(args.source, executable)
        # The same vectors must also match normal optimized target arithmetic,
        # without -fwrapv. C++ signed overflow is not a hardware specification.
        optimized = pathlib.Path(directory) / 'probe-default'
        subprocess.run(['c++', '-std=c++17', '-O2', str(executable) + '.cpp', '-o', str(optimized)], check=True)
        def run(binary, text):
            return subprocess.check_output([str(binary)], input=text, text=True)
        tables = json.loads(run(executable, 'T\n'))
        result = []
        voice_states, voice_ids = [], {}
        for case in cases:
            text = protocol(case['operations'])
            output = run(executable, text)
            if output != run(optimized, text):
                raise ValueError('Default and explicit-wrap builds disagree for ' + case['name'])
            expected = [json.loads(line) for line in output.splitlines()]
            for item in expected:
                if not isinstance(item, dict):
                    continue
                ids = []
                for voice in item.pop('voices'):
                    key = json.dumps(voice, separators=(',', ':'))
                    if key not in voice_ids:
                        voice_ids[key] = len(voice_states)
                        voice_states.append(voice)
                    ids.append(voice_ids[key])
                item['voiceIds'] = ids
            result.append({'name': case['name'], 'expected': expected})
    data = {'schemaVersion': 1, 'provenance': {**provenance,
        'defaultOptimizedBuildAlsoExact': True,
        'vectorsSha256': hashlib.sha256(vectors).hexdigest()}, 'tables': tables,
        'voiceStates': voice_states, 'cases': result}
    output_path = pathlib.Path(args.output)
    output_path.write_text(json.dumps(data, separators=(',', ':')) + '\n')
    print(json.dumps({'cases': len(cases), 'output': str(output_path), 'bytes': output_path.stat().st_size,
                      'sha256': hashlib.sha256(output_path.read_bytes()).hexdigest()}))


if __name__ == '__main__':
    main()
