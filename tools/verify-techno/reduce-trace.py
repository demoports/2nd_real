#!/usr/bin/env python3
"""Reduce TECHNO call/return state and VGA latches; never reads captured images."""
import argparse, json, pathlib, hashlib
p=argparse.ArgumentParser();p.add_argument('--trace',type=pathlib.Path,required=True);p.add_argument('--output',type=pathlib.Path,required=True);p.add_argument('--mode-trace',type=pathlib.Path);a=p.parse_args()
dispatch=None;gate_index=None;reset_ms=None;rows=[]; counts={};kind='inherited';n=0;palette=0;direction=0;shift=0;lastpan=0;latchpan=0;blits={};h=hashlib.sha256()
with a.trace.open('rb') as stream:
    for line in stream:
        h.update(line)
        if b'"process":10,' not in line or b'"event":"audio_block"' in line:continue
        e=json.loads(line)
        if e['event']=='loader_dispatch':dispatch=e['picMs']
        elif e['event']=='instruction':
            if e['label']=='techno_wait_palette':
                data=bytes.fromhex(e['dsBytes']);palette=int.from_bytes(data[8:10],'little')
            elif e['label'] in ('techno_blit_row','techno_blit2_row'):
                samples=blits.setdefault(e['label'],[])
                if len(samples)<200:samples.append(e)
        elif e['event']=='page_latch':latchpan=e['pelPanning']
        elif e['event']=='dis_return':
            cs,ip,sp=e['cs'],e['ip'],e['sp']
            if e['function']==9 and e['inputAx']==1:
                gate_index=len(rows);reset_ms=e['picMs']
            if e['function']==6:
                if cs==0x2f3c and ip==0x33cb and e['row']&7 in (0,4):direction=-3
            if e['function']!=1:continue
            if cs==0x3306:
                if ip in (0x1c87,0x1c99):kind='black';n=0
                elif ip==0x1d48:kind='koeb';counts[kind]=counts.get(kind,0)+1;n=counts[kind]
            elif cs==0x2f3c and ip==0x305d:
                kind='koea';counts[kind]=counts.get(kind,0)+1;n=counts[kind]-1
                shift=(shift+direction)%24;palette=(-shift//3)%8
            elif cs==0x3529 and ip==0x28:
                if sp==0xdca:kind='flash';counts[kind]=counts.get(kind,0)+1;n=counts[kind]
                elif sp in (0xdf6,0xdf4,0xdd4):
                    stage={0xdf6:1,0xdf4:2,0xdd4:3}[sp];kind=f'boxes{stage}'
                    counts[kind]=counts.get(kind,0)+1;n=counts[kind]-3
                elif sp==0xde6:kind='troll';counts[kind]=counts.get(kind,0)+1;n=counts[kind]
        elif e['event']=='video_frame':
            file=pathlib.Path(e['file']).name; local=len(rows)
            rows.append({'file':file,'frame':e['frame'],'localFrame':local,'kind':kind,'age':n,'palette':palette,'start':e['displayStart'],'pan':e['pelPanning'],'previousPan':lastpan,'latchedPan':latchpan,'linesDone':e.get('linesDone',200),'picMs':e['picMs'],'verticalMs':e['verticalMs']})
            lastpan=e['pelPanning']
assert gate_index is not None and dispatch is not None
for index,row in enumerate(rows):row['localFrame']=index-gate_index
assert counts=={'koeb':256,'koea':978,'flash':104,'boxes1':421,'boxes2':841,'boxes3':694,'troll':527}
boundaries=[]
for label,events in blits.items():
    assert len(events)==200 and [e['cx']for e in events]==list(range(200,0,-1))
    frame=next(r for r in rows if abs(r['verticalMs']-events[0]['verticalMs'])<1e-7)
    visible=[]
    for y,event in enumerate(events):
        sample=event['verticalMs']+1.25*event['horizontalTotalMs']+2*y*event['singlelineDelayMs']
        after=events[y+1]['picMs']if y<199 else event['picMs']+166/12019
        assert after<=sample or event['picMs']>sample, ('Partial row needs instruction model',label,y)
        visible.append(after<=sample)
    cut=visible.index(True)
    assert visible==[False]*cut+[True]*(200-cut)
    frame['cut']=cut
    boundaries.append({'label':label,'frame':frame['frame'],'cut':cut,'previousRow':{k:events[cut-1][k]for k in ['picMs','verticalMs','linesDone','cx']},'firstVisibleRow':{k:events[cut][k]for k in ['picMs','verticalMs','linesDone','cx']}})
mode_report=None
if a.mode_trace:
    mode_hash=hashlib.sha256();markers={}
    with a.mode_trace.open('rb') as stream:
        for line in stream:
            mode_hash.update(line)
            if b'techno_mode13_' in line:
                e=json.loads(line);markers[e['label']]=e
    enter=markers['techno_mode13_enter'];leave=markers['techno_mode13_return']
    assert enter['linesDone']==leave['linesDone']
    frame=next(r for r in rows if abs(r['verticalMs']-enter['verticalMs'])<1e-7)
    frame['blankFrom']=enter['linesDone'];frame['reuseFrom']=frame['linesDone']
    assert 0<frame['blankFrom']<frame['reuseFrom']<200
    mode_report={'traceSha256':mode_hash.hexdigest(),'frame':frame['frame'],'blankFrom':frame['blankFrom'],'reuseFrom':frame['reuseFrom'],'enterPicMs':enter['picMs'],'returnPicMs':leave['picMs'],'abortPicMs':frame['picMs']}
print(boundaries)
a.output.write_text(json.dumps({'traceSha256':h.hexdigest(),'dispatchPicMs':dispatch,'resetPicMs':reset_ms,'modeSwitch':mode_report,'counts':counts,'boundaries':boundaries,'frames':rows},separators=(',',':'))+'\n');print(counts)
