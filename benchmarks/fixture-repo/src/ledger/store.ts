import { createHash } from "node:crypto";
import type { Clock } from "../shared/clock.js";
import { SystemClock } from "../shared/clock.js";
import { LedgerInvariantError, ValidationError } from "../shared/errors.js";
import type {
  AccountType,
  CurrencyCode,
  LedgerAccount,
  LedgerLine,
  LedgerTransaction,
} from "../shared/types.js";

export class LedgerStore {
  private readonly accounts = new Map<string, LedgerAccount>();
  private readonly balances = new Map<string, number>();
  private readonly transactions = new Map<string, LedgerTransaction>();
  private readonly idempotencyIndex = new Map<string, string>();
  private readonly clock: Clock;

  constructor(clock: Clock = new SystemClock()) {
    this.clock = clock;
  }

  createAccount(input: {
    accountId: string;
    tenantId: string;
    name: string;
    type: AccountType;
    currency: CurrencyCode;
    allowNegative?: boolean;
  }): LedgerAccount {
    if (!input.accountId.trim() || !input.tenantId.trim()) {
      throw new ValidationError("accountId and tenantId are required");
    }
    if (this.accounts.has(input.accountId)) {
      throw new ValidationError(`Account already exists: ${input.accountId}`);
    }
    const account: LedgerAccount = {
      accountId: input.accountId,
      tenantId: input.tenantId,
      name: input.name,
      type: input.type,
      currency: input.currency,
      allowNegative: input.allowNegative ?? false,
      createdAtMs: this.clock.now(),
    };
    this.accounts.set(account.accountId, account);
    this.balances.set(account.accountId, 0);
    return { ...account };
  }

  getAccount(accountId: string): LedgerAccount | undefined {
    const acc = this.accounts.get(accountId);
    return acc ? { ...acc } : undefined;
  }

  getBalanceMinor(accountId: string): number {
    if (!this.accounts.has(accountId)) {
      throw new LedgerInvariantError("LEDGER_ACCOUNT_NOT_FOUND", `Unknown account: ${accountId}`);
    }
    return this.balances.get(accountId) ?? 0;
  }

  postTransaction(input: {
    txId: string;
    tenantId: string;
    idempotencyKey: string;
    currency: CurrencyCode;
    status?: "POSTED" | "PENDING" | "REVERSED";
    reference?: string;
    lines: LedgerLine[];
    metadata?: Record<string, string>;
  }): LedgerTransaction {
    const idemKey = `${input.tenantId}:${input.idempotencyKey}`;
    const existingTxId = this.idempotencyIndex.get(idemKey);
    if (existingTxId) {
      const existing = this.transactions.get(existingTxId)!;
      if (this.fingerprintLines(existing.lines) === this.fingerprintLines(input.lines)) {
        return structuredClone(existing);
      }
      throw new LedgerInvariantError(
        "LEDGER_DUPLICATE_IDEMPOTENCY",
        `Idempotency key conflict for ${input.idempotencyKey}`,
        { existingTxId, requestedTxId: input.txId },
      );
    }

    if (input.lines.length < 2) {
      throw new ValidationError("Double-entry transaction requires at least 2 lines");
    }

    let debitSum = 0;
    let creditSum = 0;
    const tentativeDeltas = new Map<string, number>();

    for (const line of input.lines) {
      if (!Number.isInteger(line.amountMinor) || line.amountMinor <= 0) {
        throw new ValidationError("Every ledger line amountMinor must be a positive integer", { line });
      }
      const acc = this.accounts.get(line.accountId);
      if (!acc) {
        throw new LedgerInvariantError("LEDGER_ACCOUNT_NOT_FOUND", `Unknown account: ${line.accountId}`);
      }
      if (acc.tenantId !== input.tenantId) {
        throw new ValidationError(`Account ${line.accountId} does not belong to tenant ${input.tenantId}`);
      }
      if (acc.currency !== input.currency) {
        throw new LedgerInvariantError(
          "LEDGER_CURRENCY_MISMATCH",
          `Account ${line.accountId} currency ${acc.currency} != tx currency ${input.currency}`,
        );
      }

      if (line.direction === "DEBIT") {
        debitSum += line.amountMinor;
      } else {
        creditSum += line.amountMinor;
      }

      const delta = this.signedDelta(acc.type, line.direction, line.amountMinor);
      tentativeDeltas.set(line.accountId, (tentativeDeltas.get(line.accountId) ?? 0) + delta);
    }

    if (debitSum !== creditSum) {
      throw new LedgerInvariantError(
        "LEDGER_UNBALANCED",
        `Unbalanced transaction: debits=${debitSum} credits=${creditSum}`,
        { debitSum, creditSum },
      );
    }

    const status = input.status ?? "POSTED";
    if (status === "POSTED") {
      for (const [accountId, delta] of tentativeDeltas.entries()) {
        const acc = this.accounts.get(accountId)!;
        const nextBal = (this.balances.get(accountId) ?? 0) + delta;
        if (!acc.allowNegative && nextBal < 0) {
          throw new LedgerInvariantError(
            "LEDGER_NEGATIVE_BALANCE",
            `Account ${accountId} cannot go negative (${nextBal})`,
            { accountId, nextBal },
          );
        }
      }
      for (const [accountId, delta] of tentativeDeltas.entries()) {
        this.balances.set(accountId, (this.balances.get(accountId) ?? 0) + delta);
      }
    }

    const tx: LedgerTransaction = {
      txId: input.txId,
      tenantId: input.tenantId,
      idempotencyKey: input.idempotencyKey,
      currency: input.currency,
      postedAtMs: this.clock.now(),
      status,
      reference: input.reference,
      lines: input.lines.map((l) => ({ ...l })),
      metadata: input.metadata ? { ...input.metadata } : undefined,
    };

    this.transactions.set(tx.txId, tx);
    this.idempotencyIndex.set(idemKey, tx.txId);
    return structuredClone(tx);
  }

  listTransactions(tenantId: string): LedgerTransaction[] {
    return Array.from(this.transactions.values())
      .filter((t) => t.tenantId === tenantId)
      .map((t) => structuredClone(t));
  }

  computeTenantChecksum(tenantId: string): string {
    const txs = this.listTransactions(tenantId).sort((a, b) => a.txId.localeCompare(b.txId));
    return createHash("sha256").update(JSON.stringify(txs)).digest("hex");
  }

  private signedDelta(type: AccountType, dir: "DEBIT" | "CREDIT", amount: number): number {
    const debitPositive = type === "ASSET" || type === "EXPENSE";
    if (debitPositive) return dir === "DEBIT" ? amount : -amount;
    return dir === "CREDIT" ? amount : -amount;
  }

  private fingerprintLines(lines: LedgerLine[]): string {
    return lines
      .map((l) => `${l.accountId}:${l.direction}:${l.amountMinor}`)
      .sort()
      .join("|");
  }
}
