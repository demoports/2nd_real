#!/usr/bin/env python3
"""Independently derive the last graphics frame from BIOS text clear and VGA state."""
import argparse
import hashlib
import json
import math
from pathlib import Path
import subprocess

DEFAULT_ROOT = Path(__file__).resolve().parents[2]
SOURCE_FILES = [
    'src/ints/int10_modes.cpp', 'src/ints/int10_memory.cpp',
    'src/hardware/vga_memory.cpp', 'src/hardware/vga_draw.cpp',
    'src/hardware/vga_dac.cpp', 'src/hardware/vga_crtc.cpp',
    'src/hardware/vga.cpp', 'src/gui/render.cpp',
]
REFERENCES = [
    dict(file='src/ints/int10_modes.cpp', lines='927–934', purpose='M_TEXT BIOS clear writes 0x0720 at B800:ct*2'),
    dict(file='src/ints/int10_modes.cpp', lines='1682–1687', purpose='Text mode enables planes 0/1 and odd/even addressing'),
    dict(file='src/ints/int10_modes.cpp', lines='2010–2030', purpose='Mode-control value 0xa3 enables word addressing'),
    dict(file='src/ints/int10_memory.cpp', lines='59–96', purpose='BIOS font loading temporarily selects plane 2, then restores text addressing'),
    dict(file='src/hardware/vga_memory.cpp', lines='330–382', purpose='Odd/even byte address selects plane 0 or 1 and updates planar memory'),
    dict(file='src/hardware/vga_memory.cpp', lines='602–608', purpose='A word write splits into low then high byte writes'),
    dict(file='src/hardware/vga_crtc.cpp', lines='47–54', purpose='Word addressing selects address shift 1'),
    dict(file='src/hardware/vga_draw.cpp', lines='1171–1190', purpose='Planar bit weights reconstruct color indices'),
    dict(file='src/hardware/vga_draw.cpp', lines='1244–1249', purpose='Old planar scanout advances using current address shift'),
    dict(file='src/hardware/vga.cpp', lines='1577–1590', purpose='Expand16Table emits high pixel bits first'),
    dict(file='src/hardware/vga_dac.cpp', lines='65–82', purpose='VGA6 expands using (v << 2) | (v >> 4)'),
    dict(file='src/hardware/vga.cpp', lines='300–304,376–385', purpose='Memory mode changes immediately; renderer setup is deferred by 1 ms'),
    dict(file='src/hardware/vga_draw.cpp', lines='4246–4249,7013–7021', purpose='First scanline starts at htotal/4; subsequent samples use singleline_delay'),
    dict(file='src/hardware/vga_draw.cpp', lines='8321–8328', purpose='Resize ends current rendering before resetting lines_done'),
    dict(file='src/gui/render.cpp', lines='491–507', purpose='Capture submits the full source cache, including its retained suffix'),
]


def sha256(path):
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(block)
    return digest.hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, default=DEFAULT_ROOT)
    parser.add_argument('--trace', type=Path, default=Path('.verification/reference/trace-dos-exit/events.jsonl'))
    parser.add_argument('--capture', type=Path, default=Path('.verification/reference/capture'), help='Capture directory or second_013.avi')
    parser.add_argument('--emulator', type=Path, default=Path('.verification/reference/dosbox-x-source'), help='DOSBox-X source checkout used for the trace')
    parser.add_argument('--output', type=Path, default=Path('verification/dos-exit-audit.json'))
    options = parser.parse_args()
    root = options.root.resolve()
    def resolve(path):
        return path.resolve() if path.is_absolute() else (root / path).resolve()
    trace, capture, emulator, output = (resolve(getattr(options, key)) for key in ['trace', 'capture', 'emulator', 'output'])
    if capture.is_dir():
        capture /= 'second_013.avi'
    assert 'real_writew(0xB800,ct*2,0x0720)' in (emulator / SOURCE_FILES[0]).read_text()
    event = None
    colors = {}
    components = [0, 0, 0]
    palette_time = None
    trace_hash = hashlib.sha256()
    for raw in trace.open('rb'):
        trace_hash.update(raw)
        if b'"process":24,' not in raw:
            continue
        item = json.loads(raw)
        if item['event'] == 'dac_write' and item['index'] < 3:
            assert item['fullLoad']
            components[item['component']] = item['value']
            if item['component'] == 2:
                colors[item['index']] = components.copy()
                palette_time = item['picMs']
        elif item['event'] == 'video_frame' and Path(item['file']).name == 'second_013.avi':
            event = item
    assert event and event['frame'] == 23035 and event['width'] == 640 and event['height'] == 400
    assert event['linesDone'] == 28 and event['displayStart'] == 20480 and event['requestedStart'] == 0
    assert colors == {0: [0, 0, 0], 1: [0, 0, 42], 2: [0, 42, 0]}
    completed_lines = math.floor(1 + (event['picMs'] - event['verticalMs'] - event['horizontalTotalMs'] / 4) / event['singlelineDelayMs'])
    assert completed_lines == event['linesDone']
    width, height = event['width'], event['height']
    size = width * height * 3
    decoded = subprocess.check_output([
        'ffmpeg', '-v', 'error', '-i', str(capture), '-vf',
        f"select='between(n,{event['frame'] - 2},{event['frame']})'", '-fps_mode',
        'passthrough', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1',
    ])
    assert len(decoded) == size * 3
    previous_black = [not any(decoded[:size]), not any(decoded[size:size * 2])]
    assert all(previous_black)
    bios_word = 0x0720
    plane0, plane1 = bios_word & 255, bios_word >> 8
    pattern = [((plane0 >> (7 - bit)) & 1) | (((plane1 >> (7 - bit)) & 1) << 1) for bit in range(8)]
    expected = bytearray(size)
    for y in range(completed_lines):
        for x in range(width):
            for channel, value in enumerate(colors[pattern[x % 8]]):
                expected[(y * width + x) * 3 + channel] = (value << 2) | (value >> 4)
    actual = decoded[2 * size:]
    changed = sum(actual[i:i + 3] != expected[i:i + 3] for i in range(0, size, 3))
    source_revision = subprocess.check_output(['git', '-C', str(emulator), 'rev-parse', 'HEAD'], text=True).strip()
    report = dict(
        scope='Final graphics frame only; normal route, DOSBox-X 2026.12.01, normal 486/fixed12019, ET4000, native VGA',
        traceSha256=trace_hash.hexdigest(), captureSha256=sha256(capture),
        emulatorSourceRevision=source_revision, frame=event['frame'], framePicMs=event['picMs'],
        width=width, height=height, displayStart=event['displayStart'], requestedStart=event['requestedStart'],
        verticalMs=event['verticalMs'], linesDone=event['linesDone'], derivedCompletedLines=completed_lines,
        horizontalTotalMs=event['horizontalTotalMs'], singlelineDelayMs=event['singlelineDelayMs'],
        lineCountFormula='floor(1 + (picMs - verticalMs - horizontalTotalMs/4) / singlelineDelayMs)',
        modePalettePicMs=palette_time, sourceWord='0x0720', derivedIndices=pattern, colors6=colors,
        previousFramesBlack=previous_black, totalPixels=width * height, changedPixels=changed, allExact=changed == 0,
        referenceRgbSha256=hashlib.sha256(actual).hexdigest(), derivedRgbSha256=hashlib.sha256(expected).hexdigest(),
        sourceFileSha256={file: sha256(emulator / file) for file in SOURCE_FILES}, sourceReferences=REFERENCES,
        limits='This is a calibrated emulator mode-transition frame, not an authored ENDSCRL image or a claim of identical physical VGA timing.',
    )
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(report, indent=2) + '\n')
    print(json.dumps(dict(frame=event['frame'], totalPixels=width * height, changedPixels=changed, lines=completed_lines)))
    assert changed == 0, 'Final graphics frame differs from source-derived BIOS/VGA reconstruction'


if __name__ == '__main__':
    main()
