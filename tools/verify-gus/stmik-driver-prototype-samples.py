#!/usr/bin/env python3
"""Reconstruct released sample preparation; unknown heap bytes stay explicit."""
import argparse,gzip,hashlib,json,struct
from pathlib import Path
ROOT=Path(__file__).resolve().parents[2]
PACK_SHA='cffb5839d0660f646c2474ff46452543997c3fc9469fa64401556c2d271aa63b'
u16=lambda b,o:struct.unpack_from('<H',b,o)[0]
u32=lambda b,o:struct.unpack_from('<I',b,o)[0]

def source_playback_end(length,start,end,loop):
    if not loop:return length+32
    result=end
    if end<=500:
        step=end-start
        assert step>0
        # Released48B0 executes at least once, including END==500.
        while True:
            result+=step
            if result>=500:break
        result-=step
    return result

def source_uploads(pack):
    assert hashlib.sha256(pack).hexdigest()==PACK_SHA
    modules=[]
    for song,(base,size) in enumerate(((16,391312),(391328,600860))):
        module=pack[base:base+size];cursor=1;uploads=[]
        for i in range(u16(module,34)):
            offset=u16(module,96+u16(module,32)+2*i)*16
            h=module[offset:offset+80]
            if h[0]!=1 or not u16(h,14):continue
            length=min(u32(h,16),64000);start=min(u32(h,20),length);end=min(u32(h,24),length)
            loop=bool(h[31]&1 and u32(h,24)>u32(h,20))
            sample_offset=(u16(h,14)<<4)+(h[13]<<20)
            # xloadins reads length bytes into a fresh length+512 allocation.
            # None denotes allocated but uninitialized guest RAM.
            data=list(module[sample_offset:sample_offset+length])+[None]*512
            assert len(data)==length+512
            old_continuation=u16(h,42)
            if old_continuation:
                for j in range(old_continuation,length):data[j]=data[j+512]
            if loop:
                for j in range(length-1,end-1,-1):data[j+512]=data[j]
                # Forward copy intentionally reuses just-written values for
                # loops shorter than512; memcpy/slicing changes semantics.
                for j in range(512):data[end+j]=data[start+j]
            else:data[length:length+512]=[128]*512
            count=max(length&65535,512)+64
            upload=data[:count];assert len(upload)==count
            block=cursor;cursor+=(count+31)//32
            playback_end=source_playback_end(length,start,end,loop)
            active_unknown=[j for j in range(playback_end+2) if upload[j] is None]
            uploads.append(dict(module=song,instrument=i+1,name=h[48:76].split(b'\0')[0].decode('cp437'),
                originalHeaderHex=h.hex(),length=length,loopStart=start,loopEnd=end,loop=loop,
                oldContinuation=old_continuation,block=block,address=block*32,count=count,
                playbackEnd=playback_end,unknownActiveBytes=active_unknown,
                data=upload))
        modules.append(uploads)
    return modules

def read_bounds(modules,cache):
    meta=json.loads(cache.with_suffix('.meta.json').read_text())
    assert meta['schema']==3 and meta['traceSha256']=='91b65f2ba29a676e0d026a459d28f8904752491464ba3480520dab9941e1f529'
    assert meta['cacheSha256']==hashlib.sha256(cache.read_bytes()).hexdigest()
    maps=[{u['block']:u for u in module} for module in modules]
    known=[]
    for module in modules:
        memory=set()
        for u in module:
            memory.update(u['address']+i for i,b in enumerate(u['data']) if b is not None)
            assert not u['unknownActiveBytes'], 'Unknown inclusive END/interpolation byte'
            if u['loop']:assert u['playbackEnd']-u['loopStart']>64
        known.append(memory)
    count=0;past_end=0;external=[]
    with gzip.open(cache,'rt') as f:
        for line in f:
            t=json.loads(line);module=1 if t['song']==1 else 0
            for r in t['post']:
                if not r['channelUsed']&128 or not r['sampleEnd']&65535:continue
                if r['hardwareVoice']!=255 and r['cachedPosition']==r['commandPosition']:continue
                u=maps[module][r['sampleBase']&65535]
                assert r['sampleEnd']==u['playbackEnd']
                position=r['commandPosition'];address=u['address']+position
                assert address in known[module] and address+1 in known[module]
                count+=1
                if position>r['sampleEnd']:
                    past_end+=1
                    # One forward loop wrap brings even the maximum possible
                    # 16-bit frequency step (<64bytes) back within END.
                    assert u['loop'] and position+64-r['sampleEnd']<r['sampleEnd']-u['loopStart']
                    owner=next(v for v in modules[module] if v['address']<=address and address+1<v['address']+v['count'])
                    example=dict(module=module,instrument=u['instrument'],start=position,end=r['sampleEnd'],
                        readInstrument=owner['instrument'],readOffset=address-owner['address'])
                    if example not in external:external.append(example)
    assert count==15302
    return dict(allocations=count,initialReadBytes=count*2,startsAfterEnd=past_end,externalSampleStarts=external,
        unknownReadRisks=0,excludesPartialRegisterStates=True,maximumFrequencyStepUpperBoundBytes=64,
        scope='Inclusive END plus interpolation neighbor, every source allocation start plus neighbor, and forward-loop overshoot bound. No image/audio-fitting offsets.')

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--trace',type=Path,default=ROOT/'.verification/reference/gus-upload-enabled/events.jsonl')
    p.add_argument('--cache',type=Path,default=ROOT/'.verification/stmik-driver-prototype/ticks.jsonl.gz')
    p.add_argument('--out',type=Path,default=ROOT/'verification/native-stmik-gus-samples.json')
    a=p.parse_args();modules=source_uploads((ROOT/'data/MAIN/DATA/REALITY.FC').read_bytes())
    bounds=read_bounds(modules,a.cache)
    expected=[u for m in modules for u in m];observed=[];digest=hashlib.sha256()
    with a.trace.open('rb') as f:
        for line in f:
            assert line.endswith(b'\n');digest.update(line)
            if b'"gusUploadAddress"' in line:observed.append(json.loads(line))
    assert len(observed)==len(expected),(len(observed),len(expected))
    counts=dict(uploads=0,knownBytes=0,unknownHeapBytes=0,unknownActiveBytes=0,knownByteMismatches=0,addressMismatches=0)
    reports=[]
    for u,e in zip(expected,observed):
        assert e['cs']==0xb4f and e['ip']==0x7234
        original=bytes.fromhex(e['sampleBytes']);header=bytes.fromhex(e['instrumentBytes'])
        assert e['gusUploadLength']==len(original)==u['count']
        assert u16(header,40)*32==e['gusUploadAddress']
        assert header[48:76]==bytes.fromhex(u['originalHeaderHex'])[48:76]
        unknown=[j for j,b in enumerate(u['data']) if b is None]
        mismatch=[j for j,b in enumerate(u['data']) if b is not None and b!=original[j]]
        counts['uploads']+=1;counts['knownBytes']+=len(original)-len(unknown)
        counts['unknownHeapBytes']+=len(unknown);counts['unknownActiveBytes']+=len(u['unknownActiveBytes'])
        counts['knownByteMismatches']+=len(mismatch);counts['addressMismatches']+=int(u['address']!=e['gusUploadAddress'])
        reports.append({k:v for k,v in u.items() if k!='data'}|dict(picMs=e['picMs'],sampleInputSha256=hashlib.sha256(original).hexdigest(),
            uploadedSignedSha256=hashlib.sha256(bytes(b^128 for b in original)).hexdigest(),
            unknownHeapOffsets=unknown,unknownHeapHex=bytes(original[j] for j in unknown).hex(),knownMismatchOffsets=mismatch[:20]))
    report=dict(schema=1,prototypeSha256=hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),preparationSourceSha256=hashlib.sha256((ROOT/'.verification/reference/original-source/MAIN/STARTEMS.C').read_bytes()).hexdigest(),packSha256=PACK_SHA,traceSha256=digest.hexdigest(),driverCacheSha256=hashlib.sha256(a.cache.read_bytes()).hexdigest(),readCoverage=bounds,counts=counts,uploads=reports,
        preparationSource='MAIN/STARTEMS.C checkins/xloadins/loads3mems; released STMIK71D8/71EE/723C',
        limitations=['Uninitialized heap bytes are observed inputs, never fabricated as source-derived sample data.',
            'Partial current-address register states are audited separately in native-stmik-gus-address-transients.json; some reach unknown heap bytes while muted.',
            'Input snapshot is before the released XOR80 upload loop. It does not itself record hardware DRAM writes.'])
    a.out.parent.mkdir(parents=True,exist_ok=True);a.out.write_text(json.dumps(report,indent=2)+'\n');print(json.dumps(counts))
    assert not counts['knownByteMismatches'] and not counts['addressMismatches']
if __name__=='__main__':main()
