import fs from "node:fs";
import path from "node:path";
import { resolveCheckWorkspace } from "../utils/workspace-repositories.js";
import {
  digestJson,
  evidenceStatusForChecks,
  writeJsonAtomic,
  type EvidenceContextDbVerification,
} from "@baisui/bscf-core/contextdb";
import { Command } from "commander";
import {
  requireBoundPolicy,
  requirePolicyEvaluation,
} from "../utils/context-policy.js";
import {
  resolveContextBinding,
  resolveContextRequirement,
} from "../utils/context-binding.js";
import {
  checkContextFreshness,
  resolveTaskDir,
  syncContext,
} from "./context.js";
import {
  buildEvidenceInput,
  evidenceInputDigest,
  evidencePaths,
  loadEvidenceFile,
  readTaskJson,
} from "../utils/evidence.js";
import {
  loadContextState,
  loadPins,
  ZERO_DIGEST,
  updateContextPhase,
  updateOfflineState,
} from "../utils/context-state.js";

export interface VerifyCommandOptions {
  task?: string;
  acceptance?: string;
  manifest?: string;
  json?: boolean;
}

export interface VerifyResult {
  task: string;
  status: "passed" | "blocked";
  errors: string[];
  warnings: string[];
  input_digest: string | null;
  recovery: VerificationRecovery;
  contextdb: EvidenceContextDbVerification;
}

export interface VerificationRecovery {
  attempted: boolean;
  trigger: "context_stale_recovery" | null;
  old_digest: string | null;
  new_digest: string | null;
  old_snapshot_id: string | null;
  new_snapshot_id: string | null;
  result: "not_needed" | "passed" | "failed" | "offline_cache";
  error: string | null;
}

interface ContextRecoveryOutcome {
  recovery: VerificationRecovery;
  contextdb: EvidenceContextDbVerification;
}

export function registerVerifyCommand(program: Command): void {
  program
    .command("verify")
    .description(
      "Verify evidence freshness, acceptance mapping, snapshots, and WARN handling",
    )
    .option("--task <dir>", "Task directory, relative to the project root")
    .option(
      "--acceptance <file>",
      "JSON acceptance mapping with items [{id,status,evidence}]",
    )
    .option(
      "--manifest <file>",
      "ContextDB manifest used for one stale-cache recovery sync",
    )
    .option("--json", "Output machine-readable JSON")
    .action(async (options: VerifyCommandOptions) => {
      try {
        const result = await runVerify(options);
        if (options.json) console.log(JSON.stringify(result, null, 2));
        else console.log(`Verify ${result.status}: ${result.task}`);
        if (result.status !== "passed") process.exitCode = 2;
      } catch (error) {
        console.error(
          `Error: ${error instanceof Error ? error.message : String(error)}`,
        );
        process.exitCode = 2;
      }
    });
}

export async function runVerify(
  options: VerifyCommandOptions,
): Promise<VerifyResult> {
  const root = resolveCheckWorkspace(process.cwd());
  const taskDir = resolveTaskDir(root, options.task);
  const paths = evidencePaths(taskDir);
  updateContextPhase(paths.contextState, { phase: "verify" });
  const evidence = loadEvidenceFile(taskDir);
  const errors: string[] = [];
  const warnings: string[] = [];
  const contextRecovery = await recoverStaleContext(
    root,
    taskDir,
    options,
    errors,
  );
  const { recovery, contextdb } = contextRecovery;
  const task = JSON.parse(fs.readFileSync(paths.task, "utf8")) as {
    id?: unknown;
  };
  if (task.id !== evidence.task_id)
    errors.push("evidence belongs to a different task");
  const checked = evidence.repositories ?? [];
  if (!checked.length)
    errors.push("check evidence has no repository scope, run bscf check again");
  for (const repo of checked)
    if (!repo.baseline_confirmed)
      errors.push(
        `Task Git base is unconfirmed for ${repo.path}. Set task.json.repositories[].base or rerun bscf check --worktree-only if all task changes are uncommitted.`,
      );
  const input = buildEvidenceInput(
    root,
    taskDir,
    evidence.tests,
    evidence.plugins,
    checked,
  );
  const inputDigest = evidenceInputDigest(input);
  if (
    evidence.input_digest !== inputDigest ||
    evidence.snapshot !== input.snapshot
  )
    errors.push("check evidence is stale, run bscf check again");
  const checkStatus = evidenceStatusForChecks(evidence.tests, evidence.plugins);
  if (checkStatus !== "passed") errors.push("check chain did not pass");
  if (evidence.tests.some((test) => test.status !== "passed"))
    errors.push("a check is not passed");
  if (evidence.plugins.some((plugin) => plugin.status !== "passed"))
    errors.push("a check plugin is not passed");
  validatePolicyEvaluations(root, taskDir, evidence, errors);
  for (const warning of evidence.warnings) {
    if (warning.status === "open")
      errors.push(`WARN is still open: ${warning.id}`);
    if (warning.status === "acknowledged" && !warning.reason)
      errors.push(`WARN has no acknowledgement reason: ${warning.id}`);
  }
  errors.push(...validateAcceptance(root, taskDir, options.acceptance));
  const status = errors.length === 0 ? "passed" : "blocked";
  writeJsonAtomic(paths.evidence, {
    ...evidence,
    verification: {
      status,
      input_digest: inputDigest,
      errors,
      warnings,
      recovery,
      contextdb,
      verified_at: new Date().toISOString(),
    },
  });
  return {
    task: path.relative(root, taskDir).split(path.sep).join("/"),
    status,
    errors,
    warnings,
    input_digest: inputDigest,
    recovery,
    contextdb,
  };
}

async function recoverStaleContext(
  root: string,
  taskDir: string,
  options: VerifyCommandOptions,
  errors: string[],
): Promise<ContextRecoveryOutcome> {
  const before = checkContextFreshness({ task: taskDir }, root);
  const state = loadContextState(evidencePaths(taskDir).contextState);
  let enabled = false;
  let bindingPresent = false;
  let bindingError: string | null = null;
  try {
    const requirement = resolveContextRequirement(root);
    enabled = requirement.enabled;
    bindingPresent = requirement.binding !== null;
  } catch (error) {
    enabled = true;
    bindingError = error instanceof Error ? error.message : String(error);
  }
  const hasContextRequirement = enabled || before.entries.length > 0;
  const cacheComplete = hasCompleteBoundPolicy(root, taskDir);
  const contextdb: EvidenceContextDbVerification = {
    required: hasContextRequirement,
    binding: hasContextRequirement
      ? bindingPresent
        ? "present"
        : "missing"
      : "not_required",
    cache_status: hasContextRequirement
      ? cacheComplete
        ? "complete"
        : before.status === "current"
          ? "incomplete"
          : cacheStatusForFreshness(before.status)
      : "not_required",
    sync: "not_attempted",
    offline_reuse: Boolean(state?.offline.cache_only && cacheComplete),
    error: bindingError,
  };
  const recovery: VerificationRecovery = {
    attempted: false,
    trigger: null,
    old_digest: digestPins(before),
    new_digest: digestPins(before),
    old_snapshot_id: before.current_snapshot_id,
    new_snapshot_id: before.current_snapshot_id,
    result: "not_needed",
    error: bindingError,
  };

  let freshness = before;
  if (freshness.status === "stale") {
    recovery.attempted = true;
    recovery.trigger = "context_stale_recovery";
    try {
      await syncContext({ task: taskDir, manifest: options.manifest }, root);
      freshness = checkContextFreshness({ task: taskDir }, root);
      recovery.new_digest = digestPins(freshness);
      recovery.new_snapshot_id = freshness.current_snapshot_id;
      recovery.result = freshness.status === "current" ? "passed" : "failed";
      contextdb.sync = "succeeded";
      contextdb.cache_status =
        freshness.status === "current" && hasCompleteBoundPolicy(root, taskDir)
          ? "complete"
          : cacheStatusForFreshness(freshness.status);
      if (freshness.status !== "current") {
        errors.push(
          `ContextDB cache remains ${freshness.status} after stale recovery`,
        );
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      recovery.error = message;
      contextdb.sync = "failed";
      contextdb.error = message;
      if (hasCompleteBoundPolicy(root, taskDir)) {
        updateOfflineState(
          evidencePaths(taskDir).contextState,
          true,
          "ContextDB sync failed, reused complete policy cache",
        );
        recovery.result = "offline_cache";
        contextdb.cache_status = "complete";
        contextdb.offline_reuse = true;
      } else {
        recovery.result = "failed";
        errors.push(
          "ContextDB stale recovery failed and complete cache is unavailable",
        );
      }
    }
  }

  if (
    hasContextRequirement &&
    (freshness.status === "missing" || freshness.status === "unknown")
  ) {
    if (!contextdb.offline_reuse) {
      errors.push(`ContextDB cache is ${freshness.status}`);
    }
  }
  return { recovery, contextdb };
}

function cacheStatusForFreshness(
  status: ReturnType<typeof checkContextFreshness>["status"],
): EvidenceContextDbVerification["cache_status"] {
  if (status === "current") return "complete";
  if (status === "missing") return "missing";
  if (status === "unknown") return "unknown";
  return "incomplete";
}

function hasCompleteBoundPolicy(root: string, taskDir: string): boolean {
  try {
    return Boolean(requireBoundPolicy(root, taskDir));
  } catch {
    return false;
  }
}

function digestPins(
  status: ReturnType<typeof checkContextFreshness>,
): string | null {
  if (status.entries.length === 0) return null;
  const values = Object.fromEntries(
    status.entries
      .sort((left, right) => left.key.localeCompare(right.key))
      .map((entry) => [entry.key, entry.digest]),
  );
  return digestJson(values);
}

function validatePolicyEvaluations(
  root: string,
  taskDir: string,
  evidence: ReturnType<typeof loadEvidenceFile>,
  errors: string[],
): void {
  const state = loadContextState(evidencePaths(taskDir).contextState);
  let requirement;
  try {
    requirement = resolveContextRequirement(root);
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
    return;
  }
  const stateRules = state?.policy.rules;
  const hasStatePolicy = Boolean(
    state &&
    (state.policy.authority !== ZERO_DIGEST ||
      Boolean(state.policy.binding) ||
      Object.keys(stateRules ?? {}).length > 0),
  );
  const pins = loadPins(evidencePaths(taskDir).pins);
  const hasContextCache =
    Object.keys(evidence.contextdb.cache_digests).length > 0 ||
    Boolean(pins && Object.keys(pins.pins).length > 0);
  const required = requirement.enabled || hasContextCache || hasStatePolicy;
  if (!required) return;
  if ((requirement.enabled || hasContextCache) && !requirement.binding) {
    errors.push("ContextDB policy binding is required for an enabled project");
    return;
  }
  if (requirement.binding) {
    try {
      requirePolicyEvaluation(root, taskDir, evidence);
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
    return;
  }
  validateUnboundPolicyEvaluations(state, evidence, errors);
}

function validateUnboundPolicyEvaluations(
  state: ReturnType<typeof loadContextState>,
  evidence: ReturnType<typeof loadEvidenceFile>,
  errors: string[],
): void {
  const rules = state?.policy.rules ?? {};
  const entries = Object.entries(rules);
  if (entries.length === 0) {
    errors.push("policy rules are unavailable, run bscf context sync");
    return;
  }
  const requiredRules = entries.filter(
    ([, rule]) => rule.enforcement === "required",
  );
  if (requiredRules.length === 0) {
    errors.push("ContextDB policy has no required rules");
    return;
  }
  if (!evidence.evaluations || evidence.evaluations.length === 0) {
    errors.push("policy evaluations are required, run bscf evaluate");
    return;
  }
  if (evidence.evaluation_status !== "passed") {
    errors.push("required policy evaluation did not pass");
  }
  for (const [ruleId, rule] of requiredRules) {
    const record = evidence.evaluations.find((item) => item.rule_id === ruleId);
    const exempt = state?.policy.exceptions.some(
      (item) => item.rule_id === ruleId,
    );
    const expectedStatus = exempt ? "skipped" : "passed";
    if (!record) {
      errors.push(`policy rule has no evaluation: ${ruleId}`);
      continue;
    }
    if (
      record.status !== expectedStatus ||
      record.enforcement !== "required" ||
      record.rule_digest !== rule.digest ||
      record.policy_digest !== state?.policy.authority ||
      record.check_input_digest !== evidence.input_digest ||
      record.diff_digest !== evidence.snapshot
    ) {
      errors.push(`required policy rule did not pass: ${ruleId}`);
    }
  }
}

/** 只读取验收章节中表格或列表开头的编号，正文引用不能增加验收项。 */
function prdAcceptanceIds(taskDir: string): string[] {
  const file = path.join(taskDir, "prd.md");
  if (!fs.existsSync(file)) return [];
  const ids: string[] = [];
  let depth = 0;
  let fenced = false;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/u)) {
    if (/^\s*(?:```|~~~)/u.test(line)) fenced = !fenced;
    if (fenced) continue;
    const heading = /^(#+)\s+(.+)$/u.exec(line);
    if (heading) {
      if (heading[1].length <= depth) depth = 0;
      if (/(?:验收标准|验收清单|Acceptance Criteria)/iu.test(heading[2]))
        depth = heading[1].length;
      continue;
    }
    if (!depth) continue;
    const id =
      /^\s*(?:\||[-*+]|\d+[.)])\s*(?:\[[ xX]\]\s*)?(?:\*\*|`)?(AC[-_]?\d+(?:[.-]\d+)*)(?=[\s|:：.`*）)]|$)/iu.exec(
        line,
      )?.[1];
    if (id) ids.push(id);
  }
  return ids;
}

function acceptanceBaseline(
  root: string,
  taskDir: string,
  errors: string[],
): Set<string> {
  const declared = readTaskJson(taskDir).acceptance_ids;
  const prd = prdAcceptanceIds(taskDir);
  if (declared === undefined) {
    if (new Set(prd).size !== prd.length)
      errors.push("duplicate acceptance ID in PRD");
    if (!prd.length && resolveContextBinding(root))
      errors.push(
        "missing approved acceptance IDs in prd.md or task.json.acceptance_ids",
      );
    return new Set(prd);
  }
  if (
    !Array.isArray(declared) ||
    !declared.length ||
    declared.some(
      (id) => typeof id !== "string" || !id.trim() || id !== id.trim(),
    )
  ) {
    errors.push("invalid task.json.acceptance_ids");
    return new Set(prd);
  }
  const ids = new Set<string>(declared);
  if (ids.size !== declared.length)
    errors.push("duplicate acceptance ID in task.json");
  if (
    prd.length &&
    (new Set(prd).size !== prd.length ||
      prd.length !== ids.size ||
      prd.some((id) => !ids.has(id)))
  )
    errors.push("task.json.acceptance_ids and PRD do not agree");
  return ids;
}

function validateAcceptance(
  root: string,
  taskDir: string,
  file: string | undefined,
): string[] {
  if (!file) return ["acceptance mapping is required"];
  const full = path.resolve(root, file);
  if (!fs.existsSync(full)) return [`acceptance mapping not found: ${full}`];
  let value: unknown;
  try {
    value = JSON.parse(fs.readFileSync(full, "utf8"));
  } catch {
    return ["acceptance mapping is invalid JSON"];
  }
  const items = Array.isArray(value)
    ? value
    : value &&
        typeof value === "object" &&
        Array.isArray((value as { items?: unknown }).items)
      ? (value as { items: unknown[] }).items
      : null;
  if (!items)
    return ["acceptance mapping must be an array or an object with items"];
  const errors: string[] = [];
  const expected = acceptanceBaseline(root, taskDir, errors);
  const seen = new Set<string>();
  items.forEach((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      errors.push(`acceptance item ${index} is invalid`);
      return;
    }
    const value = item as {
      id?: unknown;
      status?: unknown;
      evidence?: unknown;
    };
    if (typeof value.id !== "string" || !value.id.trim()) {
      errors.push("acceptance item " + index + " has no id");
    } else {
      const id = value.id.trim();
      if (seen.has(id)) errors.push("duplicate acceptance ID: " + id);
      if (expected.size && !expected.has(id))
        errors.push("unknown acceptance ID: " + id);
      seen.add(id);
    }
    if (
      value.status !== "passed" &&
      value.status !== "verified" &&
      value.status !== "complete"
    )
      errors.push(
        `acceptance item ${String(value.id ?? index)} is not complete`,
      );
    if (typeof value.evidence !== "string" || !value.evidence.trim())
      errors.push(
        `acceptance item ${String(value.id ?? index)} has no evidence`,
      );
  });
  for (const id of expected)
    if (!seen.has(id)) errors.push("missing acceptance ID: " + id);
  if (items.length === 0) errors.push("acceptance mapping has no items");
  return errors;
}
