#!/usr/bin/env python3
"""Independent original-driver vectors and explicit unsupported-case checks."""
import importlib.util,json,unittest
from pathlib import Path
HERE=Path(__file__).resolve().parent;ROOT=HERE.parents[1]
spec=importlib.util.spec_from_file_location('driver',HERE/'stmik-driver-prototype.py');driver=importlib.util.module_from_spec(spec);spec.loader.exec_module(driver)
spec=importlib.util.spec_from_file_location('samples',HERE/'stmik-driver-prototype-samples.py');samples=importlib.util.module_from_spec(spec);spec.loader.exec_module(samples)

class SourceDriverTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.image=driver.load_image()
        cls.fixture=json.loads((ROOT/'verification/fixtures/music-gus-driver.json').read_text())
    def test_original_initial_and_cache_restart_commits(self):
        model=driver.Driver(self.image)
        for tick in self.fixture['ticks']:
            _,writes=model.commit(tick['logicalInputs'],tick['cacheResetCommands'])
            self.assertEqual(writes,tick['expectedWrites'])
            self.assertEqual(model.state,tick['expectedDriverState'])
        self.assertEqual(model.allocations,6)
        self.assertEqual(model.deferred_cache_restarts,3)
    def test_driver_state_cannot_be_reseeded_from_observation(self):
        model=driver.Driver(self.image);tick=self.fixture['ticks'][0]
        inputs=[dict(r) for r in tick['logicalInputs']];inputs[0]['hardwareVoice']=4
        with self.assertRaises(AssertionError):model.commit(inputs,tick['cacheResetCommands'])
    def test_logical_volume_change_is_detected_by_original_targets(self):
        model=driver.Driver(self.image);tick=self.fixture['ticks'][0]
        inputs=[dict(r) for r in tick['logicalInputs']];inputs[0]['mixedVolume']+=1
        _,writes=model.commit(inputs,tick['cacheResetCommands'])
        self.assertNotEqual(writes,tick['expectedWrites'])
    def test_released_quiet_sentinel_is_not_logical_zero(self):
        model=driver.Driver(self.image)
        self.assertEqual(model.volumes,self.fixture['sourceVolumeTable'])
        self.assertEqual([model.volumes[i] for i in (0,1,63,64)],[0x5000,0x8ff0,0xef80,0x0100])
    def test_lowword_empty_sample_and_full_allocator_fail_closed(self):
        model=driver.Driver(self.image);r=dict(self.fixture['ticks'][0]['logicalInputs'][0],sampleEnd=65536)
        model.channel(r);self.assertEqual(model.commands,[]);self.assertEqual(r['hardwareVoice'],255)
        model.busy=[True]*16
        with self.assertRaisesRegex(RuntimeError,'hardware-status'):model.channel(dict(r))
    def test_sample_provenance_has_no_unknown_end_or_neighbor(self):
        modules=samples.source_uploads((ROOT/'data/MAIN/DATA/REALITY.FC').read_bytes())
        uploads=[u for m in modules for u in m]
        self.assertEqual(len(uploads),63)
        self.assertEqual(sum(len(u['unknownActiveBytes']) for u in uploads),0)
        self.assertEqual(sum(sum(b is None for b in u['data']) for u in uploads),12)
        u=next(u for u in modules[1] if u['instrument']==33)
        self.assertEqual([i for i,b in enumerate(u['data']) if b is None],list(range(4832,4844)))
        self.assertEqual(u['playbackEnd'],4320)
    def test_released_short_loop_do_while_boundary(self):
        self.assertEqual(samples.source_playback_end(600,300,500,True),500)
        self.assertEqual(samples.source_playback_end(4,0,4,True),496)
        self.assertEqual(samples.source_playback_end(3,0,3,False),35)
    def test_modified_soundtrack_fails_closed(self):
        pack=bytearray((ROOT/'data/MAIN/DATA/REALITY.FC').read_bytes());pack[-1]^=1
        with self.assertRaises(AssertionError):samples.source_uploads(pack)

if __name__=='__main__':unittest.main()
