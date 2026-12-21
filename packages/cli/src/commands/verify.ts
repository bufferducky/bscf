import fs from "node:fs";
import path from "node:path";
import {
  evidenceStatusForChecks,
  writeJsonAtomic,
} from "@baisui/bscf-core/contextdb";
import { Command } from "commander";
import {
  isSupplyTask,
  requireSupplyEvaluation,
} from "../utils/supply-policy.js";
import { resolveTaskDir } from "./context.js";
import {
  buildEvidenceInput,
  evidenceInputDigest,
  evidencePaths,
  loadEvidenceFile,
} from "../utils/evidence.js";
import {
  loadFlowState,
  transitionFlowPhase,
} from "../utils/contextdb-state.js";

export interface VerifyCommandOptions {
  task?: string;
  acceptance?: string;
  json?: boolean;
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
    .option("--json", "Output machine-readable JSON")
    .action((options: VerifyCommandOptions) => {
      try {
        const result = runVerify(options);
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

export function runVerify(options: VerifyCommandOptions): {
  task: string;
  status: "passed" | "blocked";
  errors: string[];
  warnings: string[];
  input_digest: string | null;
} {
  const root = process.cwd();
  const taskDir = resolveTaskDir(root, options.task);
  const paths = evidencePaths(taskDir);
  const evidence = loadEvidenceFile(taskDir);
  transitionFlowPhase(paths.flowState, "verify");
  const errors: string[] = [];
  const warnings: string[] = [];
  const task = JSON.parse(fs.readFileSync(paths.task, "utf8")) as {
    id?: unknown;
  };
  if (task.id !== evidence.task_id)
    errors.push("evidence belongs to a different task");
  const input = buildEvidenceInput(
    root,
    taskDir,
    evidence.tests,
    evidence.plugins,
  );
  const inputDigest = evidenceInputDigest(input);
  if (evidence.input_digest !== inputDigest)
    errors.push("check evidence is stale, run bscf check again");
  // A previous failed verification can mark the aggregate evidence blocked.
  // Reuse the durable check results after a fresh policy evaluation instead of
  // requiring a duplicate check when every test and plugin still passed.
  const checkStatus = evidenceStatusForChecks(evidence.tests, evidence.plugins);
  if (checkStatus !== "passed") errors.push("check chain did not pass");
  if (evidence.tests.some((test) => test.status !== "passed"))
    errors.push("a check is not passed");
  if (evidence.plugins.some((plugin) => plugin.status !== "passed"))
    errors.push("a check plugin is not passed");
  validatePolicyEvaluations(taskDir, evidence, errors);
  if (evidence.review?.status !== "passed" || evidence.review?.scope !== "full")
    errors.push("a full passed review is required");
  if (evidence.review && evidence.review.input_digest !== inputDigest)
    errors.push("review evidence is stale, run bscf review again");
  if (
    evidence.review &&
    (evidence.review.blocking_issues !== 0 ||
      evidence.review.validation_gaps !== 0)
  )
    errors.push("review has blockers or validation gaps");
  for (const warning of evidence.warnings) {
    if (warning.status === "open")
      errors.push(`WARN is still open: ${warning.id}`);
    if (warning.status === "acknowledged" && !warning.reason)
      errors.push(`WARN has no acknowledgement reason: ${warning.id}`);
  }
  errors.push(...validateAcceptance(taskDir, options.acceptance));
  const status = errors.length === 0 ? "passed" : "blocked";
  writeJsonAtomic(paths.evidence, {
    ...evidence,
    status,
    verification: {
      status,
      input_digest: inputDigest,
      errors,
      warnings,
      verified_at: new Date().toISOString(),
    },
  });
  return {
    task: path.relative(root, taskDir).split(path.sep).join("/"),
    status,
    errors,
    warnings,
    input_digest: inputDigest,
  };
}

function validatePolicyEvaluations(
  taskDir: string,
  evidence: ReturnType<typeof loadEvidenceFile>,
  errors: string[],
): void {
  const state = loadFlowState(evidencePaths(taskDir).flowState);
  const rules = state?.policy.rules;
  if (isSupplyTask(process.cwd(), taskDir)) {
    try {
      requireSupplyEvaluation(process.cwd(), taskDir, evidence);
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
    return;
  }
  if (!rules || Object.keys(rules).length === 0) return;
  if (!evidence.evaluations || evidence.evaluations.length === 0) {
    errors.push("policy evaluations are required, run bscf evaluate");
    return;
  }
  if (evidence.evaluation_status !== "passed") {
    errors.push("required policy evaluation did not pass");
  }
  const evaluatedRuleIds = new Set(
    evidence.evaluations.map((record) => record.rule_id),
  );
  for (const ruleId of Object.keys(rules)) {
    if (!evaluatedRuleIds.has(ruleId)) {
      errors.push(`policy rule has no evaluation: ${ruleId}`);
    }
  }
  for (const record of evidence.evaluations) {
    if (
      record.enforcement === "required" &&
      (record.status === "failed" ||
        (record.status === "unknown" && record.on_unknown === "block"))
    ) {
      errors.push(`required policy rule did not pass: ${record.rule_id}`);
    }
    if (record.policy_digest !== state.policy.authority) {
      errors.push(`policy evaluation is stale: ${record.rule_id}`);
    }
    if (record.check_input_digest !== evidence.input_digest) {
      errors.push(
        `policy evaluation check evidence is stale: ${record.rule_id}`,
      );
    }
    if (record.diff_digest !== evidence.snapshot) {
      errors.push(
        `policy evaluation code snapshot is stale: ${record.rule_id}`,
      );
    }
  }
}

function validateAcceptance(
  taskDir: string,
  file: string | undefined,
): string[] {
  if (!file) return ["acceptance mapping is required"];
  const full = path.resolve(process.cwd(), file);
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
    if (typeof value.id !== "string" || !value.id)
      errors.push(`acceptance item ${index} has no id`);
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
  if (items.length === 0) errors.push("acceptance mapping has no items");
  return errors;
}
