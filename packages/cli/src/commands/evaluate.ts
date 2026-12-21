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
  type FlowState,
  type PolicyBundle,
} from "@baisui/bscf-core/contextdb";
import { Command } from "commander";
import {
  isSupplyTask,
  requireSupplyPolicy,
  supplyBinding,
  supplyEvidenceDigest,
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
  PENDING_VERIFICATION,
  updateFlowProgress,
} from "../utils/contextdb-state.js";
import { resolveTaskRepositories } from "../utils/workspace-repositories.js";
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
      "Policy bundle JSON or Markdown policy document. Defaults to task flow-state metadata",
    )
    .option(
      "--ai-result <file>",
      "Supply tasks require {binding, results} from the current check --json. Other tasks use a rule map.",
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
  const root = process.cwd();
  const taskDir = resolveTaskDir(root, options.task);
  const evidence = loadEvidenceFile(taskDir);
  const state = loadFlowState(evidencePaths(taskDir).flowState);
  const supply = isSupplyTask(root, taskDir);
  const policy = supply
    ? requireSupplyPolicy(root, taskDir)
    : loadPolicy(root, state, options.policy);
  if (
    supply &&
    (options.policy || evidence.contextdb.policy_digest !== policy.digest)
  )
    throw new Error(
      "Use the bound supply policy and run bscf check before evaluation",
    );
  // Commander exposes dashed options in camelCase. Keep the snake_case
  // property for direct callers and previously published integrations.
  const aiResultPath = options.ai_result ?? options.aiResult;
  const pluginRegistryPath = options.plugin_registry ?? options.pluginRegistry;
  const aiResults = aiResultPath
    ? loadEvaluationResults(
        root,
        aiResultPath,
        supply ? supplyBinding(evidence) : undefined,
      )
    : undefined;
  if (supply) {
    const input = buildEvidenceInput(
      root,
      taskDir,
      evidence.tests,
      evidence.plugins,
    );
    if (
      input.snapshot !== evidence.snapshot ||
      evidenceInputDigest(input) !== evidence.input_digest
    )
      throw new Error("Stale supply evidence, run bscf check --json again");
  }
  const targets = supply
    ? resolveTaskRepositories(root, taskDir).map((repo) => ({
        root: repo.gitRoot,
        base: state?.repositories[repo.id]?.base ?? "HEAD",
      }))
    : root;
  if (!targets.length)
    throw new Error("Supply task has no selected repositories");
  const builtinResults = Object.fromEntries(
    policy.rules
      .filter((rule) => resolveVerifier(rule) === "builtin")
      .map((rule) => [rule.id, runBuiltinEvaluation(targets, rule.id)]),
  );
  const trustedPlugins = loadTrustedPlugins(root, pluginRegistryPath);
  const checkStatus = supply
    ? evidenceStatusForChecks(evidence.tests, evidence.plugins)
    : evidence.status;
  const summary = evaluatePolicy({
    policy,
    check_status: checkStatus,
    tests: evidence.tests,
    plugins: evidence.plugins,
    diff_digest: evidence.snapshot,
    check_input_digest: evidence.input_digest,
    evidence_digest: supply
      ? supplyEvidenceDigest(evidence)
      : digestJson({
          tests: evidence.tests,
          plugins: evidence.plugins,
        }),
    ai_results: aiResults,
    builtin_results: builtinResults,
    trusted_plugin_ids: trustedPlugins.ids,
    trusted_plugin_digests: trustedPlugins.digests,
  });
  const paths = evidencePaths(taskDir);
  if (state)
    updateFlowProgress(paths.flowState, { verify: PENDING_VERIFICATION });
  writeJsonAtomic(paths.evidence, {
    ...evidence,
    ...(supply ? { status: checkStatus, review: null } : {}),
    verification: null,
    gate: null,
    evaluation_status: summary.status,
    evaluations: summary.records,
  });
  return {
    task: path.relative(root, taskDir).split(path.sep).join("/"),
    ...summary,
  };
}

function loadEvaluationResults(
  root: string,
  resultPath: string,
  binding?: ReturnType<typeof supplyBinding>,
): Record<string, EvaluationResultInput> {
  const file = path.isAbsolute(resultPath)
    ? resultPath
    : path.resolve(root, resultPath);
  const value = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
  const object = asObject(value, "AI evaluation result");
  if (
    binding &&
    (!object.binding || digestJson(object.binding) !== digestJson(binding))
  )
    throw new Error(
      "AI binding does not match the current check and policy. Review the current diff again.",
    );
  const results = binding ? asObject(object.results, "AI results") : object;
  return Object.fromEntries(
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
      )
        throw new Error("Missing AI review evidence for " + ruleId);
      return [ruleId, parsed];
    }),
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
  return {
    status: value.status,
    findings,
    reason:
      value.reason === null || value.reason === undefined
        ? null
        : String(value.reason),
  };
}

function asObject(input: unknown, label: string): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error(`${label} must be an object`);
  }
  return input as Record<string, unknown>;
}

function loadPolicy(
  root: string,
  state: FlowState | null,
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
