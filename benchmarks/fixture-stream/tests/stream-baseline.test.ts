import { describe, expect, test } from "bun:test";
import { fingerprintPayload, matchGlob } from "../src/shared/helpers.js";

describe("Corvus Stream Baseline", () => {
  test("matchGlob handles wildcards and exact paths", () => {
    expect(matchGlob("*", "anything")).toBe(true);
    expect(matchGlob("ledger:*", "ledger:write")).toBe(true);
    expect(matchGlob("tenant/*/docs/*", "tenant/t1/docs/a.pdf")).toBe(true);
    expect(matchGlob("ledger:read", "ledger:write")).toBe(false);
  });

  test("fingerprintPayload produces stable 16-char hex digest", () => {
    const a = fingerprintPayload({ x: 1 });
    const b = fingerprintPayload({ x: 1 });
    expect(a).toBe(b);
    expect(/^[0-9a-f]{16}$/.test(a)).toBe(true);
  });
});
