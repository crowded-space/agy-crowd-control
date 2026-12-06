import { StreamError } from "../shared/errors.js";
import type { AccessRequest, PolicyDecision, PolicyRule } from "../shared/types.js";

/**
 * Deny-Overrides RBAC + ABAC Policy Evaluator with Decision Trace.
 * See `docs/SPEC.md` Section 3.3.
 */
export class PolicyEvaluator {
  addRule(_rule: PolicyRule): void {
    throw new StreamError("NOT_IMPLEMENTED", "PolicyEvaluator.addRule not implemented");
  }

  removeRule(_ruleId: string): boolean {
    throw new StreamError("NOT_IMPLEMENTED", "PolicyEvaluator.removeRule not implemented");
  }

  listRules(): PolicyRule[] {
    throw new StreamError("NOT_IMPLEMENTED", "PolicyEvaluator.listRules not implemented");
  }

  evaluate(_request: AccessRequest): PolicyDecision {
    throw new StreamError("NOT_IMPLEMENTED", "PolicyEvaluator.evaluate not implemented");
  }
}
