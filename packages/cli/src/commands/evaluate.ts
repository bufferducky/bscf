import fs from "node:fs";
import path from "node:path";
import {
  digestJson,
  evidenceStatusForChecks,
  evaluatePolicy,
  parsePolicyDocument,
  policyBundleSchema,
  resolveVerifier,
  writeJsonAtomic,
  type EvaluationSummary,
  type EvaluationResultInput,
  type ContextState,
  type PolicyBundle,
  type EvaluationDiagnostic,
} from "@baisui/bscf-core/contextdb";
import { Command } from "commander";
import {
  policyBinding,
  policyEvidenceDigest,
  requireBoundPolicy,
} from "../utils/context-policy.js";
import { resolveContextBinding } from "../utils/context-binding.js";
import { resolveTaskDir } from "./context.js";
import {
  buildEvidenceInput,
  evidenceInputDigest,
  evidencePaths,
  loadEvidenceFile,
  staleEvidenceMessage,
} from "../utils/evidence.js";
import { loadContextState } from "../utils/context-state.js";
import {
  resolveCheckWorkspace,
  resolveEvidenceRepositories,
} from "../utils/workspace-repositories.js";
import { runBuiltinEvaluation } from "../utils/evaluation-scanners.js";

export interface EvaluateCommandOptions {
  task?: string;
  policy?: string;
  ai_result?: string;
  aiResult?: string;
  plugin_registry?: string;
  pluginRegistry?: string;
  json?: boolean;
}

export interface EvaluateResult extends EvaluationSummary {
  task: string;
  diagnostics: EvaluationDiagnostic[];
}

export function registerEvaluateCommand(program: Command): void {
  program
    .command("evaluate")
    .description(
      "Evaluate policy rules from existing bscf check evidence without rerunning checks",
    )
    .option("--task <dir>", "Task directory, relative to the project root")
    .option(
      "--policy <file>",
      "Policy bundle JSON or Markdown policy document. Defaults to task context-state metadata",
    )
    .option(
      "--ai-result <file>",
      "Bound policies require {binding, results} from the current check --json. Other tasks use a rule map. Missing or incomplete rules remain blocked with recovery diagnostics.",
    )
    .option(
      "--plugin-registry <file>",
      "Trusted evaluator plugin registry JSON",
    )
    .option("--json", "Output machine-readable JSON")
    .action((options: EvaluateCommandOptions) => {
      try {
        const result = runEvaluate(options);
        if (options.json) console.log(JSON.stringify(result, null, 2));
        else console.log(`Evaluate ${result.status}: ${result.task}`);
        if (result.status === "blocked") process.exitCode = 2;
      } catch (error) {
        console.error(
          `Error: ${error instanceof Error ? error.message : String(error)}`,
        );
        process.exitCode = 2;
      }
    });
}

export function runEvaluate(options: EvaluateCommandOptions): EvaluateResult {
  const root = resolveCheckWorkspace(process.cwd());
  const taskDir = resolveTaskDir(root, options.task);
  const evidence = loadEvidenceFile(taskDir);
  const state = loadContextState(evidencePaths(taskDir).contextState);
  const contextBinding = resolveContextBinding(root);
  const boundPolicy = contextBinding ? requireBoundPolicy(root, taskDir) : null;
  const policy = boundPolicy ?? loadPolicy(root, state, options.policy);
  if (
    contextBinding &&
    (options.policy || evidence.contextdb.policy_digest !== policy.digest)
  )
    throw new Error(
      "Use the bound ContextDB policy and run bscf check before evaluation",
    );
  // Commander exposes dashed options in camelCase. Keep the snake_case
  // property for direct callers and previously published integrations.
  const aiResultPath = options.ai_result ?? options.aiResult;
  const pluginRegistryPath = options.plugin_registry ?? options.pluginRegistry;
  const aiEvaluation = aiResultPath
    ? loadEvaluationResults(
        root,
        aiResultPath,
        contextBinding
          ? policyBinding(evidence, state?.policy.binding)
          : undefined,
      )
    : { results: undefined, diagnostics: [] as EvaluationDiagnostic[] };
  const aiResults = aiEvaluation.results;
  const checked = evidence.repositories;
  if (!checked?.length)
    throw new Error("Evidence has no repository scope. Run bscf check again.");
  const input = buildEvidenceInput(
    root,
    taskDir,
    evidence.tests,
    evidence.plugins,
    checked,
  );
  const stale = staleEvidenceMessage(
    evidence,
    input,
    evidenceInputDigest(input),
  );
  if (stale) throw new Error(stale);
  const targets = resolveEvidenceRepositories(root, checked).map(
    (repo, index) => ({
      root: repo.gitRoot,
      base: checked[index].base,
    }),
  );
  const builtinResults = Object.fromEntries(
    policy.rules
      .filter((rule) => resolveVerifier(rule) === "builtin")
      .map((rule) => [rule.id, runBuiltinEvaluation(targets, rule.id)]),
  );
  const trustedPlugins = loadTrustedPlugins(root, pluginRegistryPath);
  const checkStatus = evidenceStatusForChecks(evidence.tests, evidence.plugins);
  const summary = evaluatePolicy({
    policy,
    check_status: checkStatus,
    tests: evidence.tests,
    plugins: evidence.plugins,
    diff_digest: evidence.snapshot,
    check_input_digest: evidence.input_digest,
    evidence_digest: contextBinding
      ? policyEvidenceDigest(evidence)
      : digestJson({ tests: evidence.tests, plugins: evidence.plugins }),
    ai_results: aiResults,
    builtin_results: builtinResults,
    trusted_plugin_ids: trustedPlugins.ids,
    trusted_plugin_digests: trustedPlugins.digests,
    strict_sensitive_history: isStrictSensitiveHistory(
      readTaskMetadata(taskDir),
    ),
  });
  const diagnostics: EvaluationDiagnostic[] = [
    ...aiEvaluation.diagnostics,
    ...(summary.diagnostics ?? []).map((diagnostic) => ({
      ...diagnostic,
      code: diagnostic.code as EvaluationDiagnostic["code"],
    })),
  ];
  if (aiResultPath && aiResults) {
    for (const rule of policy.rules) {
      if (resolveVerifier(rule) !== "ai") continue;
      if (aiResults[rule.id]) continue;
      diagnostics.push({
        code: "missing_rule",
        rule_id: rule.id,
        message: `AI result is missing policy rule ${rule.id}`,
        blocking: rule.enforcement === "required",
      });
    }
  }
  const paths = evidencePaths(taskDir);
  writeJsonAtomic(paths.evidence, {
    ...evidence,
    verification: null,
    evaluation_status: summary.status,
    evaluations: summary.records,
    evaluation_diagnostics: diagnostics,
  });
  return {
    task: path.relative(root, taskDir).split(path.sep).join("/"),
    ...summary,
    diagnostics,
  };
}

function loadEvaluationResults(
  root: string,
  resultPath: string,
  binding?: ReturnType<typeof policyBinding>,
): {
  results: Record<string, EvaluationResultInput>;
  diagnostics: EvaluationDiagnostic[];
} {
  const file = path.isAbsolute(resultPath)
    ? resultPath
    : path.resolve(root, resultPath);
  if (!fs.existsSync(file)) {
    throw new Error(
      `AI result file not found: ${file}. Create it from the current check --json binding.`,
    );
  }
  let content: string;
  try {
    content = fs.readFileSync(file, "utf8");
  } catch (error) {
    throw new Error(
      `AI result file cannot be read: ${file} (${error instanceof Error ? error.message : String(error)})`,
    );
  }
  let value: unknown;
  try {
    value = JSON.parse(content) as unknown;
  } catch (error) {
    throw new Error(
      `AI result file is not valid JSON: ${file} (${error instanceof Error ? error.message : String(error)})`,
    );
  }
  const object = asObject(value, "AI evaluation result");
  if (
    binding &&
    (!object.binding || digestJson(object.binding) !== digestJson(binding))
  )
    throw new Error(
      "AI binding does not match the current check and policy. Review the current diff again and use the latest check --json binding.",
    );
  const results = binding ? asObject(object.results, "AI results") : object;
  const diagnostics: EvaluationDiagnostic[] = [];
  const parsed = Object.fromEntries(
    Object.entries(results).map(([ruleId, result]) => {
      const parsed = parseEvaluationResult(
        result,
        "AI evaluation result." + ruleId,
      );
      if (
        binding &&
        parsed.status === "passed" &&
        !parsed.reason?.trim() &&
        !parsed.findings?.some((text) => text.trim())
      ) {
        diagnostics.push({
          code: "missing_reason",
          rule_id: ruleId,
          message: `AI review result for ${ruleId} is passed but has no reason or finding`,
          blocking: true,
        });
        parsed.status = "unknown";
      }
      return [ruleId, parsed];
    }),
  );
  return { results: parsed, diagnostics };
}

function readTaskMetadata(taskDir: string): Record<string, unknown> {
  try {
    return JSON.parse(
      fs.readFileSync(path.join(taskDir, "task.json"), "utf8"),
    ) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function isStrictSensitiveHistory(metadata: Record<string, unknown>): boolean {
  const meta = metadata.meta;
  return Boolean(
    meta &&
    typeof meta === "object" &&
    !Array.isArray(meta) &&
    (meta as Record<string, unknown>).strict_sensitive_history === true,
  );
}

function loadTrustedPlugins(
  root: string,
  registryPath?: string,
): { ids: string[]; digests: Record<string, string> } {
  const configured =
    registryPath ??
    process.env.BSCF_EVALUATION_PLUGIN_REGISTRY ??
    ".bscf/evaluation-plugins.json";
  const file = path.isAbsolute(configured)
    ? configured
    : path.resolve(root, configured);
  if (!fs.existsSync(file)) return { ids: [], digests: {} };
  const value = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
  const entries = Array.isArray(value)
    ? value
    : asObject(value, "plugin registry").plugins;
  if (!Array.isArray(entries))
    throw new Error("plugin registry.plugins must be an array");
  const ids: string[] = [];
  const digests: Record<string, string> = {};
  for (const [index, entry] of entries.entries()) {
    const plugin = asObject(entry, `plugin registry[${index}]`);
    const id = plugin.id;
    if (typeof id !== "string" || !id.trim()) {
      throw new Error(
        `plugin registry[${index}].id must be a non-empty string`,
      );
    }
    ids.push(id);
    if (plugin.digest !== undefined) {
      if (
        typeof plugin.digest !== "string" ||
        !/^[a-f0-9]{64}$/u.test(plugin.digest)
      ) {
        throw new Error(
          `plugin registry[${index}].digest must be a SHA-256 digest`,
        );
      }
      digests[id] = plugin.digest;
    }
  }
  return { ids: [...new Set(ids)], digests };
}

function parseEvaluationResult(
  input: unknown,
  label: string,
): EvaluationResultInput {
  const value = asObject(input, label);
  if (
    value.status !== "passed" &&
    value.status !== "failed" &&
    value.status !== "unknown" &&
    value.status !== "skipped"
  ) {
    throw new Error(`${label}.status is invalid`);
  }
  const findings =
    value.findings === undefined
      ? []
      : Array.isArray(value.findings)
        ? value.findings.filter(
            (finding): finding is string => typeof finding === "string",
          )
        : null;
  if (!findings) throw new Error(`${label}.findings must be an array`);
  const sensitiveFindings = parseSensitiveFindings(
    value.sensitive_findings,
    label,
  );
  const sensitiveReviews = parseSensitiveReviews(
    value.sensitive_reviews,
    label,
  );
  return {
    status: value.status,
    findings,
    reason:
      value.reason === null || value.reason === undefined
        ? null
        : String(value.reason),
    ...(sensitiveFindings && { sensitive_findings: sensitiveFindings }),
    ...(sensitiveReviews && { sensitive_reviews: sensitiveReviews }),
  };
}

function parseSensitiveFindings(
  input: unknown,
  label: string,
): NonNullable<EvaluationResultInput["sensitive_findings"]> | undefined {
  if (input === undefined) return undefined;
  if (!Array.isArray(input))
    throw new Error(`${label}.sensitive_findings must be an array`);
  return input.map((item, index) => {
    const value = asObject(item, `${label}.sensitive_findings[${index}]`);
    if (
      typeof value.id !== "string" ||
      typeof value.path !== "string" ||
      typeof value.current_line !== "number" ||
      (value.baseline_line !== null &&
        typeof value.baseline_line !== "number") ||
      (value.classification !== "historical" &&
        value.classification !== "new" &&
        value.classification !== "unknown") ||
      typeof value.exposure_expanded !== "boolean"
    ) {
      throw new Error(`${label}.sensitive_findings[${index}] is invalid`);
    }
    return {
      id: value.id,
      path: value.path,
      current_line: value.current_line,
      baseline_line: value.baseline_line,
      classification: value.classification,
      exposure_expanded: value.exposure_expanded,
    };
  });
}

function parseSensitiveReviews(
  input: unknown,
  label: string,
): NonNullable<EvaluationResultInput["sensitive_reviews"]> | undefined {
  if (input === undefined) return undefined;
  if (!Array.isArray(input))
    throw new Error(`${label}.sensitive_reviews must be an array`);
  return input.map((item, index) => {
    const value = asObject(item, `${label}.sensitive_reviews[${index}]`);
    if (
      typeof value.finding_id !== "string" ||
      typeof value.exposure_expanded !== "boolean" ||
      typeof value.reason !== "string" ||
      !value.reason.trim()
    ) {
      throw new Error(`${label}.sensitive_reviews[${index}] is invalid`);
    }
    return {
      finding_id: value.finding_id,
      exposure_expanded: value.exposure_expanded,
      reason: value.reason,
    };
  });
}

function asObject(input: unknown, label: string): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error(`${label} must be an object`);
  }
  return input as Record<string, unknown>;
}

function loadPolicy(
  root: string,
  state: ContextState | null,
  policyPath?: string,
): PolicyBundle {
  if (policyPath) {
    const file = path.isAbsolute(policyPath)
      ? policyPath
      : path.resolve(root, policyPath);
    const content = fs.readFileSync(file, "utf8");
    if (content.trimStart().startsWith("{")) {
      return policyBundleSchema.parse(JSON.parse(content) as unknown);
    }
    return parsePolicyDocument({ content });
  }
  const rules = state?.policy.rules;
  const bundleId = Object.keys(state?.policy.bundle_digests ?? {})[0];
  if (!state || !rules || !bundleId) {
    throw new Error(
      "Policy rules are unavailable. Run bscf context sync or pass --policy.",
    );
  }
  return policyBundleSchema.parse({
    schema_version: 1,
    bundle_id: bundleId,
    digest: state.policy.authority,
    rules: Object.entries(rules).map(([id, rule]) => ({
      id,
      enforcement: rule.enforcement,
      digest: rule.digest,
      verifier: rule.verifier,
      on_unknown: rule.on_unknown,
      plugin_id: rule.plugin_id,
    })),
    exceptions: state.policy.exceptions,
  });
}
