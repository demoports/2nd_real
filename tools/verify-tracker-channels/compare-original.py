#!/usr/bin/env python3
"""Strict original/port tick join; raw inputs and resulting state stay separate."""
import argparse, collections, gzip, hashlib, json, math
from pathlib import Path
p=argparse.ArgumentParser(description=__doc__)
p.add_argument('--trace',type=Path,required=True)
p.add_argument('--port',type=Path,default=Path('.verification/tracker-channels/ibxm'))
p.add_argument('--out',type=Path,required=True)
p.add_argument('--allow-prefix',action='store_true')
a=p.parse_args();a.out.mkdir(parents=True,exist_ok=True)
ps=json.loads((a.port/'summary.json').read_text());modules=json.loads((a.port/'modules.json').read_text())
streams=[gzip.open(a.port/f'song-{i}.jsonl.gz','rt') for i in range(3)]
ips=dict(tick_call=0x51b1,tick_done=0x51b4,row_note=0x4733,note_apply=0x4810,play_enabled=0x25a0)
counts=collections.Counter();differences={};clock_max=0;song=-1;ticks=[0,0,0];current=None;port=None
last_notes=[254]*8;row_effects=[None]*8;digest=hashlib.sha256();partial=False

def snapshot(e):
 assert e['csBytesOffset']==0x8c0
 data=bytes.fromhex(e['csBytes']);assert len(data)==2784
 records=[]
 for slot in range(16):
  b=data[0xda0-0x8c0+96*slot:0xda0-0x8c0+96*(slot+1)]
  u8=lambda q:b[q]
  u16=lambda q:int.from_bytes(b[q:q+2],'little')
  u32=lambda q:int.from_bytes(b[q:q+4],'little')
  records.append(dict(slot=slot,channelUsed=u8(1),physicalChannel=u8(3),hardwareVoice=u8(4),period=u16(0x12),volume=u8(0x1a),frequencyHz=u32(0x1c),slidePeriod=u16(0x20),instrumentC2Speed=u16(0x22),originalPeriod=u16(0x24),originalVolume=u8(0x2a),retriggerCounter=u8(0x2e),rawNote=u8(0x32),rawInstrument=u8(0x33),rawVolume=u8(0x34),rawEffect=u8(0x35),rawParam=u8(0x36),lastInstrument=u8(0x37),lastNote=u8(0x38),lastNonzeroEffectParam=u8(0x39),retriggerFlags=u8(0x3b),rampMode=u8(0x3f),mixedVolume=u8(0x41),positionFraction=u16(0x42),commandPosition=u32(0x44),sampleEnd=u32(0x48),sampleLoop=u32(0x4c),speed=u32(0x50),sampleBase=u32(0x58),cachedPosition=u32(0x5c),bytes=b.hex()))
 return dict(playing=data[0x939-0x8c0],enabled=data[0x938-0x8c0],tickCounter=int.from_bytes(data[0x91e-0x8c0:0x920-0x8c0],'little'),records=records)

def diff(kind,original,candidate,ch=None,extra=None):
 r=differences.setdefault(kind,dict(compared=0,mismatches=0,examples=[]));r['compared']+=1
 if original==candidate:return
 r['mismatches']+=1
 if isinstance(original,(float,int)) and isinstance(candidate,(float,int)):
  r['maximumAbsoluteDifference']=max(r.get('maximumAbsoluteDifference',0),abs(original-candidate))
 if len(r['examples'])<20:r['examples'].append(dict(song=song,tick=ticks[song],order=port['order'],row=port['row'],channel=ch,original=original,port=candidate,**(extra or {})))

def compare_tick(e):
 global clock_max
 state=snapshot(e);delta=abs(e['picMs']-port['nativeCallEndMs']);clock_max=max(clock_max,delta)
 diff('clock.returnPicMs',e['picMs'],port['nativeCallEndMs'])
 mapping=modules[0 if song!=1 else 1]['channels'];reverse={c['setting']:i for i,c in enumerate(mapping)}
 rows=collections.defaultdict(list);applies=collections.defaultdict(list)
 for event in current['rowNotes']:rows[reverse[event['physicalChannel']]].append(event)
 for event in current['noteApplies']:applies[reverse[event['physicalChannel']]].append(event)
 if port['rawInputs'] is not None:row_effects[:]=port['rawInputs']
 for event in port['events']:
  if event['type']=='note-target':
   key=event['key']-1;last_notes[event['channel']]=((key//12)<<4)|(key%12)
  elif event['type']=='key-off':last_notes[event['channel']]=254
 for ch,candidate in enumerate(port['channels']):
  original=state['records'][mapping[ch]['setting']];assert original['physicalChannel']==mapping[ch]['setting']
  raw=None if port['rawInputs'] is None else port['rawInputs'][ch]
  diff('rowTokenCount',len(rows[ch]),int(raw is not None),ch)
  if len(rows[ch])==1 and raw is not None:
   event=rows[ch][0];flags=event['presenceFlags']
   expected=(32 if raw['note'] is not None else 0)|(64 if raw['volume'] is not None else 0)|(128 if raw['effect'] is not None else 0)
   diff('rowFieldPresence',flags,expected,ch)
   for flag,fields in [(32,[('rawNote','note'),('rawInstrument','instrument')]),(64,[('rawVolume','volume')]),(128,[('rawEffect','effect'),('rawParam','parameter')])]:
    if flags&flag:
     for seen,wanted in fields:diff('row.'+wanted,event[seen],raw[wanted],ch,dict(originalPicMs=event['picMs']))
  native_targets=[e['rawNote'] for e in applies[ch] if e['rawNote']<254]
  port_targets=[((e['key']-1)//12<<4)|((e['key']-1)%12) for e in port['events'] if e['channel']==ch and e['type']=='note-target']
  diff('semanticNoteTargets',native_targets,port_targets,ch)
  diff('semanticKeyOffs',sum(e['rawNote']==254 for e in applies[ch]),sum(e['channel']==ch and e['type']=='key-off' for e in port['events']),ch)
  before=current['preTick'][mapping[ch]['setting']]
  interval=original['rawParam']&15
  native_q=bool(original['channelUsed'] and original['rawEffect']==17 and interval and interval<=before['retriggerCounter'])
  port_q=sum(e['channel']==ch and e['type']=='retrigger' for e in port['events'])
  diff('sourcePredictedQRetriggers',int(native_q),port_q,ch,dict(preCounter=before['retriggerCounter'],effectiveParameter=original['rawParam']))
  if native_q:
   zero_starts=sum(e['channel']==ch and e['type']=='sample-start' and e['offset']==0 for e in port['events'])
   diff('sourceQResetHasPortZeroStart',True,bool(port_q or zero_starts),ch)
   if not port_q and zero_starts:counts['sourceQCoincidentPortNewNoteStarts']+=1
   assert original['retriggerCounter']==1 and original['cachedPosition']==0xffffffff and original['commandPosition']==0,(song,ticks[song],ch,original)
   counts['sourcePredictedQRetriggers']+=1
  if port_q:counts['portQRetriggers']+=port_q
  diff('retainedInstrument',original['lastInstrument'],candidate['instrument'],ch)
  diff('retainedNote',original['lastNote'],last_notes[ch],ch)
  if 'stmikLastEffectParam' in candidate['effectMemory']:
   diff('effectMemory.shared',original['lastNonzeroEffectParam'],candidate['effectMemory']['stmikLastEffectParam'],ch)
   diff('effectMemory.shared.activeSourceChannel' if original['channelUsed'] else 'effectMemory.shared.inactiveSourceChannel',original['lastNonzeroEffectParam'],candidate['effectMemory']['stmikLastEffectParam'],ch)
  if 'stmikSampleAvailable' in candidate:
   diff('sampleAvailable',original['sampleEnd']!=0,candidate['stmikSampleAvailable'],ch)
  if 'stmikChannelActive' in candidate:
   diff('channelActive',bool(original['channelUsed']),candidate['stmikChannelActive'],ch)
   diff('silentRowCounter',bytes.fromhex(original['bytes'])[0x31],candidate['stmikSilentRows'],ch)
  if 'sourceCurrentPeriod' in candidate:
   source_bytes=bytes.fromhex(original['bytes'])
   native_fields=[('currentPeriod',original['period'],candidate['sourceCurrentPeriod']),
    ('basePeriod',original['originalPeriod'],candidate['period']),
    ('targetPeriod',original['slidePeriod'],candidate['portamentoTargetPeriod']),
    ('sourceFrequencyHz',original['frequencyHz'],candidate['sourceFrequencyHz']),
    ('speed',original['speed'],candidate['sourceSpeed']),
    ('c2Rate',original['instrumentC2Speed'],candidate['sourceC2Rate']),
    ('vibratoPhase',int.from_bytes(source_bytes[0x26:0x28],'little'),candidate['vibratoPhase']),
    ('vibratoMemory',source_bytes[0x2b],(candidate['vibratoSpeed']<<4)|candidate['vibratoDepth']),
    ('portamentoMemory',source_bytes[0x2c],candidate['effectMemory']['tonePortaParam'])]
   for name,wanted,actual in native_fields:diff('pitch.'+name,wanted,actual,ch)
   diff('pitch.playbackFrequencyHz',original['frequencyHz'] if original['speed'] else 0,candidate['frequencyHz'],ch)
   if original['period']==0 and original['frequencyHz']:
    counts['zeroPeriodRetainedFrequency']+=1
    diff('pitch.staleFrequencyHasStoppedPlayback',True,
     original['speed']==0 and original['sampleEnd']==0 and original['lastInstrument']==0
     and candidate['sourceSpeed']==0 and candidate['frequencyHz']==0,ch,
     dict(storedSourceHz=original['frequencyHz'],storedPortHz=candidate['sourceFrequencyHz']))
  diff('period',original['period'],candidate['period'],ch)
  active=original['period']>0 and candidate['period']>0
  diff('frequencyHz.activePeriod' if active else 'frequencyHz.zeroPeriod',original['frequencyHz'],candidate['frequencyHz'],ch)
  diff('volume',original['volume'],candidate['volume'],ch,dict(rowInput=row_effects[ch]))
  if original['volume']!=candidate['volume']:counts['volume63vs64' if (original['volume'],candidate['volume'])==(63,64) else 'otherVolumeDifferences']+=1
  if active and original['frequencyHz']>0 and candidate['frequencyHz']>0:counts['maximumAbsolutePitchCents']=max(counts['maximumAbsolutePitchCents'],abs(1200*math.log2(candidate['frequencyHz']/original['frequencyHz'])))
  for event in port['events']:
   if event['channel']==ch and event['type']=='note-target':diff('noteTargetPeriod',original['slidePeriod'],event['period'],ch)
   if event['channel']==ch and event['type']=='sample-start':diff('commandOffsetOnPortSampleStart',original['commandPosition'],event['offset'],ch)
 counts['channelStates']+=len(mapping)
 return state

with gzip.open(a.out/'original-ticks.jsonl.gz','wt') as out,a.trace.open('rb') as trace:
 for line in trace:
  if not line.endswith(b'\n'):
   partial=True
   if a.allow_prefix:break
   raise ValueError('Incomplete trace line')
  digest.update(line)
  if b'"event":"instruction"' not in line:continue
  e=json.loads(line);label=e['label']
  if label not in ips:continue
  if e['cs']!=0xb4f or e['ip']!=ips[label]:counts['ignoredInstructionAliases']+=1;continue
  if label=='play_enabled':
   song+=1;assert song<3 and current is None;last_notes=[254]*8;continue
  if label=='tick_call':
   before=snapshot(e)
   if not before['playing']:counts['stoppedCalls']+=1;continue
   assert current is None and song>=0
   port=json.loads(next(streams[song]));assert port['song']==song and port['tick']==ticks[song]
   delta=abs(e['picMs']-port['nativeCallStartMs']);clock_max=max(clock_max,delta);diff('clock.callPicMs',e['picMs'],port['nativeCallStartMs']);assert before['tickCounter']==sum(s['ticks'] for s in ps['results'][:song])+ticks[song]+1
   current=dict(song=song,tick=ticks[song],callStartMs=e['picMs'],preTick=before['records'],rowNotes=[],noteApplies=[])
  elif label in ('row_note','note_apply'):
   if current is None:counts['notesOutsideActiveCall']+=1;continue
   state=snapshot(e);slot=(e['si']-0xda0)//96
   assert e['si']==0xda0+slot*96 and 0<=slot<16
   event=dict(picMs=e['picMs'],**state['records'][slot])
   if label=='row_note':event['presenceFlags']=(e['ax']>>8)&224;current['rowNotes'].append(event)
   else:current['noteApplies'].append(event)
   counts[label]+=1
  elif label=='tick_done':
   if current is None:
    assert not snapshot(e)['playing'],'Unpaired active return'
    counts['stoppedReturns']+=1;continue
   state=compare_tick(e);current.update(callEndMs=e['picMs'],postTick=state['records'])
   out.write(json.dumps(current,separators=(',',':'))+'\n');ticks[song]+=1;current=None
expected=[s['ticks'] for s in ps['results']];complete=ticks==expected and current is None and not partial
if not a.allow_prefix:assert complete,(ticks,expected)
if complete:
 for index,stream in enumerate(streams):assert next(stream,None) is None,('Extra port ticks',index)
summary=dict(schema=1,traceSha256=digest.hexdigest(),portSourceSha256=ps['sourceSha256'],trackerOptions=ps.get('trackerOptions',{}),coverageComplete=complete,comparedTicks=ticks,expectedTicks=expected,counts=dict(counts),maximumClockDifferenceMs=clock_max,differences=differences,limitations=[
 'Logical STMIK records are compared; rotating GUS hardware voices require independent allocation/register analysis.',
 'Row field presence is retained; absent fields are not interpreted as notes.',
 'Instrument selection, semantic target and actual hardware restart are separate. note_apply is after SDx gating but is not necessarily a hardware restart.',
 'Original commandPosition is not oscillator phase; only explicit port sample-start offsets are compared here.',
 'Event PIC times are instruction times, not acoustic onset. GUS pre-write values and mixedSamples are not audible timestamps.'])
(a.out/'summary.json').write_text(json.dumps(summary,indent=2)+'\n')
print(json.dumps(dict(coverageComplete=complete,ticks=ticks,counts=dict(counts),differences={k:dict(compared=v['compared'],mismatches=v['mismatches']) for k,v in differences.items()})))
