#!/usr/bin/env python3
"""Bind the released U2A renderer and capture watches to decompressed MZ bytes."""
import argparse
import hashlib
import json
from pathlib import Path
import struct

parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('--released',type=Path,required=True)
parser.add_argument('--source',type=Path,required=True)
args=parser.parse_args()
bindings=[];images=[];normalized=[];relocation_maps=[]
expected_hashes={'release':'222718cc2a93daf2d4951ac26a7ce243bc62b6e2b9de8a2eb0148c3da5b1bd2a',
 'source':'b4061e20cc7f352427beb5ebd87879ae5a58824cdf526e2cbccdb92adfb7c085'}
for label,path,start,end in [('release',args.released,0x2070,0xc230),('source',args.source,0x20b0,0xc270)]:
 raw=path.read_bytes();header=struct.unpack('<14H',raw[:28]);assert header[0]==0x5a4d
 assert hashlib.sha256(raw).hexdigest()==expected_hashes[label],'Unexpected decompressed executable'
 image=bytearray(raw[header[4]*16:]);images.append(bytes(image));relocations=[]
 for index in range(header[3]):
  offset,segment=struct.unpack_from('<HH',raw,header[12]+index*4);address=segment*16+offset
  assert address+2<=len(image);image[address:address+2]=b'\0\0'
  if start<=address<end:relocations.append(address-start)
 normalized.append(bytes(image[start:end]));relocation_maps.append(relocations)
 bindings.append(dict(build=label,unpackedSha256=hashlib.sha256(raw).hexdigest(),headerBytes=header[4]*16,
  rangeStart=start,rangeEnd=end,normalizedRelocationWords=len(relocations),
  normalizedRendererSha256=hashlib.sha256(image[start:end]).hexdigest(),bytes=end-start))
assert normalized[0]==normalized[1] and relocation_maps[0]==relocation_maps[1]
assert len(normalized[0])==41408 and len(relocation_maps[0])==41
release=images[0]
checks=[(0xa9a,'b80300509a131b0702','Source music gate enters vid_init(3).'),
 (0xacb,'8b46f28b56f452509a601b0702','Release calls vid_setpal; source build instead calls outp in a C loop.'),
 (0xec9,'26c747020100','Source queue store marks the selected slot ready.'),
 (0x314,'9ae71c0702','Copper requests the selected CRTC page.'),
 (0x1356,'33c033d25250b8020050','Cleanup removes the copper callback before clearing four pages.')]
instructions=[]
for offset,expected,meaning in checks:
 actual=release[offset:offset+len(expected)//2];assert actual.hex()==expected
 instructions.append(dict(mainOffset=f'{offset:04X}',bytes=expected,meaning=meaning))
report=dict(releasePackedSha256='ae2e8051f71743776bc749cc6232781c4141529a510f1e4d73afb0987de49a1f',
 scope='Released low-level renderer equals source after MZ segment-relocation normalization. Main C palette path differs and is traced from the release.',
 unpacking='PKLITE and EXEPACK; inputs are fully decompressed MZ files.',
 rendererBinding=bindings,runtimeSegments=dict(main='292C',mainData='4FA3',renderer='2B33'),
 instructions=instructions,sourceCounter='DS:0096 is the animation snapshot; ready slots are four words-pairs in far data.',
 cleanup=dict(sourceBackgroundRows=96000,planeFirstNewRows=[6,32,56,80],capture='second_002.avi',captureFrame=1472,
  method='Both row-entry and following-row events bracket each complete write block on the same side of the actual VGA sample. No row is ambiguous.'),
 limits=['This normalized equality covers the 41408-byte assembler renderer, not the differing entire executable.',
  'Normal-route timing is independently verified against every captured process frame; partial and looping routes retain legacy timing.'])
Path('verification/u2a-source.json').write_text(json.dumps(report,indent=2)+'\n')
print(json.dumps(dict(rendererBytes=len(normalized[0]),normalizedSha256=bindings[0]['normalizedRendererSha256'],instructions=len(checks))))
