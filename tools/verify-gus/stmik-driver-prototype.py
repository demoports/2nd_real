#!/usr/bin/env python3
"""Source-derived STMIK GUS register generator; offline prototype only."""
import argparse
import collections
import gzip
import hashlib
import importlib.util
import json
import struct
from pathlib import Path

ROOT=Path(__file__).resolve().parents[2]
LOGICAL_SHA='ce48f7e5f9b0b97d4286b859e534170bdfdc80f2e92f46eff0174909f6964a87'
TRACE_SHA='91b65f2ba29a676e0d026a459d28f8904752491464ba3480520dab9941e1f529'
SOURCE_SHA='294f0bcdd96b9ddc9605178e1d954504f4227a7d27e3efee82e30eb56865d92e'

def load_image():
    spec=importlib.util.spec_from_file_location('stmik_source',ROOT/'tools/verify-tracker-channels/audit-stmik-source.py')
    source=importlib.util.module_from_spec(spec);spec.loader.exec_module(source)
    image,_,_=source.reconstruct_object((ROOT/'.verification/reference/original-source/MAIN/STMIK.300').read_bytes())
    assert hashlib.sha256(image).hexdigest()==SOURCE_SHA
    return image

class Driver:
    """Consumes logical post-sequencer RAM, never observed hardware commands."""
    def __init__(self,image):
        self.volumes=list(struct.unpack_from('<65H',image,0x65de))
        self.cursor=struct.unpack_from('<H',image,0x631f)[0]
        self.busy=[False]*16
        self.pending=[None]*32
        self.commands=[]
        self.allocations=0
        self.empty_allocations=0
        self.deferred_cache_restarts=0
        self.reset()

    def reset(self):
        # 5614 clears command/cache state; 569A initializes driver fields.
        self.cursor=0;self.busy=[False]*16;self.pending=[None]*32
        self.state=[dict(hardwareVoice=255,rampMode=255,cachedPosition=0) for _ in range(16)]

    def commit(self,logical,cache_resets):
        records=[]
        for slot,r in enumerate(logical):
            record=dict(r)
            for key,value in self.state[slot].items():
                if key=='cachedPosition' and slot in cache_resets:value=0xffffffff
                assert record[key]==value,(slot,key,record[key],value)
                record[key]=value
            if record['channelUsed']&128 and record['hardwareVoice']!=255 and record['sampleEnd']&65535 and record['cachedPosition']!=record['commandPosition'] and slot not in cache_resets:
                self.deferred_cache_restarts+=1
            records.append(record)
        records,commands=self.tick(records)
        self.state=[{k:r[k] for k in ('hardwareVoice','rampMode','cachedPosition')} for r in records]
        return records,commands

    def shutup(self,logical):
        records=[]
        for slot,r in enumerate(logical):
            record=dict(r,**self.state[slot])
            # 5625..5660, executed for all48 source records.
            record.update(physicalChannel=slot,channelUsed=128,commandPosition=0,
                cachedPosition=0,mixedVolume=0,sampleEnd=0,sampleBase=0,speed=0)
            records.append(record)
        records,commands=self.tick(records)
        self.state=[{k:r[k] for k in ('hardwareVoice','rampMode','cachedPosition')} for r in records]
        # The remaining32 source records are unused PCM/other slots. Each
        # empty allocation still traverses busy voices; do not assume32steps.
        for slot in range(16,48):
            self.channel(dict(physicalChannel=slot,hardwareVoice=255,sampleEnd=0))
        return records,commands

    def word(self,voice,register,value,ip):
        self.commands.append([voice,register,value&0xffff,ip])

    def byte(self,voice,register,value,ip):
        self.word(voice,register,(value&255)<<8,ip)

    def volume(self,voice,record,old,new):
        # 6660: AL is the old logical target, BL the new one. Entry64 is
        # the released quiet sentinel, not logical volume64.
        if old==new:return
        assert 0<=old<=64 and 0<=new<=64,(old,new)
        record['rampMode']=new
        current,target=self.volumes[old],self.volumes[new]
        if current>target:
            self.byte(voice,7,target>>8,0x6697)
            self.byte(voice,8,current>>8,0x66a9)
            self.byte(voice,6,9,0x66b9)
            self.word(voice,9,current,0x66c9)
            self.word(voice,9,current,0x66e0)
            self.byte(voice,13,64,0x66f0)
            self.byte(voice,13,64,0x6707)
        else:
            if current<target:
                self.byte(voice,7,current>>8,0x671a)
                self.byte(voice,8,target>>8,0x672c)
                self.byte(voice,6,9,0x673c)
            self.word(voice,9,current,0x674c)
            self.word(voice,9,current,0x6763)
            self.byte(voice,13,0,0x6773)
            self.byte(voice,13,0,0x678a)

    def channel(self,record):
        voice=record['hardwareVoice']
        if voice!=255:
            if record['cachedPosition']==record['commandPosition']:
                self.word(voice,1,record['speed']>>6,0x71c0)
                self.volume(voice,record,record['rampMode'],record['mixedVolume'])
                return
            record['cachedPosition']=record['commandPosition']
            self.volume(voice,record,record['rampMode'],64)
            self.busy[voice]=False
        # First allocation intentionally skips the preceding cache store.
        for _ in range(16):
            self.cursor=(self.cursor+1)%16
            if not self.busy[self.cursor]:break
        else:
            raise RuntimeError('Source allocation-pressure hardware-status poll needed')
        voice=self.cursor
        if record['sampleEnd']&0xffff==0:
            self.busy[voice]=False
            record['hardwareVoice']=255
            self.empty_allocations+=1
            return
        self.allocations+=1
        self.busy[voice]=True
        record['hardwareVoice']=voice
        self.byte(voice,0,2,0x7037)
        self.word(voice,9,0,0x7048);self.word(voice,9,0,0x7060)
        self.byte(voice,12,2 if record['physicalChannel']<8 else 13,0x7078)
        self.byte(voice,0,2,0x7088)
        base=(record['sampleBase']&0xffff)<<14
        end=((record['sampleEnd']<<9)+base)&0xffffffff
        loop=0 if record['sampleLoop']&0xffff==0xffff else record['sampleLoop']
        loop=((loop<<9)+base)&0xffffffff
        position=((record['commandPosition']<<9)+base)&0xffffffff
        for register,value,ip in [(4,end>>16,0x70b2),(5,end,0x70c2),
                (2,loop>>16,0x70ea),(3,loop,0x70fa),(10,position>>16,0x711a),
                (11,position,0x712a),(10,position>>16,0x714e),(11,position,0x715e)]:
            self.word(voice,register,value,ip)
        self.word(voice,1,record['speed']>>6,0x7176)
        self.pending[voice]=0 if record['sampleLoop']&0xffff==0xffff else 8
        old=2 if record['mixedVolume']==1 else 1
        self.volume(voice,record,old,record['mixedVolume'])

    def tick(self,records):
        self.commands=[]
        records=[dict(r) for r in records]
        for record in records:
            if record['channelUsed']&128:
                record['channelUsed']&=127
                self.channel(record)
        for voice,value in enumerate(self.pending):
            if value is not None:
                self.byte(voice,0,value,0x684a+60*voice)
                self.byte(voice,0,value,0x6861+60*voice)
                self.pending[voice]=None
        return records,self.commands

def cache_trace(trace,logical,path):
    """Observed commands are comparison targets only, never generator input."""
    digest=hashlib.sha256()
    pending=None
    count=0
    path.parent.mkdir(parents=True,exist_ok=True)
    with gzip.open(logical,'rt') as inputs,gzip.open(path,'wt') as out,trace.open('rb') as stream:
        for line in stream:
            assert line.endswith(b'\n')
            digest.update(line)
            if b'"label":"tick_call"' in line:
                e=json.loads(line)
                if e['cs']!=0xb4f or e['ip']!=0x51b1:continue
                data=bytes.fromhex(e['csBytes'])
                if not data[0x939-e['csBytesOffset']]:continue
                native=json.loads(next(inputs))
                assert native['callStartMs']==e['picMs']
                if pending is not None:
                    if pending['song']==native['song']:pending['nextPre']=native['preTick']
                    out.write(json.dumps(pending,separators=(',',':'))+'\n');count+=1
                pending=dict(song=native['song'],tick=native['tick'],callStartMs=native['callStartMs'],
                    callEndMs=native['callEndMs'],post=native['postTick'],actual=[],shutdownActual=[],
                    cacheResets=sorted({event['slot'] for event in native['noteApplies']
                        if event['rawNote']<254 and (not event['originalPeriod'] or event['rawEffect']!=7)}
                        | {i for i,(before,after) in enumerate(zip(native['preTick'],native['postTick']))
                        if after['channelUsed'] and after['rawEffect']==17 and (after['rawParam']&15)
                        and (after['rawParam']&15)<=before['retriggerCounter']}))
            elif pending is not None and (b'"label":"stop_done"' in line or b'"label":"soundoff_enter"' in line):
                e=json.loads(line)
                if e['cs']==0xb4f and e['ip'] in (0x25de,0x22da):pending['shutdownStartMs']=e['picMs']
            elif pending is not None and b'"event":"gus_register"' in line:
                e=json.loads(line)
                if e['cs']==0xb4f and 0x6660<=e['ip']<=0x71cd and e['picMs']>=pending['callEndMs']:
                    key='shutdownActual' if 'shutdownStartMs' in pending else 'actual'
                    pending[key].append([e['channel'],e['register'],e['value'],e['ip']])
        if pending is not None:
            out.write(json.dumps(pending,separators=(',',':'))+'\n');count+=1
        assert next(inputs,None) is None
    assert count==48799,count
    meta=dict(schema=3,traceSha256=digest.hexdigest(),cacheSha256=hashlib.sha256(path.read_bytes()).hexdigest(),logicalSha256=hashlib.sha256(logical.read_bytes()).hexdigest(),ticks=count)
    path.with_suffix('.meta.json').write_text(json.dumps(meta,indent=2)+'\n')
    return meta

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--trace',type=Path,default=ROOT/'.verification/reference/trace-music-channels/events.jsonl')
    p.add_argument('--logical',type=Path,default=ROOT/'.verification/tracker-channels/compare-original/original-ticks.jsonl.gz')
    p.add_argument('--cache',type=Path,default=ROOT/'.verification/stmik-driver-prototype/ticks.jsonl.gz')
    p.add_argument('--out',type=Path,default=ROOT/'verification/native-stmik-gus-driver.json')
    p.add_argument('--rebuild',action='store_true')
    p.add_argument('--limit',type=int)
    p.add_argument('--fixture-out',type=Path)
    args=p.parse_args()
    if args.rebuild or not args.cache.exists():meta=cache_trace(args.trace,args.logical,args.cache)
    else:meta=json.loads(args.cache.with_suffix('.meta.json').read_text())
    assert meta['schema']==3 and meta['traceSha256']==TRACE_SHA
    assert meta['logicalSha256']==LOGICAL_SHA==hashlib.sha256(args.logical.read_bytes()).hexdigest()
    assert meta['cacheSha256']==hashlib.sha256(args.cache.read_bytes()).hexdigest()
    driver=Driver(load_image())
    counts=collections.Counter();examples=[];state_examples=[];fixture=[];song=-1;failure=None
    with gzip.open(args.cache,'rt') as stream:
        for line in stream:
            t=json.loads(line)
            if args.limit and counts['ticks']>=args.limit:break
            if args.fixture_out and t['song']==0 and t['tick']<2:
                keys=('slot','channelUsed','physicalChannel','hardwareVoice','rampMode','mixedVolume','commandPosition','sampleEnd','sampleLoop','speed','sampleBase','cachedPosition')
                fixture.append(dict(song=0,tick=t['tick'],logicalInputs=[{k:r[k] for k in keys} for r in t['post']],cacheResetCommands=t['cacheResets'],expectedWrites=t['actual'],expectedDriverState=[{k:r[k] for k in ('hardwareVoice','rampMode','cachedPosition')} for r in t['nextPre']]))
            if t['song']!=song:
                # 569A -> function15 -> 7386 resets busy/pending arrays and
                # explicitly stores zero to the rotating cursor at739F.
                song=t['song'];driver.reset()
            try:predicted,commands=driver.commit(t['post'],t['cacheResets'])
            except RuntimeError as e:
                failure=dict(song=song,tick=t['tick'],message=str(e),cursor=driver.cursor,busy=driver.busy)
                break
            counts['ticks']+=1;counts['predictedWrites']+=len(commands);counts['observedWrites']+=len(t['actual'])
            if commands!=t['actual']:
                counts['mismatchingTicks']+=1
                if len(examples)<12:
                    first=next((i for i,(a,b) in enumerate(zip(commands,t['actual'])) if a!=b),min(len(commands),len(t['actual'])))
                    examples.append(dict(song=song,tick=t['tick'],cursor=driver.cursor,index=first,
                        predicted=commands[first:first+4],actual=t['actual'][first:first+4],
                        predictedCount=len(commands),actualCount=len(t['actual'])))
            if 'shutdownStartMs' in t:
                _,shutdown=driver.shutup(predicted)
                counts['shutdownCommits']+=1;counts['shutdownPredictedWrites']+=len(shutdown);counts['shutdownObservedWrites']+=len(t['shutdownActual'])
                if shutdown!=t['shutdownActual']:
                    counts['shutdownMismatches']+=1
                    examples.append(dict(song=song,kind='shutdown',predicted=shutdown,actual=t['shutdownActual']))
            if 'nextPre' in t:
                for a,b in zip(predicted,t['nextPre']):
                    for key in ['hardwareVoice','rampMode','cachedPosition']:
                        counts['stateFieldsCompared']+=1
                        if a[key]!=b[key]:
                            counts['stateFieldMismatches']+=1
                            if len(state_examples)<12:state_examples.append(dict(song=song,tick=t['tick'],slot=a['slot'],field=key,predicted=a[key],actual=b[key]))
    for key in ('mismatchingTicks','stateFieldMismatches','shutdownMismatches'):counts.setdefault(key,0)
    exact=args.limit is None and counts['ticks']==48799 and failure is None and not any(counts[k] for k in ('mismatchingTicks','stateFieldMismatches','shutdownMismatches'))
    report=dict(schema=1,exact=exact,prototypeSha256=hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),sourceSegmentSha256=SOURCE_SHA,trace=meta,complete=counts['ticks']==48799,
        counts=dict(counts),failure=failure,allocations=driver.allocations,emptyAllocations=driver.empty_allocations,deferredCacheRestarts=driver.deferred_cache_restarts,
        volumeTable=driver.volumes,logicalInputFields=['channelUsed dirty flag','physicalChannel','mixedVolume','commandPosition','sampleEnd','sampleLoop','speed','sampleBase','explicit sequencer cache-reset intent'],carriedDriverState=['hardwareVoice','rampMode','cachedPosition','allocation cursor','busy flags','pending starts'],limitations=['Register values and instruction order are verified, not PIC-cycle write scheduling or resulting PCM.','The hardware-status allocation-pressure path fails closed and was not reached by this score.','Original logical sequencer inputs are used; this is not a claim that IBXM currently supplies identical inputs.'],examples=examples,stateExamples=state_examples,
        scope='Prototype using original logical post-tick RAM as inputs; observed registers are targets only. No captured commands feed generation. Driver state is initialized from source and carried between commits. Cache-reset commands derive from source note/Q semantics. All97 shutdown writes are modeled separately. Sample upload and exact write timing remain separate work.')
    if args.fixture_out:
        assert len(fixture)==2
        args.fixture_out.write_text(json.dumps(dict(schema=1,traceSha256=TRACE_SHA,sourceSegmentSha256=SOURCE_SHA,sourceVolumeTable=driver.volumes,scope='Independent original register targets and subsequent RAM state for first2ticks; never imported by Python generator.',ticks=fixture),indent=2)+'\n')
    args.out.parent.mkdir(parents=True,exist_ok=True);args.out.write_text(json.dumps(report,indent=2)+'\n')
    print(json.dumps(report))
    if not args.limit:assert exact, 'Incomplete or mismatching driver comparison'

if __name__=='__main__':main()
