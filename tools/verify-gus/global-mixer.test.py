#!/usr/bin/env python3
"""Source edge cases for the mixer scheduler, without trace inputs."""
import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location('global_mixer', Path(__file__).with_name('analyze-global-mixer.py'))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class GlobalMixerTests(unittest.TestCase):
    def test_constructor_fillup_uses_source_cpu_epoch_while_disabled(self):
        mixer = module.Mixer()
        self.assertEqual(mixer.output, 33)
        self.assertEqual(mixer.native, 0)
        self.assertFalse(mixer.m['currentLoaded'])
        self.assertEqual(mixer.m['renderN'], 33)
        self.assertEqual(mixer.m['freqN'], 44100)

    def test_timer_schedule_needs_no_observation_records(self):
        mixer = module.Mixer()
        records = list(module.generate_events(mixer, [], 2))
        self.assertEqual([r[0] for r in records], ['callbackBegin', 'callbackEnd'] * 2)
        self.assertEqual([r[1]['requestedLength'] for r in records[::2]], [45, 45])
        self.assertEqual(mixer.native, 90)
        self.assertEqual(mixer.output, 88)

    def test_no_fillup_out_finishes_after_boundary_before_timer(self):
        # OUT DX,AX costs one dispatch plus five ISA cycles. It can finish
        # after the boundary while PIC_Ticks still belongs to the old ms.
        commit = module.CYCLES + 3
        source_tick = (commit - 6) // module.CYCLES
        records = list(module.generate_events(module.Mixer(), [(source_tick, commit, 2, 123)], 1))
        self.assertEqual([r[0] for r in records], ['handlerExit', 'callbackBegin', 'callbackEnd'])
        nominal = list(module.generate_events(module.Mixer(), [(1, commit, 2, 123)], 1))
        self.assertEqual([r[0] for r in nominal], ['callbackBegin', 'callbackEnd', 'handlerExit'])

    def test_fraction_emits_45_sample_interval_after_tenth_tick(self):
        mixer = module.Mixer()
        list(module.generate_events(mixer, [], 10))
        self.assertEqual(mixer.output, 440)
        self.assertEqual(mixer.whole, 45)
        list(module.generate_events(mixer, [], 11))
        self.assertEqual(mixer.output, 485)


if __name__ == '__main__':
    unittest.main()
