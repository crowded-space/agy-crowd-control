import { createHash } from "node:crypto";
import type { Clock } from "../shared/clock.js";
import { SystemClock } from "../shared/clock.js";
import type { AuditRecord } from "../shared/types.js";

const GENESIS_HASH = "0".repeat(64);

export class AuditLog {
  private readonly records: AuditRecord[] = [];
  private readonly clock: Clock;

  constructor(clock: Clock = new SystemClock()) {
    this.clock = clock;
  }

  append(input: {
    tenantId: string;
    actor: string;
    action: string;
    entityId: string;
    payload: unknown;
  }): AuditRecord {
    const seq = this.records.length + 1;
    const timestampMs = this.clock.now();
    const prevHash = this.records.length > 0 ? this.records[this.records.length - 1].hash : GENESIS_HASH;
    const payloadHash = createHash("sha256")
      .update(canonicalJson(input.payload))
      .digest("hex");

    const preimage = `${seq}|${timestampMs}|${input.tenantId}|${input.actor}|${input.action}|${input.entityId}|${payloadHash}|${prevHash}`;
    const hash = createHash("sha256").update(preimage).digest("hex");

    const rec: AuditRecord = {
      seq,
      timestampMs,
      tenantId: input.tenantId,
      actor: input.actor,
      action: input.action,
      entityId: input.entityId,
      payloadHash,
      prevHash,
      hash,
    };
    this.records.push(rec);
    return { ...rec };
  }

  verifyChain(): { valid: boolean; brokenAtSeq?: number } {
    let expectedPrev = GENESIS_HASH;
    for (const rec of this.records) {
      if (rec.prevHash !== expectedPrev) {
        return { valid: false, brokenAtSeq: rec.seq };
      }
      const preimage = `${rec.seq}|${rec.timestampMs}|${rec.tenantId}|${rec.actor}|${rec.action}|${rec.entityId}|${rec.payloadHash}|${rec.prevHash}`;
      const expectedHash = createHash("sha256").update(preimage).digest("hex");
      if (rec.hash !== expectedHash) {
        return { valid: false, brokenAtSeq: rec.seq };
      }
      expectedPrev = rec.hash;
    }
    return { valid: true };
  }

  queryByTenant(tenantId: string): AuditRecord[] {
    return this.records.filter((r) => r.tenantId === tenantId).map((r) => ({ ...r }));
  }

  exportJsonl(): string {
    return this.records.map((r) => JSON.stringify(r)).join("\n");
  }
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalJson(v)).join(",")}]`;
  }
  const rec = value as Record<string, unknown>;
  const keys = Object.keys(rec).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(rec[k])}`).join(",")}}`;
}
