// Numeric helpers shared across parts; source-specific arithmetic stays local.

export function clamp(value, minimum, maximum) {
  return Math.max(minimum, Math.min(maximum, value));
}

// C's integer division truncates toward zero, which Math.floor does not do for
// negative numerators.
export function truncDiv(numerator, denominator) {
  return Math.trunc(numerator / denominator);
}

// Reinterpret the low 16 bits as a signed word, the way every 16-bit register
// in the original wraps.
export function signed16(value) {
  return (value << 16) >> 16;
}
