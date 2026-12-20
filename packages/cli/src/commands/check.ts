import fs from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import {
  evidenceStatusForChecks,
  digestJson,
  writeJsonAtomic,
  type EvidencePlugin,
  type EvidenceTest,
  type EvidenceWarning,
} from "@baisui/bscf-core/contextdb";
import { Command } from "commander";
import {
  initializeTaskContextState,
  loadKnowledgeReceiptsFile,
  loadPins,
  loadFlowState,
  transitionFlowPhase,
} from "../utils/contextdb-state.js";
import { resolveTaskDir } from "./context.js";
import {
  buildEvidenceInput,
  evidenceInputDigest,
  readTaskJson,
} from "../utils/evidence.js";

const execFileAsync = promisify(execFile);

export interface CheckCommandOptions {
  task?: string;
  command?: string[];
  plugin?: string[];
  timeout?: string;
  json?: boolean;
}

interface CheckPluginSpec {
  id: string;
  executable: string;
  args?: string[];
  version?: string;
  digest?: string;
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
      "JSON argv array, repeated once per lint/typecheck/test command",
      collect,
    )
    .option(
      "--plugin <json>",
      "Trusted plugin JSON spec with id, executable and optional args",
      collect,
    )
    .option("--timeout <ms>", "Per-check timeout in milliseconds", "120000")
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
  status: "pending" | "passed" | "blocked";
  tests: EvidenceTest[];
  plugins: EvidencePlugin[];
  input_digest: string;
}

export async function runCheck(
  options: CheckCommandOptions,
): Promise<CheckResult> {
  const root = process.cwd();
  const taskDir = resolveTaskDir(root, options.task);
  const metadata = readTaskJson(taskDir);
  const taskId =
    typeof metadata.id === "string" ? metadata.id : path.basename(taskDir);
  const paths = initializeTaskContextState(taskDir, taskId);
  if (metadata.status === "in_progress")
    transitionFlowPhase(paths.flowState, "implementation");
  const commands = parseCommands(
    options.command ?? loadConfiguredCommands(root),
  );
  const plugins = parsePlugins(options.plugin ?? loadConfiguredPlugins(root));
  const timeout = parseTimeout(options.timeout);
  const tests: EvidenceTest[] = [];
  for (const argv of commands)
    tests.push(await executeCheck(root, argv, timeout));
  const pluginResults: EvidencePlugin[] = [];
  const warnings: EvidenceWarning[] = [];
  for (const plugin of plugins) {
    const result = await executePlugin(root, plugin, timeout);
    pluginResults.push(result.plugin);
    warnings.push(...result.warnings);
  }
  const input = buildEvidenceInput(root, taskDir, tests, pluginResults);
  const inputDigest = evidenceInputDigest(input);
  const status = evidenceStatusForChecks(tests, pluginResults);
  const receipts = loadKnowledgeReceiptsFile(paths.receipts);
  const state = loadFlowState(paths.flowState);
  const pins = loadPins(paths.pins);
  const run = `check-${Date.now()}`;
  writeJsonAtomic(paths.evidence, {
    schema_version: 1,
    task_id: taskId,
    status,
    current_run: run,
    input_digest: inputDigest,
    contextdb: {
      receipts_digest: receipts ? digestJson(receipts) : null,
      policy_digest: state ? digestJson(state.policy) : null,
      cache_digests: Object.fromEntries(
        Object.entries(pins?.pins ?? {}).map(([key, pin]) => [key, pin.digest]),
      ),
    },
    snapshot: input.snapshot,
    tests,
    plugins: pluginResults,
    warnings,
    evaluation_status: null,
    evaluations: [],
    review: null,
    verification: null,
    gate: null,
  });
  return {
    task: path.relative(root, taskDir).split(path.sep).join("/"),
    run,
    status,
    tests,
    plugins: pluginResults,
    input_digest: inputDigest,
  };
}

async function executeCheck(
  root: string,
  argv: string[],
  timeout: number,
): Promise<EvidenceTest> {
  const started = Date.now();
  const [executable, ...args] = argv;
  if (!executable) throw new Error("Check command argv must not be empty");
  try {
    await execFileAsync(executable, args, {
      cwd: root,
      timeout,
      maxBuffer: 2 * 1024 * 1024,
      encoding: "utf8",
    });
    return {
      name: executable,
      command: argv.join(" "),
      status: "passed",
      duration_ms: Date.now() - started,
    };
  } catch {
    return {
      name: executable,
      command: argv.join(" "),
      status: "blocked",
      duration_ms: Date.now() - started,
    };
  }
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
    if (
      !Array.isArray(parsed) ||
      parsed.length === 0 ||
      parsed.some((part) => typeof part !== "string" || !part)
    )
      throw new Error("Check command must be a non-empty JSON argv array");
    return parsed;
  });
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
    };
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
    console.log(`  ${test.status} ${test.command}`);
  for (const plugin of result.plugins)
    console.log(`  ${plugin.status} plugin:${plugin.id}`);
}
