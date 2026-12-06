import { describe, expect, test } from "bun:test";
import { ManualClock } from "../src/shared/clock.js";
import { formatMoneyMinor, resolveRateLimitPolicy } from "../src/shared/config.js";
import { LedgerInvariantError } from "../src/shared/errors.js";
import { AuditLog } from "../src/ledger/audit-log.js";
import { LedgerStore } from "../src/ledger/store.js";

describe("Corvus Ledger Baseline", () => {
  test("posts balanced double-entry transactions and enforces idempotency", () => {
    const clock = new ManualClock(1_700_000_000_000);
    const store = new LedgerStore(clock);

    store.createAccount({
      accountId: "cash-usd",
      tenantId: "t1",
      name: "Operating Cash",
      type: "ASSET",
      currency: "USD",
    });
    store.createAccount({
      accountId: "rev-usd",
      tenantId: "t1",
      name: "Subscription Revenue",
      type: "REVENUE",
      currency: "USD",
    });

    const tx1 = store.postTransaction({
      txId: "tx-1",
      tenantId: "t1",
      idempotencyKey: "idem-1",
      currency: "USD",
      reference: "INV-100",
      lines: [
        { accountId: "cash-usd", direction: "DEBIT", amountMinor: 25_00 },
        { accountId: "rev-usd", direction: "CREDIT", amountMinor: 25_00 },
      ],
    });

    expect(tx1.status).toBe("POSTED");
    expect(store.getBalanceMinor("cash-usd")).toBe(25_00);
    expect(store.getBalanceMinor("rev-usd")).toBe(25_00);

    // Exact idempotent replay returns original tx without double-posting
    const replay = store.postTransaction({
      txId: "tx-1-dup",
      tenantId: "t1",
      idempotencyKey: "idem-1",
      currency: "USD",
      reference: "INV-100",
      lines: [
        { accountId: "cash-usd", direction: "DEBIT", amountMinor: 25_00 },
        { accountId: "rev-usd", direction: "CREDIT", amountMinor: 25_00 },
      ],
    });
    expect(replay.txId).toBe("tx-1");
    expect(store.getBalanceMinor("cash-usd")).toBe(25_00);
  });

  test("rejects unbalanced transactions with LEDGER_UNBALANCED", () => {
    const store = new LedgerStore(new ManualClock());
    store.createAccount({ accountId: "a", tenantId: "t1", name: "A", type: "ASSET", currency: "USD" });
    store.createAccount({ accountId: "b", tenantId: "t1", name: "B", type: "REVENUE", currency: "USD" });

    expect(() =>
      store.postTransaction({
        txId: "bad-1",
        tenantId: "t1",
        idempotencyKey: "bad-1",
        currency: "USD",
        lines: [
          { accountId: "a", direction: "DEBIT", amountMinor: 500 },
          { accountId: "b", direction: "CREDIT", amountMinor: 499 },
        ],
      }),
    ).toThrow(LedgerInvariantError);
  });

  test("audit log hash chain verifies cleanly", () => {
    const clock = new ManualClock(1_700_000_000_000);
    const log = new AuditLog(clock);
    log.append({ tenantId: "t1", actor: "sys", action: "CREATE", entityId: "tx-1", payload: { b: 2, a: 1 } });
    clock.advance(1_000);
    log.append({ tenantId: "t1", actor: "sys", action: "SETTLE", entityId: "tx-1", payload: { ok: true } });

    expect(log.verifyChain()).toEqual({ valid: true });
    expect(log.queryByTenant("t1")).toHaveLength(2);
  });

  test("formats minor units across 0, 2, and 3 decimal currencies and resolves tier rate limits", () => {
    expect(formatMoneyMinor(12345, "USD")).toBe("$123.45");
    expect(formatMoneyMinor(500, "JPY")).toBe("¥500");
    expect(formatMoneyMinor(1005, "KWD")).toBe("KD1.005");
    expect(resolveRateLimitPolicy("pro").limit).toBe(300);
  });
});
