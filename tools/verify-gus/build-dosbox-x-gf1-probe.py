#!/usr/bin/env python3
"""Compile verbatim pinned DOSBox-X voice/register/callback code with I/O stubs.

Only external scheduler/IRQ/DMA/logging/mixer entry points are stubbed. The
voice arithmetic, register switch, reset, gain tables and native shift/clip
callback are extracted unchanged. This is an offline diagnostic, GPL-2.0+.
"""
import argparse
import hashlib
import pathlib
import subprocess

SOURCE_SHA = 'afa8d63a8f2a7f6da04dd0937b902086bf944871d701baf9c8982b804199420e'


def extract(source, first, after):
    return source[source.index(first):source.index(after, source.index(first))]


def build(source_path, output):
    raw = pathlib.Path(source_path).read_bytes()
    if hashlib.sha256(raw).hexdigest() != SOURCE_SHA:
        raise ValueError('Expected the pinned uninstrumented upstream gus.cpp; source hash differs')
    source = raw.decode()
    parts = [r'''
// SPDX-License-Identifier: GPL-2.0-or-later
// Extracted from DOSBox-X, Copyright (C) 2002-2021 The DOSBox Team.
// Distributed without warranty. See https://www.gnu.org/licenses/old-licenses/gpl-2.0.html.
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <iostream>
#include <vector>
using Bitu = uintptr_t;
#define INLINE inline
#define LOG(...) [](auto...) {}
#define LOG_MSG(...) do {} while (0)
#define WAVE_FRACT 9
#define WAVE_FRACT_MASK 511
#define WAVE_MSWMASK 65535
#define WAVE_LSWMASK (0xffffffff ^ WAVE_MSWMASK)
#define RAMP_FRACT 10
#define RAMP_FRACT_MASK 1023
#define GUS_RATE myGUS.rate
#define VOL_SHIFT 14
#define LOG_GUS 0
#define MIXER_BUFSIZE 64
#define WCTRL_STOPPED 1
#define WCTRL_STOP 2
#define WCTRL_16BIT 4
#define WCTRL_LOOP 8
#define WCTRL_BIDIRECTIONAL 16
#define WCTRL_IRQENABLED 32
#define WCTRL_DECREASING 64
#define WCTRL_IRQPENDING 128
enum GUSType { GUS_CLASSIC, GUS_MAX, GUS_INTERWAVE };
static GUSType gus_type = GUS_CLASSIC;
static bool gus_fixed_table = true, gus_ics_mixer = false;
static bool ignore_active_channel_write_while_active = false;
static bool enable_autoamp = false;
static int32_t AutoAmp = 512;
static uint8_t adlib_commandreg;
static uint16_t vol16bit[4096];
static uint32_t pantable[16];
static uint16_t host_readw(const uint8_t* p) { return uint16_t(p[0]) | (uint16_t(p[1]) << 8); }
static void CheckVoiceIrq() {}
static void GUS_CheckIRQ() {}
static uint8_t read_GF1_mapping_control(unsigned) { return 0; }
static void GUS_TimerEvent(Bitu) {}
static void PIC_RemoveEvents(void (*)(Bitu)) {}
static void GUS_StopDMA() {}
static void GUS_StartDMA() {}
static void GUS_Update_DMA_Event_transfer() {}
struct MixerStub {
  int32_t last[2] = {0, 0};
  void FillUp() {}
  void SetFreq(uint32_t) {}
  void AddSamples_s32(Bitu len, const int32_t* p) {
    if (len != 1) std::abort();
    last[0] = p[0]; last[1] = p[1];
  }
};
static MixerStub mixer;
static MixerStub* gus_chan = &mixer;
''']
    parts.append(extract(source, 'static uint16_t const pantablePDF', 'static bool gus_fixed_table'))
    parts.append(extract(source, 'struct GFGus {', 'static void CheckVoiceIrq'))
    parts.append('static GFGus myGUS;\n')
    parts.append(extract(source, 'class GUSChannel {', '#if C_DEBUG'))
    parts.append(extract(source, 'static void GUSReset(void) {', 'static uint8_t GUS_EffectiveIRQStatus'))
    parts.append(extract(source, 'static void ExecuteGlobRegister(void) {', '/* Gravis Ultrasound ICS-2101'))
    parts.append(extract(source, 'static void GUS_CallBack(Bitu len) {', 'static IO_ReadHandler* gus_cb_port_r'))
    parts.append(r'''
static void state() {
  std::cout << "{\"activeVoices\":" << unsigned(myGUS.ActiveChannels)
    << ",\"selectedVoice\":" << myGUS.gCurChannel
    << ",\"resetControl\":" << unsigned(myGUS.GUS_reset_reg)
    << ",\"baseFrequency\":" << myGUS.basefreq << ",\"voices\":[";
  for (unsigned i=0; i<32; i++) {
    if(i) std::cout << ',';
    auto& v = *guschan[i];
    std::cout << '{';
#define FIELD(x) std::cout << "\"" #x "\":" << uint64_t(v.x) << ',';
    FIELD(WaveStart) FIELD(WaveEnd) FIELD(WaveAddr) FIELD(WaveAdd) FIELD(WaveCtrl) FIELD(WaveFreq)
    FIELD(RampStart) FIELD(RampEnd) FIELD(RampVol) FIELD(RampAdd) FIELD(RampRate) FIELD(RampCtrl)
    FIELD(PanPot) FIELD(PanLeft) FIELD(PanRight) FIELD(VolLeft) FIELD(VolRight)
#undef FIELD
    std::cout << "\"waveIRQ\":" << ((myGUS.WaveIRQ & (1u<<i)) ? "true":"false")
      << ",\"rampIRQ\":" << ((myGUS.RampIRQ & (1u<<i)) ? "true":"false") << '}';
  }
  std::cout << "]}\n";
}
int main() {
  static uint8_t ram[1<<20] = {};
  myGUS.GUSRam=ram; myGUS.gDramVoiceMask=(1<<20)-1; myGUS.rate=48000;
  myGUS.ActiveChannels=14; myGUS.basefreq=(uint32_t)(1000000/(1.619695497*14));
  myGUS.masterVolumeMul=512;
  MakeTables();
  for(unsigned i=0;i<32;i++) guschan[i]=new GUSChannel(i);
  curchan=guschan[0];
  char op;
  while(std::cin >> op) {
    unsigned a,b,c;
    if(op=='W') {
      std::cin>>a>>b>>c;
      // Explicit command channel is a register target, not a latch mutation.
      curchan=guschan[a]; myGUS.gRegSelect=b; myGUS.gRegData=c;
      ExecuteGlobRegister();
    } else if(op=='V') {
      std::cin>>a; myGUS.gCurChannel=a; curchan=guschan[a];
    } else if(op=='U') {
      std::cin>>a>>b; while(b--) {std::cin>>c; ram[a++]=uint8_t(c);}
    } else if(op=='F') {
      std::cin>>a;
      while(a--) {GUS_CallBack(1);std::cout<<'['<<mixer.last[0]<<','<<mixer.last[1]<<"]\n";}
    } else if(op=='S') state();
    else if(op=='T') {
      std::cout<<"{\"volume\":[";
      for(unsigned i=0;i<4096;i++){if(i)std::cout<<',';std::cout<<vol16bit[i];}
      std::cout<<"],\"pan\":[";
      for(unsigned i=0;i<16;i++){if(i)std::cout<<',';std::cout<<pantable[i];}
      std::cout<<"]}\n";
    } else return 2;
  }
}
''')
    cpp = pathlib.Path(str(output) + '.cpp')
    cpp.parent.mkdir(parents=True, exist_ok=True)
    cpp.write_text('\n'.join(parts))
    command = ['c++', '-std=c++17', '-O2', '-fwrapv', str(cpp), '-o', str(output)]
    subprocess.run(command, check=True)
    return {'sourceSha256': SOURCE_SHA, 'extractedProbeSha256': hashlib.sha256(cpp.read_bytes()).hexdigest(),
            'compiler': subprocess.check_output(['c++', '--version'], text=True).splitlines()[0],
            'compileArguments': command[:4]}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', required=True)
    parser.add_argument('--output', required=True)
    args = parser.parse_args()
    print(build(args.source, args.output))
