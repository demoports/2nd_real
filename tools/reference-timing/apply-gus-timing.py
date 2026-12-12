#!/usr/bin/env python3
"""Apply the optional GUS timing observer after apply-trace.py; --check is read-only."""
import argparse
import difflib
from pathlib import Path

HERE = Path(__file__).resolve().parent


def once(text, old, new):
    if new in text:
        return text
    if text.count(old) != 1:
        raise ValueError(f'Expected exactly one source anchor: {old[:100]!r}')
    return text.replace(old, new)


def transform(root):
    changes = {}
    def edit(name, pairs):
        original = (root / name).read_text()
        text = original
        for old, new in pairs:
            text = once(text, old, new)
        changes[name] = (original, text)

    edit('src/hardware/hardware.cpp', [
        ('#include "sr_trace.inc"', '#include "sr_trace.inc"\n#include "gus_timing_trace.inc"'),
    ])
    edit('src/cpu/core_normal.cpp', [
        ('#include "sr_trace.h"', '#include "sr_trace.h"\n#include "gus_timing_trace.h"'),
        ('    SRTraceSlice();', '    SRGusTimingSlice();\n    SRTraceSlice();'),
    ])
    edit('src/hardware/mixer.cpp', [
        ('#include "mixer.h"', '#include "mixer.h"\n#include "gus_timing_trace.h"'),
        ('    current_loaded = true;\n}',
         '    current_loaded = true;\n    if (sizeof(Type) == 4 && stereo && signeddata && nativeorder) SRGusTimingConsumed(this);\n}'),
    ])

    name = 'src/hardware/gus.cpp'
    original = text = (root / name).read_text()
    text = once(text, '#include "mixer.h"', '#include "mixer.h"\n#include "gus_timing_trace.h"')
    # Keep the frozen 20-field observer intact; the helper reuses its read-only schema.
    start = text.index('        const unsigned fields[] = {', text.index('static void ExecuteGlobRegister'))
    end = text.index('        };', start) + len('        };')
    fields = text[start:end].replace('(unsigned)AutoAmp, (unsigned)myGUS.masterVolumeMul',
        '(unsigned)AutoAmp, (unsigned)myGUS.masterVolumeMul, (unsigned)myGUS.GUS_reset_reg')
    helper = '''
static void SRGusTimingSnapshot(const char *phase, unsigned reg, unsigned value) {
    if (!SRGusTimingEnabled()) return;
FIELDS
    SRGusTimingState(phase, reg, value, fields, gus_chan);
}
'''.replace('FIELDS', fields)
    text = once(text, 'static GUSChannel *curchan = NULL;', 'static GUSChannel *curchan = NULL;\n' + helper)
    text = once(text, 'static void GUSReset(void) {', '''static void GUSReset(void) {
    const unsigned sr_reset_value = myGUS.gRegData;
    SRGusTimingSnapshot("reset-enter", 0x4c, sr_reset_value);''')
    # Reset changes fields BEFORE its existing FillUp. Do not move those mutations.
    reset_start = text.index('static void GUSReset(void) {')
    reset_end = text.index('static uint8_t GUS_EffectiveIRQStatus', reset_start)
    reset = text[reset_start:reset_end]
    reset = once(reset, '\t\tgus_chan->FillUp();', '''        SRGusTimingSnapshot("reset-before-existing-fillup", 0x4c, sr_reset_value);
\t\tgus_chan->FillUp();
        SRGusTimingSnapshot("reset-after-existing-fillup", 0x4c, sr_reset_value);''')
    reset = once(reset, '\tGUS_CheckIRQ();\n}', '\tGUS_CheckIRQ();\n    SRGusTimingSnapshot("reset-exit", 0x4c, sr_reset_value);\n}')
    text = text[:reset_start] + reset + text[reset_end:]

    start = text.index('static void ExecuteGlobRegister(void) {')
    end = text.index('/* Gravis Ultrasound ICS-2101 Digitally Controlled Audio Mixer emulation */', start)
    handler = text[start:end]
    handler = once(handler, 'static void ExecuteGlobRegister(void) {', '''static void ExecuteGlobRegister(void) {
    const unsigned sr_timing_reg = myGUS.gRegSelect, sr_timing_value = myGUS.gRegData;
    const bool sr_timing_selected = sr_timing_reg <= 0x0e || sr_timing_reg == 0x4c;
    if (sr_timing_selected) SRGusTimingSnapshot("handler-enter", sr_timing_reg, sr_timing_value);''')
    if '"after-existing-fillup"' not in handler:
        assert handler.count('\t\t\tgus_chan->FillUp();') == 9
        handler = handler.replace('\t\t\tgus_chan->FillUp();',
            '\t\t\tgus_chan->FillUp();\n            SRGusTimingSnapshot("after-existing-fillup", sr_timing_reg, sr_timing_value);')
    for reg in [2, 3, 4, 5, 7, 8]:
        # Insert only a snapshot: these cases must retain their absence of FillUp.
        marker = f'\t\tcase 0x{reg}: '
        pos = handler.index(marker)
        line_end = handler.index('\n', pos)
        line = handler[pos:line_end + 1]
        handler = once(handler, line, line + '            SRGusTimingSnapshot("no-fillup-before-mutation", sr_timing_reg, sr_timing_value);\n')
    handler = once(handler, '\treturn;\n}',
        '    if (sr_timing_selected) SRGusTimingSnapshot("handler-exit", sr_timing_reg, sr_timing_value);\n\treturn;\n}')
    text = text[:start] + handler + text[end:]
    text = once(text, 'static void GUS_CallBack(Bitu len) {', '''static void GUS_CallBack(Bitu len) {
    SRGusTimingFrames(false, (unsigned)len, myGUS.ActiveChannels, myGUS.GUS_reset_reg, myGUS.basefreq, gus_chan);''')
    text = once(text, '\tgus_chan->AddSamples_s32(len, buffer[0]);\n\tCheckVoiceIrq();',
        '\tgus_chan->AddSamples_s32(len, buffer[0]);\n    SRGusTimingFrames(true, (unsigned)len, myGUS.ActiveChannels, myGUS.GUS_reset_reg, myGUS.basefreq, gus_chan);\n\tCheckVoiceIrq();')
    text = once(text, '\t\t\tgus_chan=MixerChan.Install(GUS_CallBack,GUS_RATE,"GUS");',
        '\t\t\tgus_chan=MixerChan.Install(GUS_CallBack,GUS_RATE,"GUS");\n            SRGusTimingSnapshot("mixer-installed", 0xffffffffu, 0);')
    assert text.count('gus_chan->FillUp();') == original.count('gus_chan->FillUp();')
    changes[name] = original, text
    for src, dest in [('gus_timing_trace.h', 'include/gus_timing_trace.h'),
                      ('gus_timing_trace.inc', 'src/hardware/gus_timing_trace.inc')]:
        changes[dest] = ((root / dest).read_text() if (root / dest).exists() else '', (HERE / src).read_text())
    return changes


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('--check', action='store_true', help='Validate and produce diff without editing source')
    parser.add_argument('--diff-out', type=Path)
    args = parser.parse_args()
    root = args.source.resolve()
    changes = transform(root)  # Validate every anchor before making any edits.
    diff = ''.join(''.join(difflib.unified_diff(old.splitlines(True), new.splitlines(True),
        fromfile='a/' + name, tofile='b/' + name)) for name, (old, new) in changes.items())
    if args.diff_out:
        args.diff_out.write_text(diff)
    if not args.check:
        for name, (old, new) in changes.items():
            if old != new:
                (root / name).write_text(new)
    print(f'{"Checked" if args.check else "Applied"} {sum(a != b for a,b in changes.values())} changed files; no extra FillUp calls')


if __name__ == '__main__':
    main()
