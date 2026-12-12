#!/usr/bin/env python3
"""Apply read-only trace hooks to DOSBox-X 2026.12.01 source, idempotently."""
import argparse
import pathlib
import shutil

parser = argparse.ArgumentParser()
parser.add_argument('source', type=pathlib.Path)
args = parser.parse_args()
root = args.source.resolve()
here = pathlib.Path(__file__).resolve().parent

def edit(relative, replacements):
    path = root / relative
    text = path.read_text()
    for old, new in replacements:
        if new in text:
            continue
        if text.count(old) != 1:
            raise RuntimeError(f'{relative}: expected exactly one anchor: {old[:80]!r}')
        text = text.replace(old, new)
    path.write_text(text)

shutil.copyfile(here / 'sr_trace.h', root / 'include/sr_trace.h')
shutil.copyfile(here / 'sr_trace.inc', root / 'src/hardware/sr_trace.inc')
edit('src/hardware/hardware.cpp', [
    ('#include "mixer.h"', '#include "mixer.h"\n#include "sr_trace.h"'),
    ('\t\tif (native_zmbv) {\n\t\t\tint codecFlags;', '\t\tif (native_zmbv) {\n            SRTraceFrame(pathvid.c_str(), capture.video.frames, width, height, bpp, flags, fps);\n\t\t\tint codecFlags;'),
    ('\t\tint16_t * read = data;\n\t\twhile (len > 0 ) {', '\t\tSRTraceAudio(pathwav.c_str(), freq, len, capture.wave.length / 4 + capture.wave.used);\n\t\tint16_t * read = data;\n\t\twhile (len > 0 ) {'),
])
hardware = root / 'src/hardware/hardware.cpp'
if '#include "sr_trace.inc"' not in hardware.read_text():
    with hardware.open('a') as file:
        file.write('\n#include "sr_trace.inc"\n')
vga_draw = root / 'src/hardware/vga_draw.cpp'
vga_text = vga_draw.read_text()
legacy_include = '#include "sr_trace.h"\n\nstatic void VGA_DisplayStartLatch(Bitu /*val*/) {'
if legacy_include in vga_text:
    vga_draw.write_text(vga_text.replace(legacy_include, 'static void VGA_DisplayStartLatch(Bitu /*val*/) {'))
edit('src/hardware/vga_draw.cpp', [
    ('#include "vga.h"', '#include "vga.h"\n#include "sr_trace.h"'),
    ('static void VGA_ProcessSplit() {', 'static void VGA_ProcessSplit() {\n    SRTraceRaster(true);'),
    ('static void VGA_DrawSingleLine(Bitu /*blah*/) {', 'static void VGA_DrawSingleLine(Bitu /*blah*/) {\n    if (vga.draw.lines_done == 0 && vga.draw.render_step == 0) SRTraceRaster(false);'),
    ('static void VGA_DrawEGASingleLine(Bitu /*blah*/) {', 'static void VGA_DrawEGASingleLine(Bitu /*blah*/) {\n    if (vga.draw.lines_done == 0 && vga.draw.render_step == 0) SRTraceRaster(false);'),
    ('vga.config.real_start = vga.config.display_start & vga.mem.memmask;', 'vga.config.real_start = vga.config.display_start & vga.mem.memmask;\n    SRTraceLatch(old_start, vga.config.real_start);'),
    ('static void VGA_VerticalTimer(Bitu /*val*/) {\n\tdouble current_time = PIC_GetCurrentEventTime();', 'static void VGA_VerticalTimer(Bitu /*val*/) {\n\tdouble current_time = PIC_GetCurrentEventTime();\n    SRTraceVertical(current_time);'),
])
edit('src/cpu/cpu.cpp', [
    ('void CPU_Interrupt(Bitu num,Bitu type,uint32_t oldeip) {', '#include "sr_trace.h"\n\nvoid CPU_Interrupt(Bitu num,Bitu type,uint32_t oldeip) {\n    SRTraceInterrupt(num, type, oldeip);'),
    ('\t\tDestroyConditionFlags();\n\t\treturn;\n\t} else {\t/* Protected mode IRET */', '\t\tDestroyConditionFlags();\n        SRTraceIret();\n\t\treturn;\n\t} else {\t/* Protected mode IRET */'),
    ('void CPU_JMP(bool use32,Bitu selector,Bitu offset,uint32_t oldeip) {', 'void CPU_JMP(bool use32,Bitu selector,Bitu offset,uint32_t oldeip) {\n    SRTraceFarJump(selector, offset, oldeip);'),
    ('void CPU_CALL(bool use32,Bitu selector,Bitu offset,uint32_t oldeip) {', 'void CPU_CALL(bool use32,Bitu selector,Bitu offset,uint32_t oldeip) {\n    SRTraceFarCall(selector, offset);'),
    ('void CPU_RET(bool use32,Bitu bytes,uint32_t oldeip) {', 'void CPU_RET(bool use32,Bitu bytes,uint32_t oldeip) {\n    SRTraceFarReturn();'),
])
# Upgrade the older PLZ-only caller as well as applying a fresh source tree.
normal_core = root / 'src/cpu/core_normal.cpp'
normal_text = normal_core.read_text()
if 'if (SRTraceWatchLine) SRTraceSlice();' in normal_text:
    normal_core.write_text(normal_text.replace('if (SRTraceWatchLine) SRTraceSlice();', 'SRTraceSlice();'))

edit('src/cpu/core_normal.cpp', [
    ('Bits CPU_Core_Normal_Run(void) {', '#include "sr_trace.h"\n\nBits CPU_Core_Normal_Run(void) {'),
    ('\t\tLOADIP;\n\t\tlast_prefix=MP_NONE;', '\t\tLOADIP;\n        if ((SRTraceWatchLine && (core.cseip == SRTraceWatchLine || core.cseip == SRTraceWatchParameters)) || SRTraceUserHit(core.cseip)) SRTraceInstruction(core.cseip);\n\t\tlast_prefix=MP_NONE;'),
    ('\tif (CPU_Cycles <= 0)\n\t\treturn CBRET_NONE;', '\tif (CPU_Cycles <= 0)\n\t\treturn CBRET_NONE;\n    SRTraceSlice();'),
])
edit('src/hardware/vga_seq.cpp', [
    ('#include "vga.h"', '#include "vga.h"\n#include "sr_trace.h"'),
    ('void write_p3c5(Bitu /*port*/,Bitu val,Bitu iolen) {', 'void write_p3c5(Bitu /*port*/,Bitu val,Bitu iolen) {\n    if (vga.seq.index == 2) SRTracePlaneMask(val);'),
])
edit('src/hardware/vga_dac.cpp', [
    ('#include "vga.h"', '#include "vga.h"\n#include "sr_trace.h"'),
    ('    if (vga.dac.pel_index < 3) {\n        tmp_dac[vga.dac.pel_index]=(unsigned char)val;',
     '    SRTraceDac(vga.dac.write_index, vga.dac.pel_index, val, vga_palette_update_on_full_load);\n    if (vga.dac.pel_index < 3) {\n        tmp_dac[vga.dac.pel_index]=(unsigned char)val;'),
])
edit('src/hardware/gus.cpp', [
    ('static void ExecuteGlobRegister(void) {', '''#include "sr_trace.h"

static void ExecuteGlobRegister(void) {
    // Observe register input and pre-write voice state without advancing the mixer.
    if ((myGUS.gRegSelect <= 0x0e || myGUS.gRegSelect == 0x4c) && SRTraceGusEnabled()) {
        const unsigned fields[] = {
            (unsigned)myGUS.gCurChannel, (unsigned)myGUS.ActiveChannels,
            (unsigned)myGUS.basefreq, myGUS.fixed_sample_rate_output ? 1u : 0u,
            curchan ? (unsigned)curchan->WaveCtrl : 0u,
            curchan ? (unsigned)curchan->WaveFreq : 0u,
            curchan ? (unsigned)curchan->WaveStart : 0u,
            curchan ? (unsigned)curchan->WaveEnd : 0u,
            curchan ? (unsigned)curchan->WaveAddr : 0u,
            curchan ? (unsigned)curchan->WaveAdd : 0u,
            curchan ? (unsigned)curchan->RampCtrl : 0u,
            curchan ? (unsigned)curchan->RampRate : 0u,
            curchan ? (unsigned)curchan->RampStart : 0u,
            curchan ? (unsigned)curchan->RampEnd : 0u,
            curchan ? (unsigned)curchan->RampVol : 0u,
            curchan ? (unsigned)curchan->PanPot : 0u,
            curchan ? (unsigned)curchan->VolLeft : 0u,
            curchan ? (unsigned)curchan->VolRight : 0u,
            (unsigned)AutoAmp, (unsigned)myGUS.masterVolumeMul
        };
        SRTraceGusRegister(myGUS.gRegSelect, myGUS.gRegData, fields);
    }'''),
])
edit('src/dos/dos_execute.cpp', [
    ('bool DOS_Execute(const char* name, PhysPt block_pt, uint16_t flags) {', '#include "sr_trace.h"\n\nbool DOS_Execute(const char* name, PhysPt block_pt, uint16_t flags) {'),
    ('\tif (flags==LOADNGO) {', '\tif (flags==LOADNGO) {\n        SRTraceExec(name, flags, RealSeg(csip), RealOff(csip), pspseg);'),
])
print(f'Trace hooks applied to {root}')
