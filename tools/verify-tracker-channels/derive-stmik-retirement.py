#!/usr/bin/env python3
"""Validate silent-channel retirement against all original tick-zero states."""
import collections, gzip, hashlib, importlib.util, json
from pathlib import Path
HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('numeric_context', HERE / 'stmik-source-context.py')
numeric = importlib.util.module_from_spec(spec)
spec.loader.exec_module(numeric)


def main():
    trace = Path('.verification/reference/trace-music-channels/events.jsonl')
    original = Path('.verification/tracker-channels/compare-original/original-ticks.jsonl.gz')
    image, _, _ = numeric.source.reconstruct_object(Path('.verification/reference/original-source/MAIN/STMIK.300').read_bytes())
    assert numeric.source.sha(image) == numeric.source.IMAGE_SHA256
    context, trace_sha = numeric.contexts(trace)
    counts, errors, examples = collections.Counter(), collections.Counter(), collections.defaultdict(list)
    initial, fixtures, pending, episodes, keyoffs = [], [], {}, [], []
    with gzip.open(original, 'rt') as stream:
        for index, line in enumerate(stream):
            n = json.loads(line); c = context[index]
            assert (n['song'],n['tick'],n['callStartMs']) == (c['song'],c['tick'],c['callStartMs'])
            if n['tick'] == 0:
                initial.append(dict(song=n['song'],states=[dict(slot=v['slot'],volume=v['volume'],
                    channelUsed=v['channelUsed'],counter=bytes.fromhex(v['bytes'])[0x31]) for v in n['preTick']]))
            rows = {v['slot'] for v in n['rowNotes']}
            for event in n['noteApplies']:
                if event['rawNote']==254:
                    slot=event['slot'];after=n['postTick'][slot]
                    counts['keyOffs']+=1
                    counts[f"keyOffEffect{after['rawEffect']:02x}"]+=1
                    if event['lastInstrument']:
                        counts['effectiveKeyOffs']+=1
                        checks=[after['volume']==0,after['sampleEnd']==0,
                            (after['commandPosition']&65535)==1,after['positionFraction']==0,
                            after['originalPeriod']==65535,after['slidePeriod']==65535,
                            after['period']==(65535 if after['rawEffect']==0 else n['preTick'][slot]['period'])]
                        if not all(checks):errors['keyOffWrites']+=1
                    else:
                        counts['keyOffsIgnoredBeforeInstrument']+=1
                        if after['volume']!=n['preTick'][slot]['volume']:errors['ignoredKeyOffVolume']+=1
                    case=dict(song=n['song'],tick=n['tick'],tickInRow=c['tickInRow'],slot=slot,
                        callStartMs=n['callStartMs'],appliedAtMs=event['picMs'],input=event,
                        before=n['preTick'][slot],after=after)
                    keyoffs.append(case)
            for song, first, last, selected_slot in [(1,6186,6195,2),(1,6201,6210,9),(2,3882,3947,3)]:
                if n['song']==song and first<=n['tick']<=last:
                    episodes.append(dict(song=song,tick=n['tick'],tickInRow=c['tickInRow'],slot=selected_slot,
                        callStartMs=n['callStartMs'],before=n['preTick'][selected_slot],after=n['postTick'][selected_slot],
                        rowTokens=[v for v in n['rowNotes'] if v['slot']==selected_slot]))
            for slot, after in enumerate(n['postTick']):
                before = n['preTick'][slot]
                pre, post = bytes.fromhex(before['bytes']), bytes.fromhex(after['bytes'])
                key = (n['song'],slot)
                if key in pending:
                    pending.pop(key)['nextCall'] = before
                if c['tickInRow'] != 0: continue
                counts['tickZeroChannelStates'] += 1
                active = bool(before['channelUsed']) or slot in rows
                eligible = before['volume']==0 and after['rawNote']==255 and after['rawInstrument']==0 and after['rawVolume']==255
                counter, retired = pre[0x31], False
                if active and c['flags'] & 8:
                    counter = (counter-1)&255 if eligible else 3
                    retired = eligible and counter==0
                actual, expected = (post[0x31],bool(after['channelUsed'])), (counter,active and not retired)
                if actual != expected:
                    errors['stateMachine'] += 1
                    if len(examples['stateMachine'])<12:
                        examples['stateMachine'].append(dict(song=n['song'],tick=n['tick'],slot=slot,
                            actual=actual,expected=expected,before=before,after=after))
                if retired:
                    counts['retirements'] += 1
                    checks = [after['channelUsed']==0,after['sampleEnd']==0,
                        (after['commandPosition']&65535)==65535,
                        after['lastNonzeroEffectParam']==before['lastNonzeroEffectParam']]
                    if not all(checks): errors['retirementWrites'] += 1
                    if len(fixtures)<12 or (n['song'],n['tick'],slot) in [(1,6189,2),(1,6204,9),(2,3888,3)]:
                        case = dict(song=n['song'],tick=n['tick'],slot=slot,callStartMs=n['callStartMs'],before=before,after=after)
                        fixtures.append(case);pending[key]=case
                if not before['channelUsed'] and slot in rows:
                    counts['rowReactivations'] += 1
                    if eligible and pre[0x31]==0:
                        counts['zeroCounterReactivationWrapsTo255'] += 1
                        if len(examples['reactivationWrap'])<8:
                            examples['reactivationWrap'].append(dict(song=n['song'],tick=n['tick'],slot=slot,
                                counter=counter,rawEffect=after['rawEffect'],rawParam=after['rawParam'],
                                sampleEnd=after['sampleEnd'],channelUsed=after['channelUsed'],volume=after['volume']))
    assert index+1==len(context)
    assert counts['tickZeroChannelStates']==152400 and counts['retirements']==391
    assert counts['rowReactivations']==412 and counts['zeroCounterReactivationWrapsTo255']==63
    assert counts['keyOffs']==128
    assert counts['effectiveKeyOffs']==106 and counts['keyOffsIgnoredBeforeInstrument']==22
    provenance = dict(traceSha256=trace_sha,sourceSegmentSha256=numeric.source.IMAGE_SHA256,originalSnapshotsSha256=hashlib.sha256(original.read_bytes()).hexdigest(),
                      sourceEvidence='verification/native-stmik-channel-source.json')
    report = dict(schemaVersion=1,provenance=provenance,ticks=len(context),counts=dict(counts),errors=dict(errors),
        examples=dict(examples),initialSongStates=initial,
        scope='Original-only transition checks, using observed prior state and source tick phase.',
        sourceRules={'entry':'4733 sets channelUsed=1 before SDx gate; deferred entry475E sets81h.',
        'gate':'3C77 flags&8. volume0 + noteFF/ins0/volumeFF decrements byte31 modulo256; otherwise reset3.',
        'retire':'3C9C writes sampleEnd0, commandPosition lowwordFFFF, channelUsed0; skips memory/effect processing.',
        'keyOff':'Valid-instrument FE cuts set volume0, sampleEnd lowword0, position1/fraction0, loop lowwordFFFF, base/targetperiodFFFF via490C->4954. Currentperiod is initially retained, then no-effect tickzero restoresFFFF.',
        'initialize':'5614 resets channelUsed80h but does not reset currentVolume1A or silenceCounter31. Driver clears dirty bit.'})
    Path('verification/native-stmik-retirement.json').write_text(json.dumps(report,indent=2)+'\n')
    Path('verification/fixtures/music-silent-retirement.json').write_text(json.dumps(dict(schemaVersion=1,provenance=provenance,cases=fixtures,episodes=episodes),indent=2)+'\n')
    Path('verification/fixtures/music-keyoff.json').write_text(json.dumps(dict(schemaVersion=1,provenance=provenance,cases=keyoffs),indent=2)+'\n')
    print(json.dumps(dict(counts=dict(counts),errors=dict(errors))))
    if errors: raise SystemExit(1)


if __name__ == '__main__':
    main()
