#!/usr/bin/env python3
"""Compile untouched pinned mixer methods into a small synthetic DSP oracle."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
REVISION = '9a9f97e98453ffc8fa5f270ad6a30b57c6f0a4fc'
SOURCE_SHA256 = 'a89c6ad3db41b5d69ef2ae744c5095a42d14a7e541c949c069660999f4e1de81'


def sha(data):
    return hashlib.sha256(data).hexdigest()


def block(source, marker, prefix=None):
    """Return a complete unchanged C++ function/block, ignoring comment braces."""
    start = source.index(marker)
    if prefix:
        start = source.rindex(prefix, 0, start)
    brace = source.index('{', start)
    tokens = re.compile(r'//[^\n]*|/\*[\s\S]*?\*/|"(?:\\.|[^"\\])*"|\'(?:\\.|[^\'\\])*\'|[{}]')
    depth = 0
    for match in tokens.finditer(source, brace):
        if match[0] == '{':
            depth += 1
        elif match[0] == '}':
            depth -= 1
            if depth == 0:
                return source[start:match.end()]
    raise ValueError('Unclosed source block: ' + marker)


PREAMBLE = r'''
#include <algorithm>
#include <cassert>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <iostream>
#include <string>
#include <vector>
using Bitu = uintptr_t;
using Bits = intptr_t;
using HostPt = uint8_t*;
#define INLINE inline
#define MIXER_BUFSIZE 16384
#define MIXER_VOLSHIFT 13
#define DC_ADJBITS 24u
#define MAX_AUDIO 32767
#define MIN_AUDIO -32768
#define CAPTURE_WAVE 1
#define CAPTURE_VIDEO 2
#define CAPTURE_MULTITRACK_WAVE 4
static int32_t DC_ADJUSTMENT_STEP = (1u << DC_ADJBITS) / 44100;
static unsigned CaptureState = CAPTURE_WAVE;
static uint16_t host_readw(HostPt p) { uint16_t n; memcpy(&n,p,2); return n; }
static uint32_t host_readd(HostPt p) { uint32_t n; memcpy(&n,p,4); return n; }
static void unexpected() { std::cerr << "Unselected source path reached\n"; std::abort(); }
static std::vector<int16_t> captured;
static void CAPTURE_AddWave(uint32_t rate, uint32_t frames, int16_t *data) {
    assert(rate == 44100); captured.insert(captured.end(),data,data+frames*2);
}
void CAPTURE_MultiTrackAddWave(uint32_t, uint32_t, int16_t*, const char*) { unexpected(); }
class MixerChannel {
public:
    unsigned int freq_f=0, freq_fslew=0, freq_nslew=48000, freq_nslew_want=0;
    unsigned int freq_n=48000, freq_d=44100, freq_d_orig=1;
    int32_t max_change=0x7fffffff, current[2]={}, last[2]={}, delta[2]={}, volmul[2]={8192,8192};
    int32_t msbuffer[2048][2]={};
    Bitu msbuffer_o=0, msbuffer_i=0, rend_n=0, rend_d=0, rendering_to_n=0, rendering_to_d=0;
    Bits last_sample_write=0;
    bool current_loaded=false, enabled=true, lowpass_on_load=false, lowpass_on_out=false;
    const char *name="synthetic-gus";
    MixerChannel *next=nullptr;
    void (*handler)(Bitu)=[](Bitu){ unexpected(); };
    void lowpassProc(int32_t[2]) { unexpected(); }
    void lowpassUpdate() { assert(!lowpass_on_load && !lowpass_on_out); }
    void updateSlew();
    void SetFreq(Bitu,Bitu);
    void EndFrame(Bitu);
    void Mix(Bitu,Bitu);
    template<class Type,bool stereo,bool signeddata,bool nativeorder,bool T_lowpass>
    void loadCurrentSample(Bitu&,const Type*&);
    void padFillSampleInterpolation(Bitu);
    void finishSampleInterpolation(Bitu);
    bool runSampleInterpolation(Bitu);
    template<class Type,bool stereo,bool signeddata,bool nativeorder>
    void AddSamples(Bitu,const Type*);
};
struct Fraction { unsigned int w=0,fn=0,fd=1000; };
struct Mixer {
    int32_t work[MIXER_BUFSIZE][2]={};
    Bitu work_in=0;
    int32_t dc_adj[2]={};
    float recordvol[2]={1,1};
    MixerChannel *channels=nullptr;
    uint32_t freq=44100;
    Fraction samples_this_ms={1024,0,1000},samples_rendered_ms;
    bool dc_bias_adj=true,swapstereo=false;
} mixer;
unsigned long long mixer_sample_counter=0;
'''

POSTAMBLE = r'''
template<class T> void pair(const T *p) { std::cout << '[' << p[0] << ',' << p[1] << ']'; }
static void dump(const MixerChannel &c, uint64_t nativeFrames) {
    std::cout << "{\"state\":{\"rate\":" << c.freq_n << ",\"phase\":" << c.freq_f
      << ",\"slewPhase\":" << c.freq_fslew << ",\"loaded\":" << (c.current_loaded?"true":"false")
      << ",\"last\":"; pair(c.last); std::cout << ",\"current\":"; pair(c.current);
    std::cout << ",\"delta\":"; pair(c.delta); std::cout << ",\"bufferQ13\":[";
    for (Bitu i=0;i<c.msbuffer_o;i++) {
        if(i) std::cout << ','; std::cout << c.msbuffer[i][0] << ',' << c.msbuffer[i][1];
    }
    std::cout << "],\"bufferRead\":" << c.msbuffer_i << ",\"dc\":"; pair(mixer.dc_adj);
    std::cout << ",\"nativeFrames\":" << nativeFrames << ",\"outputFrames\":" << mixer_sample_counter
      << "},\"sourceControl\":{\"renderedFrames\":" << c.rend_n
      << ",\"renderedFraction\":" << c.rend_d << ",\"lastSampleWrite\":" << c.last_sample_write
      << ",\"globalRenderedFrames\":" << mixer.samples_rendered_ms.w << "},\"pcm\":[";
    for (size_t i=0;i<captured.size();i++) { if(i) std::cout << ','; std::cout << captured[i]; }
    std::cout << "]}\n"; captured.clear();
}
int main() {
    MixerChannel channel;
    mixer.channels=&channel;
    uint64_t nativeFrames=0;
    std::string op;
    while (std::cin >> op) {
        if (op=="rate") {
            Bitu rate; std::cin >> rate; channel.SetFreq(rate,1);
        } else if (op=="add") {
            Bitu frames; std::cin >> frames; std::vector<int32_t> samples(frames*2);
            for (auto &s:samples) { std::cin >> s; assert(s>=-32768 && s<=32767); }
            channel.AddSamples<int32_t,true,true,true>(frames,samples.data());
            // No fixture reaches AddSamples's capacity early return; consequently
            // every submitted native frame was loaded by the unchanged source.
            assert(channel.msbuffer_o<2048); nativeFrames+=frames;
        } else if (op=="consume" || op=="silence") {
            Bitu frames; std::cin >> frames;
            assert(frames>0 && frames<=1024);
            assert(mixer.samples_rendered_ms.w+frames<1024);
            if(op=="consume") assert(channel.msbuffer_o>=mixer.samples_rendered_ms.w+frames);
            channel.enabled=(op=="consume");
            MIXER_MixData((mixer.samples_rendered_ms.w+frames)*1000);
            channel.enabled=true;
        } else if (op=="end") {
            Bitu frames; std::cin >> frames; channel.EndFrame(frames);
            mixer.samples_rendered_ms={}; memset(mixer.work,0,sizeof(mixer.work));
        } else { unexpected(); }
        dump(channel,nativeFrames);
    }
}
'''


def cases():
    def add(samples):
        return ['add', samples]

    result = [
        {'name': 'startup silent output and whole-frame discard', 'operations': [
            ['rate', 44100], ['silence', 33], add([0, 0] * 45), ['consume', 11], ['end', 44],
            add([0, 0] * 44), ['consume', 44], ['end', 44]]},
        {'name': 'singleton and empty callback input', 'operations': [
            ['rate', 38588], add([100, -100]), add([]), add([-100, 100]),
            ['consume', 1], ['end', 1], ['rate', 48000],
            add([1, -1, 32767, -32768, -12, 19, 456, -897]), ['consume', 2], ['end', 2]]},
        {'name': 'integer rate switches retain interpolation phase', 'operations': [
            ['rate', 38588], add([17, -89, -299, 191, 2299, -311, -4000, 56, 87, -91, 13, -59, 101, -137]),
            ['consume', 3], ['end', 3], ['rate', 44100], add([3, -4, -9, 7, 301, -110, 5, -43, -999, 201]),
            ['consume', 4], ['end', 4], ['rate', 48000], add([-27, 81, 36, -29, 417, -410, 331, -99, -19, 37, 1, -2]),
            ['consume', 5], ['end', 5]]},
        {'name': 'negative interpolation and extrema', 'operations': [
            ['rate', 38588], add([32767, -32768, -32768, 32767, -12345, 23456, 0, -1, 29999, -30001, -7, 13] * 8),
            ['consume', 17], ['end', 17], ['consume', 21], ['end', 21],
            add([0, 0] * 30), ['consume', 20], ['end', 20]]},
        {'name': 'DC acceleration clipping sign reversal and silent decay', 'operations': [
            ['rate', 44100], add([-32768, 32767] * 65), ['consume', 64], ['end', 64],
            add([32767, -32768] * 65), ['consume', 64], ['end', 64],
            add([0, 0] * 50), ['consume', 50], ['end', 50], ['silence', 64], ['end', 64]]},
    ]
    for threshold in [29999, 30000, 30001]:
        result.append({'name': f'DC strict threshold {threshold}', 'operations': [
            ['rate', 44100], add([threshold, -threshold] * 61), ['consume', 60], ['end', 60]]})
    seed = 0x1234abcd
    operations = []
    for i in range(16):
        samples = []
        for _ in range(128):
            seed = (1664525 * seed + 1013904223) & 0xffffffff
            samples.append((seed >> 16) - 32768)
        operations += [['rate', [38588, 44100, 48000][i % 3]], add(samples),
                       ['consume', 1 + (i * 17 % 44)], ['end', 44]]
    result.append({'name': 'deterministic random batches partial reads and fixed interval discard',
                   'operations': operations})
    return result


def protocol(operations):
    return '\n'.join(' '.join(map(str, [op[0], len(op[1]) // 2, *op[1]])) if op[0] == 'add'
                     else ' '.join(map(str, op)) for op in operations) + '\n'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--emulator-source', default='/tmp/second-reality-verification/dosbox-x-gus-timing')
    parser.add_argument('--output', default=str(HERE / 'dosbox-capture-mixer-fixtures.json'))
    args = parser.parse_args()
    source_bytes = subprocess.check_output(['git', 'show', f'{REVISION}:src/hardware/mixer.cpp'], cwd=args.emulator_source)
    if sha(source_bytes) != SOURCE_SHA256:
        raise ValueError('Pinned upstream mixer.cpp hash mismatch')
    source = source_bytes.decode()
    markers = [
        ('clip', 'static INLINE int16_t MIXER_CLIP', None),
        ('updateSlew', 'inline void MixerChannel::updateSlew', None),
        ('SetFreq', 'void MixerChannel::SetFreq', None),
        ('EndFrame', 'void MixerChannel::EndFrame', None),
        ('Mix', 'void MixerChannel::Mix(', None),
        ('loadCurrentSample', 'inline void MixerChannel::loadCurrentSample', 'template<class Type'),
        ('padFillSampleInterpolation', 'inline void MixerChannel::padFillSampleInterpolation', None),
        ('finishSampleInterpolation', 'void MixerChannel::finishSampleInterpolation', None),
        ('runSampleInterpolation', 'inline bool MixerChannel::runSampleInterpolation', None),
        ('AddSamples', 'inline void MixerChannel::AddSamples(', 'template<class Type'),
        ('MIXER_MixData', 'static void MIXER_MixData(', None),
    ]
    fragments = {name: block(source, marker, prefix) for name, marker, prefix in markers}
    cpp = PREAMBLE + '\n\n'.join(fragments.values()) + POSTAMBLE
    result = []
    with tempfile.TemporaryDirectory(prefix='dosbox-capture-mixer-') as directory:
        cpp_path = Path(directory) / 'oracle.cpp'
        cpp_path.write_text(cpp)
        executable = Path(directory) / 'oracle'
        subprocess.run(['c++', '-std=c++17', '-O2', str(cpp_path), '-o', str(executable)], check=True)
        for case in cases():
            expected = [json.loads(line) for line in subprocess.check_output(
                [str(executable)], input=protocol(case['operations']), text=True).splitlines()]
            if len(expected) != len(case['operations']):
                raise ValueError('Oracle checkpoint count mismatch')
            result.append({**case, 'expected': expected})
    data = {'schemaVersion': 1, 'provenance': {
        'revision': REVISION, 'sourcePath': 'src/hardware/mixer.cpp', 'sourceSha256': SOURCE_SHA256,
        'extraction': 'git show pinned revision, not locally instrumented working-tree source',
        'builderSha256': sha(Path(__file__).read_bytes()), 'compiledHarnessSha256': sha(cpp.encode()),
        'compiler': subprocess.check_output(['c++', '--version'], text=True).splitlines()[0],
        'compilerFlags': ['-std=c++17', '-O2'],
        'unchangedFragmentSha256': {name: sha(text.encode()) for name, text in fragments.items()},
        'dcBlockSha256': sha(block(source, '    if (mixer.dc_bias_adj) {').encode()),
        'captureBlockSha256': sha(block(source, '    if (CaptureState & (CAPTURE_WAVE|CAPTURE_VIDEO)) {').encode()),
        'configuration': {'outputRate': 44100, 'initialNativeRate': 48000, 'channelGainQ13': [8192, 8192],
                          'recordVolume': [1, 1], 'dcAdjustment': True, 'swapStereo': False,
                          'lowpass': False, 'slewLimit': False},
        'scope': 'Synthetic clipped S16-domain stereo native input; no captured PCM or observed mixer state.',
        'stubs': ['Unselected lowpass and multitrack paths abort if called.',
                  'Unexpected native refill callbacks abort; fixtures explicitly provide all native input.',
                  'Capture sink appends exact source-converted PCM instead of writing a WAV.'],
        'stateCoverage': 'All diagnostic getState fields after every operation. Source Mix/EndFrame control fields are retained separately.',
        'nativeFrameCounter': 'Submitted input frames; every fixture asserts output buffer below source early-return capacity.',
        'temporaryCompilerFilesRemoved': True,
    }, 'cases': result}
    output = Path(args.output)
    output.write_text(json.dumps(data, separators=(',', ':')) + '\n')
    print(json.dumps({'cases': len(result), 'checkpoints': sum(len(c['expected']) for c in result),
                      'output': str(output), 'bytes': output.stat().st_size, 'sha256': sha(output.read_bytes())}))


if __name__ == '__main__':
    main()
