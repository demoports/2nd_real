// Generated from source-validated page latches and BIOS exit events. No pixels.
export const ENDSCRL_NORMAL_486_PROVENANCE = Object.freeze(__PROVENANCE__);
const PACKED = '__PACKED__';
let data;
export function endScrollNormal486StateAt(processLocalMs) {
  if (!data) {
    const bytes=Uint8Array.from(atob(PACKED),c=>c.charCodeAt(0));
    data=new DataView(bytes.buffer);
  }
  const time=Math.max(0,Number(processLocalMs)||0);
  let low=0,high=ENDSCRL_NORMAL_486_PROVENANCE.states;
  while(low+1<high) {
    const mid=(low+high)>>>1;
    if(data.getFloat64(mid*11,true)<=time+1e-7) low=mid;
    else high=mid;
  }
  return {phase:data.getUint8(low*11+10),completedScrolls:data.getUint16(low*11+8,true)};
}
