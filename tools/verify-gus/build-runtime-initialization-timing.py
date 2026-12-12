#!/usr/bin/env python3
"""Port the frozen initialization traversal and compact anchor/slice calibration."""
import argparse
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
TRAVERSAL_SHA = '1ffab15a5d2e016c0ee8a0a2fedd8362b098c960625635275e5a07fb80d007d9'
TABLE_SHA = 'aab2fd26954ab7a31d71bbe0f9163cba3bc673a793af5be30bf5c5b7f59f1ae8'
DRIVER_TABLE_SHA = 'a69212dccffd12a1c57722ec482059ed3f88cb53fa168189cf8da7e4c4ee82c6'


def sha(data):
    return hashlib.sha256(data).hexdigest()


def build(directory, profile_path):
    traversal = (ROOT / 'tools/verify-gus/stmik-initialization-timing.mjs').read_bytes()
    table_bytes = (ROOT / 'tools/verify-gus/stmik-initialization-microcode.json').read_bytes()
    driver_bytes = (ROOT / 'tools/verify-gus/stmik-driver-microcode.json').read_bytes()
    assert sha(traversal) == TRAVERSAL_SHA and sha(table_bytes) == TABLE_SHA and sha(driver_bytes) == DRIVER_TABLE_SHA
    table = json.loads(table_bytes)
    profile = json.loads(profile_path.read_bytes())
    assert profile['exact'] and profile['traceSha256'] == 'bec18b0ff0df8bcf713154a6226dd389abb1298d83e3cdb4d9d3fad58d03e26a'
    for name, expected in profile['sourceToolsSha256'].items():
        assert sha((ROOT / 'tools/verify-gus' / name).read_bytes()) == expected, name
    assert sha((ROOT / 'js/audio/StmikGusInitialization.js').read_bytes()) == profile['productionInitializationSha256']
    assert sha((ROOT / 'tools/verify-gus/compare-initialization-timing.py').read_bytes()) == profile['comparatorSha256']
    groups = profile['groups']
    assert len(groups) == 21 and sum(len(group['sliceInstructionOffsets']) for group in groups) == 71
    directory.mkdir(parents=True, exist_ok=True)
    provenance = dict(sourceSegmentSha256=table['sourceSegmentSha256'],
        historicalTraversalSha256=TRAVERSAL_SHA, historicalTableSha256=TABLE_SHA,
        driverTableSha256=DRIVER_TABLE_SHA, generatorSha256=sha(Path(__file__).read_bytes()),
        instructionCount=len(table['instructions']), costModel=table['costModel'])
    (directory / 'StmikGusInitializationTimingMicrocode.js').write_text(
        '// Generated released initialization instructions; no observed timing or register values.\n'
        + 'export const STMIK_GUS_INIT_TIMING_PROVENANCE = Object.freeze(' + json.dumps(provenance, separators=(',', ':')) + ');\n'
        + 'const table = ' + json.dumps(table, separators=(',', ':')) + ';\n'
        + 'table.instructions.forEach(Object.freeze);\nObject.freeze(table.instructions);\n'
        + 'Object.freeze(table.coldInitialRecords);\nexport const STMIK_GUS_INIT_TIMING_MICROCODE = Object.freeze(table);\n')
    code = traversal.decode()
    code = code[code.index('export function stmikInitializationTiming('):code.index('export function normalStmikGusInitializationTimings(')]
    code = code.replace('export function stmikInitializationTiming(', 'export function stmikGusInitializationTiming(')
    header = '''// Generated browser port of the independently validated initialization paths.
// Source-relative costs only; first-write anchors and CPU slices are separate.
import { STMIK_GUS_TIMING_MICROCODE, STMIK_GUS_TIMING_PROVENANCE } from './StmikGusTimingMicrocode.js';
import { STMIK_GUS_INIT_TIMING_MICROCODE, STMIK_GUS_INIT_TIMING_PROVENANCE } from './StmikGusInitializationTimingMicrocode.js';
const assert = {
  ok(value, message = 'Invalid initialization source state') { if (!value) throw new Error(message); },
  equal(a, b, message = 'Initialization source invariant failed') { if (a !== b) throw new Error(message); },
};
const sourceSha = STMIK_GUS_INIT_TIMING_PROVENANCE.sourceSegmentSha256;
assert.equal(STMIK_GUS_TIMING_PROVENANCE.sourceSegmentSha256, sourceSha);
assert.equal(STMIK_GUS_TIMING_PROVENANCE.historicalTableSha256, STMIK_GUS_INIT_TIMING_PROVENANCE.driverTableSha256);
const cold = STMIK_GUS_INIT_TIMING_MICROCODE.coldInitialRecords;
assert.ok(cold.count === 48 && cold.hardwareVoice === 0 && cold.rampMode === 0 && cold.cachedPosition === 0);
const instructions = new Map([...STMIK_GUS_TIMING_MICROCODE.instructions,
  ...STMIK_GUS_INIT_TIMING_MICROCODE.instructions].map(row => [row[0], row]));

'''
    (directory / 'StmikGusInitializationTiming.js').write_text((header + code).rstrip('\n') + '\n')
    packed = json.dumps(groups, separators=(',', ':'))
    metadata = dict(schemaVersion=1, profileId='normal486-stmik-initialization-v1',
        program='normal', pacing='486dx33', looping=False, cpuCyclesPerMs=12019,
        records=21, writes=859, slices=71, anchorKind='first-data-write',
        packedBytes=len(packed.encode()), packedSha256=sha(packed.encode()),
        scorePackSha256=sha((ROOT / 'data/MAIN/DATA/REALITY.FC').read_bytes()),
        sourceSegmentSha256=table['sourceSegmentSha256'], historicalTraversalSha256=TRAVERSAL_SHA,
        historicalTableSha256=TABLE_SHA, driverTableSha256=DRIVER_TABLE_SHA,
        traceSha256=profile['traceSha256'], auditProfileSha256=sha(profile_path.read_bytes()),
        builderSha256=sha(Path(__file__).read_bytes()),
        scope='One first-data-write anchor per source routine plus normal-core slice instruction offsets; no per-write time/value table.')
    (directory / 'StmikGusInitializationTiming486Profile.js').write_text(
        '// Generated calibrated first-write anchors and CPU slice locations only.\n'
        + 'export const STMIK_GUS_INIT_486_PROFILE = Object.freeze(' + json.dumps(metadata, separators=(',', ':')) + ');\n'
        + 'export const STMIK_GUS_INIT_486_PACKED = ' + json.dumps(packed) + ';\n')
    return {name: sha((directory / name).read_bytes()) for name in (
        'StmikGusInitializationTimingMicrocode.js', 'StmikGusInitializationTiming.js', 'StmikGusInitializationTiming486Profile.js')}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output-directory', type=Path, default=ROOT / 'js/audio')
    parser.add_argument('--profile', type=Path, default=ROOT / '.verification/stmik-initialization-timing/profile.json')
    args = parser.parse_args()
    print(json.dumps(build(args.output_directory, args.profile)))
