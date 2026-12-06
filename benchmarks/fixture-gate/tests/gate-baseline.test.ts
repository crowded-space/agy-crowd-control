import { describe, expect, test } from "bun:test";
import { ManualClock } from "../src/shared/clock.js";
import { CircuitOpenError, GateError } from "../src/shared/errors.js";
import { TelemetryRing } from "../src/shared/telemetry.js";

describe("Corvus Gate Baseline", () => {
  test("telemetry ring enforces capacity bound and component filter", () => {
    const clock = new ManualClock(1_700_000_000_000);
    const ring = new TelemetryRing(3, clock);
    ring.record("cb", "INFO", "init");
    clock.advance(10);
    ring.record("tb", "WARN", "low tokens");
    clock.advance(10);
    ring.record("dag", "INFO", "ready");
    clock.advance(10);
    ring.record("cb", "ERROR", "tripped");

    expect(ring.list()).toHaveLength(3);
    expect(ring.list("cb")).toHaveLength(1);
    expect(ring.list("cb")[0].message).toBe("tripped");
  });

  test("error hierarchy exposes structured retryable and retryAfterMs fields", () => {
    const err = new CircuitOpenError("open", 5_000, { serviceKey: "pay" });
    expect(err instanceof GateError).toBe(true);
    expect(err.code).toBe("CIRCUIT_OPEN");
    expect(err.retryable).toBe(true);
    expect(err.retryAfterMs).toBe(5_000);
  });
});
