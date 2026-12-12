#!/usr/bin/env python3
"""Classify strict differences without changing pass definitions."""
import argparse,collections,gzip,json,math,statistics
from pathlib import Path
p=argparse.ArgumentParser(description=__doc__)
p.add_argument('--original',type=Path,default=Path('.verification/tracker-channels/compare-original'))
p.add_argument('--port',type=Path,default=Path('.verification/tracker-channels/ibxm'))
p.add_argument('--clock',type=Path,default=Path('verification/native-music-ticks.json'))
p.add_argument('--out',type=Path,default=Path('.verification/tracker-channels/classification.json'))
a=p.parse_args();meta=json.loads((a.original/'summary.json').read_text());assert meta['coverageComplete']
origin=json.loads(a.clock.read_text())['provenance']['referenceEpochPicMs']
modules=json.loads((a.port/'modules.json').read_text());streams=[gzip.open(a.port/f'song-{i}.jsonl.gz','rt') for i in range(3)]
volume_activity=collections.Counter();volume_memory=collections.Counter();volume_memory_examples=[]
volumes=collections.Counter();deltas=collections.Counter();effects=collections.Counter();pending=collections.Counter();clocks=collections.Counter()
examples=collections.defaultdict(list);retained=[254]*8;rows=[None]*8;last_song=-1
note_times=[];cut_times=[];pitch=[];pitch_active=[];counts=collections.Counter();worst=None
for line in gzip.open(a.original/'original-ticks.jsonl.gz','rt'):
 n=json.loads(line);s=n['song'];port=json.loads(next(streams[s]));assert port['tick']==n['tick']
 if s!=last_song:retained=[254]*8;rows=[None]*8;last_song=s
 if port['rawInputs'] is not None:rows=port['rawInputs']
 mapping=modules[0 if s!=1 else 1]['channels']
 actual_sample=math.floor((n['callStartMs']-origin)*44.1+.5)
 clocks[str(actual_sample-port['canonicalStartSample'])]+=1
 applies=collections.defaultdict(list)
 for e in n['noteApplies']:applies[e['physicalChannel']].append(e)
 for e in port['events']:
  if e['type']=='note-target':key=e['key']-1;retained[e['channel']]=((key//12)<<4)|(key%12)
  elif e['type']=='key-off':retained[e['channel']]=254
 for ch,c in enumerate(port['channels']):
  v=n['postTick'][mapping[ch]['setting']];row=rows[ch] or {};fx=row.get('effect');param=row.get('parameter')
  delayed=fx==19 and param is not None and param>>4==13 and c['effectTick']<(param&15)
  ctx=dict(song=s,tick=port['tick'],order=port['order'],row=port['row'],channel=ch,rowInput=row,nativeVolume=v['volume'],portVolume=c['volume'],keyOn=c['keyOn'],nativePeriod=v['period'],portPeriod=c['period'],nativeHz=v['frequencyHz'],portHz=c['frequencyHz'],nativeEffectiveParam=v['rawParam'],nativeEffectMemory=v['lastNonzeroEffectParam'],portEffectMemory=c['effectMemory'],callStartMs=n['callStartMs'],portSamplePosition=c['samplePosition'],portLoopStart=c['loopStart'],portLoopLength=c['loopLength'])
  for field,actual,wanted in [('instrument',v['lastInstrument'],c['instrument']),('note',v['lastNote'],retained[ch])]:
   if actual!=wanted:
    kind=field+('.pendingSD' if delayed else '.other');pending[kind]+=1
    if len(examples[kind])<8:examples[kind].append(ctx|dict(native=actual,port=wanted))
  if v['volume']!=c['volume']:
   delta=c['volume']-v['volume'];deltas[str(delta)]+=1
   if v['period']==0 and c['period']==0:kind='dormantNoPeriod'
   elif not c['keyOn'] and v['volume']==0:kind='keyOffStateConvention'
   elif (v['volume'],c['volume'])==(63,64):kind='ceiling63vs64'
   elif abs(delta)==1:kind='oneStepDifference'
   else:kind='largerDifference'
   volumes[kind]+=1
   port_active=c['keyOn'] and c['volume']>0 and (c['loopLength']>1 or c['samplePosition']<c['loopStart'])
   volume_activity[kind+('.portActive' if port_active else '.portInactive')]+=1
   if kind=='largerDifference' and fx in (4,11,12) and v['rawParam']!=c['effectMemory']['vslideParam']:
    volume_memory['largerDifferenceDifferentSlideParameter']+=1
    if len(volume_memory_examples)<8:volume_memory_examples.append(ctx)
   effects[f'{kind}:{chr(64+fx) if fx else "none"}:{param}']+=1
   if len(examples[kind])<12:examples[kind].append(ctx)
  if v['frequencyHz']>0 and c['frequencyHz']>0 and v['period']>0 and c['period']>0:
   cents=1200*math.log2(c['frequencyHz']/v['frequencyHz']);pitch.append(cents)
   if c['keyOn'] and c['volume']>0 and v['volume']>0 and (c['loopLength']>1 or c['samplePosition']<c['loopStart']):
    pitch_active.append(cents)
    if worst is None or abs(cents)>abs(worst['cents']):worst=ctx|dict(cents=cents)
  for e in applies[v['physicalChannel']]:
   dt=e['picMs']-(origin+port['canonicalStartSample']/44.1)
   if e['rawNote']<254:note_times.append(dt);counts['semanticTargets']+=1
   elif e['rawNote']==254:cut_times.append(dt);counts['keyOffs']+=1
  for e in port['events']:
   if e['channel']==ch and e['type']=='retrigger':
    counts['portRetriggers']+=1
    if len(examples['portRetrigger'])<8:examples['portRetrigger'].append(ctx|dict(event=e,nativeFlags=v['retriggerFlags']))
def stats(values):
 return dict(count=len(values),minimum=min(values),median=statistics.median(values),maximum=max(values)) if values else dict(count=0)
report=dict(schema=1,traceSha256=meta['traceSha256'],counts=dict(counts),quantizedTickStartDifferenceSamples=dict(clocks),pendingStateDifferences=dict(pending),volumeDifferences=dict(volumes),volumeActivity=dict(volume_activity),volumeParameterDifferences=dict(volume_memory),volumeParameterExamples=volume_memory_examples,volumeDeltaHistogram=dict(deltas),volumeEffectCategories=dict(effects),logicalPitchCents=stats(pitch),pitchWithPortSampleActiveAndBothVolumesNonzero=stats(pitch_active),worstActivePitch=worst,semanticTargetInstructionMinusPortTickMs=stats(note_times),keyOffInstructionMinusPortTickMs=stats(cut_times),examples=dict(examples),limitations=[
 'No event alignment or correction is applied. Source note targets are not hardware restarts; GUS programming follows later.',
 'Pending SD state and key-off volume conventions are representation differences, not changed applied note events.',
 'Port sample activity and both nonzero volumes do not prove the original GUS voice is still active; hardware state requires separate analysis.',
 'Q reset branches are independently predicted from source and validated against counter/cache/position snapshots; simultaneous new-note sample starts are reported separately.'])
a.out.write_text(json.dumps(report,indent=2)+'\n');print(json.dumps({k:v for k,v in report.items() if k not in ['examples','volumeEffectCategories','volumeDeltaHistogram']}))
