#!/usr/bin/env python3
"""Check integer pitch and modulation formulas against original state only."""
import collections, gzip, hashlib, importlib.util, json, struct
from pathlib import Path
HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location('source_context',HERE/'stmik-source-context.py')
native=importlib.util.module_from_spec(spec);spec.loader.exec_module(native)


def main():
    trace=Path('.verification/reference/trace-music-channels/events.jsonl')
    snapshots=Path('.verification/tracker-channels/compare-original/original-ticks.jsonl.gz')
    context,trace_sha=native.contexts(trace)
    image,_,_=native.source.reconstruct_object(Path('.verification/reference/original-source/MAIN/STMIK.300').read_bytes())
    assert native.source.sha(image)==native.source.IMAGE_SHA256
    periods=struct.unpack_from('<16H',image,0xA24);shifts=image[0x97C:0x98C]
    waves=[struct.unpack_from('<64h',image,p) for p in (0xA50,0xB50,0xAD0)]
    counts=collections.Counter();errors=collections.Counter();examples=collections.defaultdict(list);fixtures=collections.defaultdict(list);seen=set();seen_songs=set()
    zero_period=collections.Counter();zero_examples=[]

    def note_period(note,c2):
        if note==254:return 0
        return min(32767,(periods[note&15]>>shifts[note>>4])*8363//c2)

    def waveform(phase,kind,seed):
        if kind>=4:phase&=127
        elif phase&128:phase=0
        assert phase<128 and phase%2==0
        wave=kind&3;value=waves[0 if wave==3 else wave][phase>>1]
        if wave==3:phase+=seed&0x1e
        return value,phase

    def check(kind,actual,expected,c,slot,inputs):
        counts[kind]+=1
        item=dict(song=c['song'],tick=c['tick'],slot=slot,actual=actual,expected=expected,inputs=inputs)
        if actual!=expected:
            errors[kind]+=1
            if len(examples[kind])<12:examples[kind].append(item)
        else:
            category=(kind,inputs.get('c2Rate'),inputs.get('waveType'),
                (inputs.get('waveValue',0)>0)-(inputs.get('waveValue',0)<0),
                inputs.get('delta'),inputs.get('period')!=inputs.get('effectivePeriod'),
                inputs.get('effect'),inputs.get('parameter'),inputs.get('wrapped'))
            song_kind=(kind,c['song'])
            if len(fixtures[kind])<12 or song_kind not in seen_songs or(category not in seen and len(fixtures[kind])<64):fixtures[kind].append(item)
            seen.add(category)
            seen_songs.add(song_kind)

    with gzip.open(snapshots,'rt') as stream:
        for index,line in enumerate(stream):
            n=json.loads(line);c=context[index]
            assert(n['song'],n['tick'],n['callStartMs'])==(c['song'],c['tick'],c['callStartMs'])
            pre=[native.decode(v) for v in n['preTick']]
            post=[native.decode(v) for v in n['postTick']]
            applied={v['slot']:v for v in n['noteApplies']}
            for slot,v in enumerate(post):
                before=pre[slot];event=applied.get(slot)
                if v['period']:
                    effective=max(c['periodMin'],min(c['periodMax'],v['period']))
                    check('frequency',v['frequencyHz'],14317056//effective,c,slot,dict(period=v['period'],effectivePeriod=effective))
                elif slot in (0,8,1,9,2,10,3,11):
                    zero_period['logicalChannelStates']+=1
                    if v['frequencyHz']:
                        zero_period['retainedNonzeroFrequency']+=1
                        if v['speed'] or v['sampleEnd'] or v['lastInstrument']:errors['zeroPeriodSoundingState']+=1
                        if len(zero_examples)<8:zero_examples.append(dict(song=c['song'],tick=c['tick'],slot=slot,
                            frequencyHz=v['frequencyHz'],speed=v['speed'],sampleEnd=v['sampleEnd'],lastInstrument=v['lastInstrument']))
                if event and event['rawNote']<254 and v['instrumentC2Speed']:
                    check('noteTarget',v['slidePeriod'],note_period(event['rawNote'],v['instrumentC2Speed']),c,slot,
                          dict(note=event['rawNote'],c2Rate=v['instrumentC2Speed'],
                              currentPeriod=v['period'],frequencyHz=v['frequencyHz'],effect=v['rawEffect']))
                if not v['channelUsed']:continue
                fx,param=v['rawEffect'],v['rawParam']
                if fx in (5,6) and c['tickInRow']>0 and before['originalPeriod']:
                    delta=param*4 if param<0xe0 else 0
                    if fx==6:delta=-delta
                    current=(before['period']+delta)&65535
                    base=(before['originalPeriod']+delta)&65535
                    inputs=dict(effect=fx,parameter=param,delta=delta,currentPeriod=before['period'],
                        basePeriod=before['originalPeriod'],wrapped=not 0<=before['period']+delta<=65535)
                    check('slideCurrentPeriod',v['period'],current,c,slot,inputs)
                    check('slideBasePeriod',v['originalPeriod'],base,c,slot,inputs)
                if fx==7 and c['tickInRow']>0 and before['originalPeriod']:
                    current,target=before['period'],before['slidePeriod']
                    step=v['toneParam']*4
                    if current<target:expected=min(target,(current+step)&65535)
                    elif current>target:expected=max(target,current-step)
                    else:expected=current
                    base=before['originalPeriod'] if current==target else expected
                    inputs=dict(currentPeriod=current,targetPeriod=target,basePeriod=before['originalPeriod'],parameter=v['toneParam'])
                    check('toneCurrentPeriod',v['period'],expected,c,slot,inputs)
                    check('toneBasePeriod',v['originalPeriod'],base,c,slot,inputs)
                if fx in (8,11) and c['tickInRow']>0 and before['originalPeriod']:
                    param=v['vibratoParam'];kind=(before['waveType']&14)>>1
                    value,phase=waveform(before['phase'],kind,c['randomSeed'])
                    shift=4 if c['trackerVersion']==1 else 5
                    delta=(value*(param&15))>>shift
                    expected=(before['originalPeriod']+delta)&65535
                    inputs=dict(basePeriod=before['originalPeriod'],phase=before['phase'],waveType=kind,parameter=param,waveValue=value,shift=shift)
                    check('vibratoPeriod',v['period'],expected,c,slot,inputs)
                    check('vibratoPhase',v['phase'],(phase+(param>>4)*2)&126,c,slot,inputs)
                if fx==18 and c['tickInRow']>0 and before['originalVolume']:
                    kind=(before['waveType']>>5)&7
                    value,phase=waveform(before['phase'],kind,c['randomSeed'])
                    expected=max(0,min(63,before['originalVolume']+((value*(param&15))>>7)))
                    check('tremoloVolume',v['volume'],expected,c,slot,dict(baseVolume=before['originalVolume'],phase=before['phase'],waveType=kind,parameter=param))
                if fx==10 and v['instrumentC2Speed']:
                    step=c['tickInRow']%3;delta=0 if step==0 else(param>>4 if step==1 else param&15)
                    note=v['lastNote'];semitone=(note&15)+delta;octave=note>>4
                    if semitone>=12:semitone-=12;octave+=1
                    expected=note_period((octave<<4)|semitone,v['instrumentC2Speed'])
                    check('arpeggioPeriod',v['period'],expected,c,slot,dict(note=note,c2Rate=v['instrumentC2Speed'],step=step,delta=delta))
    assert index+1==len(context)
    for key,value in dict(frequency=385946,noteTarget=18403,vibratoPeriod=3549,vibratoPhase=3549,arpeggioPeriod=2932,
        slideCurrentPeriod=8437,slideBasePeriod=8437,toneCurrentPeriod=15561,toneBasePeriod=15561).items():
        assert counts[key]==value
    assert dict(zero_period)==dict(logicalChannelStates=4446,retainedNonzeroFrequency=1998)
    provenance=dict(traceSha256=trace_sha,sourceSegmentSha256=native.source.IMAGE_SHA256,
                    originalSnapshotsSha256=hashlib.sha256(snapshots.read_bytes()).hexdigest())
    report=dict(schemaVersion=1,provenance=provenance,ticks=len(context),checks=dict(counts),errors=dict(errors),errorExamples=dict(examples),
        zeroPeriodStates=dict(zero_period),zeroPeriodExamples=zero_examples,
        globalsBySong=[next(c for c in context if c['song']==s) for s in range(3)],
        notePeriods=list(periods[:12]),octaveShifts=list(shifts[:8]),waveTables=[list(w) for w in waves],
        scope='Original-only numeric checks using independently observed source inputs; not a full tracker replay.',
        limits=['Zero-period states can retain stale frequency and are excluded from frequency checks.',
                'Native aspd includes vibrato/arpeggio; port base period alone is not an equivalent field.',
                'Source frequency precedes separate GUS quantization.'])
    Path('verification/native-stmik-pitch.json').write_text(json.dumps(report,indent=2)+'\n')
    Path('verification/fixtures/music-integer-pitch.json').write_text(json.dumps(dict(schemaVersion=1,provenance=provenance,cases=dict(fixtures)),indent=2)+'\n')
    print(json.dumps(dict(checks=dict(counts),errors=dict(errors))))
    if errors:raise SystemExit(1)


if __name__=='__main__':main()
