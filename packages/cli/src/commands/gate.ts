import fs from "node:fs";
import path from "node:path";
import {
  digestJson,
  writeJsonAtomic,
  type EvidenceGate,
} from "@baisui/bscf-core/contextdb";
import { Command } from "commander";
import { checkContext, resolveTaskDir, syncContext } from "./context.js";
import { runVerify } from "./verify.js";
import {
  initializeTaskContextState,
  loadEvidence,
  PENDING_VERIFICATION,
  updateFlowProgress,
} from "../utils/contextdb-state.js";

export interface GateCommandOptions {
  task?: string;
  acceptance?: string;
  manifest?: string;
  json?: boolean;
}

export interface GateResult {
  task: string;
  action: "verify";
  status: "passed" | "blocked";
  errors: string[];
  recovery: EvidenceGate["recovery"];
}

export function registerGateCommand(program: Command): void {
  program
    .command("gate")
    .description("Run an explicit BSCF delivery gate")
    .argument("[action]", "gate action", "verify")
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
    .action(async (action: string, options: GateCommandOptions) => {
      try {
        if (action !== "verify")
          throw new Error(`Unsupported gate action: ${action}`);
        const result = await runGate(options);
        if (options.json) console.log(JSON.stringify(result, null, 2));
        else console.log(`Gate ${result.status}: ${result.task}`);
        if (result.status !== "passed") process.exitCode = 2;
      } catch (error) {
        console.error(
          `Error: ${error instanceof Error ? error.message : String(error)}`,
        );
        process.exitCode = 2;
      }
    });
}

export async function runGate(
  options: GateCommandOptions,
): Promise<GateResult> {
  const root = process.cwd();
  const taskDir = resolveTaskDir(root, options.task);
  const taskPath = path.join(taskDir, "task.json");
  const task = JSON.parse(fs.readFileSync(taskPath, "utf8")) as {
    id?: unknown;
  };
  const taskId = typeof task.id === "string" ? task.id : path.basename(taskDir);
  const statePaths = initializeTaskContextState(taskDir, taskId);
  updateFlowProgress(statePaths.flowState, {
    phase: "verify",
    verify: PENDING_VERIFICATION,
  });
  const before = checkContext({ task: taskDir });
  let freshness = before;
  const recovery: EvidenceGate["recovery"] = {
    attempted: false,
    trigger: null,
    old_digest: digestPins(before),
    new_digest: digestPins(before),
    old_snapshot_id: before.current_snapshot_id,
    new_snapshot_id: before.current_snapshot_id,
    result: "not_needed",
    error: null,
  };
  const errors: string[] = [];

  if (freshness.status === "stale") {
    recovery.attempted = true;
    recovery.trigger = "gate_stale_recovery";
    try {
      await syncContext({ task: taskDir, manifest: options.manifest });
      freshness = checkContext({ task: taskDir });
      recovery.new_digest = digestPins(freshness);
      recovery.new_snapshot_id = freshness.current_snapshot_id;
      recovery.result = freshness.status === "current" ? "passed" : "failed";
      if (freshness.status !== "current") {
        errors.push(
          `ContextDB cache remains ${freshness.status} after stale recovery`,
        );
      }
    } catch (error) {
      recovery.result = "failed";
      recovery.error = error instanceof Error ? error.message : String(error);
      errors.push("ContextDB stale recovery failed");
    }
  }

  if (freshness.status === "missing" || freshness.status === "unknown") {
    errors.push(`ContextDB cache is ${freshness.status}`);
  }

  let verified = false;
  if (errors.length === 0) {
    try {
      const verification = runVerify({
        task: options.task,
        acceptance: options.acceptance,
      });
      verified = true;
      errors.push(...verification.errors);
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
  }

  const status = errors.length === 0 ? "passed" : "blocked";
  const gate: EvidenceGate = {
    action: "verify",
    status,
    recovery,
    errors,
    recorded_at: new Date().toISOString(),
  };
  const evidence = loadEvidence(statePaths.evidence);
  if (evidence) {
    writeJsonAtomic(statePaths.evidence, {
      ...evidence,
      ...(verified ? {} : { status, verification: null }),
      gate,
    });
  }
  if (!verified) {
    updateFlowProgress(statePaths.flowState, {
      verify: { status, snapshot: null },
    });
  }

  return {
    task: path.relative(root, taskDir).split(path.sep).join("/"),
    action: "verify",
    status,
    errors,
    recovery,
  };
}

function digestPins(status: ReturnType<typeof checkContext>): string | null {
  if (status.entries.length === 0) return null;
  return digestJson(
    Object.fromEntries(
      status.entries
        .sort((left, right) => left.key.localeCompare(right.key))
        .map((entry) => [entry.key, entry.digest]),
    ),
  );
}
