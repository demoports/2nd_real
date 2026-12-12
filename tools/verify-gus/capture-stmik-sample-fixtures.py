#!/usr/bin/env python3
"""Derive compact sample/header test targets from the independent upload observer."""
import argparse,hashlib,json
from pathlib import Path
ROOT=Path(__file__).resolve().parents[2]

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--trace',type=Path,default=ROOT/'.verification/reference/gus-upload-enabled/events.jsonl')
    p.add_argument('--out',type=Path,default=ROOT/'verification/fixtures/music-gus-samples.json')
    a=p.parse_args();source=ROOT/'verification/native-stmik-gus-samples.json';proof=json.loads(source.read_text())
    events=[];digest=hashlib.sha256()
    with a.trace.open('rb') as f:
        for line in f:
            assert line.endswith(b'\n');digest.update(line)
            if b'"gusUploadAddress"' in line:events.append(json.loads(line))
    assert digest.hexdigest()==proof['traceSha256'] and len(events)==len(proof['uploads'])==63
    rows=[]
    for e,u in zip(events,proof['uploads']):
        original=bytes.fromhex(e['sampleBytes']);header=bytes.fromhex(e['instrumentBytes'])
        assert hashlib.sha256(original).hexdigest()==u['sampleInputSha256']
        unknown=set(u['unknownHeapOffsets'])
        known=bytes(value^128 for i,value in enumerate(original) if i not in unknown)
        rows.append(dict(module=u['module'],instrument=u['instrument'],address=e['gusUploadAddress'],byteLength=len(original),
            observedHeaderHex=header.hex(),runtimeHeaderOffsets=[14,15],knownByteCount=len(known),knownSignedBytesSha256=hashlib.sha256(known).hexdigest(),
            unknownOffsets=sorted(unknown),length=u['length'],loopStart=u['loopStart'],loopEnd=u['loopEnd'],loop=u['loop'],playbackEnd=u['playbackEnd']))
    report=dict(schema=1,packSha256=proof['packSha256'],traceSha256=proof['traceSha256'],sourceReportSha256=hashlib.sha256(source.read_bytes()).hexdigest(),
        generatorSha256=hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),uploads=rows,
        scope='Independent original known-byte hashes/header targets. Captured unknown byte values are intentionally omitted.')
    a.out.write_text(json.dumps(report,indent=2)+'\n');print(json.dumps(dict(uploads=len(rows),knownBytes=sum(r['knownByteCount'] for r in rows))))
if __name__=='__main__':main()
