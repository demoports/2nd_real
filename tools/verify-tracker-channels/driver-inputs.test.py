#!/usr/bin/env python3
"""Small source-branch regressions, independent of the full trace reducer."""
import importlib.util
import unittest
from pathlib import Path

path = Path(__file__).with_name('derive-stmik-driver-inputs.py')
spec = importlib.util.spec_from_file_location('inputs', path)
inputs = importlib.util.module_from_spec(spec)
spec.loader.exec_module(inputs)


def channel(**values):
    record = dict(channelUsed=1, period=1000, originalPeriod=1000, originalVolume=32,
        lastInstrument=1, rawInstrument=0, rawVolume=255, rawNote=255,
        rawEffect=0, rawParam=0, retriggerCounter=0, bytes=bytes(96).hex())
    record.update(values)
    return record


class DriverInputs(unittest.TestCase):
    def test_global_refresh_bound_depends_on_token_order(self):
        bound = 1
        for slot in [0, 1, 2, 3, 8, 9, 10, 11]:
            bound = inputs.refresh_bound(bound, slot)
        self.assertEqual(bound, 11)
        self.assertNotIn(11, range(bound))
        self.assertIn(11, range(bound + 1))
        self.assertEqual(inputs.refresh_bound(1, 11), 12)

    def test_volume_product_is_the_high_byte_not_round_to_nearest(self):
        self.assertEqual(inputs.mixed_volume(57, 248), 55)
        self.assertEqual(inputs.mixed_volume(10, 232), 9)
        self.assertEqual(inputs.mixed_volume(10, 228), 8)
        self.assertEqual(inputs.mixed_volume(63, 256), 63)
        self.assertEqual(inputs.mixed_volume(255, 65535), 255)  # AH of low AX.

    def test_nonzero_noop_effect_is_dirty_without_volume_update(self):
        before, after = channel(), channel(rawEffect=20, rawParam=0)
        dirty, reasons = inputs.dirty_intent(before, after, [], False, {'tickInRow': 1})
        self.assertTrue(dirty)
        self.assertIn('effectDispatch', reasons)
        self.assertEqual(inputs.volume_calls(before, after, [], {'tickInRow': 1}), [])

    def test_row_replacement_and_retirement_clear_dirty(self):
        before = channel(channelUsed=129)
        after = channel()
        self.assertTrue(inputs.dirty_intent(before, after, [], False, {'tickInRow': 0})[0])
        self.assertFalse(inputs.dirty_intent(before, after, [], True, {'tickInRow': 0})[0])
        self.assertFalse(inputs.dirty_intent(before, channel(channelUsed=0,rawEffect=4), [], False, {'tickInRow': 0})[0])

    def test_deferred_entry_comes_from_SD_origin_not_observed_dirty_bit(self):
        event = channel(channelUsed=1,rawEffect=19,rawParam=0xd3,lastInstrument=0)
        self.assertTrue(inputs.dirty_intent(channel(), channel(), [event], False, {'tickInRow': 3})[0])
        self.assertFalse(inputs.deferred_entry(event, {'tickInRow': 0}))
        ordinary = channel(channelUsed=129,lastInstrument=0)
        self.assertFalse(inputs.dirty_intent(channel(), channel(), [ordinary], False, {'tickInRow': 3})[0])

    def test_base_period_restore_is_source_comparison_not_output_change(self):
        before, after = channel(period=1200), channel(period=1200,originalPeriod=1000)
        self.assertTrue(inputs.dirty_intent(before, after, [], False, {'tickInRow': 0})[0])
        self.assertFalse(inputs.dirty_intent(before, after, [], False, {'tickInRow': 1})[0])

    def test_noop_and_fine_volume_slide_calls(self):
        for effect in [4, 11, 12]:
            for parameter in [0, 0x0f, 0xf0, 0x20]:
                after = channel(rawEffect=effect,rawParam=parameter)
                self.assertTrue(inputs.volume_calls(channel(), after, [], {'tickInRow': 1}))
            for parameter in [0x1f, 0xf1, 0xff]:
                after = channel(rawEffect=effect,rawParam=parameter)
                self.assertFalse(inputs.volume_calls(channel(), after, [], {'tickInRow': 1}))
                self.assertEqual(bool(inputs.volume_calls(channel(), after, [], {'tickInRow': 0})), effect == 4)

    def test_notes_without_volume_do_not_refresh_mixed_volume(self):
        event = channel(rawNote=48)
        self.assertEqual(inputs.volume_calls(channel(), channel(), [event], {'tickInRow': 0}), [])
        self.assertTrue(inputs.cache_reset([event], channel(), channel())[0])
        for patch in [dict(rawInstrument=2), dict(rawVolume=10), dict(rawNote=254)]:
            self.assertTrue(inputs.volume_calls(channel(), channel(), [channel(**patch)], {'tickInRow': 0}))
        self.assertEqual(inputs.volume_calls(channel(), channel(lastInstrument=0), [channel(rawNote=254)], {'tickInRow': 0}), [])

    def test_retrigger_and_note_overlap_is_one_reset_intent(self):
        before = channel(retriggerCounter=3)
        after = channel(rawEffect=17,rawParam=0x93)
        event = channel(rawNote=48)
        self.assertEqual(inputs.cache_reset([event], before, after), (True, True))
        self.assertTrue(inputs.volume_calls(before, after, [], {'tickInRow': 1}))
        self.assertEqual(inputs.cache_reset([channel(rawNote=48,rawEffect=7)], before, channel()), (False, False))
        self.assertTrue(inputs.cache_reset([channel(rawNote=48,rawEffect=7,originalPeriod=0)], before, channel())[0])

    def test_tremor_countdown_and_tremolo_zero_base_guards(self):
        raw = bytearray(96); raw[0x2f] = 1
        self.assertEqual(inputs.volume_calls(channel(bytes=raw.hex()), channel(rawEffect=9), [], {'tickInRow': 0}), [])
        self.assertTrue(inputs.volume_calls(channel(), channel(rawEffect=9), [], {'tickInRow': 0}))
        self.assertTrue(inputs.volume_calls(channel(), channel(rawEffect=18), [], {'tickInRow': 1}))
        self.assertFalse(inputs.volume_calls(channel(), channel(rawEffect=18), [], {'tickInRow': 0}))
        self.assertFalse(inputs.volume_calls(channel(), channel(rawEffect=18,originalVolume=0), [], {'tickInRow': 1}))


if __name__ == '__main__':
    unittest.main()
