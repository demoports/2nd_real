#!/usr/bin/env python3
"""Audit partial current-address register states separately from sounding ranges."""
import argparse,collections,hashlib,json
from pathlib import Path
ROOT=Path(__file__).resolve().parents[2]
TRACE_SHA='91b65f2ba29a676e0d026a459d28f8904752491464ba3480520dab9941e1f529'

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--trace',type=Path,default=ROOT/'.verification/reference/trace-music-channels/events.jsonl')
    p.add_argument('--samples',type=Path,default=ROOT/'verification/native-stmik-gus-samples.json')
    p.add_argument('--out',type=Path,default=ROOT/'verification/native-stmik-gus-address-transients.json')
    a=p.parse_args();samples=json.loads(a.samples.read_text());known=[set(),set()];unknown=[set(),set()]
    for u in samples['uploads']:
        unknown[u['module']].update(u['address']+i for i in u['unknownHeapOffsets'])
        known[u['module']].update(range(u['address'],u['address']+u['count']))
    known=[k-u for k,u in zip(known,unknown)];assert sum(map(len,unknown))==12
    digest=hashlib.sha256();song=-1;states=collections.Counter();counts=collections.Counter();intervals=[];pending={};examples=[]
    with a.trace.open('rb') as f:
        for line in f:
            assert line.endswith(b'\n');digest.update(line)
            if b'"label":"play_enabled"' in line:
                e=json.loads(line)
                if e['cs']==0xb4f and e['ip']==0x25a0:song+=1
            elif b'"event":"gus_register"' in line:
                e=json.loads(line)
                if e['cs']!=0xb4f or e['ip'] not in (0x711a,0x712a,0x714e,0x715e):continue
                assert 0<=song<=2 and e['waveControl']&3
                counts['currentAddressWrites']+=1
                states[(e['rampVolume'],e['rampControl'],e['volumeLeft'],e['volumeRight'])]+=1
                if e['volumeLeft'] or e['volumeRight']:counts['nonzeroObservedGains']+=1
                after=((e['waveAddress']&65535)|((e['value']&8191)<<16)) if e['register']==10 else ((e['waveAddress']&~65535)|e['value'])
                address=after>>9;module=int(song==1)
                if e['channel'] in pending:
                    interval=pending.pop(e['channel']);assert e['ip']==0x712a and e['waveAddress']==interval['phase']
                    interval.update(endPicMs=e['picMs'],durationMs=e['picMs']-interval['startPicMs'],nextPreRampVolume=e['rampVolume'],nextPreRampControl=e['rampControl'],nextPreGains=[e['volumeLeft'],e['volumeRight']])
                    intervals.append(interval)
                if address not in known[module] or address+1 not in known[module]:
                    counts['statesOutsideKnownUploadedBytes']+=1
                    if len(examples)<12:examples.append(dict(song=song,picMs=e['picMs'],sourceIp=e['ip'],voice=e['channel'],address=address))
                if address in unknown[module] or address+1 in unknown[module]:
                    assert e['ip']==0x711a
                    pending[e['channel']]=dict(song=song,startPicMs=e['picMs'],sourceIp=e['ip'],voice=e['channel'],address=address,phase=after,
                        oldAddress=e['waveAddress']>>9,waveControl=e['waveControl'],rampVolume=e['rampVolume'],rampControl=e['rampControl'],gains=[e['volumeLeft'],e['volumeRight']])
    assert digest.hexdigest()==TRACE_SHA and song==2 and not pending
    assert counts['currentAddressWrites']==61208
    counts.setdefault('nonzeroObservedGains',0);counts['knownUninitializedHeapIntervals']=len(intervals);assert len(intervals)==7
    muted=all(e['rampVolume']==e['nextPreRampVolume']==0 and e['rampControl']&3 and e['nextPreRampControl']&3 and e['gains']==e['nextPreGains']==[0,0] for e in intervals)
    report=dict(schema=1,prototypeSha256=hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),traceSha256=TRACE_SHA,
        sampleReportSha256=hashlib.sha256(a.samples.read_bytes()).hexdigest(),counts=dict(counts),knownHeapIntervalsMuted=muted,
        observedStates=[dict(rampVolume=k[0],rampControl=k[1],leftGain=k[2],rightGain=k[3],count=v) for k,v in sorted(states.items())],
        knownHeapIntervals=intervals,otherUnreconstructedRamExamples=examples,
        interpretation=['Seven partial high/low address states expose the twelve uninitialized heap bytes; they are not unreachable.',
            'Each such interval has stopped address and volume controls, volume0 and zero observed gains before both endpoint writes. Stopped state remains fixed through the intervening FillUp.',
            'Register-state reachability is not proof that a native sample clock serviced that transient address.',
            'These intervals have zero output contribution under the vendor zero-volume contract and the observed DOSBox zero gains. Unknown bytes are retained, not normalized.',
            'Other transient positions also leave reconstructed upload ranges; all observed current-address-write gains are zero, but unrecorded RAM values are not claimed reconstructed.'])
    a.out.write_text(json.dumps(report,indent=2)+'\n');print(json.dumps(dict(counts=report['counts'],knownHeapIntervalsMuted=muted)))
    assert muted and not counts['nonzeroObservedGains']
if __name__=='__main__':main()
