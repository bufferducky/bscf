import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { writeJsonAtomic } from "@baisui/bscf-core/contextdb";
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
  PENDING_VERIFICATION,
  updateFlowProgress,
} from "../utils/contextdb-state.js";

export interface ReviewCommandOptions {
  task?: string;
  status?: "passed" | "blocked";
  scope?: "full" | "incremental";
  blockingIssues?: string;
  validationGaps?: string;
  report?: string;
  json?: boolean;
}

export function registerReviewCommand(program: Command): void {
  program
    .command("review")
    .description("Record a review judgment from existing check evidence")
    .option("--task <dir>", "Task directory, relative to the project root")
    .requiredOption("--status <status>", "Review status: passed or blocked")
    .option("--scope <scope>", "Review scope", "full")
    .option("--blocking-issues <count>", "Number of blocking issues", "0")
    .option("--validation-gaps <count>", "Number of validation gaps", "0")
    .option("--report <file>", "Review report to hash and retain")
    .option("--json", "Output machine-readable JSON")
    .action((options: ReviewCommandOptions) => {
      try {
        const result = recordReview(options);
        if (options.json) console.log(JSON.stringify(result, null, 2));
        else console.log(`Review ${result.status}: ${result.task}`);
        if (result.status !== "passed") process.exitCode = 2;
      } catch (error) {
        console.error(
          `Error: ${error instanceof Error ? error.message : String(error)}`,
        );
        process.exitCode = 2;
      }
    });
}

export function recordReview(
  options: ReviewCommandOptions,
): Record<string, unknown> {
  const root = process.cwd();
  const taskDir = resolveTaskDir(root, options.task);
  const paths = evidencePaths(taskDir);
  const evidence = loadEvidenceFile(taskDir);
  const status = options.status;
  if (status !== "passed" && status !== "blocked")
    throw new Error("review status must be passed or blocked");
  const scope =
    options.scope === "incremental"
      ? "incremental"
      : options.scope === "full"
        ? "full"
        : null;
  if (!scope) throw new Error("review scope must be full or incremental");
  if (status === "passed" && isSupplyTask(root, taskDir)) {
    requireSupplyEvaluation(root, taskDir, evidence);
  }
  const blockingIssues = nonnegative(options.blockingIssues, "blocking issues");
  const validationGaps = nonnegative(options.validationGaps, "validation gaps");
  if (
    status === "passed" &&
    (blockingIssues > 0 || validationGaps > 0 || evidence.status !== "passed")
  ) {
    throw new Error(
      "A passed review requires passed check evidence and zero blockers or validation gaps",
    );
  }
  const input = buildEvidenceInput(
    root,
    taskDir,
    evidence.tests,
    evidence.plugins,
  );
  const inputDigest = evidenceInputDigest(input);
  if (evidence.input_digest !== inputDigest)
    throw new Error("Check evidence is stale. Run bscf check again.");
  const report = options.report ? path.resolve(root, options.report) : null;
  if (report && (!fs.existsSync(report) || !fs.statSync(report).isFile()))
    throw new Error(`Review report not found: ${report}`);
  const next = {
    ...evidence,
    status: status === "blocked" ? "blocked" : evidence.status,
    review: {
      status,
      scope,
      blocking_issues: blockingIssues,
      validation_gaps: validationGaps,
      report_sha256: report ? sha256File(report) : null,
      input_digest: inputDigest,
      recorded_at: new Date().toISOString(),
    },
    verification: null,
    gate: null,
  };
  updateFlowProgress(paths.flowState, {
    phase: "review",
    verify: PENDING_VERIFICATION,
  });
  writeJsonAtomic(paths.evidence, next);
  return {
    task: path.relative(root, taskDir).split(path.sep).join("/"),
    status,
    input_digest: inputDigest,
  };
}

function nonnegative(value: string | undefined, label: string): number {
  const number = Number(value ?? 0);
  if (!Number.isInteger(number) || number < 0)
    throw new Error(`${label} must be a nonnegative integer`);
  return number;
}

function sha256File(file: string): string {
  return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}
