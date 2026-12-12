#!/usr/bin/env python3
"""The lifecycle selector must not depend on any generated output."""
import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location('shutdown', Path(__file__).with_name('compare-driver-timing-shutdown.py'))
shutdown = importlib.util.module_from_spec(spec)
spec.loader.exec_module(shutdown)


class SourceSelectorTests(unittest.TestCase):
    def groups(self):
        return [dict(tickBefore=tick, channels=list(range(48)), identity=index)
                for index, tick in enumerate(shutdown.EXPECTED_SCAN_TICKS)]

    def test_first_scan_wins_without_time_or_command_fields(self):
        self.assertEqual([g['identity'] for g in shutdown.select_shutdowns(self.groups())], [3, 5, 7])

    def test_missing_or_extra_scan_fails(self):
        groups = self.groups()
        for malformed in (groups[:-1], groups + [groups[-1]], groups[1:]):
            with self.assertRaises(AssertionError):
                shutdown.select_shutdowns(malformed)

    def test_wrong_stride_or_order_fails(self):
        groups = self.groups()
        groups[3]['channels'][1:3] = [2, 1]
        with self.assertRaises(AssertionError):
            shutdown.select_shutdowns(groups)

    def test_later_initialization_cannot_replace_shutdown(self):
        groups = self.groups()
        del groups[3]
        with self.assertRaises(AssertionError):
            shutdown.select_shutdowns(groups)


if __name__ == '__main__':
    unittest.main()
