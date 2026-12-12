#!/usr/bin/env python3
"""Fail-closed checks for the original-side source evidence reducer."""
import importlib.util
import struct
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
spec = importlib.util.spec_from_file_location('stmik_source', HERE / 'audit-stmik-source.py')
audit = importlib.util.module_from_spec(spec)
spec.loader.exec_module(audit)


class SourceEvidenceTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.source = ROOT / '.verification/reference/original-source/MAIN'
        cls.obj = (cls.source / 'STMIK.300').read_bytes()
        cls.header = (cls.source / 'STMIK.H').read_bytes()
        cls.loader = Path('/tmp/second-reality-verification/unpacked-loader/output.000.exe')

    def test_complete_release_binding(self):
        with tempfile.TemporaryDirectory() as directory:
            run = subprocess.run([sys.executable, str(HERE / 'audit-stmik-source.py'),
                                  '--source-dir', str(self.source), '--released-loader', str(self.loader),
                                  '--output', str(Path(directory) / 'audit.json')],
                                 cwd=ROOT, capture_output=True, text=True)
            self.assertEqual(run.returncode, 0, run.stderr)

    def test_corrupt_record_checksum_is_rejected(self):
        changed = bytearray(self.obj)
        changed[5] ^= 1
        with self.assertRaisesRegex(ValueError, 'checksum'):
            audit.reconstruct_object(changed)

    def test_duplicate_data_cannot_overwrite_evidence(self):
        offset = 0
        while offset < len(self.obj):
            kind, length = struct.unpack_from('<BH', self.obj, offset)
            if kind in (0xA0, 0xA2):
                record = self.obj[offset:offset + length + 3]
                break
            offset += length + 3
        with self.assertRaisesRegex(ValueError, 'Overlapping'):
            audit.reconstruct_object(self.obj + record)

    def test_header_width_change_is_rejected(self):
        self.assertIn(b'unsigned long\tm_pos;', self.header)
        changed = self.header.replace(b'unsigned long\tm_pos;', b'unsigned int\tm_pos;')
        with self.assertRaisesRegex(ValueError, 'struct length'):
            audit.parse_channel_header(changed)

    def test_changed_release_emits_no_success_report(self):
        changed = bytearray(self.loader.read_bytes())
        header = struct.unpack_from('<H', changed, 8)[0] * 16
        changed[header + audit.SEGMENT_LOAD_OFFSET + 0x4771] ^= 1
        with tempfile.TemporaryDirectory() as directory:
            directory = Path(directory)
            loader, output = directory / 'changed.exe', directory / 'audit.json'
            loader.write_bytes(changed)
            run = subprocess.run([sys.executable, str(HERE / 'audit-stmik-source.py'),
                                  '--source-dir', str(self.source), '--released-loader', str(loader),
                                  '--output', str(output)], cwd=ROOT, capture_output=True, text=True)
            self.assertNotEqual(run.returncode, 0)
            self.assertIn('differs from release', run.stderr)
            self.assertFalse(output.exists())


if __name__ == '__main__':
    unittest.main()
