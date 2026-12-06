import type { Clock } from "../shared/clock.js";
import { SystemClock } from "../shared/clock.js";
import { CorvusError } from "../shared/errors.js";
import type { LedgerStore } from "../ledger/store.js";
import type {
  ExternalStatementRow,
  ReconciliationOptions,
  ReconciliationSummary,
} from "../shared/types.js";

/**
 * Idempotent double-entry ledger reconciliation engine.
 * See `docs/SPEC.md` Section 3.2 for full behavioral requirements.
 */
export class LedgerReconciler {
  protected readonly store: LedgerStore;
  protected readonly clock: Clock;

  constructor(store: LedgerStore, clock: Clock = new SystemClock()) {
    this.store = store;
    this.clock = clock;
  }

  /**
   * Reconciles a tenant's ledger transactions against external settlement rows.
   * Idempotent per `(tenantId, options.batchId)`.
   */
  reconcile(
    _tenantId: string,
    _externalRows: ExternalStatementRow[],
    _options: ReconciliationOptions,
  ): ReconciliationSummary {
    throw new CorvusError("NOT_IMPLEMENTED", "LedgerReconciler.reconcile is not implemented");
  }

  /**
   * Returns a previously computed reconciliation summary for `(tenantId, batchId)`, if cached.
   */
  getBatch(_tenantId: string, _batchId: string): ReconciliationSummary | undefined {
    throw new CorvusError("NOT_IMPLEMENTED", "LedgerReconciler.getBatch is not implemented");
  }
}
