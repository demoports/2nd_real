import json,pathlib
frames=[];card=-1;pan=0;waits=0
for line in open('.verification/reference/trace-credits/events.jsonl'):
 e=json.loads(line)
 if e.get('process')!=22:continue
 if e['event']=='dis_return' and e['function']==1:waits+=1
 if e['event']=='dac_write' and e['cs']!=61440 and e['index']==0 and e['component']==0:
  card+=1;assert waits==1+362*card
 if e['event']=='video_frame':
  frames.append(dict(capture=pathlib.Path(e['file']).name,frame=e['frame'],card=card,pan=pan,split=e['lineCompare'],start=e['displayStart'],height=e['height']))
  pan=e['pelPanning']
assert card==20 and len(frames)==7794
out=pathlib.Path('.verification/comparison-credits-native');out.mkdir(exist_ok=True)
(out/'states.json').write_text(json.dumps(dict(frames=frames)))
