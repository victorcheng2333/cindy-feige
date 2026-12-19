export const STREAM_REVEAL = {
  minLagMs: 75,
  maxLagMs: 600,
  lagPerArrivalGap: 1.25,
  comfortCharsPerSecond: 600,
  arrivalRateHeadroom: 1.25,
  arrivalGapSmoothing: 0.3,
  rateSmoothingMs: 80,
  minCharsPerSecond: 40,
  maxStepMs: 100,
  boundaryLookahead: 24,
  costFactor: 4,
  minPublishMs: 8,
  maxPublishMs: 400,
  typingPublishMs: 50,
  costSmoothing: 0.3,
  frameBudgetMs: 20,
  busyFactor: 4,
} as const;

const WIDE_CHAR = /[\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFFEF]/;
const BREAK_AFTER = /[\s.,;:!?)\]}>，。；：！？、）】」』》…—-]/;

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isCutPoint(text: string, index: number): boolean {
  if (index <= 0 || index >= text.length) return true;
  const before = text[index - 1];
  const after = text[index];
  return (
    /\s/.test(after) ||
    BREAK_AFTER.test(before) ||
    WIDE_CHAR.test(before) ||
    WIDE_CHAR.test(after)
  );
}

function lineStartOf(text: string, index: number): number {
  return text.lastIndexOf('\n', Math.max(0, index - 1)) + 1;
}

export function alignRevealBoundary(text: string, index: number): number {
  if (index >= text.length) return text.length;
  if (index <= 0) return 0;
  const lineStart = lineStartOf(text, index);
  if (/^ {0,3}\|/.test(text.slice(lineStart, lineStart + 5))) {
    const lineEnd = text.indexOf('\n', index);
    return lineEnd === -1 ? text.length : lineEnd + 1;
  }
  const limit = Math.min(text.length, index + STREAM_REVEAL.boundaryLookahead);
  for (let cursor = index; cursor <= limit; cursor++) {
    if (isCutPoint(text, cursor)) {
      return isHighSurrogate(text.charCodeAt(cursor - 1)) ? cursor + 1 : cursor;
    }
  }
  return isHighSurrogate(text.charCodeAt(index - 1)) ? index + 1 : index;
}

export class StreamingRevealBuffer {
  private source = '';
  private shown = 0;
  private rate = 0;
  private carry = 0;
  private lastTickAt: number | null = null;
  private lastArrivalAt: number | null = null;
  private arrivalGapMs: number = STREAM_REVEAL.minLagMs / STREAM_REVEAL.lagPerArrivalGap;
  private arrivalCharsPerSecond = 0;

  constructor(initial = '') {
    this.source = initial;
    this.shown = initial.length;
  }

  get text(): string {
    return this.shown >= this.source.length ? this.source : this.source.slice(0, this.shown);
  }

  get pending(): boolean {
    return this.shown < this.source.length;
  }

  get backlog(): number {
    return this.source.length - this.shown;
  }

  update(source: string, now: number): void {
    if (source === this.source) return;
    const appended = source.length > this.source.length && source.startsWith(this.source);
    if (!appended) {
      this.source = source;
      this.flush();
      return;
    }
    if (this.lastArrivalAt !== null) {
      const gap = Math.max(0, now - this.lastArrivalAt);
      this.arrivalGapMs += (gap - this.arrivalGapMs) * STREAM_REVEAL.arrivalGapSmoothing;
      const instant = ((source.length - this.source.length) * 1000) / Math.max(gap, 16);
      this.arrivalCharsPerSecond =
        this.arrivalCharsPerSecond === 0
          ? instant
          : this.arrivalCharsPerSecond +
            (instant - this.arrivalCharsPerSecond) * STREAM_REVEAL.arrivalGapSmoothing;
    }
    this.lastArrivalAt = now;
    if (!this.pending) this.lastTickAt = now;
    this.source = source;
  }

  flush(): void {
    this.shown = this.source.length;
    this.rate = 0;
    this.carry = 0;
    this.lastTickAt = null;
  }

  restartClock(now: number): void {
    if (this.pending) this.lastTickAt = now;
  }

  get targetLagMs(): number {
    const byArrival = this.arrivalGapMs * STREAM_REVEAL.lagPerArrivalGap;
    const spreadRate = Math.max(
      STREAM_REVEAL.comfortCharsPerSecond,
      this.arrivalCharsPerSecond * STREAM_REVEAL.arrivalRateHeadroom,
    );
    const byBacklog = (this.backlog * 1000) / spreadRate;
    return Math.min(
      STREAM_REVEAL.maxLagMs,
      Math.max(STREAM_REVEAL.minLagMs, byArrival, byBacklog),
    );
  }

  tick(now: number, maxLagMs?: number): boolean {
    if (!this.pending) {
      this.lastTickAt = now;
      return false;
    }
    const previousTick = this.lastTickAt ?? now - 16;
    const dt = Math.min(STREAM_REVEAL.maxStepMs, Math.max(0, now - previousTick));
    this.lastTickAt = now;
    if (dt === 0) return false;
    const backlog = this.backlog;
    const targetRate = Math.max(
      STREAM_REVEAL.minCharsPerSecond,
      (backlog * 1000) /
        (maxLagMs === undefined ? this.targetLagMs : Math.max(16, Math.min(maxLagMs, this.targetLagMs))),
    );
    this.rate =
      this.rate === 0
        ? targetRate
        : this.rate + (targetRate - this.rate) * Math.min(1, dt / STREAM_REVEAL.rateSmoothingMs);
    const advance = (this.rate * dt) / 1000 + this.carry;
    const whole = Math.floor(advance);
    if (whole < 1) {
      this.carry = advance;
      return false;
    }
    const target = Math.min(this.source.length, this.shown + whole);
    const aligned = alignRevealBoundary(this.source, target);
    this.carry = aligned > target ? 0 : advance - whole;
    if (aligned <= this.shown) return false;
    this.shown = aligned;
    if (!this.pending) {
      this.rate = 0;
      this.carry = 0;
    }
    return true;
  }
}

export function streamingRevealPublishInterval(
  renderCostMs: number,
  typing: boolean,
  frameDelayMs = 0,
): number {
  const busy = Math.max(0, frameDelayMs - STREAM_REVEAL.frameBudgetMs) * STREAM_REVEAL.busyFactor;
  const byCost = Math.min(
    STREAM_REVEAL.maxPublishMs,
    Math.max(STREAM_REVEAL.minPublishMs, renderCostMs * STREAM_REVEAL.costFactor, busy),
  );
  return typing ? Math.max(byCost, STREAM_REVEAL.typingPublishMs) : byCost;
}
