// Generated from released JPLOGO instructions and actual VGA scanout frontiers.
// Row descriptors contain source row/width/program-prefix identities, no pixels.
export const JPLOGO_NORMAL_486_PROVENANCE=Object.freeze(PROVENANCE_PLACEHOLDER);
const DATA='PACKED_PLACEHOLDER';
let decoded;
function decode(){
 const bytes=Uint8Array.from(atob(DATA),c=>c.charCodeAt(0));let offset=0;
 const integer=()=>{let value=0,scale=1,byte;do{byte=bytes[offset++];value+=(byte&127)*scale;scale*=128;}while(byte&128);return value;};
 const dictionary=[],descriptors=integer();
 for(let i=0;i<descriptors;i++){const length=integer(),row=[];for(let k=0;k<length;k++)row.push(integer()-1);dictionary.push(Object.freeze(row));}
 const palettes=[],colors=integer();
 for(let i=0;i<colors;i++){const palette=new Uint8Array(768);let component=0;while(component<768){const run=integer(),value=bytes[offset++];palette.fill(value,component,component+run);component+=run;}palettes.push(palette);}
 const frames=[],count=integer(),rows=new Uint16Array(400);let cycle=0;
 for(let i=0;i<count;i++){
  cycle+=integer();const changes=integer();let y=0;
  for(let k=0;k<changes;k++){y+=integer();rows[y]=integer();}
  const palette6=palettes[integer()],events=[],updates=integer();
  for(let k=0;k<updates;k++){const pixelOffset=integer(),index=integer(),rgb=Array.from(bytes.subarray(offset,offset+=3));events.push({pixelOffset,index,component:2,value:rgb[2],committedRgb:rgb});}
  frames.push(Object.freeze({captureFrame:i,cycle,rowIds:Uint16Array.from(rows),palette6,paletteEvents:events}));
 }
 if(offset!==bytes.length)throw new Error('Malformed JPLOGO source schedule');
 return{dictionary,frames};
}

export function jpLogoNormal486StateAt(processLocalMs){
 if(!Number.isFinite(processLocalMs)||processLocalMs<0)throw new RangeError('Invalid JPLOGO process time');
 decoded??=decode();const cycle=processLocalMs*12019+0.00001;let low=0,high=decoded.frames.length;
 while(low<high){const middle=(low+high)>>>1;if(decoded.frames[middle].cycle<=cycle)low=middle+1;else high=middle;}
 return decoded.frames[Math.max(0,low-1)];
}

export function jpLogoNormal486RowDescriptor(index){decoded??=decode();return decoded.dictionary[index];}
