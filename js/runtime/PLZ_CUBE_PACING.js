// Cube page timing from the released DOS executable.
// No captured pixels or image matching. Normal-route 486 only.
const PLZ_486_CUBE_ZERO_FRAME = 2635;
const PLZ_486_CUBE_LAST_FRAME = 1998;
export function plz486CubeFrameAt(frame) {
  if (frame < 2591) return null;
  return Math.max(0, Math.min(PLZ_486_CUBE_LAST_FRAME, frame - PLZ_486_CUBE_ZERO_FRAME));
}
