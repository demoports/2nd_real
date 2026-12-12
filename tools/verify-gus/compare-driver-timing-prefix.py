#!/usr/bin/env python3
"""Compare generated driver paths with independently observed CPU counters."""
import argparse, collections, gzip, hashlib, json
from pathlib import Path
ROOT = Path(__file__).resolve().parents[2]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--trace', type=Path, default=ROOT/'.verification/reference/gus-timing-prefix/enabled/events.jsonl')
parser.add_argument('--predictions', type=Path, default=ROOT/'.verification/stmik-driver-timing/predictions.jsonl.gz')
parser.add_argument('--output', type=Path, default=ROOT/'.verification/stmik-driver-timing/prefix-report.json')
parser.add_argument('--fixture', type=Path)
args = parser.parse_args()
predictions = {}
with gzip.open(args.predictions,'rt') as stream:
    for line in stream:
        p=json.loads(line)
        if not p['shutdown']: predictions[(p['song'],p['tick'])]=p
counts=collections.Counter(); distributions=collections.defaultdict(collections.Counter); examples=[]
trace_hash=hashlib.sha256(); current=None; pending=None; global_tick=-1; fixtures=[]

def compare(event, expected, endpoint=False):
    enter=current['enter']; model=current['prediction']; slices=current['slices']
    measured_instructions=event['normalInstructions']-enter['normalInstructions']
    measured_io=event['cpuIoDelayRemoved']-enter['cpuIoDelayRemoved']
    cycles=round(event['picMs']*12019)-round(enter['picMs']*12019)
    instruction_target=model['instructions'] if endpoint else expected['instructionOffset']
    io_target=model['ioCycles'] if endpoint else expected['ioCycleOffset']
    cycle_target=model['totalCycles'] if endpoint else expected['entryWatchCycleOffset']
    deltas=dict(instructions=measured_instructions-instruction_target,
        ioCycles=measured_io-io_target, uninterruptedCycles=cycles-cycle_target,
        afterLoggedSlices=cycles-cycle_target-slices)
    prefix='endpoint' if endpoint else 'write'
    if model['song']==0 and model['tick']<2:
        measurement=dict(instructions=measured_instructions,ioCycles=measured_io,
            cyclesAfterRemovingObservedSlices=cycles-slices)
        if endpoint:current['fixture']['endpoint']=measurement
        else:current['fixture']['writes'].append(dict(voice=event['channel'],register=event['register'],
            value=event['value'],sourceIp=event['ip'],**measurement))
    for key,value in deltas.items(): distributions[prefix+key][value]+=1
    if any(deltas[k] for k in ('instructions','ioCycles','afterLoggedSlices')) and len(examples)<20:
        examples.append(dict(song=model['song'],tick=model['tick'],kind=prefix,ip=event['ip'],
            deltas=deltas,loggedSlices=slices,irqEnters=current['irqs']))
    counts[prefix+'s']+=1

with args.trace.open('rb') as stream:
    for raw in stream:
        trace_hash.update(raw)
        if not any(marker in raw for marker in (b'"event":"instruction"',b'"event":"gus_timing_state"',b'"event":"gus_timing_slice"',b'"event":"hardware_irq_enter"')):continue
        event=json.loads(raw);kind=event['event']
        if kind=='gus_timing_slice':
            if current:current['slices']+=1
            continue
        if kind=='hardware_irq_enter':
            if current:current['irqs']+=1
            continue
        if event.get('cs')!=0xb4f:continue
        label=event.get('label')
        if label=='tick_call' and event['ip']==0x51b1:
            assert bytes.fromhex(event['csBytes'])[0x939-event['csBytesOffset']]==1
            global_tick+=1
            song,tick=(0,global_tick) if global_tick<5243 else (1,global_tick-5243)
            pending=predictions[(song,tick)]
        elif label=='driver_enter' and event['ip']==0x5781 and pending:
            assert current is None
            current=dict(enter=event,prediction=pending,index=0,slices=0,irqs=0,
                fixture=dict(song=pending['song'],tick=pending['tick'],writes=[]));pending=None
        elif current and kind=='gus_timing_state' and event['phase']=='handler-enter':
            expected=current['prediction']['commands'][current['index']]
            assert [event[k] for k in ('channel','register','value','ip')]==[expected[k] for k in ('voice','register','value','sourceIp')]
            assert event['lastCallback']==0 and event['cpuCycleMax']==12019
            compare(event,expected);current['index']+=1
        elif current and label=='driver_done' and event['ip']==0x57a4:
            assert current['index']==len(current['prediction']['commands'])
            compare(event,None,True);counts['irqEntersWithinCommits']+=current['irqs']
            if current['prediction']['song']==0 and current['prediction']['tick']<2:fixtures.append(current['fixture'])
            current=None
assert current is None and pending is None
assert counts['writes']==47304 and counts['endpoints']==5275
assert trace_hash.hexdigest()=='e0981a99286e9b7e82442c56a83247e05b4351d349116ada72fbe8d427b3bd15'
report=dict(schemaVersion=1,scope='Active dispatcher invocations in the independently controlled115s prefix. Predicted instruction/I/O paths use no observed timing. Logged slices are independent residual accounting, not generator inputs.',
    counts=dict(counts),distributions={key:dict(sorted(value.items())) for key,value in distributions.items()},
    examples=examples,sourceGeneratedValuesExact=True,
    exactInstructionAndIoOffsets=all(set(distributions[k])=={0} for k in ('writeinstructions','writeioCycles','endpointinstructions','endpointioCycles')),
    exactAfterObservedSlices=all(set(distributions[k])=={0} for k in ('writeafterLoggedSlices','endpointafterLoggedSlices')),
    traceSha256=trace_hash.hexdigest(),predictionsSha256=hashlib.sha256(args.predictions.read_bytes()).hexdigest(),
    toolSha256=hashlib.sha256(Path(__file__).read_bytes()).hexdigest())
args.output.write_text(json.dumps(report,indent=2)+'\n')
if args.fixture:
    assert len(fixtures)==2
    args.fixture.write_text(json.dumps(dict(schemaVersion=1,traceSha256=trace_hash.hexdigest(),
        source='Independent normal-core and I/O counters, first two active commits. Slice costs removed explicitly; no model offset used.',
        builderSha256=report['toolSha256'],cases=fixtures),indent=2)+'\n')
print(json.dumps(report))
raise SystemExit(0 if report['exactInstructionAndIoOffsets'] and report['exactAfterObservedSlices'] else 1)
