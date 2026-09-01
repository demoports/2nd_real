const DEFAULT_INTERVAL_MS = 1000 / 60;
const MIN_INTERVAL_MS = 1;
const MAX_INTERVAL_MS = 100;
const SAMPLE_LIMIT = 11;
const CHANGE_THRESHOLD = 0.25;
const CHANGE_MATCH_THRESHOLD = 0.125;
const DEFAULT_RENDER_RATE = 60;
const SLOT_EPSILON = 1e-7;

function median(values) {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.floor(sorted.length / 2)];
}

export class AnimationFramePresentationClock {
  constructor(fallbackInterval = DEFAULT_INTERVAL_MS) {
    const interval = Number(fallbackInterval);
    if (!Number.isFinite(interval) || interval < MIN_INTERVAL_MS
        || interval > MAX_INTERVAL_MS) {
      throw new RangeError('fallback presentation interval is out of range');
    }
    this.fallbackInterval = interval;
    this.previousFrameTime = null;
    this.intervals = [];
    this.pendingInterval = null;
  }

  get interval() {
    return this.intervals.length ? median(this.intervals) : this.fallbackInterval;
  }

  recordInterval(elapsed) {
    const interval = this.interval;
    const changed = this.intervals.length > 0
      && Math.abs(elapsed - interval) / interval > CHANGE_THRESHOLD;
    if (changed) {
      const pending = this.pendingInterval;
      const matched = pending !== null
        && Math.abs(elapsed - pending) / Math.max(elapsed, pending) <= CHANGE_MATCH_THRESHOLD;
      if (matched) {
        this.intervals = [pending, elapsed];
        this.pendingInterval = null;
      } else {
        this.pendingInterval = elapsed;
      }
      return;
    }

    this.pendingInterval = null;
    this.intervals.push(elapsed);
    if (this.intervals.length > SAMPLE_LIMIT) this.intervals.shift();
  }

  observe(frameTime, callbackTime = frameTime) {
    const timestamp = Number(frameTime);
    if (!Number.isFinite(timestamp)) return null;
    if (this.previousFrameTime !== null) {
      const elapsed = timestamp - this.previousFrameTime;
      if (elapsed >= MIN_INTERVAL_MS && elapsed <= MAX_INTERVAL_MS) {
        this.recordInterval(elapsed);
      }
    }
    this.previousFrameTime = timestamp;
    const interval = this.interval;
    const observed = Number(callbackTime);
    const elapsedAtCallback = Number.isFinite(observed) ? observed - timestamp : 0;
    const intervalsAhead = Math.max(1, Math.floor(elapsedAtCallback / interval) + 1);
    return timestamp + intervalsAhead * interval;
  }
}

export class AnimationFrameRenderGate {
  constructor(frameRate = DEFAULT_RENDER_RATE) {
    const rate = Number(frameRate);
    if (!Number.isFinite(rate) || rate <= 0 || rate > 1000) {
      throw new RangeError('presentation frame rate is out of range');
    }
    this.frameRate = rate;
    this.lastSlot = null;
  }

  reset() {
    this.lastSlot = null;
  }

  shouldRender(presentationTime) {
    const timestamp = Number(presentationTime);
    if (!Number.isFinite(timestamp)) return false;
    const slot = Math.floor(timestamp * this.frameRate / 1000 + SLOT_EPSILON);
    if (this.lastSlot !== null && slot <= this.lastSlot) return false;
    this.lastSlot = slot;
    return true;
  }
}
