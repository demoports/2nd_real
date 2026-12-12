#!/usr/bin/env python3
"""Compare every capture packet and PCM frame for upload observer/control."""
import argparse,hashlib,importlib.util,json
from pathlib import Path
ROOT=Path(__file__).resolve().parents[2]
spec=importlib.util.spec_from_file_location('capture_verifier',ROOT/'tools/reference-timing/verify-captures.py')
verify=importlib.util.module_from_spec(spec);spec.loader.exec_module(verify)

def compare(control,traced):
    names=sorted(p.name for p in control.glob('*.avi'))
    assert names and names==sorted(p.name for p in traced.glob('*.avi'))
    entries=[]
    for name in names:
        a,b=verify.packets(control/name),verify.packets(traced/name)
        entries.append(dict(file=name,controlVideoFrames=len(a['video']),traceVideoFrames=len(b['video']),
            videoPacketsIdentical=a['video']==b['video'],audioPacketsIdentical=a['audio']==b['audio']))
    waves=sorted(p.name for p in control.glob('*.wav'))
    assert len(waves)==1 and waves==sorted(p.name for p in traced.glob('*.wav'))
    audio=verify.compare_audio(control/waves[0],traced/waves[0])
    control_run=json.loads((control/'run.json').read_text());trace_run=json.loads((traced/'run.json').read_text())
    assert control_run['binarySha256']==trace_run['binarySha256']
    assert control_run['binarySha256']==hashlib.sha256(Path(control_run['binary']).read_bytes()).hexdigest()
    build=Path(control_run['binary']).parent;provenance=json.loads((build/'build-provenance.json').read_text())
    assert provenance['afterBinarySha256']==control_run['binarySha256']
    assert provenance['observerIncludeSha256']==hashlib.sha256((build/'sr_trace-upload.inc').read_bytes()).hexdigest()
    exact=all(e['videoPacketsIdentical'] and e['audioPacketsIdentical'] for e in entries) and audio['commonPrefixIdentical'] and audio['controlSamples']==audio['traceSamples']
    return dict(schema=1,exact=exact,buildProvenance=provenance,controlRun=control_run,traceRun=trace_run,files=entries,audio=audio,
        scope='New upload-observer binary against itself with all observers disabled. No equivalence to an older build is inferred.')

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--control',type=Path,default=ROOT/'.verification/reference/gus-upload-control')
    p.add_argument('--trace',type=Path,default=ROOT/'.verification/reference/gus-upload-enabled')
    p.add_argument('--out',type=Path,default=ROOT/'verification/native-stmik-gus-upload-equivalence.json')
    a=p.parse_args();r=compare(a.control,a.trace);a.out.write_text(json.dumps(r,indent=2)+'\n');print(json.dumps(dict(exact=r['exact'],videoFrames=sum(f['controlVideoFrames'] for f in r['files']),pcmFrames=r['audio']['commonSamples'])))
    assert r['exact']
if __name__=='__main__':main()
