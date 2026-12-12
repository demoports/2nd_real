#!/usr/bin/env python3
"""Measure scheduling scope; test source-counted paths without timing fits."""
import argparse,collections,hashlib,importlib.util,json,math,shutil,subprocess,tempfile
from pathlib import Path
ROOT=Path(__file__).resolve().parents[2]
TRACE_SHA='91b65f2ba29a676e0d026a459d28f8904752491464ba3480520dab9941e1f529'
CYCLES=12019

def fixed_pair(image,start,end):
    with tempfile.NamedTemporaryFile() as temp:
        temp.write(image[start:end+1]);temp.flush()
        asm=subprocess.check_output([shutil.which('ndisasm') or '/opt/homebrew/bin/ndisasm','-b16',f'-o{start}',temp.name],text=True)
    instructions=[];cycles=0
    for line in asm.splitlines():
        parts=line.split(None,3)
        if len(parts)<3:continue
        address=int(parts[0],16)
        if address==start:continue
        op=parts[2];operands=parts[3] if len(parts)>3 else ''
        assert not op.startswith('j') and op not in ('call','ret','retf','loop')
        cost=1
        if op=='in':cost+=12 if operands.split(',')[0]=='al' else 7
        if op=='out':cost+=9 if operands.split(',')[-1]=='al' else 5
        cycles+=cost;instructions.append(dict(ip=hex(address),op=op,operands=operands,cycles=cost))
    assert int(instructions[-1]['ip'],16)==end
    return dict(fromIp=hex(start),toIp=hex(end),predictedCycles=cycles,instructions=instructions)

def stats(values):
    if not values:return None
    values=sorted(values)
    return dict(count=len(values),minimum=values[0],median=values[len(values)//2],p99=values[min(len(values)-1,math.floor(len(values)*.99))],maximum=values[-1])

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--trace',type=Path,default=ROOT/'.verification/reference/trace-music-channels/events.jsonl')
    p.add_argument('--emulator-source',type=Path,default=Path('/tmp/second-reality-verification/dosbox-x-source'))
    p.add_argument('--out',type=Path,default=ROOT/'verification/native-stmik-gus-scheduling.json')
    a=p.parse_args()
    spec=importlib.util.spec_from_file_location('driver',ROOT/'tools/verify-gus/stmik-driver-prototype.py');driver=importlib.util.module_from_spec(spec);spec.loader.exec_module(driver)
    image=driver.load_image();pairs={(x,y):fixed_pair(image,x,y) for x,y in [(0x7037,0x7048),(0x7048,0x7060),(0x711a,0x712a)]}
    values=collections.defaultdict(list);examples=collections.defaultdict(list)
    digest=hashlib.sha256();counts=collections.Counter();ips=collections.Counter();registers=collections.Counter();control=[];boundaries=[]
    current=None;song=-1;previous=None;first_lags=[];last_lags=[];durations=[];post_return=[];first_call=None;max_cycle_fraction=0
    def finish_tick():
        if current and current['writes']:
            first_lags.append(current['first']-current['start']);last_lags.append(current['last']-current['start'])
            if current.get('end') is not None:post_return.append(current['first']-current['end'])
    with a.trace.open('rb') as f:
        for line in f:
            assert line.endswith(b'\n');digest.update(line)
            if b'"event":"instruction"' in line:
                if not any(k in line for k in (b'"label":"tick_call"',b'"label":"tick_done"',b'"label":"play_enabled"',b'"label":"stop_done"',b'"label":"shutup_done"',b'"label":"soundoff_enter"',b'"label":"soundoff_return"')):continue
                e=json.loads(line)
                if e['cs']!=0xb4f:continue
                label=e['label']
                if label=='play_enabled' and e['ip']==0x25a0:
                    song+=1;boundaries.append(dict(event=label,song=song,picMs=e['picMs']))
                elif label in ('stop_done','shutup_done','soundoff_enter','soundoff_return'):
                    boundaries.append(dict(event=label,song=song,picMs=e['picMs']))
                    if label in ('stop_done','soundoff_enter'):finish_tick();current=None
                elif label=='tick_call' and e['ip']==0x51b1:
                    finish_tick();current=None
                    data=bytes.fromhex(e['csBytes'])
                    if data[0x939-e['csBytesOffset']]:
                        counts['activeCalls']+=1;current=dict(start=e['picMs'],writes=0,song=song)
                        if first_call is None:first_call=e['picMs']
                elif label=='tick_done' and e['ip']==0x51b4 and current is not None:
                    current['end']=e['picMs'];durations.append(e['picMs']-current['start'])
            elif b'"event":"gus_register"' in line:
                e=json.loads(line);max_cycle_fraction=max(max_cycle_fraction,abs(e['picMs']*CYCLES-round(e['picMs']*CYCLES)));counts['allObservedRegisterWrites']+=1;ips[(e['cs'],e['ip'])]+=1;registers[e['register']]+=1
                if first_call is None:
                    counts['beforeFirstActiveCall']+=1
                    if e['ip']==0x71c0:counts['initialZeroFrequencyWrites']+=1
                if e['register'] in (14,76):control.append({k:e[k] for k in ('picMs','cs','ip','register','value','activeChannels','baseFrequency','fixedRateOutput')})
                if current is not None and e['cs']==0xb4f and 0x6660<=e['ip']<=0x71cd:
                    if not current['writes']:current['first']=e['picMs']
                    current['last']=e['picMs'];current['writes']+=1;counts['writesGroupedWithActiveCall']+=1
                if previous is not None and previous['cs']==e['cs']==0xb4f and previous['channel']==e['channel']:
                    key=(previous['ip'],e['ip'])
                    if key in pairs:
                        elapsed=(e['picMs']-previous['picMs'])*CYCLES;values[key].append(elapsed)
                        if abs(elapsed-pairs[key]['predictedCycles'])>.01 and len(examples[key])<8:
                            examples[key].append(dict(picMs=e['picMs'],voice=e['channel'],observedCycles=elapsed,residualCycles=elapsed-pairs[key]['predictedCycles']))
                previous=e
    finish_tick();assert digest.hexdigest()==TRACE_SHA and counts['activeCalls']==48799
    results=[]
    for key,source in pairs.items():
        observed=values[key];assert len(observed)==15302
        residual=[v-source['predictedCycles'] for v in observed]
        results.append(source|dict(observations=len(observed),exactWithinOneHundredthCycle=sum(abs(v)<.01 for v in residual),residualCycles=stats(residual),
            nonIntegerCycleIntervals=sum(abs(v-round(v))>.01 for v in observed),roundedResidualHistogram=dict(sorted(collections.Counter(round(v) for v in residual).items())),examples=examples[key]))
    driver_report_path=ROOT/'verification/native-stmik-gus-driver.json'
    driver_report=json.loads(driver_report_path.read_text());assert driver_report['exact'] and driver_report['trace']['traceSha256']==TRACE_SHA
    counts['verifiedShutupWrites']=driver_report['counts']['shutdownObservedWrites']
    counts['additionalInitializationResetWrites']=counts['allObservedRegisterWrites']-counts['writesGroupedWithActiveCall']-counts['verifiedShutupWrites']
    assert counts['additionalInitializationResetWrites']==859 and counts['initialZeroFrequencyWrites']==48
    counts['activeCallsWithoutWrites']=counts['activeCalls']-len(first_lags)
    emulator=a.emulator_source.resolve()
    revision=subprocess.check_output(['git','rev-parse','HEAD'],cwd=emulator,text=True).strip()
    emulator_diff=subprocess.check_output(['git','diff','HEAD'],cwd=emulator)
    model_files=['src/cpu/core_normal.cpp','src/hardware/iohandler.cpp','src/hardware/pic.cpp','src/hardware/gus.cpp','src/hardware/mixer.cpp']
    emulator_sources={name:hashlib.sha256((emulator/name).read_bytes()).hexdigest() for name in model_files}
    report=dict(schema=1,driverReportSha256=hashlib.sha256(driver_report_path.read_bytes()).hexdigest(),emulatorSource=dict(revision=revision,trackedDiffSha256=hashlib.sha256(emulator_diff).hexdigest(),trackedModified=bool(emulator_diff),scope='Hashes of local patched source files, not pristine upstream files.',fileSha256=emulator_sources),traceSha256=TRACE_SHA,scriptSha256=hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),sourceSegmentSha256=driver.SOURCE_SHA,
        maximumAbsoluteRegisterCycleFraction=max_cycle_fraction,counts=dict(counts),registerCounts={hex(k):v for k,v in sorted(registers.items())},sourceIpCounts=[dict(cs=hex(cs),ip=hex(ip),count=n) for (cs,ip),n in sorted(ips.items())],
        controlWrites=control,boundaries=boundaries,callDurationMs=stats(durations),firstWriteAfterCallStartMs=stats(first_lags),lastWriteAfterCallStartMs=stats(last_lags),firstWriteAfterCallReturnMs=stats(post_return),
        fixedPathChecks=results,assumptions=dict(cpuCyclesPerMs=CYCLES,isaClockHz='25000000/3',ioDelayNs=[1020,660,1320],outCycles=[9,5,11],inCycles=[12,7,15],lastCallback=0),
        limitations=['Fixed-path residuals retain CPU-slice and interrupt effects; no measured residual is fitted back into a scheduler.',
            'Register observations lack instruction counters/IRQ/slice state and post-FillUp GF1 frame phase.',
            'Observed PIC times belong to one DOSBox-X normal-core build/config, not physical486 timing or a vendor GF1 epoch.',
            'Delay statistics cover commits with writes; zero-write commits still execute instructions.'])
    a.out.write_text(json.dumps(report,indent=2)+'\n');print(json.dumps(dict(counts=report['counts'],pairs=[{k:r[k] for k in ('fromIp','toIp','predictedCycles','observations','exactWithinOneHundredthCycle','residualCycles')} for r in results],controlWrites=control)))
if __name__=='__main__':main()
