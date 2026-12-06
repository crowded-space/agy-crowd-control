export interface Clock {
  now(): number;
}

export class SystemClock implements Clock {
  now(): number {
    return Date.now();
  }
}

export class ManualClock implements Clock {
  private currentMs: number;
  constructor(initialMs = 1_700_000_000_000) {
    this.currentMs = Math.floor(initialMs);
  }
  now(): number {
    return this.currentMs;
  }
  advance(deltaMs: number): number {
    if (!Number.isFinite(deltaMs) || deltaMs < 0) throw new Error(`Invalid deltaMs: ${deltaMs}`);
    this.currentMs += Math.floor(deltaMs);
    return this.currentMs;
  }
  set(ts: number): void {
    this.currentMs = Math.floor(ts);
  }
}
