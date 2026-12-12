#!/usr/bin/env python3
"""Derive STMIK driver-update intent; retain failed eager-volume hypothesis."""
import argparse
import collections
import gzip
import hashlib
import importlib.util
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
spec = importlib.util.spec_from_file_location('context', HERE / 'stmik-source-context.py')
context = importlib.util.module_from_spec(spec)
spec.loader.exec_module(context)
TRACE_SHA = '91b65f2ba29a676e0d026a459d28f8904752491464ba3480520dab9941e1f529'
SNAPSHOT_SHA = 'ce48f7e5f9b0b97d4286b859e534170bdfdc80f2e92f46eff0174909f6964a87'
CONTEXT_SHA = '0a8bd41ccc3e2889a0205ee604f0c88bde1164491f875ce59f73630bf7c747ca'
sha = lambda value: hashlib.sha256(value).hexdigest()


def mixed_volume(volume, master):
    return ((volume * master) >> 8) & 255  # MUL AX; source stores AH only.


def refresh_bound(bound, physical_channel):
    return physical_channel + 1 if physical_channel > bound else bound


def deferred_entry(event, phase):
    # SDx returns at475D; later429A->475E unconditionally stores used=81h.
    # Never read the observed intermediate dirty bit as a prediction input.
    return phase['tickInRow'] != 0 and event['rawEffect'] == 19 and event['rawParam'] >> 4 == 13


def dirty_intent(before, after, applies, row_token, phase):
    dirty = bool(before['channelUsed'] & 128) and not row_token
    reasons = ['externalBeforeTick'] if dirty else []
    for event in applies:
        if deferred_entry(event, phase):
            dirty = True
            reasons.append('deferredEntry')
        if event['rawInstrument'] or event['lastInstrument']:
            if event['rawInstrument'] or event['rawVolume'] != 255 or event['rawNote'] != 255:
                dirty = True
                reasons.append('noteInstrumentOrVolume')
    if after['channelUsed']:
        if after['rawEffect'] != 0:
            dirty = True
            reasons.append('effectDispatch')
        elif phase['tickInRow'] == 0 and before['period'] != after['originalPeriod']:
            # Actual source compare3D14: current period versus base period,
            # rather than guessing dirty from a changed output value.
            dirty = True
            reasons.append('restoreBasePeriod')
    else:
        dirty = False  # Retirement clears the entire used byte.
    return dirty, reasons


def contexts(trace, cache, rebuild=False):
    if cache.exists() and not rebuild:
        cached_bytes = cache.read_bytes()
        assert sha(cached_bytes) == CONTEXT_SHA
        saved = json.loads(cached_bytes)
        assert saved['schema'] == 1 and saved['traceSha256'] == TRACE_SHA
        assert saved['traceBytes'] == trace.stat().st_size and len(saved['ticks']) == 48799
        return saved['ticks']
    phases, digest = context.contexts(trace)
    assert digest == TRACE_SHA
    index, pending = 0, None
    with trace.open('rb') as stream:
        for line in stream:
            if b'"label":"tick_call"' not in line and b'"label":"tick_done"' not in line:
                continue
            event = json.loads(line)
            if event['cs'] != 0xb4f or event['ip'] not in (0x51b1, 0x51b4):
                continue
            data, offset = bytes.fromhex(event['csBytes']), event['csBytesOffset']
            master = int.from_bytes(data[0x913-offset:0x915-offset], 'little')
            if event['ip'] == 0x51b1:
                if not data[0x939-offset]:
                    continue
                assert pending is None
                pending = phases[index]
                assert pending['callStartMs'] == event['picMs']
                pending['masterBefore'] = master
            elif pending is not None:
                assert pending['callEndMs'] == event['picMs']
                pending['masterAfter'] = master
                index, pending = index + 1, None
    assert index == len(phases) and pending is None
    cache.parent.mkdir(parents=True, exist_ok=True)
    cache.write_text(json.dumps(dict(schema=1, traceSha256=digest,
        traceBytes=trace.stat().st_size, ticks=phases), separators=(',', ':')) + '\n')
    assert sha(cache.read_bytes()) == CONTEXT_SHA
    return phases


def volume_calls(before, after, applies, phase):
    """Released branch predicates; logical volumes/selection are observed inputs.

    Identify calls to5925, not value changes: no-op slides can still call it.
    """
    reasons = []
    for event in applies:
        if event['rawInstrument'] and after['lastInstrument']:
            reasons.append('instrumentDefault486D')
        if after['lastInstrument']:
            if event['rawNote'] == 254:
                reasons.append('keyOff4900')
            if event['rawVolume'] != 255:
                reasons.append('explicitVolume4964')
    if not after['channelUsed']:
        return reasons
    effect, param = after['rawEffect'], after['rawParam']
    tick_zero = phase['tickInRow'] == 0
    if effect == 4 or (not tick_zero and effect in (11, 12)):
        lo, hi = param & 15, param >> 4
        fine = (lo == 15 and hi != 0) or (hi == 15 and lo != 0)
        if not fine or tick_zero:
            reasons.append('volumeSlide3F40_3F62')
    elif effect == 9 and bytes.fromhex(before['bytes'])[0x2f] == 0:
        reasons.append('tremor4166_4184')
    elif effect == 17 and param & 15 and (param & 15) <= before['retriggerCounter']:
        reasons.append('retrigger4243')
    elif effect == 18 and not tick_zero and after['originalVolume']:
        reasons.append('tremolo4144')
    return reasons


def cache_reset(applies, before, after):
    notes = any(event['rawNote'] < 254
        and (not event['originalPeriod'] or event['rawEffect'] != 7)
        for event in applies)
    retrigger = bool(after['channelUsed'] and after['rawEffect'] == 17
        and after['rawParam'] & 15
        and (after['rawParam'] & 15) <= before['retriggerCounter'])
    return notes, retrigger


def source_sites(image):
    sites = [
        ('packedTokenBoundAndDirty',0x4733,0x475e,'If physicalChannel>bound, store physicalChannel+1; replace used byte with1.'),
        ('deferredSDEntry',0x475e,0x4762,'Deferred SDx unconditionally stores used=81h; no observed dirty-bit input.'),
        ('tickZeroDirtyDispatch',0x3cb3,0x3cdb,'Mark every nonzero command dirty before dispatch.'),
        ('nonzeroTickDirtyDispatch',0x3d47,0x3d69,'Mark nonzero commands dirty, including no-op handlers.'),
        ('basePeriodRestore',0x3d0c,0x3d21,'Compare base/current period; call582B on inequality.'),
        ('volumeSlide',0x3f08,0x3f8f,'D/K/L call5925 without requiring value change; fine slides have tick-zero gates.'),
        ('instrumentDefault',0x4857,0x4870,'Clamp PCM default volume to0..63 and call5925.'),
        ('keyOff',0x48eb,0x490e,'Valid-instrument FE writes volume0 then calls5925.'),
        ('noteCacheReset',0x490e,0x4932,'New note resets cache except active Gxx portamento.'),
        ('explicitVolume',0x495a,0x496a,'Volume-column values other thanFF call5925.'),
        ('retrigger',0x41ec,0x424a,'Q due predicate resets cache and calls5925 after volume arithmetic.'),
        ('globalRefresh',0x55e6,0x5604,'CX=bound without increment; active slots below bound call582B/5925.'),
        ('boundInitialization',0x568c,0x5692,'Reset bound to1.'),
        ('zeroPeriod',0x5876,0x5890,'Zero speed without overwriting stored Hz low word.'),
        ('mixedVolume',0x5925,0x593a,'Mark dirty; multiply logical volume by master; store AH in retained mixedVolume.'),
    ]
    return [dict(name=name,offset=hex(start),length=end-start,bytes=image[start:end].hex(),
        sha256=sha(image[start:end]),rule=rule) for name,start,end,rule in sites]


def main():
    script_sha = sha(Path(__file__).read_bytes())
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--trace', type=Path, default=ROOT/'.verification/reference/trace-music-channels/events.jsonl')
    parser.add_argument('--snapshots', type=Path, default=ROOT/'.verification/tracker-channels/compare-original/original-ticks.jsonl.gz')
    parser.add_argument('--source', type=Path, default=ROOT/'.verification/reference/original-source/MAIN/STMIK.300')
    parser.add_argument('--context-cache', type=Path, default=ROOT/'.verification/stmik-driver-inputs/context.json')
    parser.add_argument('--output', type=Path, default=ROOT/'verification/native-stmik-driver-inputs.json')
    parser.add_argument('--rebuild-context', action='store_true')
    args = parser.parse_args()
    image, _, _ = context.source.reconstruct_object(args.source.read_bytes())
    assert sha(image) == context.source.IMAGE_SHA256
    assert sha(args.snapshots.read_bytes()) == SNAPSHOT_SHA
    phases = contexts(args.trace, args.context_cache, args.rebuild_context)
    counts, errors = collections.Counter(), collections.Counter()
    examples, reasons_count = collections.defaultdict(list), collections.Counter()
    current_song, bound, retained, previous, previous_phase = -1, 1, [0]*16, None, None
    bound_history = []
    with gzip.open(args.snapshots, 'rt') as stream:
        for index, line in enumerate(stream):
            tick = json.loads(line)
            phase = phases[index]
            assert (tick['song'], tick['tick'], tick['callStartMs']) == (phase['song'], phase['tick'], phase['callStartMs'])
            if tick['song'] != current_song:
                assert tick['song'] == current_song + 1
                current_song, bound, retained, previous, previous_phase = tick['song'], 1, [0]*16, None, None
            master = phase['masterBefore']
            refresh = previous is not None and (master != previous_phase['masterAfter']
                or phase['mixDivisor'] != previous_phase['mixDivisor'])
            if refresh:
                counts['externalRefreshIntervals'] += 1
                for slot in range(min(bound, 16)):
                    if previous[slot]['channelUsed']:
                        retained[slot] = mixed_volume(previous[slot]['volume'], master)
                        counts['externalVolumeUpdates'] += 1
            for slot, before in enumerate(tick['preTick']):
                counts['mixedVolumeEntryChecks'] += 1
                if retained[slot] != before['mixedVolume']:
                    errors['mixedVolumeEntry'] += 1
                    if len(examples['mixedVolumeEntry']) < 30:
                        examples['mixedVolumeEntry'].append(dict(song=current_song,tick=tick['tick'],slot=slot,
                            predicted=retained[slot],actual=before['mixedVolume'],master=master,refresh=refresh,bound=bound))
            rows = {event['slot'] for event in tick['rowNotes']}
            for event in tick['rowNotes']:
                updated = refresh_bound(bound, event['physicalChannel'])
                if updated != bound:
                    bound = updated
                    bound_history.append(dict(song=current_song,tick=tick['tick'],physicalChannel=event['physicalChannel'],bound=bound))
            applies = collections.defaultdict(list)
            for event in tick['noteApplies']:
                applies[event['slot']].append(event)
                predicted_deferred = deferred_entry(event, phase)
                counts['noteApplyEntryChecks'] += 1
                counts['deferredSDEntries'] += predicted_deferred
                if predicted_deferred != bool(event['channelUsed'] & 128):
                    errors['deferredSDEntry'] += 1
            for slot, (before, after) in enumerate(zip(tick['preTick'], tick['postTick'])):
                counts['channelStates'] += 1
                dirty, dirty_reasons = dirty_intent(before, after, applies[slot], slot in rows, phase)
                actual = bool(after['channelUsed'] & 128)
                counts['dirtyStates'] += actual
                output_fields = ('period','volume','speed','mixedVolume','commandPosition','sampleEnd','sampleLoop','sampleBase')
                if actual and all(before[key] == after[key] for key in output_fields):
                    counts['dirtyWithUnchangedLogicalOutputs'] += 1
                    if len(examples['dirtyWithUnchangedLogicalOutputs']) < 12:
                        examples['dirtyWithUnchangedLogicalOutputs'].append(dict(song=current_song,tick=tick['tick'],slot=slot,
                            effect=after['rawEffect'],param=after['rawParam'],reasons=dirty_reasons))
                if dirty != actual:
                    errors['dirty'] += 1
                    if len(examples['dirty']) < 20:
                        examples['dirty'].append(dict(song=current_song,tick=tick['tick'],slot=slot,
                            predicted=dirty,actual=actual,reasons=dirty_reasons))
                notes, retrigger = cache_reset(applies[slot], before, after)
                counts['noteCacheResetIntents'] += notes
                counts['retriggerCacheResetIntents'] += retrigger
                counts['combinedCacheResetIntents'] += notes or retrigger
                expected_cache = 0xffffffff if notes or retrigger else before['cachedPosition']
                counts['cacheResetChecks'] += 1
                if expected_cache != after['cachedPosition']:
                    errors['cacheReset'] += 1
                    if len(examples['cacheReset']) < 20:
                        examples['cacheReset'].append(dict(song=current_song,tick=tick['tick'],slot=slot,
                            predicted=expected_cache,actual=after['cachedPosition'],notes=notes,retrigger=retrigger))
                if after['channelUsed'] and after['rawEffect'] == 22 and phase['tickInRow'] != 0 and after['rawParam'] <= 64:
                    master = after['rawParam'] * 4
                    counts['effectVUpdates'] += 1
                reasons = volume_calls(before, after, applies[slot], phase)
                reasons_count.update(reasons)
                if reasons:
                    retained[slot] = mixed_volume(after['volume'], master)
                    counts['localVolumeUpdateStates'] += 1
                    counts['localVolumeUpdatesWithoutLogicalVolumeChange'] += before['volume'] == after['volume']
                else:
                    counts['retainedVolumeStates'] += 1
                counts['mixedVolumeExitChecks'] += 1
                if retained[slot] != after['mixedVolume']:
                    errors['mixedVolumeExit'] += 1
                    if len(examples['mixedVolumeExit']) < 30:
                        examples['mixedVolumeExit'].append(dict(song=current_song,tick=tick['tick'],slot=slot,
                            predicted=retained[slot],actual=after['mixedVolume'],volume=after['volume'],master=master,
                            reasons=reasons,rawEffect=after['rawEffect'],rawParam=after['rawParam'],phase=phase['tickInRow']))
                if after['lastInstrument']:
                    eager = mixed_volume(after['volume'], master)
                    counts['naiveProductChecks'] += 1
                    if eager != after['mixedVolume']:
                        counts['naiveProductFailures'] += 1
                        examples['naiveProductFailures'].append(dict(song=current_song,tick=tick['tick'],slot=slot,
                            volume=after['volume'],master=master,naive=eager,retained=retained[slot],actual=after['mixedVolume'],
                            updateReasons=reasons,refreshBound=bound,excludedFromGlobalRefresh=slot>=bound))
                if after['period'] == 0:
                    counts['zeroPeriodStates'] += 1
                    counts['zeroPeriodStaleFrequencyStates'] += after['frequencyHz'] != 0
                    if after['frequencyHz'] and len(examples['zeroPeriodStaleFrequency']) < 12:
                        examples['zeroPeriodStaleFrequency'].append(dict(song=current_song,tick=tick['tick'],slot=slot,
                            period=after['period'],frequencyHz=after['frequencyHz'],speed=after['speed']))
                    if after['speed'] != 0:
                        errors['zeroPeriodNonzeroSpeed'] += 1
            if master != phase['masterAfter']:
                errors['masterAfter'] += 1
            previous, previous_phase = tick['postTick'], phase
    assert index + 1 == len(phases) == 48799
    expected_counts = dict(channelStates=780784,dirtyStates=139428,cacheResetChecks=780784,
        mixedVolumeEntryChecks=780784,mixedVolumeExitChecks=780784,
        noteCacheResetIntents=15015,retriggerCacheResetIntents=165,combinedCacheResetIntents=15175,
        naiveProductChecks=385946,naiveProductFailures=38,noteApplyEntryChecks=35840,deferredSDEntries=319)
    for name, expected in expected_counts.items():
        if counts[name] != expected:
            errors['coverage:'+name] += 1
    report = dict(schema=2, complete=True, exact=not errors,
        provenance=dict(sourceSegmentSha256=sha(image),traceSha256=TRACE_SHA,snapshotsSha256=SNAPSHOT_SHA,
            sourceObjectSha256=sha(args.source.read_bytes()),scriptSha256=script_sha,
            contextHelperSha256=sha((HERE/'stmik-source-context.py').read_bytes()),contextCacheSha256=sha(args.context_cache.read_bytes())),
        counts=dict(counts),errors=dict(errors),volumeCallReasons=dict(reasons_count),boundHistory=bound_history,
        sourceSites=source_sites(image),
        examples=dict(examples),scope='Original logical-state transition checks for dirty/cache-reset intent and retained mixedVolume, not complete sequencer simulation or production tracker equality.',
        rejectedHypothesis='Unconditionally recomputing mixedVolume=volume*master>>8 fails38 states. All38 counterexamples remain in examples.naiveProductFailures.',
        limitations=['Logical note-apply events, resulting volume/period/instrument state and external master/divisor values are observed inputs.',
            'External refresh timing is detected from observed master/divisor changes; instruction timestamps are not synthesized.',
            'Volume call predicates cover the released PCM path; FM/MIDI paths are outside this route.'])
    args.output.parent.mkdir(parents=True,exist_ok=True)
    args.output.write_text(json.dumps(report,indent=2)+'\n')
    print(json.dumps(dict(counts=dict(counts),errors=dict(errors))))
    if errors:
        raise SystemExit(1)


if __name__ == '__main__':
    main()
