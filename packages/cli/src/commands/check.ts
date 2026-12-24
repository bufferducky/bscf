import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import {
  evidenceStatusForChecks,
  digestJson,
  writeJsonAtomic,
  type EvidencePlugin,
  type EvidenceRepository,
  type EvidenceTest,
  type EvidenceWarning,
  type EvidenceCheckKind,
  type TestQualification,
} from "@baisui/bscf-core/contextdb";
import { Command } from "commander";
import { policyBinding, requireBoundPolicy } from "../utils/context-policy.js";
import { resolveContextBinding } from "../utils/context-binding.js";
import {
  initializeTaskContextState,
  loadEvidence,
  loadKnowledgeReceiptsFile,
  loadPins,
  loadContextState,
  updateContextPhase,
  ZERO_DIGEST,
} from "../utils/context-state.js";
import { resolveTaskDir } from "./context.js";
import {
  buildEvidenceInput,
  baselineWarning,
  evidenceInputDigest,
  evidenceInputDigests,
  readTaskJson,
} from "../utils/evidence.js";
import {
  planCheckRepositories,
  resolveCheckWorkspace,
  resolveTaskRepositories,
} from "../utils/workspace-repositories.js";

const execFileAsync = promisify(execFile);

export interface CheckCommandOptions {
  task?: string;
  command?: string[];
  repoCommand?: string[];
  plugin?: string[];
  worktreeOnly?: boolean;
  timeout?: string;
  json?: boolean;
}

interface CheckPluginSpec {
  id: string;
  executable: string;
  args?: string[];
  version?: string;
  digest?: string;
  kind?: EvidenceCheckKind;
  testQualification?: TestQualification;
}

export function registerCheckCommand(program: Command): void {
  program
    .command("check")
    .description(
      "Run the single BSCF quality-check chain and write evidence.json",
    )
    .option("--task <dir>", "Task directory, relative to the project root")
    .option(
      "--command <json>",
      "JSON argv array run in EVERY selected repository (repeatable)",
      collect,
    )
    .option(
      "--repo-command <json>",
      'Run only in one selected repository, e.g. {"repo":"api","argv":["npm","test"]} (repeatable)',
      collect,
    )
    .option(
      "--plugin <json>",
      "Trusted plugin JSON spec with id, executable and optional args",
      collect,
    )
    .option("--timeout <ms>", "Per-check timeout in milliseconds", "120000")
    .option(
      "--worktree-only",
      "Confirm that all task changes are still uncommitted",
    )
    .option("--json", "Output machine-readable JSON")
    .action(async (options: CheckCommandOptions) => {
      try {
        const result = await runCheck(options);
        printCheckResult(result, options.json);
        if (result.status !== "passed") process.exitCode = 2;
      } catch (error) {
        console.error(
          `Error: ${error instanceof Error ? error.message : String(error)}`,
        );
        process.exitCode = 2;
      }
    });
}

export interface CheckResult {
  task: string;
  run: string;
  binding?: ReturnType<typeof policyBinding>;
  status: "pending" | "passed" | "blocked";
  tests: EvidenceTest[];
  plugins: EvidencePlugin[];
  input_digest: string;
  repositories: EvidenceRepository[];
  repository_summary?: {
    id: string;
    path: string;
    commands: string[];
    executed: number;
  }[];
  baseline_warnings?: string[];
}

export async function runCheck(
  options: CheckCommandOptions,
): Promise<CheckResult> {
  const cwd = process.cwd();
  const root = resolveCheckWorkspace(cwd);
  const taskDir = resolveTaskDir(root, options.task);
  const contextBinding = resolveContextBinding(root);
  if (contextBinding) requireBoundPolicy(root, taskDir);
  const metadata = readTaskJson(taskDir);
  const taskId =
    typeof metadata.id === "string" ? metadata.id : path.basename(taskDir);
  const previous = loadEvidence(path.join(taskDir, "evidence.json"), taskId);
  const priorRepositories =
    previous?.task_id === taskId ? previous.repositories : undefined;
  const repositories = resolveTaskRepositories(
    root,
    taskDir,
    priorRepositories,
    cwd,
  );
  if (!repositories.length) {
    throw new Error(
      "Task repository scope is unknown. Declare task.json.repositories or run bscf check from the target Git repository.",
    );
  }
  const legacyState = loadContextState(
    path.join(taskDir, "context-state.json"),
  );
  const checkedRepositories = planCheckRepositories(
    root,
    metadata,
    repositories,
    priorRepositories,
    legacyState?.task_id === taskId ? legacyState.repositories : undefined,
    options.worktreeOnly === true,
  );
  const commandPlan =
    options.command || options.repoCommand
      ? planExplicitCommands(repositories, options)
      : loadConfiguredRepositoryCommands(root, repositories);
  const plugins = parsePlugins(options.plugin ?? loadConfiguredPlugins(root));
  const timeout = parseTimeout(options.timeout);
  const paths = initializeTaskContextState(taskDir, taskId);
  const baselineWarnings = checkedRepositories
    .filter((repo) => !repo.baseline_confirmed)
    .map(baselineWarning);
  const run = `check-${randomUUID()}`;
  const tests: EvidenceTest[] = [];
  const crossChecks = loadConfiguredCrossChecks(root);
  const repositoryIds = new Set(repositories.map((repo) => repo.id));
  validateCrossCheckScope(crossChecks, repositoryIds);
  const repositorySummary = checkedRepositories.map((repository) => ({
    id: repository.id,
    path: repository.path,
    commands: [] as string[],
    executed: 0,
  }));
  if (!options.json) {
    console.log(
      `Checking repositories: ${checkedRepositories.map((repo) => repo.path).join(", ")}`,
    );
    for (const warning of baselineWarnings) console.log(warning);
  }
  for (const plan of commandPlan) {
    const summary = repositorySummary.find((item) => item.id === plan.id);
    for (const [index, argv] of plan.commands.entries()) {
      summary?.commands.push(argv.join(" "));
      if (summary) summary.executed += 1;
      tests.push(
        await executeCheck(
          plan.cwd,
          argv,
          timeout,
          plan.id,
          `${run}:${plan.id}:${index}`,
        ),
      );
    }
  }
  const crossResults = new Map<string, EvidenceTest>();
  for (const cross of crossChecks) {
    const blockedDependency = cross.dependsOn.find(
      (id) => crossResults.get(id)?.status !== "passed",
    );
    const result = blockedDependency
      ? {
          name: `cross:${cross.id}`,
          command: cross.command.join(" "),
          status: "blocked" as const,
          duration_ms: 0,
        }
      : await executeCheck(
          cross.cwd,
          cross.command,
          timeout,
          `cross:${cross.id}`,
        );
    let finalResult = result;
    if (
      cross.cleanup &&
      !(await executeCleanup(cross.cwd, cross.cleanup, timeout))
    ) {
      finalResult = { ...result, status: "blocked" };
    }
    tests.push(finalResult);
    crossResults.set(cross.id, finalResult);
  }
  const pluginResults: EvidencePlugin[] = [];
  const warnings: EvidenceWarning[] = [];
  for (const plugin of plugins) {
    const result = await executePlugin(root, plugin, timeout);
    pluginResults.push(result.plugin);
    warnings.push(...result.warnings);
  }
  const input = buildEvidenceInput(
    root,
    taskDir,
    tests,
    pluginResults,
    checkedRepositories,
  );
  if (digestJson(input.task) !== digestJson(metadata)) {
    throw new Error(
      "Task metadata changed during checks. Run bscf check again.",
    );
  }
  const inputDigest = evidenceInputDigest(input);
  const status = evidenceStatusForChecks(tests, pluginResults);
  const receipts = loadKnowledgeReceiptsFile(paths.receipts);
  const state = loadContextState(paths.contextState);
  const pins = loadPins(paths.pins);
  const evidence = {
    schema_version: 1,
    task_id: taskId,
    current_run: run,
    input_digest: inputDigest,
    input_digests: evidenceInputDigests(input),
    contextdb: {
      receipts_digest: receipts ? digestJson(receipts) : null,
      policy_digest:
        state?.policy.authority && state.policy.authority !== ZERO_DIGEST
          ? state.policy.authority
          : null,
      cache_digests: Object.fromEntries(
        Object.entries(pins?.pins ?? {}).map(([key, pin]) => [key, pin.digest]),
      ),
    },
    snapshot: input.snapshot,
    repositories: checkedRepositories,
    tests,
    plugins: pluginResults,
    warnings,
    evaluation_status: null,
    evaluations: [],
    evaluation_diagnostics: [],
    verification: null,
  };
  const binding = contextBinding
    ? policyBinding(evidence, state?.policy.binding)
    : undefined;
  updateContextPhase(paths.contextState, {
    phase: metadata.status === "in_progress" ? "implementation" : undefined,
  });
  writeJsonAtomic(paths.evidence, evidence);
  return {
    binding,
    task: path.relative(root, taskDir).split(path.sep).join("/"),
    run,
    status,
    ...(baselineWarnings.length && { baseline_warnings: baselineWarnings }),
    tests,
    plugins: pluginResults,
    input_digest: inputDigest,
    repositories: checkedRepositories,
    repository_summary: repositorySummary,
  };
}

function validateCrossCheckScope(
  checks: { id: string; repositories: string[] }[],
  selected: Set<string>,
): void {
  for (const check of checks) {
    const unknown = check.repositories.filter((id) => !selected.has(id));
    if (unknown.length) {
      throw new Error(
        `Cross-check ${check.id} references repositories outside the selected scope: ${unknown.join(", ")}. Selected: ${[...selected].join(", ")}`,
      );
    }
  }
}

async function executeCheck(
  root: string,
  argv: string[],
  timeout: number,
  scope = "workspace",
  id = `${scope}:${argv[0] ?? "check"}`,
): Promise<EvidenceTest> {
  const started = Date.now();
  const [executable, ...args] = argv;
  if (!executable) throw new Error("Check command argv must not be empty");
  const classification = classifyCheckCommand(argv);
  try {
    const result = await execFileAsync(executable, args, {
      cwd: root,
      timeout,
      maxBuffer: 2 * 1024 * 1024,
      encoding: "utf8",
    });
    const qualified = refineTestQualification(
      classification,
      `${result.stdout}\n${result.stderr}`,
    );
    return {
      id,
      repository: scope,
      ...qualified,
      name: `${scope}:${executable}`,
      command: argv.join(" "),
      status: "passed",
      duration_ms: Date.now() - started,
    };
  } catch {
    return {
      id,
      repository: scope,
      ...classification,
      name: `${scope}:${executable}`,
      command: argv.join(" "),
      status: "blocked",
      duration_ms: Date.now() - started,
    };
  }
}

function refineTestQualification(
  classification: ReturnType<typeof classifyCheckCommand>,
  stdout: string,
): ReturnType<typeof classifyCheckCommand> {
  if (classification.kind !== "test") return classification;
  if (classification.test_qualification !== "qualified") return classification;
  const counts = [
    ...stdout.matchAll(/(?:\b|^)(\d+)\s+(?:tests?|specs?|passing|passed)\b/giu),
    ...stdout.matchAll(/\b(?:tests?|specs?)\s+(\d+)\s+(?:passed|passing)\b/giu),
    ...stdout.matchAll(/\btests?\s+run:\s*(\d+)\b/giu),
  ]
    .map((match) => Number(match[1]))
    .filter((count) => Number.isFinite(count));
  if (!counts.length)
    return { ...classification, test_qualification: "unknown" };
  const count = Math.max(...counts);
  return {
    ...classification,
    test_count: Number.isFinite(count) ? count : null,
    test_qualification: count > 0 ? "qualified" : "not_test",
  };
}

function classifyCheckCommand(argv: string[]): {
  kind: EvidenceCheckKind;
  test_qualification: TestQualification;
  test_count: number | null;
} {
  const scriptIndex = argv.findIndex(
    (part) => part === "-e" || part === "--eval" || part === "-c",
  );
  const command = argv
    .slice(0, scriptIndex === -1 ? argv.length : scriptIndex)
    .join(" ")
    .toLowerCase();
  const skipped =
    /(?:--skip-tests?|--no-test|-dskiptests(?:=true)?|skip[_-]?tests?)/u.test(
      command,
    );
  if (
    /(?:^|\s)(?:test|tests|vitest|jest|pytest|mvn\s+(?:test|verify)|pnpm\s+test|npm\s+test|yarn\s+test)(?:\s|$)/u.test(
      command,
    )
  ) {
    return {
      kind: "test",
      test_qualification: skipped ? "not_test" : "qualified",
      test_count: null,
    };
  }
  if (/(?:^|\s)(?:lint|eslint|ruff|checkstyle)(?:\s|$)/u.test(command)) {
    return { kind: "lint", test_qualification: "not_test", test_count: null };
  }
  if (/(?:typecheck|tsc(?:\s|$))/u.test(command)) {
    return {
      kind: "typecheck",
      test_qualification: "not_test",
      test_count: null,
    };
  }
  if (/(?:build|compile|package|mvn\s+(?:package|install))/u.test(command)) {
    return {
      kind: "compile",
      test_qualification: "not_test",
      test_count: null,
    };
  }
  return { kind: "other", test_qualification: "unknown", test_count: null };
}

async function executePlugin(
  root: string,
  plugin: CheckPluginSpec,
  timeout: number,
): Promise<{ plugin: EvidencePlugin; warnings: EvidenceWarning[] }> {
  const digest =
    plugin.digest ??
    digestJson({ executable: plugin.executable, args: plugin.args ?? [] });
  try {
    const result = await execFileAsync(plugin.executable, plugin.args ?? [], {
      cwd: root,
      timeout,
      maxBuffer: 2 * 1024 * 1024,
      encoding: "utf8",
    });
    const output = parsePluginOutput(result.stdout);
    if (output?.status === "ERROR") {
      return {
        plugin: {
          id: plugin.id,
          version: plugin.version ?? "unknown",
          digest,
          status: "blocked",
          findings: output.findings,
          ...(plugin.kind && { kind: plugin.kind }),
          ...(plugin.testQualification && {
            test_qualification: plugin.testQualification,
          }),
        },
        warnings: [],
      };
    }
    if (output?.status === "WARN") {
      return {
        plugin: {
          id: plugin.id,
          version: plugin.version ?? "unknown",
          digest,
          status: "passed",
          findings: output.findings,
          ...(plugin.kind && { kind: plugin.kind }),
          ...(plugin.testQualification && {
            test_qualification: plugin.testQualification,
          }),
        },
        warnings: [
          {
            id: `plugin:${plugin.id}`,
            status: "open",
            reason: output.findings.join("; ") || "plugin returned WARN",
          },
        ],
      };
    }
    return {
      plugin: {
        id: plugin.id,
        version: plugin.version ?? "unknown",
        digest,
        status: "passed",
        findings: output?.findings ?? [],
        ...(plugin.kind && { kind: plugin.kind }),
        ...(plugin.testQualification && {
          test_qualification: plugin.testQualification,
        }),
      },
      warnings: [],
    };
  } catch (error) {
    const code =
      error && typeof error === "object" && "code" in error
        ? String(error.code)
        : "failed";
    return {
      plugin: {
        id: plugin.id,
        version: plugin.version ?? "unknown",
        digest,
        status: "blocked",
        findings: [`plugin execution failed (${code})`],
      },
      warnings: [],
    };
  }
}

function parsePluginOutput(
  output: string,
): { status: "WARN" | "ERROR" | "PASSED"; findings: string[] } | null {
  const trimmed = output.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    const status = parsed.status;
    if (status !== "WARN" && status !== "ERROR" && status !== "PASSED") {
      return null;
    }
    const findings = Array.isArray(parsed.findings)
      ? parsed.findings.filter(
          (value): value is string => typeof value === "string",
        )
      : [];
    return { status, findings };
  } catch {
    return null;
  }
}

export function parseCommands(values: string[]): string[][] {
  return values.map((value) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(value);
    } catch {
      throw new Error(`Invalid check command JSON: ${value}`);
    }
    return checkArgv(parsed);
  });
}

function checkArgv(value: unknown): string[] {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.some((part) => typeof part !== "string" || !part)
  )
    throw new Error("Check command must be a non-empty JSON argv array");
  return value;
}

function parsePlugins(values: string[]): CheckPluginSpec[] {
  return values.map((value) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(value);
    } catch {
      throw new Error(`Invalid plugin JSON: ${value}`);
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      throw new Error("Plugin must be a JSON object");
    const plugin = parsed as Record<string, unknown>;
    if (typeof plugin.id !== "string" || typeof plugin.executable !== "string")
      throw new Error("Plugin requires id and executable");
    if (
      plugin.args !== undefined &&
      (!Array.isArray(plugin.args) ||
        plugin.args.some((arg) => typeof arg !== "string"))
    )
      throw new Error("Plugin args must be a string array");
    return {
      id: plugin.id,
      executable: plugin.executable,
      args: plugin.args as string[] | undefined,
      version: typeof plugin.version === "string" ? plugin.version : undefined,
      digest: typeof plugin.digest === "string" ? plugin.digest : undefined,
      kind:
        plugin.kind === "test" ||
        plugin.kind === "compile" ||
        plugin.kind === "lint" ||
        plugin.kind === "typecheck" ||
        plugin.kind === "other"
          ? plugin.kind
          : undefined,
      testQualification:
        plugin.test_qualification === "qualified" ||
        plugin.test_qualification === "not_test" ||
        plugin.test_qualification === "unknown"
          ? plugin.test_qualification
          : undefined,
    };
  });
}

interface PlannedCommands {
  id: string;
  cwd: string;
  commands: string[][];
}

/** 在执行前校验仓库和命令，避免跨仓误跑或漏检后仍生成通过证据。 */
function planExplicitCommands(
  repositories: { id: string; gitRoot: string }[],
  options: CheckCommandOptions,
): PlannedCommands[] {
  const common = parseCommands(options.command ?? []);
  const plans = repositories.map(({ id, gitRoot }) => ({
    id,
    cwd: gitRoot,
    commands: [...common],
  }));
  for (const raw of options.repoCommand ?? []) {
    let spec: unknown;
    try {
      spec = JSON.parse(raw);
    } catch {
      throw new Error("Invalid --repo-command JSON");
    }
    if (
      !spec ||
      typeof spec !== "object" ||
      !("repo" in spec) ||
      typeof spec.repo !== "string" ||
      !("argv" in spec)
    ) {
      throw new Error(
        "--repo-command requires a repository ID (repo) and argv array",
      );
    }
    const target = plans.find(({ id }) => id === spec.repo);
    if (!target) {
      throw new Error(
        `Unknown --repo-command repository "${spec.repo}". Selected: ${plans.map((p) => p.id).join(", ")}`,
      );
    }
    target.commands.push(checkArgv(spec.argv));
  }
  if (options.repoCommand) requireCommandCoverage(plans);
  return plans;
}

function requireCommandCoverage(plans: PlannedCommands[]): void {
  const missing = plans.filter((plan) => !plan.commands.length);
  if (missing.length) {
    throw new Error(
      `Missing check commands for selected repositories: ${missing.map((p) => p.id).join(", ")}. Configure each repository or supply --repo-command for each one.`,
    );
  }
}

function loadConfiguredRepositoryCommands(
  root: string,
  repositories: { id: string; gitRoot: string }[],
): PlannedCommands[] {
  const file = path.join(root, ".bscf", "checks.json");
  const config = fs.existsSync(file)
    ? (JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>)
    : {};
  const configured = config.repositories;
  if (
    configured &&
    typeof configured === "object" &&
    !Array.isArray(configured)
  ) {
    const plans = repositories.map((repository) => {
      const entry = (configured as Record<string, unknown>)[repository.id];
      const commands =
        entry && typeof entry === "object" && !Array.isArray(entry)
          ? (entry as Record<string, unknown>).commands
          : entry;
      return {
        id: repository.id,
        cwd: repository.gitRoot,
        commands: parseCommandsFromUnknown(commands),
      };
    });
    requireCommandCoverage(plans);
    return plans;
  }
  const commands = parseCommands(loadConfiguredCommands(root));
  return repositories.length === 0
    ? []
    : repositories.map((repository) => ({
        id: repository.id,
        cwd: repository.gitRoot,
        commands,
      }));
}

function loadConfiguredCrossChecks(root: string): {
  id: string;
  cwd: string;
  command: string[];
  dependsOn: string[];
  repositories: string[];
  cleanup?: string[];
}[] {
  const file = path.join(root, ".bscf", "checks.json");
  if (!fs.existsSync(file)) return [];
  const config = JSON.parse(fs.readFileSync(file, "utf8")) as Record<
    string,
    unknown
  >;
  const values = Array.isArray(config.cross_checks) ? config.cross_checks : [];
  return values.map((value, index) => {
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new Error(`cross_checks[${index}] must be an object`);
    const item = value as Record<string, unknown>;
    if (typeof item.id !== "string" || !Array.isArray(item.command))
      throw new Error(`cross_checks[${index}] requires id and command`);
    const command = item.command;
    if (command.some((part) => typeof part !== "string" || !part))
      throw new Error(
        `cross_checks[${index}].command must be a non-empty argv array`,
      );
    const cwd =
      typeof item.cwd === "string" ? path.resolve(root, item.cwd) : root;
    const dependsOn = Array.isArray(item.depends_on)
      ? item.depends_on.filter(
          (value): value is string => typeof value === "string",
        )
      : [];
    const cleanup = Array.isArray(item.cleanup)
      ? item.cleanup.filter(
          (value): value is string => typeof value === "string",
        )
      : undefined;
    const repositories = item.repositories ?? [];
    if (
      !Array.isArray(repositories) ||
      repositories.some((repo) => typeof repo !== "string" || !repo.trim())
    ) {
      throw new Error(
        `cross_checks[${index}].repositories must be an array of repository IDs`,
      );
    }
    return {
      id: item.id,
      cwd,
      command: command as string[],
      dependsOn,
      repositories,
      cleanup,
    };
  });
}

async function executeCleanup(
  cwd: string,
  argv: string[],
  timeout: number,
): Promise<boolean> {
  const [executable, ...args] = argv;
  if (!executable) return false;
  try {
    await execFileAsync(executable, args, {
      cwd,
      timeout,
      maxBuffer: 2 * 1024 * 1024,
      encoding: "utf8",
    });
    return true;
  } catch {
    return false;
  }
}

function parseCommandsFromUnknown(value: unknown): string[][] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => {
    if (Array.isArray(item)) return parseCommands([JSON.stringify(item)])[0];
    if (typeof item === "string") return parseCommands([item])[0];
    throw new Error(
      "Repository check command must be an argv array or JSON string",
    );
  });
}

function loadConfiguredCommands(root: string): string[] {
  const raw = process.env.BSCF_CHECK_COMMANDS;
  if (raw) {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed))
      throw new Error("BSCF_CHECK_COMMANDS must be a JSON array");
    return parsed
      .map((value) => (Array.isArray(value) ? JSON.stringify(value) : value))
      .filter((value): value is string => typeof value === "string");
  }
  const file = path.join(root, ".bscf", "checks.json");
  if (!fs.existsSync(file)) return [];
  const config = JSON.parse(fs.readFileSync(file, "utf8")) as {
    commands?: unknown;
  };
  return Array.isArray(config.commands)
    ? config.commands
        .map((value) => (Array.isArray(value) ? JSON.stringify(value) : value))
        .filter((value): value is string => typeof value === "string")
    : [];
}

function loadConfiguredPlugins(root: string): string[] {
  const file = path.join(root, ".bscf", "checks.json");
  if (!fs.existsSync(file)) return [];
  const config = JSON.parse(fs.readFileSync(file, "utf8")) as {
    plugins?: unknown;
  };
  return Array.isArray(config.plugins)
    ? config.plugins.map((value) => JSON.stringify(value))
    : [];
}

function parseTimeout(value: string | undefined): number {
  const timeout = Number(value ?? 120000);
  if (!Number.isInteger(timeout) || timeout <= 0 || timeout > 3_600_000)
    throw new Error("timeout must be between 1 and 3600000 milliseconds");
  return timeout;
}

function collect(value: string, previous: string[] = []): string[] {
  return [...previous, value];
}

function printCheckResult(result: CheckResult, json?: boolean): void {
  if (json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  console.log(`Check ${result.status}: ${result.task} (${result.run})`);
  for (const test of result.tests)
    console.log(`  ${test.status} ${test.name} ${test.command}`);
  for (const repository of result.repository_summary ?? [])
    console.log(
      `  repository ${repository.id} (${repository.path}): ${repository.executed} command(s) executed`,
    );
  for (const plugin of result.plugins)
    console.log(`  ${plugin.status} plugin:${plugin.id}`);
}
