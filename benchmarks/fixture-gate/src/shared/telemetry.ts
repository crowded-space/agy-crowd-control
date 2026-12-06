import { createHash } from "node:crypto";
import type { Clock } from "./clock.js";
import { SystemClock } from "./clock.js";

export interface HealthEvent {
  seq: number;
  timestampMs: number;
  component: string;
  level: "INFO" | "WARN" | "ERROR";
  message: string;
  digest: string;
}

export class TelemetryRing {
  private readonly items: HealthEvent[] = [];
  private seq = 0;

  constructor(
    private readonly maxSize = 256,
    private readonly clock: Clock = new SystemClock(),
  ) {}

  record(component: string, level: HealthEvent["level"], message: string): HealthEvent {
    const seq = ++this.seq;
    const timestampMs = this.clock.now();
    const digest = createHash("sha256")
      .update(`${seq}|${timestampMs}|${component}|${level}|${message}`)
      .digest("hex")
      .slice(0, 16);
    const evt: HealthEvent = { seq, timestampMs, component, level, message, digest };
    this.items.push(evt);
    if (this.items.length > this.maxSize) this.items.shift();
    return { ...evt };
  }

  list(component?: string): HealthEvent[] {
    return (component ? this.items.filter((e) => e.component === component) : this.items).map(
      (e) => ({ ...e }),
    );
  }
}
