import { digestJson } from "./digest.js";
import type { EvidenceIndex, EvidenceStatus } from "./schema.js";

export interface EvidenceInput {
  task: Record<string, unknown>;
  artifacts: Record<string, string | null>;
  context_state: unknown;
  receipts: unknown;
  pins: unknown;
  snapshot: string;
  repository_snapshots?: unknown;
  checks: unknown;
  plugins: unknown;
}

/**
 * Build the single digest shared by check, evaluate, and verify. Keeping the
 * input shape explicit prevents verification from accepting a result produced
 * before a policy, receipt, or code snapshot change.
 */
export function digestEvidenceInput(input: EvidenceInput): string {
  return digestJson(input);
}

export function evidenceStatusForChecks(
  tests: { status: EvidenceStatus }[],
  plugins: { status: EvidenceStatus }[],
): EvidenceStatus {
  if (
    tests.some((test) => test.status === "blocked") ||
    plugins.some((plugin) => plugin.status === "blocked")
  ) {
    return "blocked";
  }
  if (tests.length === 0 && plugins.length === 0) return "pending";
  if (
    tests.some((test) => test.status === "pending") ||
    plugins.some((plugin) => plugin.status === "pending")
  ) {
    return "pending";
  }
  return "passed";
}

export function hasOpenWarnings(evidence: EvidenceIndex): boolean {
  return evidence.warnings.some((warning) => warning.status === "open");
}

