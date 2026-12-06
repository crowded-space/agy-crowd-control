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
    if (!Number.isFinite(initialMs) || initialMs < 0) {
      throw new Error(`Invalid initialMs: ${initialMs}`);
    }
    this.currentMs = Math.floor(initialMs);
  }

  now(): number {
    return this.currentMs;
  }

  advance(deltaMs: number): number {
    if (!Number.isFinite(deltaMs) || deltaMs < 0) {
      throw new Error(`deltaMs must be non-negative finite number, got ${deltaMs}`);
    }
    this.currentMs += Math.floor(deltaMs);
    return this.currentMs;
  }

  set(timestampMs: number): void {
    if (!Number.isFinite(timestampMs) || timestampMs < 0) {
      throw new Error(`Invalid timestampMs: ${timestampMs}`);
    }
    this.currentMs = Math.floor(timestampMs);
  }
}
