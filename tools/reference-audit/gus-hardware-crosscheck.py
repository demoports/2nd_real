#!/usr/bin/env python3
"""Pinned-source GF1 arithmetic probes; no demo PCM or fitted coefficients.

This is a source cross-check, not a physical-card test or complete emulator run.
Downloads are cached outside tracked files and checked against fixed SHA-256s.
"""
import argparse
import hashlib
import json
import math
from pathlib import Path
import re
import urllib.request

ROOT = Path(__file__).resolve().parents[2]
RAW = 'https://raw.githubusercontent.com/'
X = 'joncampbell123/dosbox-x/9a9f97e98453ffc8fa5f270ad6a30b57c6f0a4fc/'
STAGING = 'dosbox-staging/dosbox-staging/f8b5258a3b1448a530751648c9330fdd4cc4a504/'
BOX = '86Box/86Box/aeb310adf072cb5f960673d65d65448582b565c2/'
SDK = 'RobertSundling/Annotated-GUSDK/6628745203a2fdea2500a6d638576ae7e379f5da/'
DOSLIB = 'joncampbell123/doslib/1e0237ea41642b31fb3a04e0b66850d2c450d86c/'
SOURCES = {
 'dosbox-x-gus.cpp': (RAW+X+'src/hardware/gus.cpp', 'afa8d63a8f2a7f6da04dd0937b902086bf944871d701baf9c8982b804199420e'),
 'staging-gus.cpp': (RAW+STAGING+'src/hardware/audio/gus.cpp', '57c8457d4e5486daaeb4f91a242a2eb5409c546072a9968e0b353c1316f4d75a'),
 'staging-gus.h': (RAW+STAGING+'src/hardware/audio/private/gus.h', '98a6fb031cb7b9f1c727fad4f30dd1a52bc7d9477467fbe482b312beadd4c239'),
 'staging-math.h': (RAW+STAGING+'src/utils/math_utils.h', 'b13497dc0053c5ecb475756f1e25425c2bc1005fd199af8c4f977bcc6616cab7'),
 '86box-gus.c': (RAW+BOX+'src/sound/snd_gus.c', '7d7a7524ba3a683b93ea330cdf87ccdf6b645cab5f06535ad794f7844ba3645f'),
 'sdk-1-General.md': (RAW+SDK+'reference/1-General.md', 'bc5a93839408e0f3f0eeab23c60742fe9c12e6b7660fa66de00884387272b917'),
 'sdk-2-Hardware.md': (RAW+SDK+'reference/2-Hardware.md', '0c54e41273a7799e012012d8533934bad4b1624a2501d10c54eada00374a4383'),
 'sdk-3-Programming.md': (RAW+SDK+'reference/3-Programming.md', 'c2b60a98876b4f6f53d6319385657c21101ccb988b8f5cf4313ff2cc8b32089a'),
 'gus-sdk.pdf': ('https://www.infania.net/misc1/GUS/docs/UltraSound%20Lowlevel%20ToolKit%20v2.22%20%2821%20December%201994%29.pdf', '8237954028ec62b51d3d1643aaaa28f4f2824f52939acb29bade7246a3e525de'),
 'interwave-guide.pdf': ('https://github.com/dosbox-staging/dosbox-staging/files/4768207/InterWave.IC.Am78C201.Programmers.Guide.v2.SDK.1996.pdf', '7aa334aac352bf18ee9ef999e17a10d338f3930828ce65ad233050d8fe6a617d'),
 'doslib-test.c': (RAW+DOSLIB+'hw/ultrasnd/test.c', '2bce408f95585b996ff34ee5e136646a4eb90ce6068f375661516c79f2b01be3'),
}
ANCHORS = {
 'dosbox-x-gus.cpp': ['#define RAMP_FRACT', 'pantablePDF[16]', 'void WriteWaveFreq', 'void WriteRampRate', 'INLINE void UpdateVolumes', 'NTS: The GUS is *always*', '0.5 + 1000000.0', 'out/=1.002709201', 'pantablePDF[i] * 2048u'],
 'staging-gus.cpp': ['void Voice::WriteWaveRate', 'ceil_udivide(val, 2u)', 'vol_ctrl.state & wave_ctrl.state', 'void Gus::PopulatePanScalars', 'cos(angle)', 'ifloor(1000000.0', 'void Voice::WriteVolRate', 'CutoffFreqHz = 8000'],
 'staging-gus.h': ['WAVE_WIDTH = 1 << 9'],
 'staging-math.h': ['constexpr T1 ceil_udivide'],
 '86box-gus.c': ['int gusfreqs[]', 'if (!(gus->ctrl[d] & 3)', '(511 - (gus->cur[d] & 511))', 'gus->cur[d] += (tempfreq >> 1)', '(v * gus->pan_l[d]) / 7', 'case 6: /*Ramp frequency*/'],
 'sdk-1-General.md': ['14 active voices will give exactly', 'X = 1.619695497', 'The left shift is needed'],
 'sdk-2-Hardware.md': ['Bit 0: Not used.', 'Bits 8-5 are the fractional', 'Rate Bits | Volume Update Rate'],
 'sdk-3-Programming.md': ['If the volume for a voice is not set to zero', 'The UltraSound uses logarithmic volumes'],
 'doslib-test.c': ["else if (c == 's')", "else if (c == 'e')"],
}
PAN = [0,13,26,41,57,75,94,116,141,169,203,244,297,372,500,4095]


def sha(data):
 return hashlib.sha256(data).hexdigest()


def hardware_gain(volume):
 """AMD equation 7-7, before unspecified product truncation/DAC stage."""
 if volume < 0: return 0.0
 assert volume <= 4095
 return (256 + (volume & 255)) / 2**(24 - (volume >> 8))


def main():
 p = argparse.ArgumentParser(description=__doc__)
 p.add_argument('--root', type=Path, default=ROOT)
 p.add_argument('--cache', type=Path, default=ROOT/'.verification/gus-hardware-sources')
 p.add_argument('--output', type=Path, default=ROOT/'verification/gus-hardware-crosscheck.json')
 p.add_argument('--offline', action='store_true')
 args = p.parse_args()
 args.cache.mkdir(parents=True, exist_ok=True)
 sources, texts = {}, {}
 for name, (url, expected) in SOURCES.items():
  path = args.cache/name
  if not path.exists():
   if args.offline: raise RuntimeError(f'Missing cached source: {name}')
   request = urllib.request.Request(url, headers={'User-Agent':'SecondReality-GF1-audit'})
   path.write_bytes(urllib.request.urlopen(request, timeout=60).read())
  data = path.read_bytes()
  if sha(data) != expected: raise RuntimeError(f'Source hash mismatch: {name}')
  record = dict(url=url, sha256=expected, bytes=len(data))
  if not name.endswith('.pdf'):
   text = data.decode('utf-8'); texts[name] = text; lines = text.splitlines()
   record['anchors'] = []
   for anchor in ANCHORS.get(name, []):
    hits = [i+1 for i,line in enumerate(lines) if anchor in line]
    if not hits: raise RuntimeError(f'Missing source anchor {name}: {anchor}')
    record['anchors'].append(dict(search=anchor, lines=hits))
  sources[name] = record
 x = texts['dosbox-x-gus.cpp']
 x_pan = list(map(int,re.search(r'pantablePDF\[16\]\s*=\s*\{([^}]+)',x)[1].split(',')))
 ramp_fraction = int(re.search(r'#define RAMP_FRACT\s+\(?(\d+)',x)[1])
 pan_multiplier = int(re.search(r'pantablePDF\[i\] \* (\d+)u',x)[1])
 assert ramp_fraction == 10 and pan_multiplier == 2048
 x_volume, level = [0]*4096, 8192.0
 for i in range(4095,-1,-1): x_volume[i] = int(level); level /= 1.002709201
 rates = list(map(int,re.search(r'int gusfreqs\[\]\s*=\s*\{([^}]+)',texts['86box-gus.c'])[1].replace('\n','').split(',')))
 assert rates[2] == 38587
 nominal = 44100*14/16
 x_rate = math.floor(.5 + 1000000/(1.619695497*16))
 staging_rate = math.floor(1000000/(1.619695497*16))
 frequency = [dict(register=r, hardwareIncrement=r>>1, nominalHz=(r>>1)*nominal/512,
  dosboxXHz=(r>>1)*x_rate/512, box86Hz=(r>>1)*rates[2]/512,
  stagingHz=((r+1)//2)*staging_rate/512) for r in [228,229,230,290,415,1024,1025]]
 pans = []
 for volume in [2544,3136,3824,4095]:
  for pan in [0,2,3,5,7,8,10,12,13,15]:
   offsets = [PAN[pan],PAN[15-pan]]
   x_offsets = [x_pan[i]*pan_multiplier>>ramp_fraction for i in [pan,15-pan]]
   gains = [hardware_gain(volume-v) for v in offsets]
   x_gains = [x_volume[max(0,volume-v)]/8192 for v in x_offsets]
   norm = (pan-7)/(7 if pan<7 else 8); angle = (norm+1)*math.pi/4
   pans.append(dict(volume=volume, pan=pan, specifiedOffsets=offsets, dosboxXEffectiveOffsets=x_offsets,
    specifiedAbsoluteGains=gains, specifiedGainsRelativeToUnpanned=[v/hardware_gain(volume) for v in gains],
    dosboxXAbsoluteGains=x_gains, dosboxXGainsRelativeToUnpanned=[v/(x_volume[volume]/8192) for v in x_gains],
    box86RelativePanGains=[(15-pan)/15,pan/15], stagingRelativePanGains=[math.cos(angle),math.sin(angle)]))
 evidence = {name:sha((args.root/name).read_bytes()) for name in [
  'verification/native-stmik-channel-source.json','verification/gus-waveform-observations.json',
  'verification/music-channel-trace-equivalence.json']}
 observed = json.loads((args.root/'verification/gus-waveform-observations.json').read_text())
 extras = observed['hardwareStartsWithoutPortStartEvent']
 assert len(extras)==127 and all(e['cachedPositionBefore']==0xffffffff for e in extras)
 report = dict(schemaVersion=1,
  scope='Pinned source cross-check and arithmetic probes; no physical card measurement or second complete emulator run.',
  sources=sources,
  primaryDocumentLocations={
   'gus-sdk.pdf':['1.2: exact-14-voice 44100 Hz premise and frequency conversion','2.6.2.2: unused frequency bit 0',
    '2.22: ramp update rules','3.7: nonzero-volume accumulator sample enters mixer',
    'PDF page 172, printed 166: patch Balance power statement'],
   'interwave-guide.pdf':['chapter 3 and section 7-5: GUS-compatible PAN mode',
    'PDF page 113, printed 7-15: equations 7-2, 7-3, 7-7','PDF pages 117-118, printed 7-19 to 7-20: table 7-7',
    'section 22-8: frequency bit 0 unavailable in GUS-compatible mode']},
  clock=dict(nominalSixteenVoiceHz=nominal, derivation='44100 * 14 / 16; SDK exact-14-voice premise',
   dosboxXHz=x_rate,box86Hz=rates[2],stagingHz=staging_rate,dosboxXErrorPpm=(x_rate/nominal-1)*1e6,
   note='SDK integer divisor 38587 is software rounding, not a fractional hardware-clock measurement.'),
  frequencyProbes=frequency,panProbes=pans,
  panTableMismatches=[dict(position=i,specified=PAN[i],dosboxX=v) for i,v in enumerate(x_pan) if v!=PAN[i]],
  volumeModel=dict(specified='(256 + (V & 255)) / 2**(24 - (V >> 8)), for 0 <= V <= 4095',
   dosboxX='integer-floor exponential table, step divisor 1.002709201',
   applicability='AMD specifies this for its GUS-compatible path; original GF1 SDK confirms exponent/mantissa fields. Original-chip product rounding remains unmeasured.'),
  ramp=dict(observedRate=9,logicalUnitsPerVoiceService=9,firstObservedRampSamples=27,
   nominalDurationMs=27/nominal*1000,dosboxXDurationMs=27/x_rate*1000,
   note='All observed STMIK rate writes are 9. Slower banks update every 8^R services per SDK; exact rounding is not established by fractional-increment emulator implementations.'),
  stoppedVoice=dict(sdkEvidence='Section 3.7 specifies mixing the accumulator sample unless volume is zero.',
   dosboxX='Renders held sample; source records author-reported real-card DOSLIB experiment.',
   staging='Suppresses voice when volume and wave controls share a disabled bit.',
   box86='Suppresses sample mixing while either wave stop bit is set.',
   confidence='SDK-supported plus published first-hand test method; no physical test in this audit.'),
  interpolationProbe=dict(sampleBytes=[64,64],fraction512ths=256,frequencyRegister=228,
   constantPreservingExpectedSample=64,dosboxXSample16=16384,stagingSample16=16384.0,
   box86SampleBeforeGain=(64*(511-256)+64*256)>>9,
   note='86Box weights sum to 511, then divide by 512 and truncate at 8-bit scale: equal adjacent 64 samples become 63.'),
  releasedPlayerRestarts=dict(count=len(extras),perSong=[sum(e['song']==i for e in extras) for i in range(3)],
   classification='Original STMIK command generation, not autonomous GF1/emulator restarts.',
   cause='First allocation bypasses cached-position store; next tick sees 0xffffffff and reallocates/restarts.',
   bounds='127 is the frozen normal-route observation against the prior IBXM export, not a universal count for all machines/routes.'),
  evidenceSha256=evidence,
  remainingHardwareQuestions=['Original GF1 versus InterWave exact product truncation and interpolation at increments >= 1.',
   'Per-voice service/write-latch phase and exact loop-end comparison.',
   'Zero-volume/hard-pan muting, analog reconstruction, DAC cadence/gain/clipping, output mixer, and DC coupling.'],productionChanges=False)
 args.output.parent.mkdir(parents=True,exist_ok=True)
 args.output.write_text(json.dumps(report,indent=2)+'\n')
 print(json.dumps(dict(output=str(args.output),pinnedSources=len(sources),frequencyProbes=len(frequency),panProbes=len(pans))))


if __name__=='__main__': main()
