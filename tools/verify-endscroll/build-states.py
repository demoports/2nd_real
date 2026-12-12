"""Reduce source page latches and the final BIOS mode switch; no image input."""
import argparse, hashlib, json, pathlib
parser = argparse.ArgumentParser()
parser.add_argument('--trace', default='.verification/reference/trace-enabled/events.jsonl')
parser.add_argument('--exit-trace', default='.verification/reference/trace-dos-exit/events.jsonl')
parser.add_argument('--out', default='.verification/comparison-endscroll-native/states.json')
args = parser.parse_args()
frames = []; scroll = 0; started = False; dispatch = None
with open(args.trace) as source:
    for line in source:
        e = json.loads(line)
        if e.get('process') not in (23, 24): continue
        if e['event'] == 'loader_dispatch' and e['process'] == 23: dispatch = e['picMs']
        if e['event'] == 'page_latch' and e['process'] == 23:
            address = e['displayStart']
            if address == 0 and not started: started = True
            elif started:
                scroll += 1
                assert address == ((scroll % 401) + 1) * 80, (scroll, address)
        if e['event'] == 'video_frame' and pathlib.Path(e['file']).name in ('second_012.avi', 'second_013.avi'):
            phase = 0 if e['height'] == 200 else 2 if started and scroll == 0 and e['requestedStart'] == 160 else 1
            frames.append(dict(capture=pathlib.Path(e['file']).name, frame=e['frame'],
                processLocalMs=e['picMs']-dispatch, scroll=scroll, height=e['height'], phase=phase))
assert scroll == 11483 and len(frames) == 23042
exit_frame = None; palette = {}
with open(args.exit_trace) as source:
    for line in source:
        e = json.loads(line)
        if e.get('process') != 24: continue
        if e['event'] == 'video_frame' and pathlib.Path(e['file']).name == 'second_013.avi': exit_frame = e
        if e['event'] == 'dac_write': palette[(e['index'], e['component'])] = e['value']
assert exit_frame['frame'] == frames[-1]['frame'] == 23035
assert pathlib.Path(exit_frame['file']).name == frames[-1]['capture'] == 'second_013.avi'
assert abs(exit_frame['picMs'] - dispatch - frames[-1]['processLocalMs']) < 1e-7
assert exit_frame['linesDone'] == 28 and exit_frame['addressLineTotal'] == 16
assert [palette[(1,c)] for c in range(3)] == [0,0,42]
assert [palette[(2,c)] for c in range(3)] == [0,42,0]
frames[-1]['phase'] = 3
def digest(path):
    h=hashlib.sha256()
    with open(path,'rb') as source:
        for block in iter(lambda:source.read(1024*1024), b''): h.update(block)
    return h.hexdigest()
provenance = dict(traceSha256=digest(args.trace), exitTraceSha256=digest(args.exit_trace),
    dispatchPicMs=dispatch, sourceScrolls=scroll, capturedFrames=len(frames),
    finalGraphicsPicMs=exit_frame['picMs'], finalGraphicsRows=exit_frame['linesDone'],
    scope='Normal route, DOSBox-X 2026.12.01, normal core 486/fixed12019, ET4000, native VGA',
    method='Source-validated EGA ring page latches and observed BIOS mode exit; no image input',
    biosClearWord=0x0720, biosPalette6=[[0,0,0],[0,0,42],[0,42,0]],
    traceEquivalence='verification/endscroll-trace-equivalence.json')
out=pathlib.Path(args.out);out.parent.mkdir(parents=True,exist_ok=True)
out.write_text(json.dumps(dict(provenance=provenance, frames=frames)))
print(json.dumps(provenance))
