import { digestJson } from "./digest.js";
import {
  type EvaluationRecord,
  type EvaluationSummary,
  type EvidencePlugin,
  type EvidenceStatus,
  type EvidenceTest,
} from "./schema.js";
import {
  validatePolicyBundleForUse,
  type PolicyBundle,
  type PolicyRule,
} from "./policy.js";

export interface EvaluationInput {
  policy: PolicyBundle;
  check_status: EvidenceStatus;
  tests: EvidenceTest[];
  plugins: EvidencePlugin[];
  diff_digest: string | null;
  check_input_digest: string | null;
  evidence_digest?: string;
  ai_results?: Record<string, EvaluationResultInput>;
  builtin_results?: Record<string, EvaluationResultInput>;
  trusted_plugin_ids?: string[];
  trusted_plugin_digests?: Record<string, string>;
  strict_sensitive_history?: boolean;
  now?: Date;
}

export type SensitiveFindingClassification = "historical" | "new" | "unknown";

export interface SensitiveFinding {
  id: string;
  path: string;
  current_line: number;
  baseline_line: number | null;
  classification: SensitiveFindingClassification;
  exposure_expanded: boolean;
}

export interface EvaluationResultInput {
  status: "passed" | "failed" | "unknown" | "skipped";
  findings?: string[];
  reason?: string | null;
  sensitive_findings?: SensitiveFinding[];
  sensitive_reviews?: {
    finding_id: string;
    exposure_expanded: boolean;
    reason: string;
  }[];
}

export interface EvaluationDiagnostic {
  code:
    | "missing_input"
    | "missing_rule"
    | "missing_reason"
    | "violation"
    | "invalid_binding"
    | "stale_check";
  rule_id?: string;
  message: string;
  blocking: boolean;
}

/**
 * 按统一的规则契约聚合 check 证据和已提供的验证器结果，并为缺少结果的规则保留 unknown。
 *
 * 编排器只消费调用方传入的结果，不执行命令或直接调用模型，也不改变现有
 * evidence.tests 和 evidence.plugins。不同验证方式最终都复用同一条记录格式与门禁摘要。
 */
export function evaluatePolicy(input: EvaluationInput): EvaluationSummary {
  const policy = validatePolicyBundleForUse(input.policy, input.now);
  const evidenceDigest =
    input.evidence_digest ??
    digestJson({ tests: input.tests, plugins: input.plugins });
  const recordedAt = new Date().toISOString();
  const records = policy.rules.map((rule) =>
    evaluateRule(rule, policy, input, evidenceDigest, recordedAt),
  );
  const diagnostics: EvaluationDiagnostic[] = [];
  for (const record of records) {
    if (record.status === "failed") {
      diagnostics.push({
        code: "violation",
        rule_id: record.rule_id,
        message: record.reason ?? `Policy rule '${record.rule_id}' failed`,
        blocking: record.enforcement === "required",
      });
    } else if (record.status === "unknown") {
      diagnostics.push({
        code: "missing_input",
        rule_id: record.rule_id,
        message: record.reason ?? `Policy rule '${record.rule_id}' has no result`,
        blocking: record.enforcement === "required" && record.on_unknown === "block",
      });
    }
  }
  const blockingRules = records
    .filter((record) => isBlocking(record, policy))
    .map((record) => record.rule_id);
  const warningRules = records
    .filter((record) => isWarning(record, policy))
    .map((record) => record.rule_id);
  return {
    status: blockingRules.length > 0 ? "blocked" : "passed",
    input_digest: digestJson({
      policy_digest: policy.digest,
      diff_digest: input.diff_digest,
      check_input_digest: input.check_input_digest,
      evidence_digest: evidenceDigest,
      records: records.map((record) => ({
        rule_id: record.rule_id,
        status: record.status,
        verifier: record.verifier,
        on_unknown: record.on_unknown,
        rule_digest: record.rule_digest,
        findings: record.findings,
        reason: record.reason,
      })),
    }),
    records,
    blocking_rules: blockingRules,
    warning_rules: warningRules,
    diagnostics,
    recorded_at: recordedAt,
  };
}

/**
 * 将统一评估结果映射为交付摘要状态。该函数不负责写入 evidence，也不执行检查。
 */
export function evaluationStatusForChecks(
  records: EvaluationRecord[],
): "pending" | "passed" | "blocked" {
  if (records.some((record) => record.status === "unknown")) return "pending";
  if (records.some((record) => record.status === "failed")) return "blocked";
  return "passed";
}

function evaluateRule(
  rule: PolicyRule,
  policy: PolicyBundle,
  input: EvaluationInput,
  evidenceDigest: string,
  recordedAt: string,
): EvaluationRecord {
  const verifier = resolveVerifier(rule);
  const onUnknown = rule.on_unknown ?? "block";
  const exception = policy.exceptions.find((item) => item.rule_id === rule.id);
  let status: EvaluationRecord["status"];
  let findings: string[] = [];
  let reason: string | null = null;

  if (exception) {
    status = "skipped";
    reason = `exception by ${exception.owner} until ${exception.expires_at}`;
  } else if (verifier === "check") {
    status = statusFromChecks(input);
    if (status === "failed") findings = failedCheckFindings(input);
    if (status === "unknown") reason = "bscf check evidence is incomplete";
  } else if (verifier === "ai") {
    const result = input.ai_results?.[rule.id];
    ({ status, findings, reason } = readExternalResult(
      result,
      "AI semantic evaluator",
    ));
  } else if (verifier === "builtin") {
    const scan = readExternalResult(
      input.builtin_results?.[rule.id],
      "built-in scanner",
    );
    ({ status, findings, reason } = scan);

    // 内置扫描只覆盖部分模式。语义复核可补充动态数据流证据，任一失败都要保留。
    const mandatory = rule.id === "backend-logging-secrets" && rule.enforcement === "required";
    const review = readExternalResult(input.ai_results?.[rule.id], "AI semantic evaluator");
    if (mandatory || (input.ai_results?.[rule.id] && review.status !== "skipped")) {
      const scannerFindings = input.builtin_results?.[rule.id]?.sensitive_findings ?? [];
      const reviews = input.ai_results?.[rule.id]?.sensitive_reviews ?? [];
      const reviewIds = new Set(reviews.map((item) => item.finding_id));
      const historicalReviewPassed =
        scannerFindings.length > 0 &&
        scannerFindings.every(
          (finding) =>
            finding.classification === "historical" &&
            !finding.exposure_expanded &&
            !input.strict_sensitive_history &&
            reviews.some(
              (item) =>
                item.finding_id === finding.id &&
                !item.exposure_expanded &&
                item.reason.trim().length > 0,
            ),
        ) &&
        reviews.length === reviewIds.size &&
        reviews.every(
          (item) =>
            item.reason.trim().length > 0 &&
            scannerFindings.some((finding) => finding.id === item.finding_id),
        );
      if (status === "failed" && historicalReviewPassed && review.status === "passed") {
        status = "passed";
        reason = "all sensitive findings are unchanged historical assignments with per-finding review";
      } else if (review.status === "failed" || status === "failed") {
        status = "failed";
      } else if (
        review.status === "unknown" ||
        (mandatory && (status !== "passed" || review.status !== "passed"))
      ) {
        status = "unknown";
      }
      findings = [...new Set([...findings, ...(review.findings ?? [])])];
      reason = [
        "builtin=" + scan.status,
        scan.reason,
        "AI=" + review.status,
        review.reason,
      ]
        .filter(Boolean)
        .join(" | ");
    }
  } else if (verifier === "plugin") {
    const pluginId = rule.plugin_id;
    const plugin =
      pluginId && input.trusted_plugin_ids?.includes(pluginId)
        ? input.plugins.find((candidate) => candidate.id === pluginId)
        : undefined;
    if (!plugin) {
      status = "unknown";
      reason = pluginId
        ? `trusted plugin '${pluginId}' evidence is unavailable`
        : "plugin rule has no plugin_id";
    } else if (
      pluginId &&
      input.trusted_plugin_digests?.[pluginId] &&
      plugin.digest !== input.trusted_plugin_digests[pluginId]
    ) {
      status = "failed";
      findings = [`trusted plugin '${pluginId}' digest does not match registry`];
      reason = "trusted plugin identity changed";
    } else {
      status =
        plugin.status === "passed"
          ? "passed"
          : plugin.status === "blocked"
            ? "failed"
            : "unknown";
      findings = plugin.findings;
      reason = status === "unknown" ? "trusted plugin evidence is incomplete" : null;
    }
  } else {
    status = "unknown";
    reason = `verifier '${verifier}' is not enabled in this evaluation phase`;
    if (onUnknown === "skip") {
      status = "skipped";
      reason = `verifier '${verifier}' is deferred by policy`;
    }
  }

  return {
    rule_id: rule.id,
    enforcement: rule.enforcement,
    on_unknown: onUnknown,
    verifier,
    status,
    rule_digest: rule.digest,
    policy_digest: policy.digest,
    diff_digest: input.diff_digest,
    check_input_digest: input.check_input_digest,
    evidence_digest: evidenceDigest,
    findings,
    reason,
    recorded_at: recordedAt,
  };
}

export function resolveVerifier(rule: PolicyRule): EvaluationRecord["verifier"] {
  if (rule.verifier && rule.verifier !== "default") return rule.verifier;
  const id = rule.id.toLowerCase();
  if (id === "backend-logging-structure") return "ai";
  if (/(test|lint|typecheck)/u.test(id)) return "check";
  if (/(secret|logging|danger|format|path)/u.test(id)) return "builtin";
  if (/(comment|code|layout|error|transaction|business|model)/u.test(id)) {
    return "ai";
  }
  return "manual";
}

function readExternalResult(
  result: EvaluationResultInput | undefined,
  source: string,
): Pick<EvaluationRecord, "status" | "findings" | "reason"> {
  if (!result) {
    return {
      status: "unknown",
      findings: [],
      reason: `${source} result is unavailable`,
    };
  }
  return {
    status: result.status,
    findings: result.findings ?? [],
    reason: result.reason ?? null,
  };
}

function statusFromChecks(input: EvaluationInput): EvaluationRecord["status"] {
  if (
    input.check_status === "blocked" ||
    input.tests.some((test) => test.status === "blocked") ||
    input.plugins.some((plugin) => plugin.status === "blocked")
  ) {
    return "failed";
  }
  if (
    input.check_status === "pending" ||
    input.check_input_digest === null ||
    input.tests.some((test) => test.status === "pending") ||
    input.plugins.some((plugin) => plugin.status === "pending") ||
    (input.tests.length === 0 && input.plugins.length === 0)
  ) {
    return "unknown";
  }
  return "passed";
}

function failedCheckFindings(input: EvaluationInput): string[] {
  return [
    ...input.tests
      .filter((test) => test.status === "blocked")
      .map((test) => `check failed: ${test.name}`),
    ...input.plugins
      .filter((plugin) => plugin.status === "blocked")
      .map((plugin) => `plugin failed: ${plugin.id}`),
  ];
}

function isBlocking(record: EvaluationRecord, policy: PolicyBundle): boolean {
  if (record.enforcement !== "required" || record.status === "passed") return false;
  if (policy.exceptions.some((item) => item.rule_id === record.rule_id)) return false;
  if (record.status === "skipped") return record.enforcement === "required";
  const rule = policy.rules.find((candidate) => candidate.id === record.rule_id);
  return record.status === "failed" || (record.status === "unknown" && (rule?.on_unknown ?? "block") === "block");
}

function isWarning(record: EvaluationRecord, policy: PolicyBundle): boolean {
  if (record.status === "skipped" || record.status === "passed") return false;
  if (record.enforcement === "optional") return true;
  const rule = policy.rules.find((candidate) => candidate.id === record.rule_id);
  return (rule?.on_unknown ?? "block") === "warn";
}
