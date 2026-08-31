// Deterministic DOS pacing models. Calibrated profiles convert integer work
// cycles to retraces without estimating effect cost; ideal pacing suppresses
// overruns for a one-wait/one-retrace reference path.

const IDEAL_PROFILE = Object.freeze({
  id: 'ideal',
  label: 'Ideal no-missed-retrace',
  identity: true,
  calibrated: false,
  cpuHz: null,
  retraceHzNumerator: 70,
  retraceHzDenominator: 1,
  soundtrackTimeNumerator: 1,
  soundtrackTimeDenominator: 1,
});

const CALIBRATED_486DX33_PROFILE = Object.freeze({
  id: '486dx33',
  label: 'Calibrated 486DX-33',
  identity: false,
  calibrated: true,
  cpuHz: 33_000_000,
  retraceHzNumerator: 70,
  retraceHzDenominator: 1,
  soundtrackTimeNumerator: 28_799,
  soundtrackTimeDenominator: 28_600,
  // Median soundtrack-frame timestamps in the anchored 486 capture. STMIK's
  // zpollme is called once per completed copper frame at this rate.
  soundtrackPollHzNumerator: 33_333_333,
  soundtrackPollHzDenominator: 478_933,
});

const REPRESENTATIVE_386DX33_PROFILE = Object.freeze({
  id: '386dx33',
  label: 'Representative DOSBox-X 386DX-33 proxy at 70 Hz',
  identity: false,
  calibrated: true,
  representative: true,
  sourceAuthored: false,
  cpuHz: 33_000_000,
  retraceHzNumerator: 70,
  retraceHzDenominator: 1,
  soundtrackTimeNumerator: 1,
  soundtrackTimeDenominator: 1,
});

export const PACING_PROFILES = Object.freeze({
  ideal: IDEAL_PROFILE,
  '486dx33': CALIBRATED_486DX33_PROFILE,
  '386dx33': REPRESENTATIVE_386DX33_PROFILE,
});

// DOSBox-X cputype=486/fixed-12019, ET4000, and GUS capture proxy for the
// source's intended 486DX/33. Values are observed process-local 70 Hz page
// starts, not physical-hardware measurements or estimated effect costs.
export const U2A_486DX33_VISIBLE_START_TICKS = Object.freeze([
  16, 17, 19, 25, 32, 37, 39, 42, 47, 53, 58, 61, 64, 69, 75, 80, 83, 86,
  91, 97, 102, 105, 108, 113, 119, 124, 127, 130, 135, 141, 146, 149, 152,
  157, 163, 168, 171, 174, 179, 185, 190, 193, 196, 201, 207, 212, 215, 218,
  223, 229, 234, 237, 240, 245, 251, 256, 260, 264, 269, 275, 281, 285, 289,
  294, 300, 305, 309, 313, 318, 324, 329, 333, 337, 342, 348, 353, 357, 361,
  366, 372, 377, 381, 385, 390, 395, 400, 404, 408, 413, 418, 423, 427, 431,
  436, 441, 445, 449, 453, 458, 463, 468, 472, 476, 481, 486, 491, 495,
]);

// Representative DOSBox-X cputype=386/fixed-6075, ET4000, and GUS proxy;
// neither a source-authored detail mode nor a physical 386 measurement.
export const U2A_386DX33_VISIBLE_START_TICKS = Object.freeze([
  16, 17, 20, 26, 33, 38, 41, 44, 49, 55, 60, 64, 68, 73, 78, 83, 87, 91,
  96, 101, 106, 110, 114, 119, 124, 129, 133, 137, 142, 147, 152, 156, 160,
  165, 170, 175, 179, 183, 188, 193, 198, 202, 206, 211, 216, 221, 225, 229,
  234, 239, 244, 248, 252, 257, 264, 271, 278, 284, 290, 295, 300, 305, 311,
  317, 322, 327, 332, 338, 344, 349, 354, 359, 365, 371, 376, 381, 386, 391,
  396, 401, 406, 411, 416, 421, 425, 430, 435, 440, 445, 450, 455, 460, 465,
  470, 475, 480, 485, 490, 495, 497,
]);

const U2A_INHERITED_END_TICK = 16;
const U2A_IDEAL_LAST_SNAPSHOT = 521;
const U2A_IDEAL_CLEANUP_TICK = U2A_INHERITED_END_TICK + U2A_IDEAL_LAST_SNAPSHOT + 1;

// Complete U2A calibration keyed by pacing profile.
const U2A_CALIBRATIONS = Object.freeze({
  '486dx33': Object.freeze({
    visibleStartTicks: U2A_486DX33_VISIBLE_START_TICKS,
    snapshotLead: 7,
    cleanupTick: 497,
  }),
  '386dx33': Object.freeze({
    visibleStartTicks: U2A_386DX33_VISIBLE_START_TICKS,
    snapshotLead: 8,
    cleanupTick: 498,
  }),
});

// START4 capture from the 486 proxy above, mapped to tracker time as
// capture ~= 0.9982739199106059*source - 0.1314049369716815. Each byte pair is
// [active-page-start delta, nearest snapshot delta]. Ticks before 4 retain
// fadeset; event 1 of 1,504 (tick 4/snapshot 0) is the blank hold.
const U2E_486DX33_DELTA_BASE64 = 'BAADAggEEAgBAQIBAgEDAQEBAgECAQMBAQECAQMBAQECAQQBAQEDAQEBAwEBAQMBAQEBAQMBAQEDAQEBAwEBAQQBAQEBAQQBAQEBAQQBAQEBAQQBAQEBAQQBAQEBAQQBAQEDAQEBAwEBAQMBAQEDAQEBAwEBAQEBAwEBAQMBAQEEAQIBAgEBAQIBAgEBAQQBAgECAQIBAgEBAQIBAgECAQIBAQEEAQEBAQEEAQEBAQEEAQEBAQEEAQIBAQECAQEBBAEBAQIBAQEEAQIBAgECAQEBAgECAQEBBAECAQIBAQECAQIBAQEEAQIBAQEBAQQBAgEBAQEBBAECAQEBAQEEAQEBAwEBAQEBAwEBAQQBAQECAQEBAgECAQQBAQECAQEBAgECAQIBAgECAQIBAgEDAQEBAgECAQIBAgECAQQBAQECAQEBAwEBAQMBAQEDAQEBBAECAQEBAQEEAQIBAQECAQIBAgEBAQQBAgECAQIBAgECAQIBAgECAQIBAgECAQIBAgECAQIBAgECAQIBAgEDAQMCAQECAQIBAgECAQIBAgECAQIBAgECAQIBAgECAQIBAgECAQIBAgECAQIBAgEBAQQBAgECAQEBAQEEAQIBAQEBAQQBAQEBAQMBAQEDAQIBAwECAQMBAwIDAQMCAwEEAgMCAwEDAgMBAwIBAQIBAwECAQIBAgECAQMBAwIBAQMBAgEDAQMCAQEDAQIBAwEDAgIBAgEDAQMCAgECAQMBAwICAQMBAwIDAQMCAwEEAgMCBAEEAgMCBAIEAgQCBQIFAgUDBAIFAgUDBAIFAgUDAwIFAgQCBQIFAwMCBAIEAgQCAwIFAQUDAwIFAgQCBAIFAgUDBAIFAgUDBAIFAgUDBAIFAgUDBQIGAwUDBQIFAwUCBQMFAgUDAwIEAgQCBQIEAgQCBQIFAwMCBQIEAgUCBQMDAgUCBAIEAgQCBAIEAgQCBQIFAwMCBQIEAgQCBAIEAgQCAwIEAgMCBAEEAgMCAgEDAgMBBAIDAgMBAwIDAQMCAwEDAgMBAwICAQMBAwIDAQMCAgEDAQMCAgECAQMBAwIBAQIBAgECAQIBAgECAQIBAgECAQIBAQEEAQIBAgEBAQEBBAECAQEBAQEDAQEBAwEBAQQBAQEDAQEBAQEEAQEBAQEEAQEBAQEEAQEBAQEEAQIBAQEBAQQBAQEBAQQBAQECAQEBBAEBAQIBAQEEAQEBAQEEAQIBAgEBAQIBAgECAQIBAgECAQIBAgECAQMBAgECAQIBAwEDAgEBAwECAQIBAwEDAgEBAgEDAQIBAwEDAgEBAwECAQMBAwIBAQMBAgECAQIBAgECAQIBAgECAQIBAQEBAQQBAQEBAQQBAQEBAQQBAQEBAQQBAQEBAQQBAgEBAQEBBAEBAQEBBAEBAQMBAQEDAQEBAgEBAQQBAgEBAQIBAQEEAQIBAQECAQEBBAEBAQIBAQEEAQEBAgEBAQQBAQEBAQQBAQEBAQQBAgEBAQEBBAEBAQMBAQEBAQQBAQEBAQQBAQEBAQQBAQEBAQQBAQEBAQQBAQEBAQMBAQEEAQEBAgEBAQIBAwEBAQIBAgEDAQEBAgECAQIBAgEDAQIBAgECAQIBAgECAQIBAgECAQIBAgECAQIBAgECAQIBAgECAQIBAgECAQIBAgECAQIBAgECAQIBAQECAQMBAQECAQIBBAEBAQIBAQECAQIBAgEEAQEBAgEBAQIBBAEBAQEBBAECAQIBAwEDAgIBAwEDAgMBAwIDAQMCAwEDAgIBAwEDAgMBAwICAQMBAwICAQMBAwICAQMBAwICAQIBAwEDAgIBAwEDAgEBAwECAQMBAwIBAQMBAgECAQMBAwIBAQMBAgECAQIBAwEDAgEBAgEDAQIBAgECAQIBAgECAQIBAgECAQIBAgECAQIBAgECAQIBAQECAQIBAgECAQIBAgECAQIBAgECAQIBAQEEAQIBAgECAQMBAwIBAQIBAgECAQIBAgECAQIBAgEDAQIBAgECAQIBAgECAQIBAgECAQIBAgECAQIBAgECAQIBAgECAQIBAgECAQIBAwECAQIBAgEBAQIBAgECAQIBAgECAQIBAgECAQIBAgECAQIBAgEBAQQBAgECAQIBAgECAQIBAgECAQEBAgECAQIBAgECAQIBAgECAQIBAgECAQIBAgECAQIBAgECAQIBAgECAQIBAgECAQIBAgECAQIBAgECAQIBAgEBAQQBAgECAQIBAgEBAQIBAgECAQEBBAECAQIBAQECAQEBBAECAQIBAQECAQIBAQEEAQIBAgEBAQIBAgEBAQQBAgEBAQIBAgECAQEBBAECAQIBAgEBAQIBAgEBAQQBAgECAQEBAgEBAQQBAgECAQEBAgECAQIBAgECAQEBBAECAQIBAgECAQIBAQECAQIBAgECAQIBAgECAQIBAgECAQIBAgECAQIBAwECAQIBAgECAQMBAwIBAQIBAgECAQIBAwECAQIBAgEDAQMCAQECAQIBAQEEAQIBAgECAQIBAgEDAQMCAgEDAQMCAgECAQMBAwIBAQIBAgEDAQIBAgECAQEBAgECAQIBAgECAQEBBAECAQIBAgECAQIBAwEDAgEBAgEBAQQBAgECAQIBAgECAQEBAgECAQEBBAECAQEBAQEEAQEBAQEEAQEBAQEEAQEBAwEBAQIBAQEDAQEBAgEDAQEBAgEEAQEBAgEBAQIBBAEBAQIBAQECAQQBAQEDAQEBAgEBAQMBAQECAQQBAQECAQEBAgECAQIBBAEBAQIBAQECAQIBBAEBAQIBAQECAQIBBAEBAQIBAQECAQMBAQECAQIBBAEBAQIBAQECAQMBAQECAQIBBAEBAQIBAQECAQMBAQECAQMBAQEDAQIBAQEEAQIBAgECAQIBAgEDAQMCAgEDAQMCAwEEAgMCAwEEAgMCAwEDAgMBAwIDAQMCAwEDAgIBAwEDAgEBAgECAQIBAgECAQIBAgEBAQQBAQEBAQQBAQEDAQEBAgEBAQMBAQEDAQEBAwEBAQMBAQEEAQEBAQEEAQEBAQEEAQIBAQECAQEBBAECAQEBAgEBAQQBAgECAQEBAgECAQIBAQEEAQIBAgECAQEBAgECAQIBAgEBAQQBAgECAQIBAgEBAQIBAgECAQIBAgECAQIBAgECAQIBAgEDAQIBAgECAQIBAgEDAQMCAQECAQIBAgEDAQIBAgECAQIBAgECAQIBAgECAQIBAQECAQIBAgECAQIBAQEEAQIBAgEBAQIBAgECAQEBBAECAQIBAQECAQIBAQEEAQIBAgEBAQIBAQEEAQIBAQEBAQQBAgEBAQEBBAEBAQEBBAEBAQEBBAEBAQEBBAEBAQEBBAEBAQEBBAEBAQEBBAEBAQEBBAEBAQEBBAECAQEBAgEBAQQBAgEBAQEBBAEBAQEBBAEBAQIBAQEDAQEBAgEEAQEBAwECAQEBAgEBAQIBAwEBAQMBAQEEAQEBAQEDAQEBAwEBAQIBBAEBAQIBAQECAQIBBQEDAgMBAwICAQMBAwIDAQMCAgEDAQMCAwEDAgMBAwIDAQQCAwIDAQQCAwIEAQQCAwIEAgMCBAEEAgQCBAIFAgUDAwIFAgQCBQIFAwMCBQIEAgQCBQIFAwMCBAIEAgQCBAIDAgMBAwIDAQMCAwEDAgIBAwEDAgIBAgECAQMBAwICAQIBAgEDAQMCAQEDAQIBAwEDAgEBAwECAQMBAwICAQIBAwEDAgIBAgEDAQMCAgECAQMBAwICAQIBAwEDAgMBAwIDAQMCAwEDAgMBAwIDAQMCAwEDAgIBAwEDAgMBAwICAQMBAwIDAQMCAwEDAgMBAwICAQMBAwIDAQMCAgEDAQMCAwEDAgMBAwICAQMBAwICAQMBAwIDAQMCAgEDAQMCAwEDAgIBAwEDAgIBAwEDAgIBAwEDAgMBAwICAQMBAwICAQMBAwICAQMBAwIDAQMCAgEDAQMCAwEDAgIBAwEDAgIBAwEDAgMBAwIDAQMCAwEDAgMBAwICAQIBAgECAQMBAwI=';
// Tracker-time schedule from the representative 386 proxy above.
const U2E_386DX33_DELTA_BASE64 = 'AwADAggEEQgCAQIBAgECAQMBAwIBAQIBAwECAQIBAwEDAgIBAgEDAQMCAgEDAQMCAgEDAQMCAgEDAQMCAwEDAgMBAwIDAQMCAgEDAQMCAgEDAQMCAgECAQMBAwICAQMBAwICAQQBBAIDAgIBBAIDAgQBBAIDAgMCAwEDAgMBAwIDAQMCAwEDAgMBAwIDAQMCAwEEAgMCAwEEAgMCAwEEAgMCAwEDAgMBAwIDAQMCAwEDAgMBAwICAQMBAwICAQMBAwIBAQIBAgEDAQIBAgECAQIBAgECAQIBAgECAQIBAgECAQIBAgECAQIBAgECAQIBAwEDAgIBAgEDAQMCAwEDAgMBAwIDAQMCBAEEAgMCBAIEAgMCBAEEAgQCBAIEAgQCBAIEAgQCBAIDAgQCBAIEAgQCAwIEAQQCAwIDAgQBBAIDAgIBAwICAQMBAwIDAQMCAwEFAgUCBgMGAwYDBgMFAwMCBQIEAgQCBAIGAgUDBAIFAgUDBAIFAgUDBAIFAgUDBgIGAwcDBwQHAwkECQQJBQgECQQJBQgECAQHBAcDCAQHBAgECQQIBAkECQUIBAkECgUJBQoECgUJBQkFBwQHAwgECAQJBAkFBwQIBAgEBwQHAwkECAQIBAgEBwQGAwcEBgMGAwYDBgMFAwYDBgMFAwYCBgMFAwQCBQMEAgQCBAIEAgQCAwIDAgQBBAIDAgIBAwIDAQMCAgEDAQMCAgEDAQMCAwEDAgMBAwICAQMBAwIDAQMCAwEDAgMBAwIDAQMCAwEDAgMBAwIEAQQCAwIEAgQCBAIEAgQCBAIFAgQCBQIFAwMCBQIEAgUCBQMEAgQCBAIEAgQCAwIDAgMBAwICAQMBAwICAQMBAwIDAQMCAgEDAQMCAgEDAQMCAgEDAQMCAwEDAgMBAwIDAQMCAwEDAgMBAwICAQMBAwIDAQMCAgEDAQMCAwEDAgIBAwEDAgIBAwEDAgIBAwEDAgMBAwICAQMBAwICAQIBAwEDAgEBAwECAQIBAgECAQIBAgECAQIBAgECAQIBAgEBAQMBAQEDAQEBAwEBAQEBAwEBAQQBAQEDAQEBAQEDAQEBBAEBAQEBBAEBAQEBBAEBAQMBAQECAQIBAgECAQIBAwECAQIBAgECAQIBAgECAQIBAwEDAgEBAgECAQMBAwEEAgQCBQIFAgUDBgIGAwUDBQMFAgUDBQIFAwUCBQMEAgUCBQMFAgUDBAIEAgQCBQIFAwMCBQIEAgQCBAIEAgQCBAIEAgMCBAIDAgQBBAIEAgMCBAIDAgQBBAIDAgQCBAIEAgQCBAIEAgMCBAEEAgQCBAIEAgQCAwIEAgQCAwIEAQQCBAIDAgQCAwIEAQQCAwIEAgMCBAEEAgQCAwIDAgQBBAIDAgQCAwIEAQQCAwIEAgMCBAEEAgQCBAIDAgQCAwIEAQQCBAIDAgMCBAEEAgMCAwIDAQQCAwIDAQMCBAEEAgMCAgEEAgMCAwEDAgQBBAIDAgMBBAIDAgMBBAIDAgIBBAIDAgMBAwIEAQQCAwIDAQQCAwIEAgMCAwEEAgMCBAEEAgQCAwIEAgQCBAIFAgQCBAIEAgQCBAIEAgUCBQMDAgMBBAIDAgQCBQIFAgUDBAIEAgUCBQMDAgMCBAEEAgMCAwIEAQQCBAIDAgQCBAIDAgQBBAIDAgMBBAIDAgIBAwIDAQMCAgEDAQMCAgEDAQMCAgECAQIBAwEDAgEBAwECAQIBAwEDAgEBAwECAQMBAwIBAQMBAgEDAQMCAgECAQIBAgECAQMBAwIBAQIBAgEDAQIBAgECAQIBAwEDAgEBAgEDAQIBAgECAQMBAwIBAQMBAgECAQIBAwEDAgEBAwECAQIBAgEDAQMCAQEDAQIBAwEDAgMBBAIEAgQCBQIFAgYDBgMGAwYDBgMGAwUDBQIFAwQCBQIFAwIBBAIDAgIBAwIDAQMCAgECAQIBAwEDAgIBAwEDAgIBAwEDAgMBAwIDAQMCAwEDAgMBBAIDAgMBBAIDAgMBBAIDAgQBBAIDAgMCAwEEAgQCAwIEAQQCAwIEAgQCBAIEAgQCBQIEAgQCBAIEAgQCBAIDAgQCAwIEAQQCAwIDAgMBBAIDAgMBBAIDAgQBBAIDAgMBBAIDAgIBAwIDAQMCAwEDAgMBAwIDAQMCAgEDAQMCAwEDAgIBAwEDAgMBAwIDAQMCAwEDAgMBBAIDAgIBAwEDAgQBBAICAQMCAgECAQIBBAEFAwEBAQECAQQBAwICAQMBAwICAQMBAwIBAQMBAgECAQIBAgEGAQYDBgMGAwUDBAIGAwYDBgMGAwYDBwMHAwcEBwMHBAgDCAQIBAkECQUHBAgECAQHBAcDBwQGAwYDBQMEAgUDBAIEAgUCBQMDAgUCBAIFAgUDBAIFAgUDBAIFAgUDBAIFAgUDBAIGAgYDBgMFAwUDBgIGAwUDBQMFAgYDBQMFAgYDBQMFAgYDBQMFAgYDBQMFAgUDBgIGAwUDBAIFAwUCBgMFAwUCBQMFAgUDBQIGAwUDBQIFAwUCBgMFAwUCBgMFAwYCBgMGAwQCBAIEAgQB';
export const U2E_486DX33_PAGE_COUNT = 1504;
export const U2E_386DX33_PAGE_COUNT = 954;
const U2E_IDEAL_LAST_SNAPSHOT = 1801;
const U2E_IDEAL_FADE_START_TICK = U2E_IDEAL_LAST_SNAPSHOT * 2 + 1;
const U2E_IDEAL_FADE_COMPLETE_TICK = U2E_IDEAL_FADE_START_TICK + 16;

const PROFILE_ALIASES = new Map([
  ['ideal', IDEAL_PROFILE],
  ['default', IDEAL_PROFILE],
  ['486dx33', CALIBRATED_486DX33_PROFILE],
  ['calibrated486dx33', CALIBRATED_486DX33_PROFILE],
  ['386dx33', REPRESENTATIVE_386DX33_PROFILE],
  ['representative386dx33', REPRESENTATIVE_386DX33_PROFILE],
]);

function safeInteger(value, label, minimum = 0) {
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw new RangeError(`${label} must be a safe integer >= ${minimum}`);
  }
  return value;
}

function safeSum(left, right, label) {
  const result = left + right;
  if (!Number.isSafeInteger(result)) {
    throw new RangeError(`${label} exceeds the safe integer range`);
  }
  return result;
}

function retraceFloor(workCycles, profile) {
  const numerator = BigInt(workCycles) * BigInt(profile.retraceHzNumerator);
  const denominator = BigInt(profile.cpuHz) * BigInt(profile.retraceHzDenominator);
  return numerator / denominator;
}

function safeNumber(value, label) {
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError(`${label} exceeds the safe integer range`);
  }
  return Number(value);
}

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function decodeBase64(base64) {
  const bytes = [];
  let bits = 0;
  let accumulator = 0;
  for (const character of base64) {
    if (character === '=') break;
    const value = BASE64_ALPHABET.indexOf(character);
    if (value < 0) throw new Error('invalid U2E pacing calibration base64');
    accumulator = (accumulator << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((accumulator >>> bits) & 0xff);
      accumulator &= (1 << bits) - 1;
    }
  }
  return bytes;
}

function decodeU2ETrace(base64, pageCount, endpoints, label) {
  const bytes = decodeBase64(base64);
  if (bytes.length !== pageCount * 2) {
    throw new Error(`invalid ${label} U2E pacing calibration length`);
  }
  const startTicks = [];
  const snapshots = [];
  let startTick = 0;
  let snapshot = 0;
  for (let offset = 0; offset < bytes.length; offset += 2) {
    startTick += bytes[offset];
    snapshot += bytes[offset + 1];
    startTicks.push(startTick);
    snapshots.push(snapshot);
  }
  if (startTicks[0] !== endpoints.firstPageTick
      || snapshots[0] !== endpoints.firstSnapshot
      || startTicks.at(-1) !== endpoints.lastPageTick
      || snapshots.at(-1) !== endpoints.lastSnapshot) {
    throw new Error(`invalid ${label} U2E pacing calibration endpoints`);
  }
  return Object.freeze({
    startTicks: Object.freeze(startTicks),
    snapshots: Object.freeze(snapshots),
  });
}

function u2eCalibration(label, base64, pageCount, endpoints) {
  return Object.freeze({
    ...endpoints,
    trace: decodeU2ETrace(base64, pageCount, endpoints, label),
  });
}

// U2E traces and observed endpoints; endpoint validation detects corrupt data
// during module initialization.
const U2E_CALIBRATIONS = Object.freeze({
  '486dx33': u2eCalibration(
    '486DX-33', U2E_486DX33_DELTA_BASE64, U2E_486DX33_PAGE_COUNT, {
      firstPageTick: 4,
      firstSnapshot: 0,
      lastPageTick: 3547,
      lastSnapshot: 1771,
      fadeStartTick: 3605,
      fadeCompleteTick: 3620,
    },
  ),
  '386dx33': u2eCalibration(
    '386DX-33', U2E_386DX33_DELTA_BASE64, U2E_386DX33_PAGE_COUNT, {
      firstPageTick: 3,
      firstSnapshot: 0,
      lastPageTick: 3553,
      lastSnapshot: 1771,
      fadeStartTick: 3608,
      fadeCompleteTick: 3623,
    },
  ),
});

/** Resolve a built-in pacing profile by name or return an already-resolved one. */
export function getPacingProfile(profile = 'ideal') {
  if (profile === IDEAL_PROFILE || profile === CALIBRATED_486DX33_PROFILE
      || profile === REPRESENTATIVE_386DX33_PROFILE) {
    return profile;
  }
  if (typeof profile !== 'string') {
    throw new TypeError('pacing profile must be a profile name');
  }
  const key = profile.toLowerCase().replace(/[^a-z0-9]/g, '');
  const resolved = PROFILE_ALIASES.get(key);
  if (!resolved) throw new RangeError(`unknown pacing profile: ${profile}`);
  return resolved;
}

function u2aAnimationState(profileId, snapshot, visibleStartTick) {
  return Object.freeze({
    profileId,
    phase: 'animation',
    snapshot,
    visibleStartTick,
  });
}

/** Resolve U2A's visible page; calibrated traces hold pages until their next start. */
export function u2aPacingAt(tick, profile = 'ideal') {
  safeInteger(tick, 'tick');
  const resolved = getPacingProfile(profile);
  if (tick < U2A_INHERITED_END_TICK) {
    return Object.freeze({
      profileId: resolved.id,
      phase: 'inherited',
      snapshot: null,
      visibleStartTick: null,
    });
  }

  if (resolved.identity) {
    if (tick >= U2A_IDEAL_CLEANUP_TICK) {
      return Object.freeze({
        profileId: resolved.id,
        phase: 'cleanup',
        snapshot: null,
        visibleStartTick: U2A_IDEAL_CLEANUP_TICK,
      });
    }
    return u2aAnimationState(
      resolved.id,
      tick - U2A_INHERITED_END_TICK,
      tick,
    );
  }

  const { visibleStartTicks, snapshotLead, cleanupTick } = U2A_CALIBRATIONS[resolved.id];

  if (tick >= cleanupTick) {
    return Object.freeze({
      profileId: resolved.id,
      phase: 'cleanup',
      snapshot: null,
      visibleStartTick: cleanupTick,
    });
  }

  let low = 0;
  let high = visibleStartTicks.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (visibleStartTicks[middle] <= tick) low = middle + 1;
    else high = middle;
  }
  const visibleStartTick = visibleStartTicks[low - 1];
  return u2aAnimationState(
    resolved.id,
    visibleStartTick + snapshotLead,
    visibleStartTick,
  );
}

function u2eState(profileId, phase, snapshot, visibleStartTick, fadeStep) {
  return Object.freeze({ profileId, phase, snapshot, visibleStartTick, fadeStep });
}

/** Resolve U2E animation and fade after the music gate; jelly lead-in is excluded. */
export function u2ePacingAt(activeTick, profile = 'ideal') {
  safeInteger(activeTick, 'activeTick');
  const resolved = getPacingProfile(profile);

  if (resolved.identity) {
    const snapshot = Math.min(
      Math.floor((activeTick + 1) / 2),
      U2E_IDEAL_LAST_SNAPSHOT,
    );
    const visibleStartTick = snapshot === 0 ? 0 : snapshot * 2 - 1;
    if (activeTick < U2E_IDEAL_FADE_START_TICK) {
      return u2eState(resolved.id, 'animation', snapshot, visibleStartTick, 0);
    }
    const fadeStep = Math.min(16, activeTick - U2E_IDEAL_FADE_START_TICK + 1);
    const phase = activeTick < U2E_IDEAL_FADE_COMPLETE_TICK ? 'fade' : 'complete';
    return u2eState(resolved.id, phase, snapshot, visibleStartTick, fadeStep);
  }

  const {
    trace, firstPageTick, lastPageTick, lastSnapshot, fadeStartTick, fadeCompleteTick,
  } = U2E_CALIBRATIONS[resolved.id];

  if (activeTick < firstPageTick) {
    return u2eState(resolved.id, 'pre-page', 0, null, 0);
  }
  let low = 0;
  let high = trace.startTicks.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (trace.startTicks[middle] <= activeTick) low = middle + 1;
    else high = middle;
  }
  const index = low - 1;
  const snapshot = trace.snapshots[index];
  const visibleStartTick = trace.startTicks[index];
  if (activeTick < fadeStartTick) {
    return u2eState(resolved.id, 'animation', snapshot, visibleStartTick, 0);
  }
  // U2E.C computes a palette step, waits, then uploads it: steps 1..15 are the
  // non-white pages; step 16 is the full-white page and loader handoff tick.
  const fadeStep = Math.min(16, activeTick - fadeStartTick + 1);
  const phase = activeTick < fadeCompleteTick ? 'fade' : 'complete';
  return u2eState(
    resolved.id,
    phase,
    lastSnapshot,
    lastPageTick,
    fadeStep,
  );
}

/** Active tick at which U2E presents its completed fade for loader handoff. */
export function u2eEndActiveTick(profile = 'ideal') {
  const resolved = getPacingProfile(profile);
  if (resolved.identity) return U2E_IDEAL_FADE_COMPLETE_TICK - 1;
  return U2E_CALIBRATIONS[resolved.id].fadeCompleteTick;
}

// Reference model for DOS waitb semantics, ignored/skip-aware loops, and the
// asynchronous copper counter. Renderers encode source-specific waits locally;
// these exports define the shared semantics.

/**
 * Count retraces in (startCycles, endCycles]. Absolute positions preserve
 * additivity across direct and sequential evaluation.
 */
export function elapsedRetraces(startCycles, endCycles, profile = 'ideal') {
  safeInteger(startCycles, 'startCycles');
  safeInteger(endCycles, 'endCycles');
  if (endCycles < startCycles) {
    throw new RangeError('endCycles must be >= startCycles');
  }
  const resolved = getPacingProfile(profile);
  if (resolved.identity) return 0;
  const elapsed = retraceFloor(endCycles, resolved) - retraceFloor(startCycles, resolved);
  return safeNumber(elapsed, 'elapsed retraces');
}

/**
 * Return DIS-style wait ticks: retraces in (start, start + work] plus the
 * wait's mandatory next retrace.
 */
export function waitbTicks(workCycles, profile = 'ideal', startCycles = 0) {
  safeInteger(workCycles, 'workCycles');
  safeInteger(startCycles, 'startCycles');
  const endCycles = safeSum(startCycles, workCycles, 'work cycle position');
  const resolved = getPacingProfile(profile);
  if (resolved.identity) return 1;
  return safeSum(
    elapsedRetraces(startCycles, endCycles, resolved),
    1,
    'waitb retraces',
  );
}

/** Advance a loop that calls waitb but intentionally ignores its return value. */
export function advanceIgnoredWaitb(iteration, elapsedTicks) {
  safeInteger(iteration, 'iteration');
  safeInteger(elapsedTicks, 'elapsedTicks', 1);
  return safeSum(iteration, 1, 'iteration');
}

/** Advance a skip-aware loop, optionally capping the number of simulated ticks. */
export function advanceSkipAware(iteration, elapsedTicks, cap = Number.MAX_SAFE_INTEGER) {
  safeInteger(iteration, 'iteration');
  safeInteger(elapsedTicks, 'elapsedTicks', 1);
  safeInteger(cap, 'cap');
  return safeSum(iteration, Math.min(elapsedTicks, cap), 'iteration');
}

const EMPTY_ASYNC_COUNTER = Object.freeze({ pendingRetraces: 0 });

/** Create an immutable asynchronous retrace counter. */
export function createAsyncTickCounter(pendingRetraces = 0) {
  safeInteger(pendingRetraces, 'pendingRetraces');
  if (pendingRetraces === 0) return EMPTY_ASYNC_COUNTER;
  return Object.freeze({ pendingRetraces });
}

/** Return a new counter with additional asynchronous retraces accumulated. */
export function advanceAsyncTickCounter(counter, elapsedTicks = 1) {
  if (!counter || typeof counter !== 'object') {
    throw new TypeError('counter must be an asynchronous tick counter');
  }
  safeInteger(counter.pendingRetraces, 'counter.pendingRetraces');
  safeInteger(elapsedTicks, 'elapsedTicks');
  return createAsyncTickCounter(safeSum(
    counter.pendingRetraces,
    elapsedTicks,
    'pending retraces',
  ));
}

/** Read an immutable asynchronous counter and return its reset successor. */
export function resetAsyncTickCounter(counter) {
  if (!counter || typeof counter !== 'object') {
    throw new TypeError('counter must be an asynchronous tick counter');
  }
  safeInteger(counter.pendingRetraces, 'counter.pendingRetraces');
  return Object.freeze({
    elapsedRetraces: counter.pendingRetraces,
    counter: EMPTY_ASYNC_COUNTER,
  });
}

/** Model waitb's final asynchronous tick followed by its counter reset. */
export function waitbAsyncTickCounter(counter) {
  return resetAsyncTickCounter(advanceAsyncTickCounter(counter, 1));
}
